#!/usr/bin/env python3
"""采集 Octop nightly 全量测试的事实，供定性判断使用。

只读脚本：不跑测试、不改任何文件、不碰仓库工作树。

用法
----
    python3 collect_nightly.py                 # 最近一轮
    python3 collect_nightly.py --date 2026-12-09
    python3 collect_nightly.py --run-id 20261209T003019+0800-23908
    python3 collect_nightly.py --baseline 5    # 附最近 5 轮的基线对比（默认 5）
    python3 collect_nightly.py --json          # 机器可读

它做什么
--------
把散在一处的产物归拢成一份可读摘要：
  * run-state.json      → 被测 SHA / 状态 / 原因（判「跑没跑完」用 status != running）
  * report-<ts>.md      → 后端门禁表（ruff / mypy / pytest）
  * <ts>-pytest.log     → 失败用例 id + 计数
  * stages-<run_id>.tsv → 前端 / 桌面壳各阶段退出码
  * backend-analysis/   → LLM 复核的结论与报告路径（仅供参考，不是判据）

它不做什么
----------
不判断红点定性（真回归 / 测试侧缺陷 / 抖动 / 环境泄漏）——那一步需要读代码、
比对 git 历史，见 SKILL.md「定性」一节。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

# 与 utils/nightly/run-full-test.sh 同一套约定：默认 /opt/octop-nightly，
# 可用 OCTOP_FULLTEST_HOME 覆盖（别的机器 / CI 上目录不同）。
FULLTEST_HOME = Path(os.environ.get("OCTOP_FULLTEST_HOME", "/opt/octop-nightly"))
RUN_REPORTS = FULLTEST_HOME / "run-reports"
REPORTS = FULLTEST_HOME / "reports"
LOGS = FULLTEST_HOME / "logs"


# ── 底层读取 ────────────────────────────────────────────────────────────────
def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def list_runs() -> list[dict]:
    """列出所有认领得到的轮次，按 (scheduled_date, run_id) 升序。

    只认 scope 以 "Python backend" 开头的轮次——别的作业也往这个目录写。
    """
    runs: list[dict] = []
    if not RUN_REPORTS.is_dir():
        return runs
    for d in sorted(RUN_REPORTS.iterdir()):
        if not d.is_dir():
            continue
        state = _read_json(d / "run-state.json")
        if not state:
            continue
        if not str(state.get("scope", "")).startswith("Python backend"):
            continue
        state["_dir"] = d
        state["_run_id"] = state.get("run_id") or d.name
        runs.append(state)
    runs.sort(key=lambda r: (str(r.get("scheduled_date")), str(r["_run_id"])))
    return runs


def pick_run(runs: list[dict], run_id: str | None, date: str | None) -> dict | None:
    if run_id:
        for r in runs:
            if r["_run_id"] == run_id:
                return r
        return None
    if date:
        same = [r for r in runs if str(r.get("scheduled_date")) == date]
        return same[-1] if same else None
    return runs[-1] if runs else None


# ── 解析各产物 ──────────────────────────────────────────────────────────────
GATE_ROW = re.compile(r"^\|\s*([a-z0-9-]+)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*(.*?)\s*\|$")
FAILED_LINE = re.compile(r"^(FAILED|ERROR)\s+(\S+)", re.MULTILINE)


def _counts(text: str) -> dict | None:
    """从 pytest 收尾行里取计数。

    两种形态都要认：
      "1 failed, 7360 passed, 39 skipped, 38 warnings in 811.35s"
      "7220 passed, 38 skipped, 40 warnings in 2948.50s"   ← 没有 failed 段（后端其实全绿）
    """
    def _n(word: str) -> int:
        m = re.search(rf"(\d+)\s+{word}\b", text)
        return int(m.group(1)) if m else 0

    if not re.search(r"\d+\s+(passed|failed|skipped)\b", text):
        return None
    return {"failed": _n("failed"), "passed": _n("passed"), "skipped": _n("skipped")}


def parse_backend_report(run_dir: Path) -> dict:
    """从 report-<ts>.md 里取后端门禁表与 pytest 计数。"""
    out: dict = {"gates": [], "counts": None, "report_path": None}
    for md in sorted(run_dir.glob("report-*.md")):
        out["report_path"] = str(md)
        for line in _read_text(md).splitlines():
            m = GATE_ROW.match(line.strip())
            if not m:
                continue
            stage, rc, dur, summary = (g.strip() for g in m.groups())
            if stage in {"ruff-check", "ruff-format", "mypy", "pytest"}:
                out["gates"].append(
                    {"stage": stage, "exit_code": rc, "duration": dur, "summary": summary}
                )
        c = _counts(_read_text(md))
        if c:
            out["counts"] = c
            break
    return out


def parse_pytest_log(run_dir: Path) -> dict:
    """从 pytest 日志里取失败用例 id 与计数。"""
    out: dict = {"failed_tests": [], "counts": None}
    logs = sorted(run_dir.glob("*pytest.log"))
    if not logs:
        return out
    text = _read_text(logs[-1])
    out["failed_tests"] = [f"{kind} {path}" for kind, path in FAILED_LINE.findall(text)]
    out["counts"] = _counts(text)
    return out


def parse_stages(run_id: str) -> list[dict]:
    """读 stages-<run_id>.tsv：前端 / 桌面壳各阶段退出码。"""
    path = LOGS / f"stages-{run_id}.tsv"
    stages: list[dict] = []
    for line in _read_text(path).splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        stages.append(
            {
                "stage": parts[0],
                "exit_code": parts[1],
                "duration_s": parts[2],
                "summary": parts[6].strip() if len(parts) > 6 else "",
            }
        )
    return stages


def find_llm_review(run_dir: Path) -> dict:
    """后端 LLM 复核报告（MiniMax M3.1 Flash）——只作线索，不是判据。"""
    d = run_dir / "backend-analysis"
    mds = sorted(d.glob("report-*.md")) if d.is_dir() else []
    if not mds:
        return {"path": None, "verdict": None}
    text = _read_text(mds[-1])
    verdict = None
    m = re.search(r"结论：\*\*(\w+)\*\*", text)
    if m:
        verdict = m.group(1)
    model = None
    m = re.search(r"复核模型：([^\s（(]+)", text)
    if m:
        model = m.group(1)
    return {"path": str(mds[-1]), "verdict": verdict, "model": model}


def build(run: dict) -> dict:
    run_dir: Path = run["_dir"]
    run_id = run["_run_id"]
    backend = parse_backend_report(run_dir)
    pytest_info = parse_pytest_log(run_dir)
    return {
        "run_id": run_id,
        "scheduled_date": run.get("scheduled_date"),
        "tested_commit": run.get("commit"),
        "status": run.get("status"),
        "reason": run.get("reason"),
        "run_dir": str(run_dir),
        "backend": backend,
        "pytest": pytest_info,
        "stages": parse_stages(run_id),
        "llm_review": find_llm_review(run_dir),
        "summary_report": str(REPORTS / f"summary-{run_id}.md"),
    }


def failing_stages(info: dict) -> list[str]:
    """列出所有退出码非 0 的阶段（后端门禁 + 前端 / 桌面壳）。

    一轮判红**不一定**是 pytest 红的——12-07 那轮后端全绿，是 desktop-test 红的。
    只看 pytest 会把红点定位错。
    """
    bad: list[str] = []
    for g in info["backend"]["gates"]:
        if g["exit_code"] not in {"0", "", None} and "backend:" + g["stage"] not in bad:
            bad.append(f"backend:{g['stage']}")
    for s in info["stages"]:
        if s["exit_code"] not in {"0", "", None}:
            bad.append(f"js:{s['stage']}")
    c = info["pytest"]["counts"]
    if c and c.get("failed") and "backend:pytest" not in bad:
        bad.append("backend:pytest")
    return bad


def build_baseline(runs: list[dict], current: dict | None, count: int) -> list[dict]:
    """基线：当前轮之前若干轮的结论 + 被测 SHA + 红点。

    「是不是本轮引入的红点」只能靠基线回答；LLM 复核常说的「缺少基线」是它的
    局限，不是结论——基线就在这些历史目录里。
    """
    cur_id = current["_run_id"] if current else None
    prior = [r for r in runs if r["_run_id"] != cur_id]
    out: list[dict] = []
    for r in prior[-count:]:
        info = build(r)
        out.append(
            {
                "run_id": info["run_id"],
                "scheduled_date": info["scheduled_date"],
                "tested_commit": info["tested_commit"],
                "status": info["status"],
                "pytest_counts": info["pytest"]["counts"],
                "failed_tests": info["pytest"]["failed_tests"],
                "failing_stages": failing_stages(info),
            }
        )
    return out


# ── 输出 ────────────────────────────────────────────────────────────────────
def render(info: dict, baseline: list[dict]) -> str:
    L: list[str] = []
    L.append("=" * 72)
    L.append("Octop nightly 全量测试 · 事实摘要")
    L.append("=" * 72)
    L.append(f"run_id      : {info['run_id']}")
    L.append(f"计划日期    : {info['scheduled_date']}")
    L.append(f"被测版本    : {info['tested_commit']}")
    L.append(f"状态        : {info['status']}  ({info['reason']})")
    L.append(f"产物目录    : {info['run_dir']}")
    L.append(f"汇总报告    : {info['summary_report']}")

    L.append("\n--- 后端门禁 ---")
    if info["backend"]["gates"]:
        for g in info["backend"]["gates"]:
            L.append(f"  {g['stage']:<14} rc={g['exit_code']:<3} {g['duration']:<6} {g['summary']}")
    else:
        L.append("  （没读到门禁表）")
    c = info["pytest"]["counts"]
    if c:
        L.append(f"  pytest 计数: failed={c['failed']} passed={c['passed']} skipped={c['skipped']}")
    if info["pytest"]["failed_tests"]:
        L.append("  失败用例:")
        for t in info["pytest"]["failed_tests"]:
            L.append(f"    - {t}")
    else:
        L.append("  失败用例: 无")

    L.append("\n--- 前端 / 桌面壳阶段 ---")
    if info["stages"]:
        for s in info["stages"]:
            L.append(f"  {s['stage']:<18} rc={s['exit_code']:<3} {s['duration_s']:<5} {s['summary']}")
    else:
        L.append("  （没读到 stages TSV）")

    bad = failing_stages(info)
    L.append("\n--- 红点定位 ---")
    L.append(f"  失败阶段: {', '.join(bad) if bad else '（无）'}")

    rev = info["llm_review"]
    L.append("\n--- LLM 复核（线索，不是判据）---")
    if rev.get("path"):
        L.append(f"  模型      : {rev.get('model')}")
        L.append(f"  结论      : {rev.get('verdict')}")
        L.append(f"  报告      : {rev['path']}")
    else:
        L.append("  （无复核报告）")

    if baseline:
        L.append("\n--- 基线（此前各轮，用于判断红点归属）---")
        for b in baseline:
            pc = b["pytest_counts"]
            pcs = f"failed={pc['failed']} passed={pc['passed']} skipped={pc['skipped']}" if pc else "—"
            L.append(f"  {b['run_id']}  {b['scheduled_date']}  {b['status']:<8} {pcs}")
            L.append(f"      被测 {b['tested_commit']}")
            L.append(f"      红点: {', '.join(b['failing_stages']) if b['failing_stages'] else '无'}")
            if b["failed_tests"]:
                L.append(f"      失败用例: {', '.join(b['failed_tests'])}")
    L.append("=" * 72)
    return "\n".join(L)


def main() -> int:
    ap = argparse.ArgumentParser(description="采集 Octop nightly 全量测试的事实")
    ap.add_argument("--run-id", help="指定 run_id")
    ap.add_argument("--date", help="指定计划日期 YYYY-MM-DD")
    ap.add_argument("--baseline", type=int, default=5, help="附带最近 N 轮基线（默认 5，0 = 不要）")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    args = ap.parse_args()

    runs = list_runs()
    if not runs:
        print(f"没找到任何 nightly 轮次（{RUN_REPORTS}）", file=sys.stderr)
        return 2

    run = pick_run(runs, args.run_id, args.date)
    if run is None:
        print(f"没找到匹配的轮次（run_id={args.run_id} date={args.date}）", file=sys.stderr)
        return 2

    info = build(run)
    baseline = build_baseline(runs, run, args.baseline)

    if args.json:
        info.pop("_dir", None)
        print(json.dumps({"current": info, "baseline": baseline}, ensure_ascii=False, indent=2))
    else:
        print(render(info, baseline))
    return 0


if __name__ == "__main__":
    sys.exit(main())
