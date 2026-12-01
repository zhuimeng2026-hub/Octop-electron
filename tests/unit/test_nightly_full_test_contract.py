"""Regression checks for the scheduled full-test evidence contract."""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[2] / "utils" / "linux_full_test_llm_review.py"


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
    script = _SCRIPT.parents[1] / "utils" / "nightly" / "full-test" / "run-full-test.sh"
    text = script.read_text(encoding="utf-8")

    published = text.index('write_run_state "$FINAL_STATUS"')
    backend_review = text.index("--review-only \\")
    js_review = text.index("review_js_stages.py")
    assert published < backend_review < js_review
    assert text.count("--kill-after=30") >= 3
