#!/usr/bin/env python3
"""转发到机器级共享实现。

本仓不再单独维护采集脚本——两个 Octop 仓库共用同一套 nightly 作业脚本，
正文与脚本都在：

    /opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py

本文件只保证旧的调用路径（`.cursor/skills/octop-nightly-check/scripts/collect_nightly.py`）
仍然可用，参数原样透传。

用法：
    python3 .cursor/skills/octop-nightly-check/scripts/collect_nightly.py
    python3 .cursor/skills/octop-nightly-check/scripts/collect_nightly.py --project octop_electron
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

SHARED = Path("/opt/octop-nightly-shared/skills/octop-nightly-check/scripts/collect_nightly.py")


def main() -> int:
    if not SHARED.is_file():
        print(f"共享实现不在预期位置：{SHARED}", file=sys.stderr)
        return 2
    os.execv(sys.executable, [sys.executable, str(SHARED), *sys.argv[1:]])
    return 0  # unreachable


if __name__ == "__main__":
    sys.exit(main())
