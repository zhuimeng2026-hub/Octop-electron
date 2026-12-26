#!/usr/bin/env python3
"""Linux 全量测试 + 默认 LLM 复核。

一条命令跑完整条链路：

1. **环境预检** —— 必须是 Linux 宿主机；`uv sync` 装好依赖（只读 `uv.lock`，
   不写回）；确认 `pytest` / `ruff` / `mypy` 可用。
2. **全量测试** —— 依次跑 ruff check、ruff format --check、mypy、全量 pytest
   （默认 `-m "not live"`，`-n auto` 并行）。每段单独计时、单独留日志。
   测试跑在独立的工作目录与 HOME 里，不碰仓库里的改动，也不碰真实
   `OCTOP_HOME`（全量套件里有 `octop clean --all` / `init --force` 这类会删数据
   的用例）。
3. **默认 LLM 复核** —— 从本地 Octop 数据目录读出**当前生效的模型**
   （`settings.active_model`，没设就取第一个可用 provider 的可用模型），
   走 OpenAI 兼容的 `POST {base_url}/chat/completions` 把测试结果（含失败摘要）
   丢给它复核：判断哪些是本次改动引入的真回归、哪些是既有红点或环境噪声，
   给出下一步建议。
4. **出报告** —— Markdown + JSON 落到报告目录，退出码 0=全绿 / 1=有失败 /
   2=脚本自身跑不起来（环境缺失、LLM 不可用等）。

为什么用 LLM 直连而不是走 agent：复核只用一段日志摘要，不需要工具循环。
直连的好处是不依赖线上实例是否在跑、不需要签发 token、不需要建 agent/cron，
CI 容器里也能用同一份代码。

真回归与噪声的边界由脚本和 LLM 各管一半：脚本给出可复现的事实（退出码、
失败用例清单、日志路径），LLM 只做归因与排序，不臆造测试结果——提示词里明确
要求「日志里没有的一律不许说」。

用法::

    scripts/linux_full_test_llm_review.py                  # 全套：环境 + lint + typecheck + pytest + LLM 复核
    scripts/linux_full_test_llm_review.py --dry-run        # 只解析默认模型并打印配置，不跑测试
    scripts/linux_full_test_llm_review.py --test-only      # 只跑测试，不复核
    scripts/linux_full_test_llm_review.py --review-only    # 只复核最近一次报告里的日志
    scripts/linux_full_test_llm_review.py -k tests/unit    # 透传 pytest 目标（调试用）
    scripts/linux_full_test_llm_review.py --no-sync        # 跳过 uv sync（CI 里已装好依赖）

退出码：0 = 全部通过（LLM 判定无真回归）；1 = 有失败用例或 LLM 判定有真回归；
2 = 跑不起来（环境 / 依赖 / 模型不可用）。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

REPO_DIR = Path(__file__).resolve().parent.parent
# 报告与日志落在仓库内被 git 忽略的目录里，CI 与本地都能直接取。
REPORT_DIR = Path(os.environ.get("OCTOP_TEST_REPORT_DIR", REPO_DIR / "scripts" / ".test-reports"))
# 沙箱工作目录：测试的 cwd / HOME，跟真实数据目录完全隔离。
SANDBOX_DIR = REPORT_DIR / "sandbox"

# pytest 参数。**引号是必须的**：这串会被 shlex.split 切开再交给 pytest，
# 写成 "-m not live -q" 会被切成 ["-m", "not", "live", "-q"] —— marker 变成
# "not"、"live" 被当成路径，于是 pytest 退出码 5 且一条测试都收集不到
# （表现为 "no tests ran"，很容易被当成"全绿"）。
DEFAULT_PYTEST_ARGS = '-m "not live" -q'
# 门禁工具版本与 CI 钉的一致，避免"本地绿、CI 红"。
PINNED_TOOLS = ("ruff==0.15.20", "mypy==2.1.0")
PYPROJECT = REPO_DIR / "pyproject.toml"


def _env(name: str, default: str) -> str:
    value = os.environ.get(name, "").strip()
    return value or default


# ── 默认模型解析 ─────────────────────────────────────────────────────────────
#
# 读的是 Octop 自己的库（settings_repo / ProviderStore），所以"默认模型"的判定
# 口径与线上完全一致：先看 settings.active_model，不可用就退到第一个可用 provider
# 的第一个可用模型（ProviderStore.resolve_first_model_ref 的同一套筛选）。
# 任何一步失败都回落到环境变量覆盖（TEST_MODEL_*），再不行就是不可用。


@dataclass
class ModelEndpoint:
    """一次 LLM 调用需要的全部信息（api_key 绝不落盘、不打印）。"""

    ref: str
    provider: str
    model_id: str
    base_url: str
    api_key: str = field(repr=False)
    headers: dict[str, str] = field(default_factory=dict, repr=False)
    source: str = ""


def _prepend_sys_path() -> None:
    src = str(REPO_DIR / "src")
    if src not in sys.path:
        sys.path.insert(0, src)


def resolve_default_model() -> ModelEndpoint:
    """解析当前生效的默认模型；解析不出来抛 RuntimeError（附明确原因）。"""
    override_ref = _env("TEST_MODEL_REF", "")
    override_key = _env("TEST_MODEL_API_KEY", "")
    override_base = _env("TEST_MODEL_BASE_URL", "")

    _prepend_sys_path()
    os.environ.setdefault("OCTOP_HOME", _env("OCTOP_HOME", str(Path.home() / ".octop")))
    try:
        from octop.cli.support.db import open_cli_services
        from octop.infra.agents.providers.store import ProviderStore
    except (ImportError, SyntaxError) as exc:
        # SyntaxError 也算依赖问题：octop 要求 python>=3.12，用系统自带的
        # 3.11 解释器 import 会直接炸在 PEP 695 语法上。
        raise RuntimeError(
            f"无法导入 octop 模块（{exc}）；octop 需要 python>=3.12，先跑 `uv sync`，"
            "再用 `uv run` 或 .venv/bin/python 执行本脚本"
        ) from exc

    try:
        with open_cli_services() as services:
            store = ProviderStore(services.provider_repo)
            active_name, active_model = services.settings_repo.get_active_model()
            ref = f"{active_name}/{active_model}" if active_name and active_model else ""
            source = "settings.active_model"
            if not ref or not store.is_model_ref_usable(ref):
                ref = store.resolve_first_model_ref() or ""
                source = "first usable provider model"
    except Exception as exc:  # noqa: BLE001 - DB 打不开 / 迁移失败都落到覆盖分支
        ref, source = "", f"unavailable: {exc}"

    if override_ref:
        ref, source = override_ref, "env TEST_MODEL_REF"
    if not ref:
        raise RuntimeError(
            "找不到可用的默认模型：本地 Octop 数据目录里没有 enabled provider / "
            "active_model 指向的模型不可用。用 TEST_MODEL_REF=<provider>/<model> "
            "+ TEST_MODEL_API_KEY + TEST_MODEL_BASE_URL 覆盖。"
        )

    provider, _, model_id = ref.partition("/")
    if not provider or not model_id:
        raise RuntimeError(f"模型引用 {ref!r} 不是 <provider>/<model> 形式")

    if override_key:
        return ModelEndpoint(
            ref=ref,
            provider=provider,
            model_id=model_id,
            base_url=override_base or "https://api.openai.com/v1",
            api_key=override_key,
            source=source,
        )

    row = None
    try:
        with open_cli_services() as services:
            row = services.provider_repo.get_by_name(provider)
    except Exception as exc:  # noqa: BLE001 - 上面已经能解析出 ref，这里失败就是配置问题
        raise RuntimeError(f"读取 provider {provider!r} 失败：{exc}") from exc
    if row is None:
        raise RuntimeError(f"provider {provider!r} 不在本地数据目录里")
    if not row.base_url or not row.api_key:
        raise RuntimeError(f"provider {provider!r} 缺 base_url 或 api_key，无法调用")

    return ModelEndpoint(
        ref=ref,
        provider=provider,
        model_id=model_id,
        base_url=row.base_url.rstrip("/"),
        api_key=row.api_key,
        headers=_provider_headers(row),
        source=source,
    )


def _provider_headers(row: Any) -> dict[str, str]:
    """provider 行里存的自定义 header（部分网关要它们才认请求）。"""
    raw = getattr(row, "extra_json", None)
    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        extra = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    headers = extra.get("headers") if isinstance(extra, dict) else None
    if not isinstance(headers, dict):
        return {}
    return {str(k): str(v) for k, v in headers.items()}


# ── 通用小工具 ───────────────────────────────────────────────────────────────


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def tail(path: Path, limit: int = 20000) -> str:
    """日志尾部：pytest / mypy 的结论都在最后，失败摘要够用就行。"""
    try:
        data = path.read_bytes()
    except OSError:
        return ""
    return data[-limit:].decode("utf-8", "replace")


def last_line(text: str) -> str:
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line:
            return line[:300]
    return ""


# ── 预检 ─────────────────────────────────────────────────────────────────────


def preflight(sync: bool) -> str:
    """确保环境可跑，返回 python 解释器路径（.venv 优先）。"""
    if sys.platform != "linux":
        raise RuntimeError(f"本脚本只支持 Linux（当前 {sys.platform}）")

    if sync:
        uv = shutil.which("uv")
        if uv is None:
            raise RuntimeError("找不到 uv；先装 uv（https://docs.astral.sh/uv/）或加 --no-sync")
        log("uv sync（只按 uv.lock 装，不写回锁文件）")
        proc = subprocess.run(  # noqa: S603 - 参数固定
            [uv, "sync", "--frozen"],
            cwd=str(REPO_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"uv sync 失败：{tail_str(proc.stderr or proc.stdout)}")
        # 门禁工具版本钉住，否则 CI 与本机会因为工具升级凭空多出红点。
        subprocess.run(  # noqa: S603
            [uv, "pip", "install", *PINNED_TOOLS],
            cwd=str(REPO_DIR),
            capture_output=True,
            text=True,
            check=False,
        )

    # 优先仓库自己的 .venv：系统 python 可能不是 3.12，import octop 会直接语法错。
    venv_python = REPO_DIR / ".venv" / "bin" / "python"
    candidates = [venv_python] if venv_python.exists() else []
    candidates += [Path(shutil.which("python3.12") or ""), Path(sys.executable)]
    last_error = ""
    for candidate in candidates:
        if not candidate or not Path(candidate).exists():
            continue
        probe = subprocess.run(  # noqa: S603
            [
                str(candidate),
                "-c",
                "import sys, pytest, octop; print(sys.version.split()[0], pytest.__version__)",
            ],
            cwd=str(REPO_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode == 0:
            python = str(candidate)
            break
        last_error = f"{candidate}: {tail_str(probe.stderr, 400)}"
    else:
        raise RuntimeError(
            f"找不到能跑 octop 的解释器（需要 python>=3.12 + 依赖）：{last_error}；"
            "先跑 `uv sync` 或去掉 --no-sync"
        )
    log(f"预检通过：python={python} pytest={probe.stdout.strip()}")
    return str(python)


def tail_str(text: str, limit: int = 1200) -> str:
    text = (text or "").strip()
    return text[-limit:] if text else "(无输出)"


def test_env(*, isolate_credentials: bool = False) -> dict[str, str]:
    """测试子进程的环境：沙箱化的 HOME / OCTOP_HOME，外部 DB 配置一律摘掉。

    仓库里的 conftest 也会清这些变量，但那是测试内部的最后一道保险；脚本这一层
    先把真实数据目录挡在门外，避免 `octop clean --all` 这类用例误删线上数据。
    """
    home = SANDBOX_DIR / "home"
    env = dict(os.environ)
    env["HOME"] = str(home)
    env["USERPROFILE"] = str(home)
    env["OCTOP_HOME"] = str(SANDBOX_DIR / "octop-home")
    env["PYTHONPATH"] = str(REPO_DIR / "src") + os.pathsep + env.get("PYTHONPATH", "")
    for key in (
        "OCTOP_DATABASE_URL",
        "OCTOP_DATABASE_DRIVER",
        "OCTOP_DATABASE_SQLITE_PATH",
        "OCTOP_DATABASE_HOST",
        "OCTOP_DATABASE_PORT",
        "OCTOP_DATABASE_NAME",
        "OCTOP_DATABASE_USER",
        "OCTOP_DATABASE_PASSWORD",
    ):
        env.pop(key, None)
    if isolate_credentials:
        # pytest reads this before command-line arguments and can change collection.
        env.pop("PYTEST_ADDOPTS", None)
        for key in list(env):
            upper = key.upper()
            if any(
                marker in upper
                for marker in (
                    "_API_KEY",
                    "_ACCESS_KEY",
                    "_TOKEN",
                    "_SECRET",
                    "_PASSWORD",
                    "_PRIVATE_KEY",
                    "_CREDENTIAL",
                    "APPLICATION_CREDENTIALS",
                )
            ):
                env.pop(key, None)
    return env


@dataclass
class Stage:
    """一个门禁阶段的执行结果。"""

    name: str
    cmd: list[str]
    log_path: Path
    exit_code: int | None = None
    duration_s: float = 0.0
    summary: str = ""
    skipped: str = ""

    @property
    def ok(self) -> bool:
        return not self.skipped and self.exit_code == 0

    def to_dict(self) -> dict[str, Any]:
        if self.exit_code == -1:
            classification = "timeout" if "被终止" in self.summary else "blocked"
        elif self.name == "pytest" and self.exit_code in {2, 3, 4, 5}:
            classification = "blocked"
        elif self.exit_code not in (None, 0):
            classification = "failed"
        else:
            classification = "passed"
        return {
            "name": self.name,
            "cmd": " ".join(self.cmd),
            "exit_code": self.exit_code,
            "duration_s": round(self.duration_s, 1),
            "summary": self.summary,
            "skipped": self.skipped,
            "classification": classification,
            "log": str(self.log_path),
        }


def run_stage(
    name: str,
    cmd: list[str],
    *,
    stamp: str,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    timeout_s: int = 0,
) -> Stage:
    """跑一个阶段，日志落盘，返回结果（超时也算失败，退出码记 -1）。"""
    log_path = REPORT_DIR / f"{stamp}-{name}.log"
    stage = Stage(name=name, cmd=cmd, log_path=log_path)
    log(f"[{name}] {' '.join(cmd)}")
    started = time.time()
    try:
        with log_path.open("wb") as fh:
            proc = subprocess.run(  # noqa: S603 - 参数由本脚本拼装
                cmd,
                cwd=str(cwd or REPO_DIR),
                stdout=fh,
                stderr=subprocess.STDOUT,
                env=env,
                timeout=timeout_s or None,
                check=False,
            )
        stage.exit_code = proc.returncode
    except subprocess.TimeoutExpired:
        stage.exit_code = -1
        stage.summary = f"超过 {timeout_s}s 被终止"
    except OSError as exc:
        stage.exit_code = -1
        stage.summary = f"启动失败：{exc}"
    stage.duration_s = time.time() - started
    if not stage.summary:
        stage.summary = _stage_summary(name, tail(stage.log_path))
    if not stage.ok and not stage.summary:
        stage.summary = last_line(tail(stage.log_path, 4000))
    log(f"[{name}] 退出码={stage.exit_code} 用时={stage.duration_s:.0f}s {stage.summary}")
    return stage


def _stage_summary(name: str, text: str) -> str:
    """从日志里挑一行能代表结论的摘要（ruff/mypy/pytest 格式各不相同）。"""
    if name == "pytest":
        for line in reversed(text.splitlines()):
            line = line.strip().strip("=").strip()
            if re.search(r"\b\d+ (passed|failed|error|skipped|xfailed|xpassed)\b", line):
                return line
        return ""
    if name == "mypy":
        m = re.search(r"Found \d+ errors? in [^\n]+", text)
        if m:
            return m.group(0)
        return "Success: no issues found" if "Success" in text else ""
    lines = [ln for ln in text.splitlines() if ln.strip()]
    return lines[-1][:300] if lines else ""


# ── 测试阶段 ─────────────────────────────────────────────────────────────────


def parse_pytest_counts(text: str) -> dict[str, int]:
    """解析 pytest 汇总行里的各类计数（没有的记 0）。"""
    counts: dict[str, int] = {}
    for token in ("passed", "failed", "error", "errors", "skipped", "xfailed", "xpassed"):
        m = re.search(rf"(\d+) {token}\b", text)
        if m:
            key = "error" if token == "errors" else token
            counts[key] = max(counts.get(key, 0), int(m.group(1)))
    return counts


def failed_cases(text: str, limit: int = 200) -> list[str]:
    """抽出失败用例的 nodeid（pytest 的 short summary 段）。"""
    out: list[str] = []
    for line in text.splitlines():
        m = re.match(r"^(FAILED|ERROR)\s+(\S+)", line.strip())
        if m:
            out.append(f"{m.group(1)} {m.group(2)}")
    return out[:limit]


def run_gates(
    python: str,
    *,
    stamp: str,
    pytest_args: list[str],
    pytest_targets: list[str],
    timeout_s: int,
    jobs: int,
    isolate_credentials: bool = False,
) -> list[Stage]:
    stages: list[Stage] = []
    env = test_env(isolate_credentials=isolate_credentials)

    stages.append(
        run_stage("ruff-check", [python, "-m", "ruff", "check", "src", "tests"], stamp=stamp)
    )
    stages.append(
        run_stage(
            "ruff-format",
            [python, "-m", "ruff", "format", "--check", "src", "tests"],
            stamp=stamp,
        )
    )
    stages.append(run_stage("mypy", [python, "-m", "mypy", "src/octop"], stamp=stamp))

    pytest_cmd = [python, "-m", "pytest", *pytest_args]
    if jobs > 0:
        pytest_cmd += ["-n", str(jobs)]
    pytest_cmd += pytest_targets or ["tests"]
    stages.append(run_stage("pytest", pytest_cmd, stamp=stamp, env=env, timeout_s=timeout_s))
    return stages


# ── LLM 复核 ─────────────────────────────────────────────────────────────────

REVIEW_SYSTEM = """你是资深后端测试评审。用户会给你一份测试门禁的执行事实：每个阶段的\
命令、退出码、摘要，以及失败用例清单与日志片段。

你的职责是归因，不是复述。规则：

1. 只根据给出的事实判断。日志里没有的内容一律不许说「已确认」，需要更多信息就说需要什么。
2. 把失败分成三类：真回归（改动引入，必须修）、既有红点（改动前就有，另开单）、\
环境或噪声（缺外部工具、网络、并发时序、偶发）。
3. 同一根因的多条失败合并成一条，不要逐条罗列。
4. 按「必须先做什么」排序，最多 5 条建议，每条一行，可执行。

输出格式（Markdown，不要代码块包裹）：

## 总判断
一行：是否可合入 / 有什么阻塞。

## 失败归因
表格：| 根因 | 类别 | 涉及用例 | 证据 |

## 建议
有序列表，最多 5 条。

全部通过时，「失败归因」写「无失败用例」，「建议」写保持现状即可。"""


def build_review_prompt(stages: list[Stage], meta: dict[str, Any]) -> str:
    parts = [
        f"- 仓库：{meta['repo']}",
        f"- 分支 / 提交：{meta['branch']} / {meta['commit']}",
        f"- 平台：{meta['platform']}，python {meta['python_version']}",
        f"- 开始时间：{meta['started_at']}",
        "",
        "## 各阶段结果",
        "",
        "| 阶段 | 命令 | 退出码 | 用时 | 摘要 |",
        "|---|---|---|---|---|",
    ]
    for s in stages:
        parts.append(
            f"| {s.name} | `{s.to_dict()['cmd']}` | {s.exit_code} | "
            f"{s.duration_s:.0f}s | {s.summary or '-'} |"
        )

    pytest_stage = next((s for s in stages if s.name == "pytest"), None)
    if pytest_stage is not None:
        text = tail(pytest_stage.log_path, 60000)
        cases = failed_cases(text)
        parts += ["", "## pytest 失败用例（脚本抽取，最多 200 条）", ""]
        parts += [f"- {c}" for c in cases] or ["（无 FAILED / ERROR 行）"]
        parts += ["", f"## pytest 日志尾部（{pytest_stage.log_path.name}）", "", "```"]
        parts.append(text[-12000:])
        parts.append("```")

    for stage in stages:
        if stage.name == "pytest" or stage.ok:
            continue
        parts += ["", f"## {stage.name} 日志尾部", "", "```"]
        parts.append(tail(stage.log_path, 4000))
        parts.append("```")

    parts += [
        "",
        "按系统提示的格式给出复核报告。不要编造上面没有的信息。",
    ]
    return "\n".join(parts)


def call_llm(endpoint: ModelEndpoint, prompt: str, timeout_s: int) -> tuple[bool, str]:
    """直连 OpenAI 兼容接口，返回 (是否成功, 文本)。"""
    url = f"{endpoint.base_url.rstrip('/')}/chat/completions"
    payload = {
        "model": endpoint.model_id,
        "messages": [
            {"role": "system", "content": REVIEW_SYSTEM},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
        "stream": False,
    }
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "Authorization": f"Bearer {endpoint.api_key}",
        **endpoint.headers,
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:  # noqa: S310 - 本地配置的地址
            body = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:600]
        return False, f"HTTP {exc.code}: {detail}"
    except (urllib.error.URLError, TimeoutError) as exc:
        return False, f"网络错误：{exc}"

    try:
        data = json.loads(body)
    except json.JSONDecodeError:
        return False, f"响应不是 JSON：{body[:300]}"
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices:
        return False, f"响应里没有 choices：{body[:300]}"
    message = choices[0].get("message") or {}
    content = str(message.get("content") or "").strip()
    if not content:
        return False, "模型返回了空内容"
    return True, content


# ── 报告 ─────────────────────────────────────────────────────────────────────


def git_info() -> tuple[str, str]:
    def _run(args: list[str]) -> str:
        try:
            proc = subprocess.run(  # noqa: S603
                ["git", *args], cwd=str(REPO_DIR), capture_output=True, text=True, check=False
            )
            return proc.stdout.strip()
        except OSError:
            return ""

    # 必须给完整 SHA：报告里的 commit 是发布预检的比对凭据
    # （scripts/release_preflight.py 要求 baseline 与 candidate 都是仓库全 SHA），
    # 短 SHA 会让 run-full-test.sh 的「SHA 与本轮不符」判定与预检一起误报。
    return _run(["rev-parse", "--abbrev-ref", "HEAD"]) or "(unknown)", _run(
        ["rev-parse", "HEAD"]
    ) or "(unknown)"


def pin_scheduled_pytest_scope(args: argparse.Namespace) -> None:
    """Ignore caller/environment selectors for the unattended full test run."""
    args.pytest_args = '-m "not live" -q'
    args.targets = ["tests"]


def write_reports(
    meta: dict[str, Any],
    stages: list[Stage],
    review: str,
    review_error: str,
    final: str,
) -> Path:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    stamp = meta["stamp"]
    pytest_stage = next((s for s in stages if s.name == "pytest"), None)
    counts = (
        parse_pytest_counts(tail(pytest_stage.log_path, 60000))
        if pytest_stage and pytest_stage.log_path.exists()
        else {}
    )

    payload = {
        "finished_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds"),
        "final": final,
        "scheduled_date": meta.get("scheduled_date", ""),
        "timezone": meta.get("timezone", "Asia/Shanghai"),
        "scope": meta.get("scope", ""),
        "model_ref": meta.get("model_ref", ""),
        "model_source": meta.get("model_source", ""),
        "branch": meta["branch"],
        "commit": meta["commit"],
        "platform": meta["platform"],
        "stages": [s.to_dict() for s in stages],
        "pytest_counts": counts,
        "review": {"ok": not review_error, "error": review_error, "text": review},
    }
    json_path = REPORT_DIR / f"report-{stamp}.json"
    tmp_path = json_path.with_suffix(json_path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(json_path)

    md = [
        "# Linux 全量测试 + LLM 复核报告",
        "",
        f"- 时间：{payload['finished_at']}",
        f"- 日期（{payload['timezone']}）：{payload['scheduled_date']}",
        f"- 范围：{payload['scope']}",
        f"- 分支 / 提交：{meta['branch']} / {meta['commit']}",
        f"- 平台：{meta['platform']}，python {meta['python_version']}",
        f"- 复核模型：{meta.get('model_ref') or '(未解析)'}"
        f"（来源：{meta.get('model_source') or '-'}）",
        f"- 结论：**{final}**",
        "",
        "## 门禁结果",
        "",
        "| 阶段 | 退出码 | 用时 | 摘要 |",
        "|---|---|---|---|",
    ]
    for s in stages:
        md.append(f"| {s.name} | {s.exit_code} | {s.duration_s:.0f}s | {s.summary or '-'} |")
    if counts:
        md += [
            "",
            "pytest 计数：" + " / ".join(f"{k} {v}" for k, v in sorted(counts.items())),
        ]
    md += ["", "## LLM 复核", ""]
    if review_error:
        md += [f"复核失败：{review_error}", "", "（测试结果本身仍然有效，见上面的门禁表格）"]
    else:
        md.append(review)
    md += ["", "## 日志", ""]
    md += [f"- {s.name}: `{s.log_path}`" for s in stages]
    md.append("")

    md_path = REPORT_DIR / f"report-{stamp}.md"
    md_path.write_text("\n".join(md), encoding="utf-8")
    log(f"报告：{md_path}")
    return md_path


# ── 入口 ─────────────────────────────────────────────────────────────────────


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Linux 平台全量测试，并用当前默认 LLM 复核测试结果",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--test-only", action="store_true", help="只跑测试，不做 LLM 复核")
    parser.add_argument(
        "--scheduled", action="store_true", help="固定夜间全量测试范围，忽略外部 pytest 参数"
    )
    parser.add_argument("--review-only", action="store_true", help="只做复核，不跑测试")
    parser.add_argument("--dry-run", action="store_true", help="只解析环境与默认模型，不执行")
    parser.add_argument("--no-sync", action="store_true", help="跳过 uv sync（依赖已装好）")
    parser.add_argument(
        "--pytest-args", default=_env("TEST_PYTEST_ARGS", DEFAULT_PYTEST_ARGS), help="pytest 参数"
    )
    parser.add_argument(
        "--timeout", type=int, default=int(_env("TEST_TIMEOUT", "7200")), help="pytest 超时秒数"
    )
    parser.add_argument(
        "--llm-timeout",
        type=int,
        default=int(_env("TEST_LLM_TIMEOUT", "600")),
        help="复核调用超时秒数",
    )
    parser.add_argument(
        "--jobs", type=int, default=int(_env("TEST_JOBS", "0")), help="pytest 并行进程数，0=自动"
    )
    parser.add_argument("targets", nargs="*", help="pytest 目标路径（默认整仓 tests）")
    args = parser.parse_args(argv)

    if args.scheduled:
        pin_scheduled_pytest_scope(args)

    now_shanghai = datetime.now(ZoneInfo("Asia/Shanghai"))
    stamp = now_shanghai.strftime("%Y%m%d-%H%M%S")
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    branch, commit = git_info()
    meta: dict[str, Any] = {
        "stamp": stamp,
        "repo": str(REPO_DIR),
        "branch": branch,
        "commit": commit,
        "platform": sys.platform,
        "python_version": sys.version.split()[0],
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "scheduled_date": now_shanghai.date().isoformat(),
        "timezone": "Asia/Shanghai",
        "scope": "pytest -m 'not live' tests"
        if args.scheduled
        else f"pytest {args.pytest_args} {' '.join(args.targets or ['tests'])}",
    }

    endpoint = None
    review_error = ""
    if not args.test_only:
        try:
            endpoint = resolve_default_model()
        except RuntimeError as exc:
            review_error = str(exc)
            log(f"默认模型不可用：{review_error}；继续运行测试，跳过可选复核")
    if endpoint is not None:
        meta["model_ref"] = endpoint.ref
        meta["model_source"] = endpoint.source
        # 只打印引用与来源：api_key 绝不进日志。
        log(f"复核模型：{endpoint.ref}（来源：{endpoint.source}）")

    if args.dry_run:
        log(f"仓库：{REPO_DIR}，分支 {branch}@{commit}")
        log(
            f"pytest 命令：python -m pytest {args.pytest_args} {' '.join(args.targets or ['tests'])}"
        )
        log("dry-run：未执行任何阶段")
        return 0

    stages: list[Stage] = []
    review = ""

    if not args.review_only:
        try:
            python = preflight(sync=not args.no_sync)
        except RuntimeError as exc:
            log(f"预检失败：{exc}")
            write_reports(meta, [], "", str(exc), "blocked")
            return 2
        SANDBOX_DIR.mkdir(parents=True, exist_ok=True)
        for sub in ("home", "octop-home"):
            (SANDBOX_DIR / sub).mkdir(parents=True, exist_ok=True)
        jobs = args.jobs
        if jobs == 0:
            jobs = min(os.cpu_count() or 1, 4)
        stages = run_gates(
            python,
            stamp=stamp,
            pytest_args=shlex.split(args.pytest_args),
            pytest_targets=args.targets,
            timeout_s=args.timeout,
            jobs=jobs,
            isolate_credentials=args.scheduled,
        )
    else:
        pytest_stage = Stage("pytest", [], REPORT_DIR / "pytest.log")
        log("--review-only：跳过测试，只做复核（需要在报告目录里找到最近的 pytest 日志）")
        latest = sorted(REPORT_DIR.glob("*pytest.log"))
        if latest:
            pytest_stage.log_path = latest[-1]
        stages = [pytest_stage]

    # Publish deterministic test evidence before any optional model call.
    final = "pass" if (all(s.ok for s in stages) if not args.review_only else False) else "fail"
    if any(
        s.exit_code == -1 or (s.name == "pytest" and s.exit_code in {2, 3, 4, 5}) for s in stages
    ):
        final = "blocked"
    md_path = write_reports(meta, stages, "", review_error if endpoint is None else "", final)

    if not args.test_only and endpoint is not None:
        prompt = build_review_prompt(stages, meta)
        log(f"请求 LLM 复核（{len(prompt)} 字符，模型 {endpoint.ref}）")
        ok, review = call_llm(endpoint, prompt, args.llm_timeout)
        if not ok:
            review_error = review
            review = ""
            log(f"复核失败：{review_error}")

    if not args.test_only and endpoint is not None:
        md_path = write_reports(meta, stages, review, review_error, final)
    log(f"结论：{final}（报告 {md_path.name}）")
    if final == "pass":
        return 0
    return 1 if final == "fail" else 2


if __name__ == "__main__":
    raise SystemExit(main())
