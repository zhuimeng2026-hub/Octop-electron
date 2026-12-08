"""Smoke test for the CNB release scripts.

Checks the parts that do NOT need the network or a token:
  * the asset selection rules (5 GB limit, platform filter);
  * the release-notes rendering with CNB download links;
  * the download-page template rendering and its stale-tag guard.

Run: python3 scripts/cnb-release/test_cnb_release.py
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from assets import CNB_ATTACHMENT_LIMIT_MB, select  # noqa: E402
from push_readme import render, version_of  # noqa: E402
from release_notes import build  # noqa: E402

failures: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  PASS  {name}")
    else:
        print(f"  FAIL  {name}{(' — ' + detail) if detail else ''}")
        failures.append(name)


def test_asset_limits() -> None:
    print("asset selection")
    check("limit is 5 GB", CNB_ATTACHMENT_LIMIT_MB == 5120, str(CNB_ATTACHMENT_LIMIT_MB))

    big = {"name": "Octop-desktop-windows-amd64-1.6.0.zip", "size": 1200 * 1024 * 1024}
    small = {"name": "Octop-video-components-1.6.0.zip", "size": 50 * 1024 * 1024}
    slim = {"name": "Octop-desktop-slim-windows-amd64-1.6.0.exe", "size": 20 * 1024 * 1024}
    wheel = {"name": "octop-1.6.0-py3-none-any.whl", "size": 5 * 1024 * 1024}
    mac = {"name": "Octop-desktop-darwin-arm64-1.6.0.dmg", "size": 100 * 1024 * 1024}

    on, off = select([big, small, slim, wheel, mac], "windows")
    names = {a["name"] for a in on}
    check("the 1.2 GB green package is uploaded", big["name"] in names)
    check("the components are uploaded", small["name"] in names)
    check("the slim build is not uploaded", slim["name"] not in names)
    check("the wheel is not uploaded", wheel["name"] not in names)
    check("the macOS build is not uploaded (windows round)", mac["name"] not in names)
    check("nothing overflows to the external-link list", off == [], str(off))

    on_all, _ = select([big, small, slim, wheel, mac], "all")
    check(
        "platform=all keeps every platform",
        {a["name"] for a in on_all} == {big["name"], small["name"], mac["name"]},
    )


def test_release_notes() -> None:
    print("release notes")
    release = {
        "body": "upstream body",
        "assets": [
            {
                "name": "Octop-desktop-windows-amd64-1.6.0.zip",
                "size": 1200 * 1024 * 1024,
                "browser_download_url": "https://github.com/x/y/releases/download/v1.6.0/f.zip",
            },
            {
                "name": "Octop-video-components-1.6.0.zip",
                "size": 50 * 1024 * 1024,
                "browser_download_url": "https://github.com/x/y/releases/download/v1.6.0/c.zip",
            },
        ],
    }
    notes = build(release, "owner/repo", "v1.6.0", "windows")
    check(
        "the client links to cnb.cool",
        "https://cnb.cool/mengxa.com/ZHIYINGJIANG/-/releases/download/v1.6.0/"
        "Octop-desktop-windows-amd64-1.6.0.zip" in notes,
        notes[:400],
    )
    check("the components link to cnb.cool", "Octop-video-components-1.6.0.zip" in notes)
    check("no gitee link survives", "gitee" not in notes.lower())
    check("no GitHub link survives", "github.com" not in notes.lower())


def test_download_page() -> None:
    print("download page")
    template = (
        "# 下载\n"
        "[Windows]({{CNB_WEB}}/{{REPO}}/-/releases/download/{{TAG}}/"
        "Octop-desktop-windows-amd64-{{VERSION}}.zip)\n"
        "见 [Releases]({{CNB_WEB}}/{{REPO}}/-/releases)\n"
    )
    rendered = render(
        template,
        web="https://cnb.cool",
        repo="mengxa.com/ZHIYINGJIANG",
        tag="v1.6.0",
        version="1.6.0",
    )
    check("the placeholder is filled", "{{" not in rendered, rendered)
    check("the link points at cnb.cool", "https://cnb.cool/mengxa.com/ZHIYINGJIANG" in rendered)

    # A page that still points at the previous release must be refused.
    stale = template.replace("{{TAG}}", "v1.5.0")
    try:
        render(
            stale,
            web="https://cnb.cool",
            repo="mengxa.com/ZHIYINGJIANG",
            tag="v1.6.0",
            version="1.6.0",
        )
        check("a stale tag is refused", False, "no error raised")
    except SystemExit:
        check("a stale tag is refused", True)

    check("the version comes from the tag", version_of("v1.6.0") == "1.6.0")


def main() -> int:
    test_asset_limits()
    test_release_notes()
    test_download_page()
    print()
    if failures:
        print(f"FAILED: {len(failures)} check(s): {failures}")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
