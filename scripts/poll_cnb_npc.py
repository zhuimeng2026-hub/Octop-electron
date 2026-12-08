#!/usr/bin/env python
"""Poll a CNB npc/start dispatch until it leaves the pending/running state.

Usage:
    python scripts/poll_cnb_npc.py <sn> [--interval 30] [--max-wait 3600]

The CNB token lives in ~/.ssh/cnb.cool.txt (multi-record, three lines per
record: name / Git Username / Token). Records may carry Chinese notes between
them, so the token is found by locating the target record name and taking the
first following "Token:" line -- never by a fixed grep -A2 offset.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request

DEFAULT_REPO = "mengxa.com/Octop-electron"
TOKEN_RECORD = "octop-electron-three-git-repo-npc-start"
TERMINAL = {"success", "error", "failed", "cancelled", "canceled"}


def read_token() -> str:
    path = os.path.expanduser("~/.ssh/cnb.cool.txt")
    with open(path, encoding="utf-8-sig", errors="replace") as handle:
        lines = [line.strip() for line in handle]
    name = ""
    for line in lines:
        if line.startswith("Token:"):
            if name and TOKEN_RECORD in name:
                return line.split(":", 1)[1].strip()
            continue
        if not line or line.startswith("#"):
            continue
        if line.startswith("Git Username"):
            continue
        name = line
    raise SystemExit(f"token record {TOKEN_RECORD!r} not found in {path}")


def fetch(sn: str, token: str) -> dict:
    auth = base64.b64encode(f"cnb:{token}".encode()).decode()
    url = f"https://api.cnb.cool/{args.repo}/-/build/logs?page=1&page_size=20"
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": "Basic " + auth,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        payload = json.loads(response.read().decode())
    items = payload.get("data") or payload.get("list") or []
    if isinstance(items, dict):
        items = items.get("list") or items.get("items") or []
    for item in items:
        if item.get("sn") == sn:
            return item
    return {}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("sn")
    parser.add_argument("--interval", type=int, default=30)
    parser.add_argument("--max-wait", type=int, default=3600)
    args = parser.parse_args()

    token = read_token()
    deadline = time.time() + args.max_wait
    last = ""
    while time.time() < deadline:
        try:
            item = fetch(args.sn, token)
        except (urllib.error.URLError, OSError, json.JSONDecodeError) as error:
            print(f"[poll] {args.sn} query failed: {error}", flush=True)
            time.sleep(args.interval)
            continue
        status = str(item.get("status") or "unknown")
        if status != last:
            print(f"[poll] {args.sn} status={status}", flush=True)
            last = status
        if status in TERMINAL:
            print(json.dumps(item, ensure_ascii=False, indent=2)[:2000], flush=True)
            return 0 if status == "success" else 1
        time.sleep(args.interval)
    print(f"[poll] {args.sn} timed out after {args.max_wait}s", flush=True)
    return 2


if __name__ == "__main__":
    sys.exit(main())
