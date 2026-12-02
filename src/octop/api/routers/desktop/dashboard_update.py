"""Dashboard hot-update manifest for the desktop shell.

``GET /api/desktop/dashboard-manifest`` answers "is there a newer Dashboard
bundle, and where do I get it" (§5 of ``docs/desktop-dashboard-hot-update.md``).

Both endpoints here are deliberately unauthenticated: the shell arms the check
30 s after launch, possibly before the user has signed in, so it carries no
token — and a bundle is public build output, not user data. The paths are
listed in ``api/deps.py`` so the JWT middleware lets them through, and in the
setup lockdown's open list so a fresh install is not answered with 503.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse

from octop.infra.control.desktop.dashboard_release import (
    DEFAULT_CHANNEL,
    read_release,
)
from octop.infra.utils.paths import PathLayout

router = APIRouter()


def _bundle_url(request: Request, channel: str, version: str) -> str:
    """Absolute URL of the bundle archive, built from the incoming request.

    The shell refuses a relative URL (``manifest.ts`` keeps only ``https:`` plus
    the loopback exceptions), so the manifest has to carry a full address. It is
    derived from the request rather than configured because the production
    backend is mounted under a sub-path (``/videogen``): ``request.base_url``
    carries that prefix, a hard-coded origin would not, and the download would
    then 404 on the very deployment this feature exists for.
    """
    base = str(request.base_url).rstrip("/")
    return f"{base}/api/desktop/dashboard-bundle/{channel}/{version}"


@router.get("/desktop/dashboard-manifest", summary="Dashboard bundle manifest")
async def get_dashboard_manifest(
    request: Request,
    channel: str = Query(DEFAULT_CHANNEL, description="Release channel, e.g. `stable`"),
    platform: str = Query("", description="`win32-x64`-style token; recorded, not enforced"),
    contract: int = Query(0, description="IPC contract version the shell runs"),
    current: str | None = Query(None, description="Version already active on the shell"),
) -> dict[str, object]:
    """Describe the published Dashboard bundle for *channel*.

    Unauthenticated on purpose: the shell checks for a new front-end 30 s after
    launch, before anyone has signed in.

    Answers 404 when nothing is published — the shell reads that as "nothing to
    do" and skips the check silently (§8). A 200 with an empty manifest would
    look like a broken publish to the shell's validator instead, which counts it
    as a failure and eventually suspends the automatic check.

    The response carries the version, the contract range the bundle was built
    against, and an absolute `zip.url` plus the archive's sha256.
    """
    paths = PathLayout.from_env()
    release = read_release(paths, channel=channel)
    if release is None:
        raise HTTPException(status_code=404, detail="No dashboard release published")
    return release.as_manifest(_bundle_url(request, release.channel, release.version))


@router.get("/desktop/dashboard-bundle/{channel}/{version}", summary="Download a Dashboard bundle")
async def get_dashboard_bundle(channel: str, version: str) -> FileResponse:
    """Serve the published bundle archive for *channel* / *version*.

    The shell downloads whatever URL the manifest hands it, so this has to be
    reachable without credentials too. The response is `no-store` — a cached
    bundle whose bytes no longer match the manifest's sha256 is discarded by the
    shell, which then counts as a failed check.
    """
    paths = PathLayout.from_env()
    release = read_release(paths, channel=channel)
    if release is None or release.version != version:
        raise HTTPException(status_code=404, detail="No such dashboard bundle")
    return FileResponse(
        release.archive,
        media_type="application/zip",
        filename=release.archive.name,
        headers={
            "Cache-Control": "no-store",
            "X-Dashboard-Sha256": release.sha256,
        },
    )
