#!/usr/bin/env python3
"""转发到后台仓的实现。

本仓不维护采集脚本——**正文在后台仓** ``octop_server``：

    $OCTOP_REPO/scripts/user_activity_report.py

脚本要 import 后台仓的 ``src/octop``（``octop.config`` 的数据库解析、
``NewAPIClient.list_username_logs`` 的上游日志查询），所以只能从后台仓的
检出里跑，复制到本仓会因缺 ``list_username_logs`` 而失败。

本文件只保证调用路径可用，参数原样透传。

用法：
    python3 .cursor/skills/octop-user-activity/scripts/user_activity_report.py \
        --octop-home /opt/octop-data --since 24h
    python3 .cursor/skills/octop-user-activity/scripts/user_activity_report.py \
        --octop-home /opt/octop-data --since 24h --gateway
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# 后台仓检出位置：环境变量优先，其次本机默认位置。
_CANDIDATES = [
    os.environ.get("OCTOP_REPO", ""),
    "/opt/octop_server",
]


def _backend_script() -> Path | None:
    for raw in _CANDIDATES:
        if not raw:
            continue
        candidate = Path(raw).expanduser() / "scripts" / "user_activity_report.py"
        if candidate.is_file():
            return candidate
    return None


def main() -> int:
    target = _backend_script()
    if target is None:
        print(
            "找不到后台仓的实现。请设置 OCTOP_REPO 指向后台仓检出（默认 /opt/octop_server）：",
            file=sys.stderr,
        )
        return 2
    os.execv(sys.executable, [sys.executable, str(target), *sys.argv[1:]])
    return 0  # unreachable


if __name__ == "__main__":
    sys.exit(main())
