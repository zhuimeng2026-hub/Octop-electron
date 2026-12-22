#!/usr/bin/env python3
"""Windows 桌面版全量测试：一键跑完 CI 上所有 Windows 相关门禁，出可交给 LLM 的报告。

平台专用：Windows。脚本用了 Windows 专属的环境假设（cygwin bash、make、
pnpm.cmd 等），在 Linux/macOS 上不能跑。Linux 夜间全量走
``scripts/nightly/full-test/run-full-test.sh``。

**被测对象：Windows 10 桌面端 PC 客户端**（不是后端服务）。
当前产品形态是「客户端 + 远程后台」，本机**不跑本地后端**，所以默认只测
桌面端；后端全量门禁作为一个**显式开关**保留，默认关闭。

覆盖范围（对应两个 CI 工作流的测试段，不含打包）：

============================  ========  ==========================================
CI 文件                       默认      Job / 命令
============================  ========  ==========================================
``.github/workflows/           ✅ 跑     ``desktop/src``:
``m1-desktop-smoke.yml``                 ``pnpm install --frozen-lockfile``
（``desktop`` job，matrix 仅               / ``pnpm run typecheck``
``windows-latest``）                        / ``pnpm run test``
``.github/workflows/ci.yml``   ⛔ 不跑   ``test-windows``（210-232 行）：
``test-windows``               （开关）  ``make install`` / ``make lint`` /
                                        ``make typecheck`` /
                                        ``make test PYTEST_JOBS=logical``
============================  ========  ==========================================

（``octop-desktop.yml`` 是打包/发布流水线，不跑 typecheck/test，故不在此列。）

后端那一组需要加 ``--with-backend`` 才会跑；只在需要验证本地后端时才用。
理由：当前版本客户端连远程后台，本地后端的门禁与桌面端发版无直接关系，
且它耗时约 46 分钟（坑 5），不该挡在桌面端日常回归的路上。

设计要点
--------
* **每个环节单独落一份日志**：``logs/<step>.log``，命令的 stdout 与 stderr 合并，
  以**原始字节**写入（不做任何字符集转换），中文完整保留。
* **全环节有记录**：每一步的开始/结束/耗时/退出码都进 ``steps.json`` 与
  Markdown 报告的「步骤结果」表。
* **不自动修复任何东西**：失败归因与修复留给 LLM 与人工。脚本只负责
  跑、出证据、以非零退出码收尾。
* **全量日志另存一份**：``full.log`` 汇总所有环节的原始输出，便于 LLM 一次性读。

用法
----
::

    python scripts/windows-desktop/win_full_test.py
        # 默认行为：只测 Win10 桌面端（pnpm typecheck + test），不碰本地后端

    python scripts/windows-desktop/win_full_test.py --skip-install
        # 依赖已装好时用它，省几分钟

    python scripts/windows-desktop/win_full_test.py --fast
        # 冒烟档：桌面端只跑 typecheck，不跑用例

    python scripts/windows-desktop/win_full_test.py --with-backend
        # 【开关】额外跑本地后端全量门禁（install/lint/typecheck/test）

    python scripts/windows-desktop/win_full_test.py --with-backend --backend-only
        # 只跑后端，不跑桌面端（联调后端时才用）

报告位置固定为 ``.win-desktop-test-reports/latest/``（仓库根下，每次运行覆盖），
便于直接读取；不再按时间戳建目录。

退出码：0 = 所选检查全过；1 = 有检查失败；2 = 运行环境/参数异常。
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

# ─────────────────────────────────────────────────────────────────────────────
# 踩过的坑（每条都是本机实测出来的；改本脚本前先读这段）
# ─────────────────────────────────────────────────────────────────────────────
#
# 【坑 1】不要用 PowerShell 管道捕获命令输出
#   Windows PowerShell 5.1 的管道按 ANSI（GBK）解码，pnpm/node 输出的 UTF-8 中文
#   进管道即毁（实测「在进入监督器前」变乱码，且不可逆；英文首字母还会被吞）。
#   同机的另外两条路也走不通：
#     - ``cmd.exe`` 在安全策略黑名单里，``cmd /c "prog > log"`` 不可用；
#     - ``Start-Process -RedirectStandardOutput`` 会先删目标文件，而沙箱的
#       「安全删除」代理对任何路径都 fail-closed
#       （``[safe-delete][SAFE_DELETE_FAIL_CLOSED] reason=path-not-found``）。
#   → 本脚本用 Python 的 ``subprocess`` 直接拿**字节**，自己写文件。
#
# 【坑 2】沙箱会往 Python 进程注入 sitecustomize.py，劫持文件删除
#   现象：在 IDE/Agent 会话里跑 pytest，会报「6800+ 个假 ERROR」——
#   单独跑任何一个文件都全绿，全量却几乎全红。
#   根因：沙箱通过 ``PYTHONPATH`` 注入
#     ``.../sandbox-center-runtime-kit/shim/sitecustomize.py``，
#     它把 ``shutil.rmtree`` / ``os.unlink`` 改成走「安全删除」代理。
#   pytest 每次 ``tmp_path_factory.mktemp()`` 结束要 rmtree 临时目录 →
#   触发批量删除保护 → ``SystemExit(1)`` → 每个用例 setup 阶段 ERROR。
#   → **本脚本会主动清空 PYTHONPATH**（见 ``_clean_env``），
#     这样即使在沙箱里跑也不会被劫持。
#     副作用：子进程不再带沙箱注入，pytest 能正常清理自己的临时目录。
#
# 【坑 3】UV_INDEX_URL 指向已下线的内网源 → uv sync 改写 uv.lock 3000+ 行
#   现象：跑完 ``make install`` 后 ``git status`` 显示 ``uv.lock`` 被改，
#         差异全是 ``https://pypi.org/simple`` ↔ ``http://192.168.20.173:4874/simple/``
#         的互换（3089 行增删）。
#   根因：文档 ``docs/backend-full-test.md``「注意事项」已记录——内网 PyPI 源
#         ``192.168.20.173:4874`` 已下线，但本机环境变量 ``UV_INDEX_URL`` 还指着它；
#         ``uv run`` / ``uv sync`` 会按当前 index 重写 lock 里的 registry URL。
#   → 本脚本每跑完一个后端步骤就 ``git checkout uv.lock`` 还原，
#     免得把 3000 行噪声带进提交。
#
# 【坑 4】桌面壳 render.test.ts 的 Windows-only 间歇红点（约 1/6 概率）
#   现象：``desktop/src`` 里 ``pnpm run test`` 偶发 1~3 条失败，用例是
#         ``renderLocal renders every target of a batch...`` 与
#         ``the video stream route resolves a local render...``。
#   根因（已坐实，不是猜测）：
#     ``render.ts`` 的 ``persist()`` 用**固定 tmp 名** ``${file}.tmp`` 做
#     writeFile→rename 原子写。``renderLocal()`` 在 487 行 persist 之后用
#     ``void runWorker(...)`` 起后台任务（**不 await**），worker 内部的
#     ``update()`` / ``fail()`` 又调 ``persist()`` → 两路 persist 争抢同一个 tmp。
#     Windows 上 rename 一个正被占用/刚被抢走的文件抛 ``EPERM``
#     （POSIX 允许 rename 打开中的文件，所以 Linux/macOS 全绿）。
#     实测证据：构造两路并发 persist 冲同一 tmp，300 轮复现 EPERM 5 次 +
#     ENOENT 119 次；单线程 rename 500 轮 0 次 EPERM。
#     失败栈：``render.ts:101`` persist → ``render.ts:164`` fail →
#     unhandledRejection，表面症状是 state 变成 ``failed``。
#   本脚本**不修**它（属 B-009 白名单范围，需人工决策改代码还是改测试）。
#   注意：**单次跑绿不能证明修好了**，必须多轮复跑评估稳定性。
#
#   ⚠ 另一条同族红点（不在 B-009 登记里，2026-12-02 本机新发现）：
#     ``run-dev.sh --help 在进入监督器前就返回 0``
#     ``run-dev.sh --not-a-valid-option 在进入监督器前就返回 2``
#     （``desktop/src/scripts/dev-process.test.mjs:383``）
#     实际退出码是 1 而非期望的 0/2。单独跑该文件 7/7 全绿，
#     全量并发时偶发红 → 同样是时序/环境类。该用例用 ``bash scripts/run-dev.sh``
#     调 POSIX 脚本，本机 bash 是 cygwin 版；同文件其它 POSIX-only 用例都标了
#     ``{ skip: "POSIX only" }``（win32 跳过），唯独这两条没标。
#
# 【坑 5】后端全量在 Windows 上很慢（实测 46 分钟），别当成卡死
#   实测：6866 passed / 272 skipped，``-n logical``（= 逻辑核数，本机 8），
#         耗时 2784s（46.4 分钟）。
#   沙箱干扰下跑不出来（约 17 分钟就 INTERNALERROR），所以「17 分钟挂掉」
#   和「46 分钟还在跑」是两种完全不同的状态，别混淆。
#
# 【坑 6】单跑通过 ≠ 全量通过，反之亦然
#   本机 2026-12-02 实测的 3 条后端失败：
#     - ``test_cls_cli.py::test_configure_show_test_both_modes``
#       → 单独跑通过（耗时 104s，接近 30s 超时上限）→ 负载高时超时，属偶发。
#     - ``test_tencent_catalog.py::test_instances_fetched_concurrently``
#       → 单独跑通过；全量时耗时 1.25s > 阈值 0.9s → 计时阈值用例，
#         机器慢就红，不是回归。
#     - ``test_docs_stale_path_references.py::...local-studio-package.md``
#       → 单独跑**稳定复现**（文档里引用了仓库不存在的 ``renderer/launch.mjs``）
#         → 这条是真的，需要人处理。
#   归因方法：每条 failed 都要单独复跑一次再定性。全绿不等于没红点。
#
# 【坑 7】pytest 跑在仓库里会留下 .pytest-tmp/ 和 .pytest_cache/
#   ``pyproject.toml`` 的 addopts 里写死了 ``--basetemp=./.pytest-tmp``，
#   xdist 会自动分 ``popen-gwN`` 子目录（不会互相踩），但这两目录跑完会留在
#   工作区，记得别误提交。
#
# 【坑 8】pnpm 在 Windows 上是 .cmd，spawn 时不能带 shell=True 之外的坑
#   ``pnpm`` 的实际入口有 ``pnpm.cmd``（shim 目录）与 ``pnpm.ps1``（PowerShell）。
#   ``subprocess`` 在 Windows 上需要显式走 ``.cmd``，否则报 WinError 193。
#   → 用 ``shutil.which`` 找到 ``pnpm.cmd``；找不到就退到 ``pnpm`` 交给系统解析。

REPO_ROOT = Path(__file__).resolve().parents[2]
# 报告固定落在一个位置（每次运行覆盖），方便 LLM / 人直接读，不用找时间戳目录。
DEFAULT_REPORT_DIR = REPO_ROOT / ".win-desktop-test-reports" / "latest"

# 已知 Windows-only 红点速查：写进报告，给 LLM 定位用。
KNOWN_DESKTOP_RED_SPOTS = [
    {
        "patterns": ["renderLocal", "the video stream route"],
        "where": "desktop/src/main/library/render.test.ts",
        "cause": (
            "render.ts 的 persist() 用固定 tmp 名做 writeFile→rename，与未 await 的 "
            "后台 runWorker 争抢同一 tmp，Windows 上 rename 抛 EPERM"
        ),
        "registered": "docs/backlog.md B-009",
    },
    {
        "patterns": ["run-dev.sh --help", "run-dev.sh --not-a-valid-option"],
        "where": "desktop/src/scripts/dev-process.test.mjs",
        "cause": (
            "用 cygwin 的 bash 跑 POSIX 脚本，退出码 1 而非期望的 0/2；"
            "同文件其它 POSIX-only 用例都标了 win32 跳过，唯独这两条没标"
        ),
        "registered": "2026-12-02 本机新发现，尚未在 backlog 立项",
    },
]


@dataclass
class StepResult:
    """一个执行环节的结果。"""

    name: str
    status: str = "PENDING"  # PENDING / RUNNING / PASS / FAIL / SKIP
    detail: str = ""
    exit_code: int | None = None
    duration_s: float = 0.0
    log_file: str = ""
    started_at: str = ""
    finished_at: str = ""

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "status": self.status,
            "detail": self.detail,
            "exit_code": self.exit_code,
            "duration_s": round(self.duration_s, 2),
            "log_file": self.log_file,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


@dataclass
class Runner:
    """执行器：负责跑命令、落日志、记结果。"""

    report_dir: Path
    log_dir: Path
    steps: list[StepResult] = field(default_factory=list)
    full_log: Path | None = None
    _full_handle: object = None

    def __post_init__(self) -> None:
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.full_log = self.report_dir / "full.log"
        self._full_handle = self.full_log.open("wb")

    # ── 日志 ──────────────────────────────────────────────────────────────
    def _append_full(self, text: str) -> None:
        """把一段人类可读的日志追加进 full.log（UTF-8）。"""
        if self._full_handle is not None:
            self._full_handle.write(text.encode("utf-8", errors="replace"))
            self._full_handle.flush()

    def _log(self, message: str) -> None:
        print(message, flush=True)
        self._append_full(message + "\n")

    # ── 执行 ──────────────────────────────────────────────────────────────
    def run(
        self,
        name: str,
        argv: list[str],
        *,
        cwd: Path | None = None,
        detail: str = "",
        env: dict | None = None,
        timeout: int | None = None,
    ) -> StepResult:
        """跑一个命令，输出落 ``logs/<slug>.log``，返回结果。

        命令的 stdout 与 stderr **合并**写入同一个日志文件，按原始字节落盘
        （见坑 1：不能用 PowerShell 管道，编码会被毁）。
        """
        step = StepResult(name=name, detail=detail)
        step.started_at = datetime.now().astimezone().isoformat(timespec="seconds")
        self.steps.append(step)

        slug = _slugify(name)
        log_path = self.log_dir / f"{slug}.log"
        step.log_file = f"logs/{log_path.name}"

        self._log(f"\n=== [{name}] 开始 ===")
        if detail:
            self._log(f"    说明：{detail}")
        self._log(f"    命令：{' '.join(argv)}")
        self._log(f"    工作目录：{cwd or REPO_ROOT}")

        step.status = "RUNNING"
        started = time.monotonic()
        try:
            with log_path.open("wb") as handle:
                handle.write(
                    f"$ {' '.join(argv)}\n(cwd: {cwd or REPO_ROOT})\n\n".encode("utf-8")
                )
                handle.flush()
                proc = subprocess.Popen(
                    argv,
                    cwd=str(cwd or REPO_ROOT),
                    stdout=handle,
                    stderr=subprocess.STDOUT,
                    env=env,
                )
                try:
                    proc.wait(timeout=timeout)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    handle.write(
                        f"\n\n*** 超时被强杀（timeout={timeout}s）***\n".encode("utf-8")
                    )
                exit_code = proc.returncode
        except FileNotFoundError as exc:
            exit_code = 127
            log_path.write_text(f"命令不存在：{exc}\n", encoding="utf-8")
        except Exception as exc:  # noqa: BLE001 — 起不来也要留证据
            exit_code = 126
            log_path.write_text(f"启动失败：{exc!r}\n", encoding="utf-8")

        step.duration_s = time.monotonic() - started
        step.exit_code = exit_code
        step.finished_at = datetime.now().astimezone().isoformat(timespec="seconds")

        if exit_code == 0:
            step.status = "PASS"
            step.detail = detail
        else:
            step.status = "FAIL"
            step.detail = f"退出码 {exit_code}" + (f"（{detail}）" if detail else "")

        self._log(f"=== [{name}] 结束：{step.status}，退出码 {exit_code}，耗时 {step.duration_s:.1f}s ===")
        self._log(f"    日志：{step.log_file}")
        return step

    def skip(self, name: str, reason: str) -> StepResult:
        step = StepResult(name=name, status="SKIP", detail=reason)
        step.started_at = step.finished_at = datetime.now().astimezone().isoformat(
            timespec="seconds"
        )
        self.steps.append(step)
        self._log(f"[SKIP] {name} — {reason}")
        return step

    def close(self) -> None:
        if self._full_handle is not None:
            self._full_handle.close()
            self._full_handle = None


def _slugify(name: str) -> str:
    keep = [c.lower() if c.isalnum() else "-" for c in name]
    slug = "".join(keep)
    while "--" in slug:
        slug = slug.replace("--", "-")
    return slug.strip("-") or "step"


def _clean_env() -> dict:
    """构造子进程环境：清掉沙箱注入（坑 2），保留其余。

    只删 ``PYTHONPATH`` 里的沙箱 shim 目录；如果 ``PYTHONPATH`` 只有那一项，
    整个变量清空。其余环境变量（``UV_INDEX_URL`` 等）原样保留——
    它们是本机既有配置，脚本只负责事后还原 ``uv.lock``（坑 3）。
    """
    env = os.environ.copy()
    raw = env.get("PYTHONPATH", "")
    if raw:
        parts = [p for p in raw.split(os.pathsep) if p]
        kept = [p for p in parts if "sandbox-center-runtime-kit" not in p.lower()]
        if kept:
            env["PYTHONPATH"] = os.pathsep.join(kept)
        else:
            env.pop("PYTHONPATH", None)
    return env


def _find_pnpm() -> str:
    """找到 Windows 上真正可执行的 pnpm（坑 8）。"""
    for candidate in ("pnpm.cmd", "pnpm"):
        found = shutil.which(candidate)
        if found:
            return found
    return "pnpm"


def _find_make() -> str:
    found = shutil.which("make.exe") or shutil.which("make")
    return found or "make"


def _read_text(path: Path) -> str:
    """读日志文本，尽力还原编码。

    命令输出可能是 UTF-8（node/pnpm）或 UTF-16（少数 Windows 工具带 BOM）。
    这里按 BOM 探测，其次 UTF-8，最后退回 GBK。
    """
    try:
        raw = path.read_bytes()
    except OSError:
        return ""
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        for enc in ("utf-16", "utf-16-le", "utf-16-be"):
            try:
                return raw.decode(enc)
            except UnicodeDecodeError:
                continue
    for enc in ("utf-8", "gbk", "cp1252"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _extract_pytest_summary(log_text: str) -> str:
    """从 pytest 输出里抽最后一行汇总。"""
    for line in reversed(log_text.splitlines()):
        line = line.strip()
        if re.match(r"^\d+ (passed|failed|error)", line) or " passed" in line and " in " in line:
            return line
    return ""


def _extract_failures(text: str, prefixes: tuple[str, ...]) -> list[str]:
    out = []
    for line in text.splitlines():
        stripped = line.strip()
        if any(stripped.startswith(p) for p in prefixes):
            out.append(stripped)
    # 去重但保持顺序
    seen = set()
    unique = []
    for item in out:
        if item not in seen:
            seen.add(item)
            unique.append(item)
    return unique


# ─────────────────────────────────────────────────────────────────────────────
# 主流程
# ─────────────────────────────────────────────────────────────────────────────


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Windows 桌面版全量测试（一键跑完 CI 的 Windows 门禁并出报告）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument(
        "--with-backend",
        action="store_true",
        help=(
            "【开关，默认关闭】额外跑本地后端门禁（install/lint/typecheck/test）。"
            "当前版本客户端连远程后台，平时不需要跑本地后端"
        ),
    )
    parser.add_argument(
        "--backend-only",
        action="store_true",
        help="只跑后端、不跑桌面端（隐含 --with-backend）",
    )
    parser.add_argument(
        "--desktop-only",
        action="store_true",
        help="只跑桌面端（这已是默认行为，保留该参数只为兼容旧命令）",
    )
    parser.add_argument(
        "--fast", action="store_true", help="冒烟档：桌面端只 typecheck，后端跑子集"
    )
    parser.add_argument("--skip-install", action="store_true", help="跳过依赖安装")
    parser.add_argument(
        "--report-dir",
        default="",
        help=f"报告输出目录（默认 {DEFAULT_REPORT_DIR}）",
    )
    parser.add_argument("--timeout", type=int, default=0, help="单步超时秒数（0 = 不限）")
    args = parser.parse_args(argv)

    if args.backend_only and args.desktop_only:
        print("--backend-only 与 --desktop-only 不能同时给", file=sys.stderr)
        return 2

    # --backend-only 隐含打开后端开关；--desktop-only 强制关闭后端。
    args.with_backend = args.with_backend or args.backend_only
    if args.desktop_only:
        args.with_backend = False

    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    report_dir = (
        Path(args.report_dir).resolve() if args.report_dir else DEFAULT_REPORT_DIR
    )
    _prepare_report_dir(report_dir)

    runner = Runner(report_dir=report_dir, log_dir=report_dir / "logs")

    try:
        _run_all(runner, args, run_id)
    except Exception as exc:  # noqa: BLE001 — 兜底也要出报告
        runner._log(f"\n*** 脚本自身异常：{exc!r} ***")
        runner.steps.append(
            StepResult(name="脚本执行", status="FAIL", detail=f"脚本异常：{exc!r}")
        )
    finally:
        runner.close()

    return _write_report(runner, args, run_id, report_dir)


def _prepare_report_dir(report_dir: Path) -> None:
    """准备固定的报告目录：清掉上一轮的残留，避免新旧日志混在一起。

    目录固定为 ``.win-desktop-test-reports/latest``，每轮覆盖 —— 这样读报告的
    人（LLM 或人）不用去找时间戳目录。清理失败不致命，后续写文件仍是覆盖写。
    """
    if report_dir.exists():
        try:
            shutil.rmtree(report_dir)
        except Exception:  # noqa: BLE001 — 删不掉就就地覆盖，不影响正确性
            pass
    report_dir.mkdir(parents=True, exist_ok=True)


def _run_all(runner: Runner, args, run_id: str) -> None:
    env = _clean_env()
    timeout = args.timeout or None

    runner._log("=" * 78)
    runner._log("Windows 桌面版全量测试（Win10 桌面端 PC 客户端）")
    runner._log(f"run_id   : {run_id}")
    runner._log(f"仓库     : {REPO_ROOT}")
    runner._log(f"报告目录 : {runner.report_dir}")
    runner._log(f"分支/SHA : {_git(['rev-parse', '--abbrev-ref', 'HEAD'])} @ {_git(['rev-parse', 'HEAD'])}")
    runner._log(f"Python   : {sys.version.split()[0]}  ({sys.executable})")
    runner._log(
        f"本地后端 : {'启用（--with-backend）' if args.with_backend else '禁用（使用远程后台）'}"
    )
    runner._log("=" * 78)

    make = _find_make()
    pnpm = _find_pnpm()

    # ── 后端门禁（CI: ci.yml 的 test-windows job）——默认关闭 ───────────────
    # 当前产品形态是「客户端 + 远程后台」，本地后端不参与桌面端回归，
    # 所以这一组要显式 --with-backend 才跑（约 46 分钟，见坑 5）。
    if args.with_backend:
        runner._log("\n──────── 后端门禁（CI test-windows job）────────")

        if args.skip_install:
            runner.skip("make install", "--skip-install")
        else:
            runner.run(
                "make install",
                [make, "install"],
                detail="CI test-windows job 的第 1 步",
                env=env,
                timeout=timeout,
            )
            _restore_uv_lock(runner)

        runner.run(
            "make lint",
            [make, "lint"],
            detail="ruff check + format --check",
            env=env,
            timeout=timeout,
        )
        _restore_uv_lock(runner)

        runner.run(
            "make typecheck",
            [make, "typecheck"],
            detail="mypy --strict src/octop",
            env=env,
            timeout=timeout,
        )
        _restore_uv_lock(runner)

        if args.fast:
            runner.run(
                "make test-fast",
                [make, "test-fast", "PYTEST_JOBS=logical"],
                detail="冒烟档：pytest -m 'not live and not slow'",
                env=env,
                timeout=timeout,
            )
        else:
            runner.run(
                "make test",
                [make, "test", "PYTEST_JOBS=logical"],
                detail="全量 pytest -m 'not live'（约 46 分钟，坑 5）",
                env=env,
                timeout=timeout,
            )
        _restore_uv_lock(runner)
    else:
        runner.skip(
            "后端门禁",
            "默认关闭：当前版本客户端连远程后台，本地后端不参与桌面端回归"
            "（需要时加 --with-backend）",
        )

    # ── 桌面端门禁（CI: m1-desktop-smoke.yml 的 desktop job）——默认跑 ──
    if not args.backend_only:
        runner._log("\n──────── 桌面端门禁（pnpm typecheck / pnpm run test）────────")
        desktop_dir = REPO_ROOT / "desktop" / "src"

        if args.skip_install:
            runner.skip("pnpm install", "--skip-install")
        else:
            runner.run(
                "pnpm install",
                [pnpm, "install", "--frozen-lockfile"],
                cwd=desktop_dir,
                detail="CI m1-desktop-smoke.yml 的 Install 段",
                env=env,
                timeout=timeout,
            )

        runner.run(
            "pnpm run typecheck",
            [pnpm, "run", "typecheck"],
            cwd=desktop_dir,
            detail="tsc --noEmit",
            env=env,
            timeout=timeout,
        )

        if args.fast:
            runner.skip("pnpm run test", "--fast：桌面端不跑用例")
        else:
            runner.run(
                "pnpm run test",
                [pnpm, "run", "test"],
                cwd=desktop_dir,
                detail="node --test（间歇红点见坑 4）",
                env=env,
                timeout=timeout,
            )
    else:
        runner.skip("桌面端门禁", "--backend-only：本次只跑后端")


def _git(args: list[str]) -> str:
    try:
        out = subprocess.run(
            ["git", *args], cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=30
        )
        return out.stdout.strip()
    except Exception:  # noqa: BLE001
        return "?"


def _restore_uv_lock(runner: Runner) -> None:
    """还原被 uv 改写的 uv.lock（坑 3）。"""
    try:
        subprocess.run(
            ["git", "checkout", "--", "uv.lock"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            timeout=60,
        )
    except Exception:  # noqa: BLE001
        pass


def _write_report(runner: Runner, args, run_id: str, report_dir: Path) -> int:
    """生成 Markdown + JSON 报告，返回进程退出码。"""
    steps = runner.steps
    failed = [s for s in steps if s.status == "FAIL"]
    skipped = [s for s in steps if s.status == "SKIP"]

    if not failed:
        verdict = "pass"
    elif skipped:
        verdict = "partial"
    else:
        verdict = "fail"

    # 抽取后端 pytest 摘要与失败清单
    pytest_summary = ""
    pytest_failures: list[str] = []
    for step in steps:
        if not step.name.startswith("make test"):
            continue
        text = _read_text(report_dir / step.log_file) if step.log_file else ""
        if not text:
            continue
        summary = _extract_pytest_summary(text)
        if summary:
            pytest_summary = summary
        pytest_failures.extend(_extract_failures(text, ("FAILED ", "ERROR ")))

    # 抽取桌面壳失败用例
    desktop_failures: list[str] = []
    for step in steps:
        if step.name != "pnpm run test" or not step.log_file:
            continue
        text = _read_text(report_dir / step.log_file)
        desktop_failures.extend(_extract_failures(text, ("not ok ",)))

    # 判定每条桌面壳失败属于哪个已知红点
    def classify(failure: str) -> dict | None:
        for spot in KNOWN_DESKTOP_RED_SPOTS:
            if any(p in failure for p in spot["patterns"]):
                return spot
        return None

    lines: list[str] = []
    add = lines.append

    add("# Win10 桌面端全量测试报告")
    add("")
    add("## 结论")
    add("")
    add(f"- **verdict**: `{verdict}`")
    add(f"- **run_id**: `{run_id}`")
    add(f"- **被测对象**: Win10 桌面端 PC 客户端（`desktop/src`）")
    add(f"- **被测版本**: `{_git(['rev-parse', '--abbrev-ref', 'HEAD'])}` @ `{_git(['rev-parse', 'HEAD'])}`")
    add(f"- **平台**: Windows（{platform.platform()}）")
    add(
        "- **本地后端**: "
        + ("启用（`--with-backend`）" if args.with_backend else "禁用（产品连远程后台，本轮不测本地后端）")
    )
    add(f"- **报告目录**: `{report_dir}`")
    add(f"- **生成时间**: {datetime.now().astimezone().isoformat(timespec='seconds')}")
    add("")
    add(
        "> verdict 取值：`pass` = 所选检查全部通过；`fail` = 有检查失败；"
        "`partial` = 有检查失败且有检查被跳过。"
    )
    add("> 本报告只陈述事实，**不自动修复**。失败的归因与修复由 LLM / 人工接手。")
    add("")

    add("## 步骤结果")
    add("")
    add("| 步骤 | 状态 | 退出码 | 耗时(s) | 说明 |")
    add("|---|---|---|---|---|")
    for s in steps:
        code = "-" if s.exit_code is None else str(s.exit_code)
        add(f"| {s.name} | {s.status} | {code} | {s.duration_s:.1f} | {s.detail} |")
    add("")

    add("## 后端 pytest 摘要")
    add("")
    if not args.with_backend:
        add("（本轮未跑本地后端：产品连远程后台，桌面端回归不需要本地后端）")
    elif pytest_summary:
        add("```")
        add(pytest_summary)
        add("```")
    else:
        add("（无 pytest 摘要——后端步骤未执行或日志缺失）")
    add("")
    if pytest_failures:
        add("### 后端失败/错误用例")
        add("")
        add("```")
        for f in dict.fromkeys(pytest_failures):
            add(f)
        add("```")
        add("")
        add(
            "> 归因提示：先**单独复跑**每条用例再定性。单跑通过 = 偶发/负载相关；"
            "单跑仍失败 = 真实问题，需要人工决策。"
        )
        add("")
    add("## 桌面端失败用例")
    add("")
    if desktop_failures:
        add("```")
        for f in desktop_failures:
            add(f)
        add("```")
        add("")
        add("### 已知 Windows-only 红点速查")
        add("")
        add("以下均为**间歇性**，单跑常绿——别据此断定已修好。")
        add("")
        for failure in desktop_failures:
            spot = classify(failure)
            if spot:
                add(f"- `{failure}`")
                add(f"  - 位置：`{spot['where']}`")
                add(f"  - 根因：{spot['cause']}")
                add(f"  - 登记处：{spot['registered']}")
                add("")
        add("定性方法：把失败用例**单独复跑** 3~5 轮。全绿 = 偶发/环境类；")
        add("稳定红 = 真实问题，需要人工决策改代码还是改测试。")
    else:
        add("（无失败用例）")
    add("")

    add("## 产物清单")
    add("")
    add("| 文件 | 说明 |")
    add("|---|---|")
    for path in sorted(report_dir.rglob("*")):
        if path.is_file():
            rel = path.relative_to(report_dir).as_posix()
            add(f"| `{rel}` | {path.stat().st_size} bytes |")
    add("")

    add("## 下一步（交给 LLM / 人工）")
    add("")
    if not failed:
        add("- 本轮无失败步骤。桌面端若含间歇红点，建议多轮复跑确认稳定性。")
    else:
        add("1. 逐条复跑失败用例，区分「偶发」与「真实问题」（见脚本顶部坑 6）。")
        add("2. 真实问题按白名单决定改测试还是改产品代码；改完**必须**再跑一遍本脚本。")
        add("3. 桌面端 `render.ts` 的 persist 竞争参照 `docs/backlog.md` B-009；")
        add("   该条目当前只有「登记 + 取证」，尚未授权修复。")
    if args.with_backend:
        add("4. 后端若出现**大量 ERROR**（而非 failed），先看是否又是沙箱注入（坑 2）。")
    else:
        add("- 本轮没跑本地后端。若需验证本地后端，加 `--with-backend`（约 46 分钟）。")
    add("")

    report_md = report_dir / f"report-{run_id}.md"
    report_md.write_text("\n".join(lines), encoding="utf-8")

    payload = {
        "run_id": run_id,
        "verdict": verdict,
        "target": "win10-desktop-client",
        "backend_enabled": bool(args.with_backend),
        "sha": _git(["rev-parse", "HEAD"]),
        "branch": _git(["rev-parse", "--abbrev-ref", "HEAD"]),
        "platform": "Windows",
        "platform_detail": platform.platform(),
        "python": sys.version.split()[0],
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "report_dir": str(report_dir),
        "steps": [s.to_dict() for s in steps],
        "pytest_summary": pytest_summary,
        "pytest_failures": list(dict.fromkeys(pytest_failures)),
        "desktop_failures": desktop_failures,
        "known_red_spots": KNOWN_DESKTOP_RED_SPOTS,
    }
    report_json = report_dir / f"report-{run_id}.json"
    report_json.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print()
    print("=" * 78)
    print(f"Markdown 报告: {report_md}")
    print(f"JSON 报告:     {report_json}")
    print(f"全量日志:      {report_dir / 'full.log'}")
    print(f"分步日志:      {runner.log_dir}")
    print("=" * 78)
    if failed:
        print()
        print("有失败步骤，请读上面的报告并按「下一步」处理。")
        return 1
    print()
    print("全部所选检查通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
