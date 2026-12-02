"""Dashboard hot-update manifest for the desktop shell.

``GET /api/desktop/dashboard-manifest`` answers "is there a newer Dashboard
bundle, and where do I get it" (§5 of
``docs/desktop-dashboard-hot-update.md``). The shell calls it without an
``Authorization`` header — the check is fired 30 s after launch, possibly
before the user has signed in, and a bundle is not user data — so this
endpoint is deliberately unauthenticated.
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

    The shell refuses a relative URL (it only allows `https:` plus the
    loopback exceptions), so the manifest has to carry a full address. Deriving
    it from the request keeps the backend reachable on whatever host the
    deployment uses — including a reverse proxy in front of it.
    """
    base = str(request.base_url).rstrip("/")
    return f"{base}/api/desktop/dashboard-bundle/{channel}/{version}"


@router.get("/desktop/dashboard-manifest")
async def get_dashboard_manifest(
    request: Request,
    channel: str = Query(DEFAULT_CHANNEL),
    platform: str = Query("", description="`win32-x64`-style token; recorded, not enforced"),
    contract: int = Query(0, description="IPC contract version the shell runs"),
    current: str | None = Query(None, description="Version already active on the shell"),
) -> dict[str, object]:
    """Describe the published Dashboard bundle for *channel*.

    Answers 404 when nothing is published: the shell treats a 404 as "nothing
    to do" and skips the check silently (§8). A 200 with an empty manifest
    would instead look like a broken publish to the shell's validator, which
    counts it as a failure and eventually suspends the automatic check.
    """
    paths = PathLayout.from_env()
    release = read_release(paths, channel=channel)
    if release is None:
        raise HTTPException(status_code=404, detail="No dashboard release published")
    return release.as_manifest(_bundle_url(request, release.channel, release.version))


@router.get("/desktop/dashboard-bundle/{channel}/{version}")
async def get_dashboard_bundle(channel: str, version: str) -> FileResponse:
    """Serve the published bundle archive.

    The shell downloads the zip from the URL the manifest carries, so this has
    to be reachable without credentials too.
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
