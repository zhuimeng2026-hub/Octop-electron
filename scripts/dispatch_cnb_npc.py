#!/usr/bin/env python3
"""Dispatch a CNB NPC job and wait for the build to finish.

POST /{repo}/-/npc/start triggers the NPC on the given branch and returns a
build serial number. The build log list is the only place that reports the
outcome, so this polls it by sn.

The token is read from the credential file rather than hardcoded: the CNB
tokens in this setup expire, and a stale one fails with
`401 {"errcode":10008,"errmsg":"The task will not run because the credentials
have expired."}` — which reads like a permission problem but is not.

Usage:
  python scripts/dispatch_cnb_npc.py <repo> <branch> <body.md> [--title T] [--wait]
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import pathlib
import re
import time
import urllib.error
import urllib.request

API = "https://api.cnb.cool"
CRED_FILE = pathlib.Path.home() / ".ssh" / "cnb.cool.txt"
TOKEN_NAME = "octop-electron-three-git-repo-npc-start"
FINAL = {"success", "error", "canceled", "cancelled", "failed", "skipped"}


def read_token(path: pathlib.Path = CRED_FILE, name: str = TOKEN_NAME) -> str:
    """Find the token by its label in the credential file.

    The file holds several blocks in a three-line format (label / username /
    token) with Chinese remarks between them, so the token has to be located
    by its label and then the first ``Token:`` line after it. Grepping for
    ``Token:`` with a fixed offset lands on the wrong block.
    """
    if not path.exists():
        raise SystemExit(f"credential file not found: {path}")
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    for index, line in enumerate(lines):
        if name not in line:
            continue
        for candidate in lines[index : index + 12]:
            match = re.match(r"^\s*Token\s*[:：]\s*(\S+)\s*$", candidate, re.IGNORECASE)
            if match:
                return match.group(1)
    raise SystemExit(f"token {name!r} not found in {path}")


def dispatch(repo: str, branch: str, body: str, title: str, token: str) -> dict:
    payload = {
        "npc": "@CodeBuddy",
        "userPrompt": body,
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
    req = urllib.request.Request(
        url, headers={"accept": "application/json", "Authorization": f"Bearer {token}"}
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = json.loads(resp.read().decode("utf-8", "replace"))
    rows = data if isinstance(data, list) else (data.get("data") or data.get("items") or [])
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

    token = os.environ.get("CNB_TOKEN") or read_token()
    body = pathlib.Path(args.body).read_text(encoding="utf-8")
    title = args.title or f"[CNB dispatch] {args.repo} {args.branch}"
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
