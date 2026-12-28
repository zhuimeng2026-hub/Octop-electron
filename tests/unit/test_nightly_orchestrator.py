"""夜间编排（``scripts/nightly/orchestrate/``）的仓内回归入口。

两件事：

1. **跑编排自带的端到端演练**——它在 ``scripts/nightly/orchestrate/tests/`` 下，
   是 unittest 套件，pytest 默认不收（``testpaths = ["tests"]``）。这里用子进程
   把它拉起来，这样 CI 上编排器不会变成「没人跑」的死代码。
2. **守住门禁 schema**——编排器只读 ``run-full-test.sh`` 写出的
   ``run-state.json``。这里从**真实脚本源码**里抽出 ``write_run_state`` 在隔离
   环境里跑一遍，断言它写出的字段与 ``gate.RUN_STATE_FIELDS`` 完全一致。脚本改了
   字段或 scope 字符串而这边没跟上，测试就会红——而不是等到夜里面禁默默拒掉。

编排器的演练要建 git 裸库与工作树，所以没装 git / 非 POSIX 的环境直接跳过。
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
ORCH_DIR = REPO_ROOT / "scripts" / "nightly" / "orchestrate"
SCRIPT = REPO_ROOT / "scripts" / "nightly" / "full-test" / "run-full-test.sh"

sys.path.insert(0, str(ORCH_DIR))

import gate as gate_mod  # noqa: E402

needs_git = pytest.mark.skipif(
    shutil.which("git") is None or os.name == "nt",
    reason="编排器的演练要建 git 裸库与工作树",
)


def _extract_function(script_text: str, name: str) -> str:
    """从 shell 脚本里抽出 ``name() { ... }`` 的完整定义（按大括号配平）。"""
    start = script_text.index(f"{name}() {{")
    depth = 0
    for idx in range(script_text.index("{", start), len(script_text)):
        char = script_text[idx]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return script_text[start : idx + 1]
    raise AssertionError(f"脚本里找不到 {name}() 的结尾")


@needs_git
def test_orchestrator_unittest_suite_is_green() -> None:
    """编排器自带的端到端演练必须全绿。"""
    proc = subprocess.run(
        [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-t", "."],
        cwd=ORCH_DIR,
        capture_output=True,
        text=True,
        check=False,
        timeout=900,
    )
    output = proc.stdout + proc.stderr
    assert proc.returncode == 0, output
    # 演练的用例数只增不减：原分支 28 个，移植后应当 ≥ 28。
    ran = next((line for line in output.splitlines() if line.startswith("Ran ")), "")
    assert ran, output
    count = int(ran.split()[1])
    assert count >= 28, f"编排演练只剩 {count} 个用例，不应少于原分支的 28 个：\n{output}"


def test_run_state_fields_match_the_real_script(tmp_path: Path) -> None:
    """从真实脚本里跑一遍 ``write_run_state``，字段必须与 ``gate`` 声明的一致。"""
    script_text = SCRIPT.read_text(encoding="utf-8")
    function = _extract_function(script_text, "write_run_state")

    state_file = tmp_path / "run-state.json"
    program = f"""set -euo pipefail
RUN_ID="20261202T033000+0800-4242"
RUN_DATE="2026-12-02"
TARGET_SHA="{"b" * 40}"
BACKEND_ONLY=0
JS_ONLY=0
RUN_REPORT_DIR="${{RUN_REPORT_DIR_OVERRIDE}}"
RUN_STATE="{state_file}"
{function}
write_run_state pass "$TARGET_SHA" "所选阶段通过"
"""
    env = dict(os.environ)
    env["RUN_REPORT_DIR_OVERRIDE"] = str(tmp_path / "reports" / "20261202T033000+0800-4242")
    proc = subprocess.run(
        ["bash", "-c", program],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    payload = json.loads(state_file.read_text(encoding="utf-8"))
    assert tuple(payload) == gate_mod.RUN_STATE_FIELDS, payload
    assert payload["scope"] == gate_mod.SCOPE_FULL
    assert payload["status"] == "pass"
    assert payload["commit"] == "b" * 40
    assert payload["run_id"] == "20261202T033000+0800-4242"


def test_scope_strings_match_the_real_script() -> None:
    """三个 scope 取值必须与脚本写出的字符串逐字相同。"""
    script_text = SCRIPT.read_text(encoding="utf-8")
    assert f'scope="{gate_mod.SCOPE_FULL}"' in script_text
    assert f'scope="{gate_mod.SCOPE_BACKEND}"' in script_text
    assert f'scope="{gate_mod.SCOPE_JS}"' in script_text
