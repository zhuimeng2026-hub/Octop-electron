#!/usr/bin/env python3
"""Poll a CNB NPC dispatch until it leaves pending/running, then report the outcome.

The dispatch was created with POST /{repo}/-/npc/start, which returns a build
serial number (sn). The build log list is the only place that reports the
outcome, so this polls the log list and matches the sn.

Usage:
  python scripts/poll_cnb_npc.py <repo> <sn> [<sn> ...] [--interval 30] [--timeout 3600]

More than one sn may be given; each is tracked independently and the exit code
is 0 only when every dispatch ends in success.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cnb_npc_token import resolve_cnb_token  # noqa: E402

API = "https://api.cnb.cool"
# A dispatch that is still running is not a failure; only a final state is.
FINAL = {"success", "error", "canceled", "cancelled", "failed", "skipped"}


def fetch_logs(repo: str, token: str) -> list[dict]:
    url = f"{API}/{repo}/-/build/logs?page=1&page_size=30"
    req = urllib.request.Request(
        url, headers={"accept": "application/json", "Authorization": f"Bearer {token}"}
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    if isinstance(data, list):
        return data
    return data.get("items") or data.get("data") or []


def find(logs: list[dict], sn: str) -> dict | None:
    for row in logs:
        if row.get("sn") == sn:
            return row
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("sn", nargs="+", help="one or more dispatch sn values")
    ap.add_argument("--interval", type=int, default=30)
    ap.add_argument("--timeout", type=int, default=3600)
    args = ap.parse_args()
    sns = list(dict.fromkeys(args.sn))

    try:
        token = resolve_cnb_token()
    except RuntimeError as exc:
        print("token error:", exc, file=sys.stderr)
        return 3

    deadline = time.time() + args.timeout
    # One state per pending sn. A final state is recorded once and not re-fetched.
    final: dict[str, str] = {}
    seen: dict[str, str] = {}
    pending = set(sns)
    while time.time() < deadline and pending:
        try:
            logs = fetch_logs(args.repo, token)
        except (urllib.error.URLError, OSError, json.JSONDecodeError) as exc:
            print(f"[poll] transient error: {exc}", flush=True)
            time.sleep(args.interval)
            continue
        for sn in sorted(pending):
            row = find(logs, sn)
            if row is None:
                print(f"[poll] {sn} not in the log list yet", flush=True)
                continue
            status = str(row.get("status") or "")
            if status != seen.get(sn):
                seen[sn] = status
                print(f"[poll] {sn} status={status}", flush=True)
            if status in FINAL:
                final[sn] = status
                pending.discard(sn)
                print(json.dumps(row, ensure_ascii=False, indent=2), flush=True)
        if pending:
            time.sleep(args.interval)

    for sn in sorted(pending):
        print(f"[poll] {sn} timed out", flush=True)
    if pending:
        return 2
    return 0 if all(status == "success" for status in final.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
