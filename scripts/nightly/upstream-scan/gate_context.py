"""Select same-day, same-commit complete nightly gate evidence."""

from __future__ import annotations

import json
from pathlib import Path

FULL_SCOPE = "Python backend, Dashboard, Electron desktop"


def select_gate_state(root: str | Path, commit: str, scheduled_date: str) -> tuple[str, str]:
    """Return a matching terminal state path or a human-readable unavailable reason."""
    states: list[tuple[Path, dict]] = []
    for path in Path(root).glob("*/run-state.json"):
        try:
            item = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if item.get("scheduled_date") == scheduled_date:
            states.append((path, item))

    matching = [
        (path, data)
        for path, data in states
        if data.get("commit") == commit
        and data.get("scope") == FULL_SCOPE
        and data.get("status") in {"pass", "fail", "blocked"}
    ]
    if matching:
        path, _ = max(matching, key=lambda pair: pair[1].get("run_id", ""))
        return str(path), ""
    if not states:
        return "", "当日没有全量测试运行记录，门禁结论不可用"
    if any(data.get("commit") != commit for _, data in states):
        tested = ", ".join(
            sorted({str(data.get("commit") or "SHA 未记录")[:12] for _, data in states})
        )
        return "", f"当日全量测试 SHA 与巡检基线不匹配（巡检 {commit[:12]}；测试 {tested}）"
    if any(data.get("scope") != FULL_SCOPE for _, data in states):
        return "", "当日全量测试范围不完整，完整范围门禁结论不可用"
    return "", "当日匹配完整范围的全量测试仍在运行或未完成，门禁结论不可用"
