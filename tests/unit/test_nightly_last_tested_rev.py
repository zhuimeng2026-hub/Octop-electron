"""`last-tested-rev` 指针的写入条件：只记「完整范围 + 全部通过」的那一版。

背景
----
`scripts/nightly/full-test/run-full-test.sh` 结束时会把被测 SHA 写进
``$STATE_DIR/last-tested-rev``，下游拿它当「上一版测过、且是绿的」的凭据。

原来的写入条件是 ``if [ "$FINAL_RC" != 2 ]``，也就是「只要不是阻塞就写」。
于是两种情况会把这个指针写坏：

1. ``--backend-only`` / ``--js-only`` 只跑了 8 个阶段里的一半，指针却声称
   「这一版测过」；
2. **失败**的一轮（``FINAL_RC=1``）也会写，下游拿它当「上一版是绿的」就会踩空。

这个测试不跑整个作业脚本（那要拉工作树、装依赖、跑 pytest，太重），
而是从**真实脚本源码里抽出那段守卫逻辑**，放进一个隔离的 bash 里跑，
然后检查指针文件的实际内容。这样测的是脚本真身，而不是脚本的复制品。

反向验证：把 ``run-full-test.sh`` 换回修复前的版本，这 5 个用例里
第 2、4、5 个会失败（指针被写成了不该写的样子）。
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "nightly" / "full-test" / "run-full-test.sh"

needs_bash = pytest.mark.skipif(
    shutil.which("bash") is None, reason="the nightly entry point is a bash script"
)


def _extract_pointer_guard(script_text: str) -> str:
    """从脚本源码里抽出写 ``last-tested-rev`` 的那一段守卫逻辑。"""
    lines = script_text.splitlines()

    echo_idx = next(i for i, line in enumerate(lines) if '> "$STATE_DIR/last-tested-rev"' in line)

    # 往回找最近的 `if` 起始行
    start = next(i for i in range(echo_idx, -1, -1) if lines[i].lstrip().startswith("if "))
    # 往前找收尾的 `fi`（本守卫块内没有嵌套 if，fi 单独占一行）
    end = next(i for i in range(echo_idx, len(lines)) if lines[i].strip() == "fi")
    return "\n".join(lines[start : end + 1])


def _run_guard(guard: str, *, backend_only: int, js_only: int, final_rc: int, tmp_path: Path):
    """在隔离环境里执行抽出来的守卫逻辑，返回 (指针内容, 日志)。"""
    state_dir = tmp_path / "state"
    state_dir.mkdir()
    pointer = state_dir / "last-tested-rev"
    target_sha = "b" * 40

    program = f"""set -euo pipefail
BACKEND_ONLY={backend_only}
JS_ONLY={js_only}
FINAL_RC={final_rc}
FINAL_STATUS=pass
TARGET_SHA={target_sha}
STATE_DIR={state_dir}
log() {{ echo "LOG: $*"; }}

{guard}
"""
    proc = subprocess.run(
        ["bash", "-c", program],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "PATH": os.environ.get("PATH", "")},
    )
    assert proc.returncode == 0, f"守卫逻辑执行失败：\n{proc.stderr}"
    content = pointer.read_text(encoding="utf-8").strip() if pointer.exists() else None
    return content, proc.stdout


@needs_bash
def test_full_scope_and_all_green_updates_the_pointer(tmp_path: Path) -> None:
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, _ = _run_guard(guard, backend_only=0, js_only=0, final_rc=0, tmp_path=tmp_path)

    assert content == "b" * 40, "完整范围且全绿时必须更新指针"


@needs_bash
def test_a_failed_full_run_does_not_update_the_pointer(tmp_path: Path) -> None:
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, _ = _run_guard(guard, backend_only=0, js_only=0, final_rc=1, tmp_path=tmp_path)

    assert content is None, "失败的一轮也会写指针的话，下游会把它当成「上一版是绿的」"


@needs_bash
def test_a_blocked_full_run_does_not_update_the_pointer(tmp_path: Path) -> None:
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, _ = _run_guard(guard, backend_only=0, js_only=0, final_rc=2, tmp_path=tmp_path)

    assert content is None, "阻塞的一轮不该更新指针"


@needs_bash
def test_backend_only_run_does_not_update_the_pointer(tmp_path: Path) -> None:
    """`--backend-only` 只跑了 8 个阶段的一半，指针不能声称「测过」。"""
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, log = _run_guard(guard, backend_only=1, js_only=0, final_rc=0, tmp_path=tmp_path)

    assert content is None, "只跑一半的范围也会写指针的话，指针会骗人"
    assert "不更新 last-tested-rev" in log, "跳过更新时应当留下可诊断的日志"


@needs_bash
def test_js_only_run_does_not_update_the_pointer(tmp_path: Path) -> None:
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, _ = _run_guard(guard, backend_only=0, js_only=1, final_rc=0, tmp_path=tmp_path)

    assert content is None, "只跑一半的范围也会写指针的话，指针会骗人"


@needs_bash
def test_guard_is_not_writable_when_scope_is_partial_even_on_success(tmp_path: Path) -> None:
    """两个半范围标志不可能同时为真，但守卫必须两个都检查。"""
    guard = _extract_pointer_guard(SCRIPT.read_text(encoding="utf-8"))

    content, _ = _run_guard(guard, backend_only=1, js_only=1, final_rc=0, tmp_path=tmp_path)

    assert content is None
