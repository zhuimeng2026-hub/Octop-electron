#!/usr/bin/env python3
"""把远程后端的三个分发坐标指向统一 Release。

背景
----
三类分发产品合并到一个 CNB Release（tag `dist-2026-12-09`）后，三份清单的
附件名不同，客户端按「后端下发的完整 URL」取清单，所以后端 settings 必须同步改成
新 Release 里对应的清单名：

| setting | 旧 | 新 |
|---|---|---|
| `component_download_manifest_url` | `.../components-v2/manifest.json` | `.../dist-2026-12-09/manifest.json` |
| `remotion_download_manifest_url` | `.../video-components-1.4.4/manifest.json` | `.../dist-2026-12-09/manifest-remotion.json` |
| `runtime_download_manifest_url` | `.../runtime-shards-1.4.0/manifest.json` | `.../dist-2026-12-09/manifest-runtime.json` |

令牌 `component_download_token` **不动**（仍是只读分发密钥）。

用法
----
    python scripts/update-dist-settings.py            # 预览要改什么，不落库
    python scripts/update-dist-settings.py --apply    # 真正写入远程 settings
"""

from __future__ import annotations

import argparse
import base64
import subprocess
import sys

TAG = "dist-2026-12-09"
BASE = f"https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/{TAG}"

UPDATES = {
    "component_download_manifest_url": f"{BASE}/manifest.json",
    "remotion_download_manifest_url": f"{BASE}/manifest-remotion.json",
    "runtime_download_manifest_url": f"{BASE}/manifest-runtime.json",
}

REMOTE_PY = "/opt/Octop-electron/.venv/bin/python"
REMOTE_DB = "/opt/octop-data/octop.db"


def run_remote(script: str) -> str:
    """在远程服务器上跑一段 python。

    脚本用 base64 传过去再解码执行 —— 直接走 ssh 参数会被 shell 剥掉引号，
    python -c "..." 里的 dict 字面量必然散架。
    """
    encoded = base64.b64encode(script.encode("utf-8")).decode("ascii")
    remote = (
        f"echo {encoded} | base64 -d | {REMOTE_PY} -"
    )
    result = subprocess.run(
        ["ssh", "-o", "ConnectTimeout=15", "ocdev.aixifs.com", remote],
        capture_output=True, text=True,
    )
    if result.returncode != 0:
        print(f"[settings] ERROR: 远程执行失败：{result.stderr.strip()}", file=sys.stderr)
        sys.exit(1)
    return result.stdout.strip()


def main() -> None:
    parser = argparse.ArgumentParser(description="更新远程后端的分发坐标")
    parser.add_argument("--apply", action="store_true", help="真正写入（默认只预览）")
    args = parser.parse_args()

    # 先读当前值。
    read_script = (
        "import sqlite3,json;"
        "c=sqlite3.connect('file:%s?mode=ro',uri=True);"
        "r=dict(c.execute('select key,value from settings').fetchall());"
        "print(json.dumps({k:r.get(k) for k in %r}))"
        % (REMOTE_DB, sorted(UPDATES))
    )
    current = run_remote(read_script)
    print(f"[settings] 当前值：{current}")

    if not args.apply:
        print("[settings] 预览模式，未写入。确认无误后加 --apply。")
        for key, value in UPDATES.items():
            print(f"  {key}\n    → {value}")
        return

    # 写入：settings 表是 (key TEXT PRIMARY KEY, value TEXT)，用 INSERT OR REPLACE。
    # 用 .format() 而不是 % 格式化 —— 脚本里的 %s 会和 printf 风格打架。
    # rows 传 list(items)：直接传 dict 的话 `for k,v in rows` 遍历的是键（字符串），
    # 会报 "too many values to unpack (expected 2)"。
    write_script = (
        "import sqlite3;"
        "c=sqlite3.connect('{db}');"
        "rows={rows};"
        "[c.execute('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)',(k,v)) for k,v in rows];"
        "c.commit();"
        "r=dict(c.execute('select key,value from settings').fetchall());"
        "print(chr(10).join(k + ' = ' + str(r.get(k)) for k in {keys}))"
    ).format(
        db=REMOTE_DB,
        rows=repr(list(UPDATES.items())),
        keys=repr(sorted(UPDATES)),
    )
    print("[settings] 写入结果：")
    print(run_remote(write_script))
    print("[settings] 完成。")


if __name__ == "__main__":
    main()
