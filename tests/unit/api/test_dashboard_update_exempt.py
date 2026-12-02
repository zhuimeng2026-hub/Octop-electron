"""Unit tests for the desktop Dashboard hot-update endpoints.

The shell calls ``GET /api/desktop/dashboard-manifest`` without credentials,
30 s after launch and possibly before the first admin exists. These tests pin
that contract: the JWT middleware must let it through, a missing release must
be a 404 (not an auth error), and a published release must produce a manifest
the shell's validator accepts — including under a ``/videogen`` deployment.
"""

from __future__ import annotations

import hashlib
import zipfile
from pathlib import Path

import pytest
from tests.support.app import octop_client, write_octop_config
from tests.support.auth import bootstrap_admin

from octop.infra.control.desktop.dashboard_release import write_release
from octop.infra.utils.paths import PathLayout

MANIFEST = "/api/desktop/dashboard-manifest"


def _make_zip(tmp_path: Path) -> Path:
    archive = tmp_path / "bundle.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("index.html", "<!doctype html><title>hot</title>")
    return archive


def _publish(home: Path, tmp_path: Path, version: str = "0.4.3", contract: int = 3):
    return write_release(
        PathLayout(root=home),
        version=version,
        contract_version=contract,
        archive_source=_make_zip(tmp_path),
        published_at="2026-12-02T04:00:00Z",
    )


@pytest.mark.asyncio
async def test_manifest_is_404_when_nothing_is_published(tmp_octop_home: Path) -> None:
    """A 404 is what the shell reads as "nothing to do" (§8)."""
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get(f"{MANIFEST}?channel=stable")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_manifest_needs_no_credentials(tmp_octop_home: Path, tmp_path: Path) -> None:
    """The check is armed before sign-in, so it must not demand a token."""
    _publish(tmp_octop_home, tmp_path)
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get(f"{MANIFEST}?channel=stable&contract=3")
    assert response.status_code == 200
    assert response.json()["version"] == "0.4.3"


@pytest.mark.asyncio
async def test_manifest_is_open_before_the_first_admin_exists(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    """A fresh install must not answer 503 — that reads as a failed check.

    Two failed checks suspend the automatic check, so a bundle published before
    the wizard completes would otherwise never reach the very users installing.
    """
    _publish(tmp_octop_home, tmp_path)
    async with octop_client(tmp_octop_home) as (client, _srv):
        response = await client.get(f"{MANIFEST}?channel=stable&contract=3")
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_manifest_carries_version_contract_and_sha256(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    release = _publish(tmp_octop_home, tmp_path)
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get(f"{MANIFEST}?channel=stable&contract=3")

    body = response.json()
    assert body["version"] == "0.4.3"
    assert body["minContract"] == 3
    assert body["maxContract"] == 3
    assert body["zip"]["sha256"] == release.sha256
    assert body["zip"]["bytes"] == release.bytes
    # The shell only accepts https (or loopback in dev) — the URL must be absolute.
    assert body["zip"]["url"].startswith("http")
    assert body["zip"]["url"].endswith("/api/desktop/dashboard-bundle/stable/0.4.3")


@pytest.mark.asyncio
async def test_the_bundle_is_downloadable_and_matches_the_manifest(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    release = _publish(tmp_octop_home, tmp_path)
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        body = (await client.get(f"{MANIFEST}?channel=stable")).json()
        downloaded = await client.get("/api/desktop/dashboard-bundle/stable/0.4.3")

    assert downloaded.status_code == 200
    assert downloaded.headers["cache-control"] == "no-store"
    assert downloaded.headers["x-dashboard-sha256"] == release.sha256
    assert hashlib.sha256(downloaded.content).hexdigest() == body["zip"]["sha256"]


@pytest.mark.asyncio
async def test_an_unknown_bundle_version_is_404(tmp_octop_home: Path) -> None:
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get("/api/desktop/dashboard-bundle/stable/9.9.9")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_the_bundle_url_keeps_the_deployment_prefix(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    """The production backend is mounted under ``/videogen``.

    The shell downloads whatever URL the manifest carries, so that URL has to
    carry the prefix too — otherwise the download 404s on the very deployment
    this feature exists for.
    """
    write_octop_config(tmp_octop_home, base_path="/videogen")
    _publish(tmp_octop_home, tmp_path)

    async with octop_client(tmp_octop_home, base_path="/videogen") as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home, prefix="/videogen")
        response = await client.get(f"/videogen{MANIFEST}?channel=stable&contract=3")
        assert response.status_code == 200
        url = response.json()["zip"]["url"]
        assert "/videogen/api/desktop/dashboard-bundle/stable/0.4.3" in url

        # And the prefixed URL actually serves the archive.
        path = url.split("/", 3)[-1]
        assert path.startswith("videogen/")
        downloaded = await client.get(f"/{path}")
    assert downloaded.status_code == 200
