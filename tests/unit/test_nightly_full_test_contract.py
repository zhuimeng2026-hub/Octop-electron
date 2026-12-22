"""Regression checks for the scheduled full-test evidence contract."""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "linux_full_test_llm_review.py"


def _load_runner():
    spec = importlib.util.spec_from_file_location("linux_full_test_llm_review", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_scheduled_scope_ignores_ambient_targets_and_args():
    runner = _load_runner()
    args = argparse.Namespace(pytest_args="-k smoke", targets=["tests/unit/small"])

    runner.pin_scheduled_pytest_scope(args)

    assert args.pytest_args == '-m "not live" -q'
    assert args.targets == ["tests"]


def test_scheduled_test_environment_removes_credentials_but_manual_mode_keeps_addopts(monkeypatch):
    runner = _load_runner()
    monkeypatch.setenv("PYTEST_ADDOPTS", "-k smoke")
    monkeypatch.setenv("TEST_MODEL_API_KEY", "test-secret")
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "test-access-key")
    monkeypatch.setenv("OCTOP_ACCESS_TOKEN", "test-token")

    scheduled = runner.test_env(isolate_credentials=True)
    manual = runner.test_env()

    assert "PYTEST_ADDOPTS" not in scheduled
    assert "TEST_MODEL_API_KEY" not in scheduled
    assert "AWS_ACCESS_KEY_ID" not in scheduled
    assert "OCTOP_ACCESS_TOKEN" not in scheduled
    assert manual["PYTEST_ADDOPTS"] == "-k smoke"


def test_json_report_is_atomic_and_records_full_scheduled_scope(tmp_path, monkeypatch):
    runner = _load_runner()
    monkeypatch.setattr(runner, "REPORT_DIR", tmp_path)
    meta = {
        "stamp": "20261201-001500",
        "branch": "develop",
        "commit": "a" * 40,
        "platform": "linux",
        "python_version": "3.12.16",
        "scheduled_date": "2026-12-01",
        "timezone": "Asia/Shanghai",
        "scope": "pytest -m 'not live' tests",
    }

    path = runner.write_reports(meta, [], "", "", "pass")
    payload = json.loads((tmp_path / "report-20261201-001500.json").read_text(encoding="utf-8"))

    assert path.is_file()
    assert payload["commit"] == "a" * 40
    assert payload["scheduled_date"] == "2026-12-01"
    assert payload["timezone"] == "Asia/Shanghai"
    assert payload["scope"] == "pytest -m 'not live' tests"
    assert not list(tmp_path.glob("*.tmp"))


def test_timeout_is_blocked_not_test_failure():
    runner = _load_runner()
    stage = runner.Stage(
        "pytest", ["pytest"], Path("pytest.log"), exit_code=-1, summary="超过 1s 被终止"
    )

    assert stage.to_dict()["classification"] == "timeout"

    no_tests = runner.Stage("pytest", ["pytest"], Path("pytest.log"), exit_code=5)
    assert no_tests.to_dict()["classification"] == "blocked"


def test_shell_publishes_terminal_state_before_bounded_optional_reviews():
    script = _SCRIPT.parents[1] / "scripts" / "nightly" / "full-test" / "run-full-test.sh"
    text = script.read_text(encoding="utf-8")

    published = text.index('write_run_state "$FINAL_STATUS"')
    backend_review = text.index("--review-only \\")
    js_review = text.index("review_js_stages.py")
    assert published < backend_review < js_review
    assert text.count("--kill-after=30") >= 3


def _full_test_script_text() -> str:
    return (
        _SCRIPT.parents[1] / "scripts" / "nightly" / "full-test" / "run-full-test.sh"
    ).read_text(encoding="utf-8")


def test_dry_run_reaches_emit_gate_with_everything_it_needs():
    """--dry-run 必须真的写出 dry-run 门禁，而不是崩溃在半路。

    回归（29a9c9a0 引入）：``emit_gate`` 的调用在函数定义之前、``SCOPE`` 与
    ``GATE_STAGE_FILE`` 也都在调用之后才赋值，bash 顺序执行 → ``emit_gate:
    command not found``，而它的返回值被忽略，脚本照常 exit 0，于是「预检通过
    也写门禁文件」这条设计**从未生效**。这里把顺序钉死：scope → 门禁目录 →
    函数定义 → 调用。
    """
    text = _full_test_script_text()
    scope = text.index('SCOPE="dry-run"')
    gate_state = text.index('GATE_STATE_DIR="$LOG_DIR/gate-state-$RUN_ID"')
    definition = text.index("emit_gate() {")
    call = text.index('emit_gate "skipped"')
    assert scope < gate_state < definition < call
    # dry-run 改写了 RUN_ID；门禁状态目录按 RUN_ID 命名，必须排在改写之后。
    assert text.index('RUN_ID="dryrun-') < gate_state


def test_dry_run_never_writes_a_terminal_run_state():
    """dry-run 不得留下 run-state 终态记录。

    回归：``RUN_COMPLETE`` 默认 0，EXIT trap 于是把 dry-run 记成 ``blocked``。
    这条记录落在**改写 RUN_ID 之前**算出的目录里，且 ``dryrun-`` 前缀在
    ``gate_context.select_gate_state`` 的 ``max(run_id)`` 里排在真实时间戳之后
    —— 一条预检记录就能盖住当日真实的全量测试结论。
    """
    text = _full_test_script_text()
    assert '[ "${DRY_RUN:-0}" = 1 ] && return 0' in text

    # 预检成功分支要在 exit 0 之前关掉 trap 的兜底写状态。
    start = text.index('if [ "$DRY_RUN" = 1 ]; then', text.index("emit_gate() {"))
    branch = text[start : text.index("exit 0", start)]
    assert "RUN_COMPLETE=1" in branch


def test_emit_gate_survives_js_only_without_a_venv_interpreter():
    """--js-only 不装后端依赖，``PYTHON`` 从未赋值。

    ``set -u`` 下裸写 ``"$PYTHON"`` 会直接中止脚本；emit_gate 该用系统解释器
    兜底（gate.py 只用标准库）。
    """
    text = _full_test_script_text()
    assert '"${PYTHON:-python3}" -m gate emit' in text
