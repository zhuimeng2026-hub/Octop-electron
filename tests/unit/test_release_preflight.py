"""发布前预检的范围匹配：报告怎么写「范围」，预检就得怎么认。

背景
----
``scripts/nightly/full-test/run-full-test.sh`` 写汇总报告，``scripts/release_preflight.py``
读它核对发布证据。两边说的是同一个字段，口径却对不上：

    写入方（run-full-test.sh:575）
        - 范围：Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）
    校验方（release_preflight.py，早期版本）
        scope != FULL_SCOPE  →  逐字比对裸字符串

于是 ``--full`` 跑出来的**完整范围**报告被预检判成「范围不完整」，发布流程
卡死；而这份报告恰恰是最该被认的那一份。校验方写于 12-01，写入方 12-02 才
给 ``--full`` 加了后缀，两边此后再没对齐过。

范围名才是「这一轮覆盖了哪几个组件」的事实，括号里的说明是措辞。写报告的
人改一次措辞，不该连带改预检；反过来说，预检也不能因为措辞变了就把完整范围
的证据判成不完整。

这些用例把「写入方能写出的每一种范围行」与「校验方怎么认」钉在一起：
写入方改了写法，这里先红。
"""

from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path

import pytest

_REPO_ROOT = Path(__file__).resolve().parents[2]
_CHECKER = _REPO_ROOT / "scripts" / "release_preflight.py"
_WRITER = _REPO_ROOT / "scripts" / "nightly" / "full-test" / "run-full-test.sh"

# 写入方 run-full-test.sh 实际会写出的四种「范围」行，以及预检应有的判定。
# 期望值写死在这里，不是从实现里推出来的——这样写入方一旦改写法，
# 这个表就会指出「预检跟不跟得上」。
WRITER_SCOPE_LINES = {
    "Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）": True,
    "Python 后端、Dashboard、Electron 桌面壳": True,
    "Python 后端（--backend-only，**不可**作为发布门禁）": False,
    "Dashboard、Electron 桌面壳（--js-only，**不可**作为发布门禁）": False,
}


def _load_checker():
    spec = importlib.util.spec_from_file_location("release_preflight", _CHECKER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def checker():
    return _load_checker()


def _summary(scope: str, *, stages: dict[str, int] | None = None) -> str:
    """Build a summary report in the shape run-full-test.sh writes."""
    stage_codes = stages or {
        "fe-typecheck": 0,
        "fe-test": 0,
        "desktop-typecheck": 0,
        "desktop-test": 0,
    }
    rows = "\n".join(
        f"| {name} | {code} | 2026-12-07T06:37:44Z | 2026-12-07T06:38:26Z | 42s | - | - |"
        for name, code in stage_codes.items()
    )
    return f"""# Octop nightly 汇总（后端 + 前端 + 桌面壳）

- Run ID：20261207T142505+0800-29683
- 时间：2026-12-07 14:43:13
- 被测版本：f7aca67dc9423a65f74cf26d86c14d6816805ac7
- 结论：**pass**
- 范围：{scope}
- 后端结论：**pass**（报告 report-20261207T142505+0800-29683.md）

## 前端 / 桌面壳阶段

| 阶段 | 退出码 | 开始时间 UTC | 结束时间 UTC | 用时 | 日志 | 摘要 |
|---|---|---|---|---|---|---|
{rows}
"""


def test_full_scope_with_a_note_is_accepted(checker):
    """--full 的完整范围报告必须被认——这正是本回归要修的那一份。"""
    assert checker.covers_full_scope(
        "Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）"
    )


def test_bare_full_scope_is_accepted(checker):
    assert checker.covers_full_scope("Python 后端、Dashboard、Electron 桌面壳")


def test_partial_scopes_are_rejected(checker):
    """局部范围少列了组件，不能算完整范围。

    这里刻意不带「不可作为发布门禁」的说明：只靠组件齐全与否判定，
    不依赖说明文字兜底。
    """
    assert not checker.covers_full_scope("Python 后端（--backend-only，**不可**作为发布门禁）")
    assert not checker.covers_full_scope(
        "Dashboard、Electron 桌面壳（--js-only，**不可**作为发布门禁）"
    )
    assert not checker.covers_full_scope("Python 后端")
    assert not checker.covers_full_scope("Dashboard、Electron 桌面壳")
    assert not checker.covers_full_scope("Python 后端、Dashboard")


def test_a_note_saying_not_a_release_gate_disqualifies_the_run(checker):
    """范围名相同也不够：说明里写着「不可作为发布门禁」的报告不是发布证据。"""
    assert not checker.covers_full_scope(
        "Python 后端、Dashboard、Electron 桌面壳（不可作为发布门禁）"
    )


def test_every_scope_line_the_writer_emits_is_classified_as_expected(checker):
    """写入方写出的每一种范围行，预检的判定都要与预期一致。

    这是写入方与校验方之间的契约：写入方改了写法，这里先红，而不是等到
    真要发版时才被预检拦下来。
    """
    text = _WRITER.read_text(encoding="utf-8")
    emitted = re.findall(r'echo "- 范围：(.+)"', text)
    assert emitted, "no 范围 line found in the writer script"

    for scope in emitted:
        assert scope in WRITER_SCOPE_LINES, f"writer emits an unknown 范围 line: {scope}"
        assert checker.covers_full_scope(scope) is WRITER_SCOPE_LINES[scope], (
            f"scope line {scope!r} is not classified as expected"
        )


def test_read_evidence_accepts_a_complete_summary(checker, tmp_path):
    report = tmp_path / "summary.md"
    report.write_text(
        _summary("Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）"),
        encoding="utf-8",
    )

    evidence = checker.read_evidence(report)

    assert evidence.sha == "f7aca67dc9423a65f74cf26d86c14d6816805ac7"
    assert evidence.run_id == "20261207T142505+0800-29683"


def test_read_evidence_rejects_a_partial_scope_summary(checker, tmp_path):
    report = tmp_path / "summary.md"
    report.write_text(
        _summary("Python 后端（--backend-only，**不可**作为发布门禁）"),
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="full scope"):
        checker.read_evidence(report)


def test_read_evidence_rejects_a_summary_with_a_failing_stage(checker, tmp_path):
    report = tmp_path / "summary.md"
    report.write_text(
        _summary(
            "Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）",
            stages={
                "fe-typecheck": 0,
                "fe-test": 1,
                "desktop-typecheck": 0,
                "desktop-test": 0,
            },
        ),
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="four frontend / desktop stages"):
        checker.read_evidence(report)
