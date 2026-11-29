"""tests/unit/test_port_upstream_acceptance.py — 上游移植验收脚本的回归测试。

重点覆盖 2026-11-30 自测发现的三个真 bug（都在**判定**路径上，且都指向同一个
后果——**真回归被静默洗成抖动**，结论读成「零回归」）：

1. pytest 的失败项带 ``FAILED `` / ``ERROR `` 前缀，直接当 nodeid 复跑 →
   pytest 报 ``file or directory not found``，一个用例都没跑，失败集为空。
2. vitest 的「用例 → 文件」反查映射方向反了 → ``rel`` 恒为空 → 所有新增失败
   都走「定位不到文件」分支，从不真正复跑。
3. ``--silent`` 后面跟位置参数 → vitest 的 cac 解析器抛 TypeError → 命令起不来。

外加一条口径：复跑**自己没跑起来**时判不了，不得当成抖动（§7「没跑起来 ≠ 零回归」）。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "port_upstream_acceptance.py"


def _load():
    spec = importlib.util.spec_from_file_location("port_upstream_acceptance", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def pa(monkeypatch: pytest.MonkeyPatch):
    """载入脚本，并把 run() 换成合成实现（不跑真测试）。"""
    module = _load()
    state = {"mode": "none", "calls": []}

    def fake_run(cmd, cwd, env, timeout=3600):
        state["calls"].append(list(cmd))
        joined = " ".join(cmd)
        if "vitest" in joined:
            if state["mode"] == "crash":
                return 1, 'TypeError: Unexpected value "--silent=x"'
            out = ""
            if "still-fails" in joined:
                out = "FAIL  src/a.test.tsx > <A /> > case-1\n"
            return (1 if out else 0), out
        if state["mode"] == "crash":
            return 4, "ERROR: file or directory not found: FAILED tests/x.py::test_a"
        out = ""
        for arg in cmd:
            if "STILL" in arg:
                out += f"FAILED {arg} - assert 1 == 2\n"
        return (1 if out else 0), out

    monkeypatch.setattr(module, "run", fake_run)
    module._selftest_state = state  # type: ignore[attr-defined]
    return module


def test_pytest_nodeid_strips_status_prefix(pa) -> None:
    """失败项带 FAILED / ERROR 前缀，复跑要的是去掉前缀的 nodeid。"""
    assert pa.pytest_nodeid("FAILED tests/unit/x.py::test_a") == "tests/unit/x.py::test_a"
    assert pa.pytest_nodeid("ERROR tests/unit/x.py::test_a") == "tests/unit/x.py::test_a"
    assert pa.pytest_nodeid("tests/unit/x.py::test_a") == "tests/unit/x.py::test_a"


def test_pytest_rerun_uses_bare_nodeids(pa, tmp_path: Path) -> None:
    """复跑参数里不能带 FAILED 前缀——带了 pytest 就找不到路径，一个用例都不跑。"""
    new = ["FAILED tests/unit/x.py::test_a_STILL", "FAILED tests/unit/y.py::test_b"]
    confirmed, flaky, unusable = pa.confirm_failures(
        "pytest", new, [], tmp_path, "/usr/bin/uv", {}, "run1"
    )
    cmd = pa._selftest_state["calls"][0]
    nodeids = [a for a in cmd if a.startswith("tests/")]
    assert nodeids == ["tests/unit/x.py::test_a_STILL", "tests/unit/y.py::test_b"]
    assert confirmed == ["FAILED tests/unit/x.py::test_a_STILL"]
    assert flaky == ["FAILED tests/unit/y.py::test_b"]
    assert unusable == []


def test_vitest_rerun_resolves_file_per_case(pa, tmp_path: Path) -> None:
    """用例名必须能反查到文件（映射方向要是 用例→文件），否则从不真正复跑。"""
    new = ["<A /> > case-1", "<B /> > case-2"]
    items = [("src/still-fails.test.tsx", "<A /> > case-1"), ("src/ok.test.tsx", "<B /> > case-2")]
    confirmed, flaky, unusable = pa.confirm_failures(
        "vitest", new, items, tmp_path, "/usr/bin/uv", {}, "run2"
    )
    calls = pa._selftest_state["calls"]
    assert len(calls) == 2, calls
    assert confirmed == ["<A /> > case-1"]
    assert flaky == ["<B /> > case-2"]
    assert unusable == []


def test_vitest_silent_flag_uses_equals_form(pa, tmp_path: Path) -> None:
    """--silent 后面跟位置参数会被 vitest 的解析器吃成 --silent=路径 并抛错。"""
    new = ["<A /> > case-1"]
    items = [("src/a.test.tsx", "<A /> > case-1")]
    pa.confirm_failures("vitest", new, items, tmp_path, "/usr/bin/uv", {}, "run3")
    cmd = pa._selftest_state["calls"][0]
    assert "--silent=true" in cmd
    assert "--silent" not in cmd


def test_vitest_unlocatable_case_is_flaky_not_regression(pa, tmp_path: Path) -> None:
    """定位不到文件 → 记 flaky：既不当回归，也不能当通过。"""
    confirmed, flaky, unusable = pa.confirm_failures(
        "vitest", ["<C /> > case-3"], [], tmp_path, "/usr/bin/uv", {}, "run4"
    )
    assert confirmed == []
    assert flaky == ["<C /> > case-3"]
    assert unusable == []


@pytest.mark.parametrize("tool", ["pytest", "vitest"])
def test_rerun_that_did_not_run_is_not_flaky(pa, tmp_path: Path, tool: str) -> None:
    """复跑自己没跑起来 → 判不了，不得当成抖动（§7「没跑起来 ≠ 零回归」）。"""
    pa._selftest_state["mode"] = "crash"
    if tool == "pytest":
        new = ["FAILED tests/unit/x.py::test_a"]
        items: list[tuple[str, str]] = []
    else:
        new = ["<A /> > case-1"]
        items = [("src/a.test.tsx", "<A /> > case-1")]
    confirmed, flaky, unusable = pa.confirm_failures(
        tool, new, items, tmp_path, "/usr/bin/uv", {}, "run5"
    )
    assert confirmed == []
    assert flaky == []
    assert len(unusable) == 1


def test_no_new_failures_means_no_rerun(pa, tmp_path: Path) -> None:
    confirmed, flaky, unusable = pa.confirm_failures(
        "pytest", [], [], tmp_path, "/usr/bin/uv", {}, "run6"
    )
    assert (confirmed, flaky, unusable) == ([], [], [])
    assert pa._selftest_state["calls"] == []
