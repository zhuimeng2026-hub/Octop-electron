#!/usr/bin/env python3
"""Push the download page to the CNB release repository.

    python3 scripts/cnb-release/push_readme.py --repo mengxa.com/ZHIYINGJIANG \
        --tag v1.6.0 --token "$CNB_TOKEN"

Updates README.md and README.en.md in the release repository and prints the
commit the default branch now points at.

CNB has no contents-write API (it exposes ``git/blobs`` for blobs and
``git/contents`` for reads, but no endpoint that creates a commit), so the
page is pushed with git: the repository is cloned, the files are written,
and the commit is pushed over HTTPS with the token.

The page is a template (REPO_README*.md) with {{TAG}}, {{VERSION}}, {{REPO}}
and {{CNB_WEB}} placeholders; they are rendered for the release being
published. The rendered page must mention this release's tag and must not
carry any other version or tag — a page still pointing at the previous
release would silently send users to old downloads.

Files are only committed when their content actually changed.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_FILES = ["REPO_README.md", "REPO_README.en.md"]
TARGET_NAMES = ["README.md", "README.en.md"]
COMMIT_MESSAGE = "docs: 更新客户端下载页"

# Where the release repository lives. Overridable so the test suite can
# drive the real script against a local repository instead of the network.
GIT_BASE = os.environ.get("CNB_GIT_BASE", "https://cnb.cool")

# A release tag (v1.6.0) and a bare version (1.6.0).
TAG_RE = re.compile(r"v\d+\.\d+(?:\.\d+)?")
VERSION_RE = re.compile(r"\d+\.\d+\.\d+")
PLACEHOLDER_RE = re.compile(r"\{\{[A-Z_]+\}\}")


def version_of(tag: str) -> str:
    """``v1.6.0`` -> ``1.6.0``."""
    match = re.match(r"v?(\d+\.\d+(?:\.\d+)?)", tag)
    if not match:
        raise SystemExit(f"cannot derive a version from the tag {tag!r}; pass --version")
    return match.group(1)


def render(text: str, *, web: str, repo: str, tag: str, version: str) -> str:
    """Fill the download-page template and refuse a page that still points
    somewhere else: a leftover tag or version would silently serve the
    previous release's downloads."""
    rendered = (
        text.replace("{{CNB_WEB}}", web)
        .replace("{{REPO}}", repo)
        .replace("{{TAG}}", tag)
        .replace("{{VERSION}}", version)
    )

    leftover = PLACEHOLDER_RE.findall(rendered)
    if leftover:
        raise SystemExit(
            f"the download page still has unfilled placeholders: {sorted(set(leftover))}"
        )
    if tag not in rendered:
        found = sorted(set(TAG_RE.findall(rendered)))
        raise SystemExit(
            f"the rendered download page does not mention {tag}"
            + (f" (it mentions: {found})" if found else "")
        )
    stale_tags = sorted({t for t in TAG_RE.findall(rendered) if t != tag})
    if stale_tags:
        raise SystemExit(
            f"the rendered download page still points at another release: {stale_tags}"
        )
    stale_versions = sorted({v for v in VERSION_RE.findall(rendered) if v != version})
    if stale_versions:
        raise SystemExit(
            f"the rendered download page still mentions another version: {stale_versions}"
        )
    return rendered


def _run(args: list[str], *, cwd: str | None = None) -> str:
    """Run a git command and return its stdout, or exit with the reason."""
    env = dict(os.environ)
    # Never let a credential helper or an ssh ask prompt hang the publish.
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GIT_ASKPASS"] = "echo"
    result = subprocess.run(
        args,
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        sys.stderr.write(result.stderr)
        raise SystemExit(f"git {args[0]} failed (exit {result.returncode})")
    return result.stdout.strip()


def _remote_url(repo: str, token: str) -> str:
    """The URL of the release repository.

    A remote CNB host needs the token in the userinfo part so the push needs
    no credential helper, and the slug is the path after the host. A local
    path (the test suite points the script at a local repository) is used
    as-is — there is no host and no slug there.
    """
    base = GIT_BASE.rstrip("/")
    if not base.startswith(("http://", "https://")):
        return base
    return base.replace("https://", f"https://cnb:{token}@", 1) + f"/{repo}.git"


def push_download_page(
    repo: str,
    token: str,
    tag: str,
    version: str,
    *,
    web: str = "https://cnb.cool",
    directory: str = HERE,
    branch: str | None = None,
) -> str:
    """Write the rendered download page into the repository and push it.

    Returns the commit SHA the branch points at after the push.
    """
    work_dir = tempfile.mkdtemp(prefix="octop-cnb-readme-")
    try:
        clone_url = _remote_url(repo, token)
        clone_args = ["git", "clone", "--quiet"]
        if clone_url.startswith(("http://", "https://")):
            clone_args += ["--depth", "1"]
        clone_args += [clone_url, work_dir]
        _run(clone_args)
        _run(["git", "config", "user.name", "octop-release-bot"], cwd=work_dir)
        _run(
            ["git", "config", "user.email", "release-bot@octop.local"],
            cwd=work_dir,
        )

        if branch:
            _run(["git", "checkout", "--quiet", branch], cwd=work_dir)

        changed = False
        for source_name, target in zip(DEFAULT_FILES, TARGET_NAMES, strict=True):
            source = os.path.join(directory, source_name)
            if not os.path.isfile(source):
                raise SystemExit(f"missing source file: {source}")
            with open(source, "rb") as handle:
                # Always publish LF: the page is pushed to another repository
                # verbatim, and a CRLF checkout would otherwise write CRLF there.
                template = handle.read().decode("utf-8").replace("\r\n", "\n")
            rendered = render(template, web=web, repo=repo, tag=tag, version=version)
            target_path = os.path.join(work_dir, target)
            existing = ""
            if os.path.isfile(target_path):
                with open(target_path, "rb") as handle:
                    existing = handle.read().decode("utf-8", "replace")
            # Compare line endings insensitively: a Windows checkout of the
            # template would otherwise look "changed" on every run and flip
            # the README back and forth between LF and CRLF.
            if existing.replace("\r\n", "\n") == rendered.replace("\r\n", "\n"):
                print(f"{target}: unchanged", file=sys.stderr)
                continue
            with open(target_path, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(rendered)
            print(f"{target}: updated", file=sys.stderr)
            changed = True

        if changed:
            _run(["git", "add", *TARGET_NAMES], cwd=work_dir)
            _run(["git", "commit", "--quiet", "-m", COMMIT_MESSAGE], cwd=work_dir)
            _run(["git", "push", "--quiet", "origin", "HEAD"], cwd=work_dir)
            print("pushed the download page", file=sys.stderr)
        else:
            print("the download page is already up to date", file=sys.stderr)

        return _run(["git", "rev-parse", "HEAD"], cwd=work_dir)
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="CNB repo slug (owner/repo)")
    parser.add_argument(
        "--tag",
        required=True,
        help="release tag the download page must point at, e.g. v1.6.0",
    )
    parser.add_argument(
        "--version",
        default="",
        help="product version used in the asset names (default: derived from --tag)",
    )
    parser.add_argument(
        "--web-base",
        default="https://cnb.cool",
        help="base URL the download links point at (default: https://cnb.cool)",
    )
    parser.add_argument(
        "--token",
        default="",
        help="CNB access token (default: $CNB_TOKEN or ~/.cnb_token)",
    )
    parser.add_argument("--branch", default="", help="branch to push (default: the repo default)")
    parser.add_argument("--dir", default=HERE, help="directory holding the README sources")
    args = parser.parse_args()

    token = args.token or os.environ.get("CNB_TOKEN", "").strip()
    if not token:
        path = os.path.expanduser("~/.cnb_token")
        if os.path.isfile(path):
            with open(path, encoding="utf-8", errors="replace") as handle:
                token = handle.read().strip()
            if token.startswith("cnb:"):
                token = token[4:]
    if not token:
        raise SystemExit("no token: pass --token, set CNB_TOKEN, or write it to ~/.cnb_token")

    version = args.version or version_of(args.tag)
    sha = push_download_page(
        args.repo,
        token,
        args.tag,
        version,
        web=args.web_base,
        directory=args.dir,
        branch=args.branch or None,
    )
    print(sha)
    return 0


if __name__ == "__main__":
    sys.exit(main())
