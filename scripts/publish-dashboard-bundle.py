#!/usr/bin/env python3
"""Publish a Dashboard hot-update bundle for the desktop shell.

Takes a built Dashboard tree (``src/octop/dashboard``), packs it into a zip the
shell can activate, computes the sha256 and writes ``release.json`` next to the
archive — the pair the manifest endpoint serves.

Why a script instead of a hand-written descriptor: the shell verifies the
archive's sha256 before activating anything, so a descriptor typed by hand is a
descriptor that will eventually disagree with the bytes and get every bundle
discarded. Here the digest is computed from the archive that was just written.

Usage::

    python3 scripts/publish-dashboard-bundle.py
    python3 scripts/publish-dashboard-bundle.py --version 1.5.5
    python3 scripts/publish-dashboard-bundle.py --dry-run
    python3 scripts/publish-dashboard-bundle.py --root /srv/octop

The version must be **higher** than what the shells already run: the shell
compares versions and does nothing at all when the manifest is not newer (§5).

The version comes from ``build-info.json`` — the file the build writes and the
shell re-checks after extraction. ``--version`` is only an assertion: pass it to
confirm the tree you are about to publish is the one you meant to, and the
script fails when the two disagree. Do not let ``pyproject.toml`` be a second
source of truth here: the Python package version and the dashboard build version
are separate series (``1.5.4`` vs ``0.1.0``), so a default read from it would
fail on a perfectly valid tree.

The tree's ``index.html`` must reference its assets from the root (``/assets/…``).
The shell resolves ``octop://app/<pathname>`` against the dashboard directory
verbatim, so a tree built with a deployment prefix (``BASE_URL=/videogen/``)
activates fine and then renders a blank window — see ``_asset_base``.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DASHBOARD = REPO_ROOT / "src" / "octop" / "dashboard"


def _build_info(tree: Path) -> dict[str, object]:
    """``build-info.json`` the dashboard build drops next to ``index.html``."""
    path = tree / "build-info.json"
    if not path.is_file():
        raise SystemExit(
            f"missing {path} — the dashboard was never built, or was built by an old "
            "vite config. Run `npm run build` in dashboard/ first."
        )
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"{path} is not valid JSON: {exc}") from exc
    if not isinstance(payload, dict):
        raise SystemExit(f"{path} must hold a JSON object")
    return payload


def _asset_base(tree: Path) -> str:
    """The base path the built ``index.html`` bakes into its asset references.

    The shell serves the Dashboard from ``octop://app/`` and maps
    ``octop://app/<pathname>`` straight onto the dashboard directory
    (``main/index.ts`` → ``registerProtocol`` → ``resolveDashboardFile``). It
    knows nothing about any deployment prefix, so the bundle it loads must
    reference its assets at the root (``/assets/...``).

    A bundle built with a sub-path base (``BASE_URL=/videogen/``) references
    ``/videogen/assets/...``; the shell then looks for
    ``<dashboardDir>/videogen/assets/...``, finds nothing, and the window comes
    up blank — after the bundle was downloaded, verified and *activated*. That
    failure is silent, so it is caught here instead.

    The base is read off the reference the way the shell will read it: the
    shell resolves ``octop://app/<pathname>`` against the dashboard **root**,
    so a bundle is loadable exactly when its references resolve there.

    * ``/assets/app.js`` → ``<tree>/assets/app.js`` exists → base ``/``
    * ``/videogen/assets/app.js`` → ``<tree>/videogen/assets/app.js`` missing
      → base ``/videogen`` (and the shell would find nothing)

    A prefixed build is broken in three ways: the asset never resolves, the
    bundle's ``BASE_PATH`` makes it call ``/videogen/api/…`` — which the shell
    does not proxy, it only proxies ``/api/…`` — and the service worker and
    PWA manifest are scoped under the prefix as well. The first one is the
    one that shows up as a blank window, and it is the one read here.

    Vite adds the base to the references without moving any file, so a
    prefixed build has ``/videogen/assets/…`` over a root-level ``assets/``.
    A tree whose files *were* moved under the prefix would resolve at the root
    and pass — it cannot come out of a vite build (``base`` never changes the
    output layout, only the URLs written into the HTML), so the guard does not
    weaken itself for that shape.
    """
    html = (tree / "index.html").read_text(encoding="utf-8", errors="replace")
    for ref in re.findall(r'(?:src|href)="([^"]+)"', html):
        if not ref or ref.startswith(("http://", "https://", "data:", "//", "#")):
            continue
        path = ref.split("?", 1)[0].split("#", 1)[0]
        if not path.startswith("/"):
            # A relative reference resolves against the directory itself.
            return "./"
        segments = [s for s in path.split("/") if s]
        if not segments:
            continue
        if (tree / path.lstrip("/")).is_file():
            # Resolves against the dashboard root — the shell will find it too.
            return "/"
        if len(segments) >= 2:
            # Points at a directory this tree does not have: the shell would
            # look for the same missing file (``/videogen/assets/…``). A
            # single-segment reference (a favicon, a manifest) is skipped —
            # a build need not emit one, so it proves nothing either way.
            return "/" + str(segments[0])
    return "/"


def _pack(tree: Path, out_dir: Path, version: str) -> Path:
    """Zip *tree* with ``index.html`` at the archive root."""
    out_dir.mkdir(parents=True, exist_ok=True)
    archive = out_dir / f"dashboard-{version}.zip"
    tmp = archive.with_suffix(".zip.part")
    tmp.unlink(missing_ok=True)
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(tree.rglob("*")):
            if path.is_dir():
                continue
            zf.write(path, path.relative_to(tree).as_posix())
    tmp.replace(archive)
    return archive


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--version",
        default=None,
        help="assert the built version matches (default: use build-info.json as-is)",
    )
    parser.add_argument("--channel", default="stable", help="release channel (default: stable)")
    parser.add_argument("--tree", type=Path, default=DEFAULT_DASHBOARD, help="built dashboard tree")
    parser.add_argument(
        "--root", type=Path, default=None, help="OCTOP_HOME (default: $OCTOP_HOME or ~/.octop)"
    )
    parser.add_argument("--notes", default=None, help="release note shown by the shell")
    parser.add_argument(
        "--dry-run", action="store_true", help="build the zip and report, do not publish"
    )
    args = parser.parse_args(argv)

    if not (args.tree / "index.html").is_file():
        raise SystemExit(f"{args.tree}/index.html is missing — nothing to publish")

    base = _asset_base(args.tree)
    if base != "/":
        raise SystemExit(
            f"the built dashboard references its assets at {base!r}, not at the root. "
            "The shell serves the Dashboard from octop://app/ and maps that path "
            "straight onto the dashboard directory, so a bundle built with a "
            "sub-path base would download, verify and activate successfully and "
            "then render a blank window (its /api calls would not be proxied "
            "either). Rebuild with BASE_URL unset (base '/') — "
            "`powershell -File scripts\\build-exe.ps1 -NoDashboard` — the same way the "
            "desktop package builds its bundled copy."
        )

    build_info = _build_info(args.tree)
    contract = build_info.get("contractVersion")
    if not isinstance(contract, int) or isinstance(contract, bool):
        raise SystemExit(f"build-info.json carries no integer contractVersion: {build_info!r}")

    # build-info.json is the only source of truth: the shell re-checks it after
    # extraction, so a bundle that claims a different version gets discarded.
    built_version = str(build_info.get("version") or "").strip()
    if not built_version:
        raise SystemExit(f"{args.tree}/build-info.json carries no version: {build_info!r}")
    if args.version and args.version.strip() != built_version:
        raise SystemExit(
            f"--version {args.version} disagrees with build-info.json ({built_version}). "
            "Rebuild with OCTOP_BUILD_VERSION set, or drop --version."
        )
    version = built_version

    if args.root is not None:
        root = args.root
    else:
        import os

        root = Path(os.environ.get("OCTOP_HOME", "") or Path.home() / ".octop").expanduser()

    sys.path.insert(0, str(REPO_ROOT / "src"))
    from octop.infra.control.desktop.dashboard_release import (  # noqa: PLC0415
        DashboardReleaseError,
        write_release,
    )
    from octop.infra.utils.paths import PathLayout  # noqa: PLC0415

    out_dir = root / "dashboard-releases" / args.channel
    archive = _pack(args.tree, out_dir, version)
    print(f"packed  {args.tree} -> {archive} ({archive.stat().st_size} bytes)")

    if args.dry_run:
        print(f"dry run: version={version} contractVersion={contract} channel={args.channel}")
        return 0

    try:
        release = write_release(
            PathLayout(root=root),
            version=version,
            contract_version=contract,
            archive_source=archive,
            channel=args.channel,
            notes=args.notes,
        )
    except DashboardReleaseError as exc:
        raise SystemExit(str(exc)) from exc

    print(f"published channel={release.channel} version={release.version} sha256={release.sha256}")
    print(f"descriptor {release.archive.parent / 'release.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
