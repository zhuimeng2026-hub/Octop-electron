#!/usr/bin/env python3
"""Dispatch a CNB NPC job and wait for the build to finish.

POST /{repo}/-/npc/start triggers the NPC on the given branch and returns a
build serial number. The build log list is the only place that reports the
outcome, so this polls it by sn.

Usage:
  python scripts/dispatch_cnb_npc.py <repo> <branch> <body.md> [--title T] [--wait]
"""
from __future__ import annotations

import argparse
import base64
import json
import pathlib
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from cnb_npc_token import resolve_cnb_token  # noqa: E402

API = "https://api.cnb.cool"
FINAL = {"success", "error", "canceled", "cancelled", "failed", "skipped"}


def dispatch(repo: str, branch: str, body: str, title: str, token: str) -> dict:
    payload = {
        "npc": "@CodeBuddy",
        "userPrompt": body,
        # The API reads the prompt from either field; sending both keeps the
        # request compatible with the bot's current expectation.
        "body": body,
        "branch": branch,
        "title": title,
        "workMode": True,
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    cred = base64.b64encode(("cnb:" + token).encode()).decode()
    req = urllib.request.Request(
        f"{API}/{repo}/-/npc/start",
        data=raw,
        headers={
            "accept": "application/json",
            "Content-Type": "application/json",
            "Authorization": "Basic " + cred,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def status_of(repo: str, sn: str, token: str) -> str | None:
    url = f"{API}/{repo}/-/build/logs?page=1&page_size=30"
    req = urllib.request.Request(url, headers={"accept": "application/json",
                                               "Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    rows = data if isinstance(data, list) else (data.get("items") or data.get("data") or [])
    for row in rows:
        if row.get("sn") == sn:
            return str(row.get("status") or "")
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("branch")
    ap.add_argument("body")
    ap.add_argument("--title", default="")
    ap.add_argument("--wait", action="store_true")
    ap.add_argument("--interval", type=int, default=30)
    ap.add_argument("--timeout", type=int, default=2700)
    args = ap.parse_args()

    body = pathlib.Path(args.body).read_text(encoding="utf-8")
    title = args.title or f"[CNB dispatch] {args.repo} {args.branch}"
    try:
        token = resolve_cnb_token()
    except RuntimeError as exc:
        print("token error:", exc, file=sys.stderr)
        return 3
    try:
        result = dispatch(args.repo, args.branch, body, title, token)
    except urllib.error.HTTPError as exc:
        print("dispatch failed:", exc.code, exc.read().decode("utf-8", "replace")[:600])
        return 1
    sn = result.get("sn") or ""
    print(json.dumps(result, ensure_ascii=False))
    if not args.wait:
        return 0
    deadline = time.time() + args.timeout
    seen = None
    while time.time() < deadline:
        try:
            st = status_of(args.repo, sn, token)
        except (urllib.error.URLError, OSError, json.JSONDecodeError) as exc:
            print(f"[poll] transient error: {exc}", flush=True)
            time.sleep(args.interval)
            continue
        if st and st != seen:
            seen = st
            print(f"[poll] status={st}", flush=True)
        if st in FINAL:
            return 0 if st == "success" else 1
        time.sleep(args.interval)
    print("[poll] timed out")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
