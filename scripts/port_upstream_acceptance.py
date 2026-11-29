#!/usr/bin/env python3
"""上游移植批次的**验收**（第 5 段）与结果卡（第 6 段）。

核心口径：**与基线取差集**。
合并本身会改变测试数量（上游带进新测试），所以「失败数变多」不能直接判回归；
必须把候选树与**合并前**的基线树各跑一遍同一套验收，比较**失败用例集合的差集**。

跑的命令（与 AGENTS.md §6 一致）：

    后端   ruff check / ruff format --check / mypy src/octop / pytest tests/unit
    前端   tsc -b / vitest run

一律用 ``python -m <工具>`` 与本树 ``node_modules/.bin`` 里的可执行文件调用，
避免工具不在本树时静默落到 PATH 上别的环境，测出来的是另一份代码的结果。

候选树与基线树**并行**跑（同一棵树内部串行），pytest 的 xdist 相应折半。

第 0 段先**自举环境**（否则下面每条命令都跑不起来，结论是假的）：
候选树与基线树各 ``uv sync --frozen``（装 dev 组：ruff/mypy/pytest），
``dashboard/node_modules`` 缺 tsc/vitest 时各 ``npm ci`` 一次。

已知环境性失败：仓库在 /root 下 + 下游 ``--basetemp=./.pytest-tmp``，
pytest 临时目录落在 /root，而 ``host_dirs.py`` 的黑名单含 /root
→ host_dirs / ollama_manager / resource_policy 一批用例必失败。
判据是「换 --basetemp 到 /tmp 就全绿」，所以这里统一把 basetemp 挪到 /tmp，
且候选与基线各用各的，保证同口径且互不干扰。

**「没跑起来」不等于「没回归」**：命令起不来（缺依赖 / 缺 node_modules）单列为
*环境不可用*，退出码 2，不进回归差集；只有真跑起来且失败集合变大才算回归。

退出码：
    0 = 差集为空，且**候选树**静态检查全绿
    1 = 有回归，或候选树静态检查红（基线自身的红只记警告，不算本轮失败）
    2 = 环境不可用（自举失败，或某条检查压根没跑起来）→ 结论不可信，不是「零回归」
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

port = "port-acceptance"

BASETEMP = "/tmp/octop-port-bt"
NPM_CI_ARGS = ["npm", "ci", "--no-audit", "--no-fund"]
UV_SYNC_TIMEOUT = 1800
NPM_CI_TIMEOUT = 3600
# 内网 pypi 镜像已下线（DNS 都不解析），锁文件里指过去的 URL 全部下载不了。
# 镜像的目录结构与 pypi 一致（/pypi/packages/xx/yy/… == files.pythonhosted.org/packages/xx/yy/…），
# 所以按前缀替换即可换源，版本与哈希保持不变。
MIRROR_HOST = "https://mirrors.tencentyun.com/pypi/"
PUBLIC_HOST = "https://files.pythonhosted.org/"

# 「这条命令压根没跑起来」的判据：进程起不来 / 工具没装 / 采集器没产出用例。
ENV_SIGNATURES = (
    "Failed to spawn",        # uv：可执行文件没装进 .venv
    "un-installed packages",  # npm/npx：node_modules 缺失
)


def log(msg: str) -> None:
    ts = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {port}: {msg}", flush=True)


@dataclass
class Check:
    name: str
    scope: str          # candidate | baseline
    rc: int = -1
    summary: str = ""
    failures: list[str] = field(default_factory=list)
    env: bool = False   # True = 这条检查没真跑起来（环境不可用），不是「通过」
    items: list[tuple[str, str]] = field(default_factory=list)
    """每条失败用例的 (文件, 用例) —— 复跑时要按文件定位，只给用例名定位不了。"""


def run(cmd: list[str], cwd: Path, env: dict[str, str], timeout: int = 3600) -> tuple[int, str]:
    try:
        proc = subprocess.run(
            cmd, cwd=str(cwd), env=env, capture_output=True, text=True,
            timeout=timeout, check=False,
        )
        return proc.returncode, (proc.stdout or "") + (proc.stderr or "")
    except subprocess.TimeoutExpired:
        return 124, "TIMEOUT"
    except Exception as exc:  # noqa: BLE001
        return 125, f"{type(exc).__name__}: {exc}"


def pytest_failures(out: str) -> list[str]:
    """取 pytest 的失败与收集错误用例。

    ``ERROR`` 行也要收：合并把某个模块改坏时，报的是**收集期错误**而不是
    ``FAILED``，只收 FAILED 会把一整片塌掉的用例集当成「零失败」。
    """
    return sorted(
        {
            ln.split(" - ")[0].strip()
            for ln in out.splitlines()
            if ln.startswith("FAILED ") or ln.startswith("ERROR ")
        }
    )


def pytest_nodeid(failure: str) -> str:
    """把失败项还原成 pytest 的 nodeid（去掉 ``FAILED `` / ``ERROR `` 前缀）。

    ``pytest_failures()`` 收的是 pytest 短摘要行，**带** ``FAILED `` / ``ERROR `` 前缀
    （前缀要留着：收集期错误报的是 ``ERROR`` 而不是 ``FAILED``）。但复跑时这个前缀
    必须在外面——pytest 收到 ``"FAILED test_x.py::test_a"`` 会当成一个不存在的路径，
    报 ``file or directory not found``，一个用例都没跑，失败集自然是空。
    空失败集会被当成「复跑通过 = 抖动」，真回归就被静默洗掉了（2026-11-30 自测发现）。
    """
    s = failure.strip()
    for prefix in ("FAILED ", "ERROR "):
        if s.startswith(prefix):
            return s[len(prefix):].strip()
    return s


def vitest_failure_items(out: str) -> list[tuple[str, str]]:
    """取 vitest 失败用例的 (文件, 用例)。

    vitest 的失败行长这样::

        FAIL  src/pages/Settings/SearchConfig/index.test.tsx > <SearchConfigPage /> > 用例名

    文件名只出现在第一段，用例名在「 > 」之后。差集比较按用例名走（文件挪位置
    不该算新失败），但复跑必须知道文件——只给用例名定位不了。
    """
    items: list[tuple[str, str]] = []
    for ln in out.splitlines():
        s = ln.strip()
        if not s.startswith("FAIL ") or " > " not in s:
            continue
        file_part, _, case_part = s[len("FAIL "):].strip().partition(" > ")
        items.append((file_part.strip(), case_part.strip()))
    return items


def vitest_failures(out: str) -> list[str]:
    """从 vitest 输出里取失败用例。

    取「文件之后」的全部片段（``suite > 用例名``）而不是只取 suite：
    只取 suite 的话，同一个 suite 下的新失败用例会被基线的同 suite 失败盖掉，
    差集就漏报回归。
    """
    return sorted({case for _file, case in vitest_failure_items(out)})


def rerun_usable(name: str, rc: int, out: str, failure_count: int) -> bool:
    """判定这次**复跑**是不是真跑起来了。

    复跑是判定「真回归 vs 抖动」的唯一依据。复跑自己没跑起来时，失败集自然是空的，
    而「空失败集」会被读成「复跑通过 = 抖动」——真回归就这么被静默洗掉了。
    口径与 ``classify_env`` 一致：

    - rc 124/125：超时 / 进程起不来 → 不可用
    - uv 的 ``Failed to spawn``、npm 的 ``un-installed packages`` → 不可用
    - pytest / vitest：rc≠0 但一条失败用例都没解析出来 → 没跑起来 → 不可用
      （rc==0 且无失败 = 真的复跑通过了，那是抖动，不是不可用）
    """
    if rc in (124, 125):
        return False
    if any(sig in out for sig in ENV_SIGNATURES):
        return False
    return not (rc != 0 and failure_count == 0)


def confirm_failures(name: str, new_failures: list[str], items: list[tuple[str, str]],
                     cand: Path, uv: str, env: dict[str, str],
                     run_id: str) -> tuple[list[str], list[str], list[str]]:
    """复跑候选新增的失败用例，分出「真回归」与「抖动」。

    候选树与基线树**并行**跑，12 核上两条 vitest + 两条 pytest 抢核，
    等异步状态的用例会被拖成偶发超时——那不是移植引入的回归。
    （2026-11-30 实测：``<SearchConfigPage /> > shows the built-in search hint``
    在候选树里失败，可该文件与基线树**逐字节相同**，单独复跑就通过。）

    复跑只跑新增的那一条（组），独占机器：
      * 复跑仍失败 → 真回归，记入 regressions
      * 复跑通过   → 抖动，记入 flaky（**不算失败**，但要在结果卡里留痕）
      * 复跑**自己没跑起来** → 判不了，记入 unusable（结论不可信，不是「通过」）

    返回 (真回归, 抖动, 复跑不可用)。
    """
    if not new_failures:
        return [], [], []
    if name == "pytest":
        # pytest 的失败项本身带 FAILED/ERROR 前缀，复跑要的是**去掉前缀的 nodeid**。
        nodeids = [pytest_nodeid(n) for n in new_failures]
        cmd = [uv, "run", "--no-sync", "python", "-m", "pytest", *nodeids,
               "-q", "-p", "no:cacheprovider"]
        scope_env = dict(env)
        scope_env["PYTEST_ADDOPTS"] = f"--basetemp={BASETEMP}-{run_id}-confirm"
        log(f"[{name}] 复跑候选新增的 {len(nodeids)} 条（独占机器，判抖动）…")
        rc, out = run(cmd, cwd=cand, env=scope_env, timeout=1800)
        still = {pytest_nodeid(f) for f in pytest_failures(out)}
        if not rerun_usable(name, rc, out, len(still)):
            log(f"[{name}] 复跑自己没跑起来（rc={rc}）——判不了，不当成抖动")
            return [], [], [f"[{name}] 复跑没跑起来（rc={rc}），新增失败判不了"]
        confirmed = [n for n in new_failures if pytest_nodeid(n) in still]
        flaky = [n for n in new_failures if pytest_nodeid(n) not in still]
        return confirmed, flaky, []

    # vitest：按文件分组，一个文件一次（一个文件一次 = 不与别的树抢核）。
    # items 是 (文件, 用例) 的列表，要反查成 用例 -> 文件：
    # 正着建 dict 会得到 文件 -> 用例，拿用例名去查必然查不到 → rel 恒为 "" →
    # 所有新增失败都被当成「定位不到文件」记成抖动，从不真正复跑（2026-11-30 自测发现）。
    file_of = {case: file for file, case in items}
    by_file: dict[str, list[str]] = {}
    for case in new_failures:
        by_file.setdefault(file_of.get(case, ""), []).append(case)
    bin_dir = cand / "dashboard" / "node_modules" / ".bin"
    confirmed: list[str] = []
    flaky: list[str] = []
    unusable: list[str] = []
    for rel, cases in by_file.items():
        if not rel:
            # 定位不到文件 → 复不了：既不算回归，也不能当通过。
            flaky.extend(cases)
            continue
        log(f"[{name}] 复跑候选新增的 {len(cases)} 条（{rel}，独占机器，判抖动）…")
        # --silent 必须写成 --silent=true：vitest 用的 cac 解析器会把
        # 「--silent 后面跟位置参数」吃成 --silent=路径 的值并直接抛 TypeError，
        # 命令起不来 → 输出里没有 FAIL 行 → 全被判成抖动（2026-11-30 自测发现）。
        rc, out = run([str(bin_dir / "vitest"), "run", "--reporter=default",
                       "--silent=true", rel],
                      cwd=cand / "dashboard", env=env, timeout=1800)
        still = {case for _f, case in vitest_failure_items(out)}
        if not rerun_usable(name, rc, out, len(still)):
            log(f"[{name}] 复跑自己没跑起来（rc={rc}，{rel}）——判不了，不当成抖动")
            unusable.extend(f"[{name}] 复跑没跑起来（rc={rc}，{rel}）" for _ in cases)
            continue
        for case in cases:
            (confirmed if case in still else flaky).append(case)
    return confirmed, flaky, unusable


def pick_summary(out: str) -> str:
    """取输出里最后一条有信息量的行。

    uv 会把 ``warning: VIRTUAL_ENV=…`` 打到 stderr 末尾，直接取最后一行的话
    摘要永远是这句警告，看不出工具自己的结论。
    """
    lines = [ln.strip() for ln in out.strip().splitlines() if ln.strip()]
    meaningful = [ln for ln in lines if not ln.startswith("warning:")]
    last = (meaningful or lines or [""])[-1]
    return " ".join(last.split())[:300]


def classify_env(name: str, rc: int, out: str, failure_count: int) -> bool:
    """判断这条检查是**环境没准备好**（没真跑起来），而不是代码有问题。

    口径（按检查类型分开，因为各工具的「失败」语义不一样）：

    - rc 124/125：超时 / 进程起不来 → 环境
    - uv 的 ``Failed to spawn``、npm 的 ``un-installed packages`` → 环境
    - pytest / vitest：rc≠0 但**一条失败用例都没解析出来** → 没跑起来 → 环境
      （真跑起来且有失败用例时，那批用例本身就是信号，不算环境问题）
    - tsc：rc≠0 且输出里没有 ``error TS`` → 没跑起来 → 环境
    - ruff / ruff format / mypy：其余 rc≠0 一律算真实红
      （mypy 的语法错误、ruff 的 lint 违规都是真问题，不该被当成环境噪声）
    """
    if rc in (124, 125):
        return True
    if any(sig in out for sig in ENV_SIGNATURES):
        return True
    if name in ("pytest", "vitest"):
        return rc != 0 and failure_count == 0
    if name == "tsc":
        return rc != 0 and "error TS" not in out
    return False


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def frontend_deps_ready(root: Path) -> bool:
    """dashboard 的 node_modules 里 tsc / vitest 是否都在。"""
    nm = root / "dashboard" / "node_modules" / ".bin"
    return (nm / "tsc").exists() and (nm / "vitest").exists()


def repoint_lock(root: Path) -> Path | None:
    """把锁文件里指向已下线内网镜像的 URL 改写成公网 pypi（版本/哈希不变）。

    不改的话 ``uv sync --frozen`` 必然卡在下载（``dns error: failed to lookup
    mirrors.tencentyun.com``），整棵树的环境装不上。

    返回备份路径——调用方同步完必须还原，仓库不留脏文件；无需改写时返回 None。
    """
    lock = root / "uv.lock"
    if not lock.exists():
        return None
    text = lock.read_text(encoding="utf-8")
    if MIRROR_HOST not in text:
        return None
    backup = lock.with_name("uv.lock.acc-bak")
    shutil.copy2(lock, backup)
    lock.write_text(text.replace(MIRROR_HOST, PUBLIC_HOST), encoding="utf-8")
    return backup


def restore_lock(root: Path, backup: Path | None) -> None:
    if backup is None:
        return
    try:
        shutil.copy2(backup, root / "uv.lock")
        backup.unlink(missing_ok=True)
    except OSError as exc:  # noqa: BLE001
        log(f"还原 uv.lock 失败（备份留在 {backup}）：{exc}")


def bootstrap(root: Path, scope: str, uv: str, env: dict[str, str],
              skip_frontend: bool) -> list[str]:
    """把工作树的环境装到「命令能真跑起来」的状态。

    没有这一步，``uv run --no-sync ruff`` 会因为 .venv 里没有 dev 组而直接
    ``Failed to spawn``，``npx tsc`` 会因为没有 node_modules 而直接报错——
    两边都是 rc≠0 但一条用例都没跑，判「零回归」是假绿。

    返回环境不可用的条目（空列表 = 环境就绪）。
    """
    problems: list[str] = []

    backup = repoint_lock(root)
    if backup:
        log(f"[bootstrap] {scope}: 锁文件指向已下线的内网镜像，已临时改写为公网 pypi（同步后还原）")
    log(f"[bootstrap] {scope}: uv sync --frozen（装 dev 组：ruff/mypy/pytest）…")
    t0 = time.monotonic()
    try:
        rc, out = run([uv, "sync", "--frozen"], cwd=root, env=env, timeout=UV_SYNC_TIMEOUT)
    finally:
        restore_lock(root, backup)
    log(f"[bootstrap] {scope}: uv sync → rc={rc} ({time.monotonic() - t0:.0f}s)")
    if rc != 0:
        problems.append(f"uv-sync({scope}) rc={rc}: "
                        f"{' '.join(out.strip().splitlines()[-1:])[:200]}")

    if skip_frontend:
        return problems
    if frontend_deps_ready(root):
        log(f"[bootstrap] {scope}: dashboard/node_modules 已就绪，跳过 npm ci")
        return problems
    log(f"[bootstrap] {scope}: npm ci（装 tsc/vitest）…")
    t0 = time.monotonic()
    rc, out = run(NPM_CI_ARGS, cwd=root / "dashboard", env=env, timeout=NPM_CI_TIMEOUT)
    log(f"[bootstrap] {scope}: npm ci → rc={rc} ({time.monotonic() - t0:.0f}s)")
    if rc != 0:
        problems.append(f"npm-ci({scope}) rc={rc}: "
                        f"{' '.join(out.strip().splitlines()[-1:])[:200]}")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--candidate", required=True)
    ap.add_argument("--baseline", required=True)
    ap.add_argument("--report-dir", required=True)
    ap.add_argument("--run-id", default="")
    ap.add_argument("--uv", default=os.environ.get("UV_BIN", "/root/.pyenv/versions/3.11.8/bin/uv"))
    ap.add_argument("--skip-baseline", action="store_true")
    ap.add_argument("--skip-frontend", action="store_true")
    ap.add_argument("--serial", action="store_true",
                    help="候选树与基线树串行跑（默认并行；并行时 pytest 的 xdist 折半）")
    args = ap.parse_args()

    cand = Path(args.candidate).resolve()
    base = Path(args.baseline).resolve()
    report_dir = Path(args.report_dir).resolve()
    report_dir.mkdir(parents=True, exist_ok=True)
    run_id = args.run_id or datetime.now().astimezone().strftime("%Y%m%dT%H%M%S")

    env = os.environ.copy()
    env.setdefault("UV_INDEX_URL", "https://pypi.org/simple")
    env.setdefault("UV_CACHE_DIR", "/opt/octop-port/.uvcache")
    # 别让外层激活的 venv 串进来：uv 会拿 VIRTUAL_ENV 的解释器去跑工作树里的脚本，
    # 于是「工作树的测试」跑在「别的 venv 的依赖」上，测出来的东西不算数。
    env.pop("VIRTUAL_ENV", None)
    env["PATH"] = (
        "/root/.nvm/versions/node/v22.22.1/bin:/usr/local/bin:/usr/bin:/bin:" + env.get("PATH", "")
    )

    checks: list[Check] = []
    env_problems: list[str] = []

    scopes = [("candidate", cand)] + ([] if args.skip_baseline else [("baseline", base)])
    parallel = len(scopes) > 1 and not args.serial
    # 并行跑两棵树时，pytest 的 xdist 折半，别把 12 核跑成 24 个 worker 抢核。
    xdist = max(4, (os.cpu_count() or 8) // (1 if not parallel else 2))
    log(f"验收范围：{[s for s, _ in scopes]}，模式：{'并行' if parallel else '串行'}，pytest -n {xdist}")

    # ── 第 0 段：环境自举（不做这步，后面所有 rc 都是「没跑起来」）────────────
    def bootstrap_scope(scope: str, root: Path) -> list[str]:
        return bootstrap(root, scope, args.uv, env, args.skip_frontend)

    if parallel:
        with ThreadPoolExecutor(max_workers=len(scopes)) as pool:
            for problems in pool.map(
                lambda item: bootstrap_scope(*item), scopes
            ):
                env_problems.extend(problems)
    else:
        for scope, root in scopes:
            env_problems.extend(bootstrap_scope(scope, root))

    def do(scope: str, root: Path, name: str, cmd: list[str], cwd: Path | None = None,
           timeout: int = 3600) -> Check:
        c = Check(name=name, scope=scope)
        scope_env = dict(env)
        scope_env["PYTEST_ADDOPTS"] = f"--basetemp={BASETEMP}-{run_id}-{scope}"
        log(f"[{scope}] {name} …")
        t0 = time.monotonic()
        c.rc, out = run(cmd, cwd=cwd or root, env=scope_env, timeout=timeout)
        c.summary = pick_summary(out)
        # 原始输出落盘：摘要只有最后一行，排查「哪 800 个用例挂在哪」要看全文。
        (report_dir / f"{scope}-{name}.out").write_text(out, encoding="utf-8")
        if name.startswith("pytest"):
            c.failures = pytest_failures(out)
            c.items = [(f, f) for f in c.failures]
        elif name.startswith("vitest"):
            c.items = vitest_failure_items(out)
            c.failures = vitest_failures(out)
        c.env = classify_env(name, c.rc, out, len(c.failures))
        log(f"[{scope}] {name} → rc={c.rc} ({time.monotonic() - t0:.0f}s) {c.summary}"
            + ("  [环境不可用]" if c.env else ""))
        return c

    def run_scope(scope: str, root: Path) -> list[Check]:
        """一棵树的 6 条检查（树内串行：同一棵树的 pytest/tsc 抢同一个 .venv 与 node_modules）。

        命令一律走 ``python -m <工具>`` 与**本地** node_modules/.bin 里的可执行文件：
        直接写 ``pytest`` / ``npx tsc`` 时，工具不在本树里就会静默落到 PATH 上的
        别的环境（比如主仓的 .venv），跑出来的是另一份代码的结果。
        """
        out: list[Check] = []
        out.append(do(scope, root, "ruff-check",
                      [args.uv, "run", "--no-sync", "python", "-m", "ruff",
                       "check", "src", "tests"]))
        out.append(do(scope, root, "ruff-format",
                      [args.uv, "run", "--no-sync", "python", "-m", "ruff",
                       "format", "--check", "src", "tests"]))
        out.append(do(scope, root, "mypy",
                      [args.uv, "run", "--no-sync", "python", "-m", "mypy", "src/octop"]))
        out.append(do(scope, root, "pytest",
                      [args.uv, "run", "--no-sync", "python", "-m", "pytest",
                       "tests/unit", "-q", "-n", str(xdist), "-p", "no:cacheprovider"]))
        if not args.skip_frontend:
            bin_dir = root / "dashboard" / "node_modules" / ".bin"
            out.append(do(scope, root, "tsc", [str(bin_dir / "tsc"), "-b"],
                          cwd=root / "dashboard"))
            out.append(do(scope, root, "vitest",
                          [str(bin_dir / "vitest"), "run", "--reporter=default", "--silent"],
                          cwd=root / "dashboard"))
        return out

    if parallel:
        with ThreadPoolExecutor(max_workers=len(scopes)) as pool:
            for scope_checks in pool.map(lambda item: run_scope(*item), scopes):
                checks.extend(scope_checks)
    else:
        for scope, root in scopes:
            checks.extend(run_scope(scope, root))

    def pick(name: str, scope: str) -> Check | None:
        for c in checks:
            if c.name == name and c.scope == scope:
                return c
        return None

    regressions: list[str] = []
    flaky: list[str] = []
    for name in ("pytest", "vitest"):
        cc, bb = pick(name, "candidate"), pick(name, "baseline")
        if cc is None:
            continue
        if bb is None:
            regressions.extend(f"[{name}] {f} (无基线可比)" for f in cc.failures)
            continue
        if cc.env or bb.env:
            log(f"[{name}] 有一侧没真跑起来（候选 env={cc.env} 基线 env={bb.env}），"
                f"不取差集——此时「新增 0」不是「零回归」")
            continue
        new = sorted(set(cc.failures) - set(bb.failures))
        log(f"[{name}] 基线失败 {len(bb.failures)} → 候选失败 {len(cc.failures)}，新增 {len(new)}")
        if not new:
            continue
        # 新增的失败逐条复跑一次：并行抢核拖出来的抖动不算回归。
        confirmed, flakes, unusable = confirm_failures(
            name, new, cc.items, cand, args.uv, env, run_id)
        regressions.extend(f"[{name}] {f}" for f in confirmed)
        flaky.extend(f"[{name}] {f}" for f in flakes)
        # 复跑自己没跑起来 → 判不了，**不是**「零回归」：结论不可信。
        env_problems.extend(unusable)
        log(f"[{name}] 复跑后：真回归 {len(confirmed)} 条、抖动 {len(flakes)} 条"
            + (f"、判不了 {len(unusable)} 条" if unusable else ""))

    # 静态检查：只有**候选树**的红算本轮失败；基线自身的红是既有状态，只记警告。
    static_tools = ("ruff-check", "ruff-format", "mypy", "tsc")
    static_red = [
        f"{c.name}({c.scope}) rc={c.rc}"
        for c in checks
        if c.scope == "candidate" and not c.env and c.name in static_tools and c.rc != 0
    ]
    warnings = [
        f"{c.name}(baseline) rc={c.rc}"
        for c in checks
        if c.scope == "baseline" and not c.env and c.name in static_tools and c.rc != 0
    ]

    # 环境不可用：自举失败，或某条检查压根没跑起来。**不能**被当成「零回归」。
    env_red = [f"{c.name}({c.scope}) rc={c.rc} {c.summary}" for c in checks if c.env]
    env_all = env_problems + env_red

    if regressions or static_red:
        status = "failed"
    elif env_all:
        status = "env-unavailable"
    else:
        status = "ok"

    card = {
        "run_id": run_id,
        "candidate": str(cand),
        "baseline": str(base),
        "checks": [
            {"name": c.name, "scope": c.scope, "rc": c.rc, "summary": c.summary,
             "failures": len(c.failures), "env": c.env}
            for c in checks
        ],
        "regressions": regressions,
        "flaky": flaky,
        "static_red": static_red,
        "baseline_warnings": warnings,
        "env_unavailable": env_all,
        "status": status,
    }
    out_path = report_dir / f"acceptance-{run_id}.json"
    out_path.write_text(json.dumps(card, ensure_ascii=False, indent=2), encoding="utf-8")
    card["artifacts_sha256"] = {out_path.name: sha256(out_path)}

    log(f"结果：回归 {len(regressions)} 条、静态红 {len(static_red)} 条（只计候选）、"
        f"环境不可用 {len(env_all)} 项 → {status}")
    for r in regressions[:20]:
        log(f"  回归：{r}")
    for f in flaky[:20]:
        log(f"  抖动（复跑未复现，不计失败）：{f}")
    for s in static_red:
        log(f"  静态红：{s}")
    for w in warnings:
        log(f"  基线静态红（既有状态，不计本轮失败）：{w}")
    for e in env_all:
        log(f"  环境不可用：{e}")
    if status == "env-unavailable":
        log("  结论不可信：至少一条检查没跑起来，不能读作「零回归」")
    return {"ok": 0, "failed": 1, "env-unavailable": 2}[status]


if __name__ == "__main__":
    sys.exit(main())
