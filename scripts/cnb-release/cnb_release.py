#!/usr/bin/env python3
"""CNB release operations behind one CLI.

The bash scripts drive the CNB OpenAPI through this module so the API
details live in one place:

    cnb_release.py --repo mengxa.com/ZHIYINGJIANG --tag v1.6.0 \
        --token "$CNB_TOKEN" --action get
    cnb_release.py ... --action create --body "$notes" --target main
    cnb_release.py ... --release-id 42 --action upload \
        --file dist/app.zip --name app.zip --size 123456 --overwrite true

``--action get`` prints the release JSON (empty object when there is none),
``--action target`` prints the branch to use as ``target_commitish``, and
``--action upload`` uploads one file. The other actions print nothing and
only signal failure through the exit code.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cnb_api import (  # noqa: E402
    CnbError,
    create_release,
    get_release_by_tag,
    list_assets,
    resolve_target_commitish,
    update_release_body,
    upload_asset,
)


def _token(args: argparse.Namespace) -> str:
    if args.token:
        return args.token
    token = os.environ.get("CNB_TOKEN", "").strip()
    if token:
        return token
    path = os.path.expanduser("~/.cnb_token")
    if os.path.exists(path):
        # The file holds "cnb:<token>" — the password part is the bearer token.
        with open(path, encoding="utf-8", errors="replace") as handle:
            raw = handle.read().strip()
        if raw.startswith("cnb:"):
            raw = raw[4:]
        if raw:
            return raw
    raise SystemExit("no CNB token: pass --token, set CNB_TOKEN, or write it to ~/.cnb_token")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="CNB repo slug (owner/repo)")
    parser.add_argument("--token", default="", help="CNB access token")
    parser.add_argument(
        "--action",
        required=True,
        choices=["get", "create", "update", "target", "upload", "assets"],
    )
    parser.add_argument("--tag", default="", help="release tag")
    parser.add_argument("--release-id", default="", help="release id")
    parser.add_argument("--body", default="", help="release description")
    parser.add_argument("--target", default="", help="target_commitish for create")
    parser.add_argument("--file", default="", help="file to upload")
    parser.add_argument("--name", default="", help="attachment name")
    parser.add_argument("--size", default="0", help="attachment size in bytes")
    parser.add_argument(
        "--overwrite", default="true", help="overwrite an attachment of the same name"
    )
    args = parser.parse_args()

    token = _token(args)

    try:
        if args.action == "get":
            release = get_release_by_tag(args.repo, args.tag, token)
            json.dump(release or {}, sys.stdout, ensure_ascii=False)
            return 0
        if args.action == "target":
            sys.stdout.write(resolve_target_commitish(args.repo, token))
            return 0
        if args.action == "create":
            release = create_release(
                args.repo,
                args.tag,
                args.body,
                token,
                target_commitish=args.target or None,
            )
            json.dump(release, sys.stdout, ensure_ascii=False)
            return 0
        if args.action == "update":
            update_release_body(args.repo, args.release_id, args.body, token)
            return 0
        if args.action == "assets":
            for asset in list_assets(args.repo, args.release_id, token):
                print(f"{asset.get('name', '')}\t{asset.get('size', 0)}")
            return 0
        if args.action == "upload":
            size = int(args.size)
            if size <= 0:
                raise SystemExit("--size must be the real byte count (CNB checks it)")
            upload_asset(
                args.repo,
                args.release_id,
                args.file,
                args.name or os.path.basename(args.file),
                size,
                token,
                overwrite=args.overwrite.lower() not in ("false", "0", "no"),
            )
            print(f"  uploaded {args.name or os.path.basename(args.file)}")
            return 0
    except CnbError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1

    raise SystemExit(f"unhandled action: {args.action}")


if __name__ == "__main__":
    sys.exit(main())
