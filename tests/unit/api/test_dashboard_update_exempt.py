"""Unit tests for the desktop Dashboard hot-update endpoints.

The shell calls ``GET /api/desktop/dashboard-manifest`` without credentials,
30 s after launch. These tests pin that contract: the JWT middleware must let
it through, a missing release must be a 404 (not an auth error), and a
published release must produce a manifest the shell's validator accepts.
"""

from __future__ import annotations

import hashlib
import zipfile
from pathlib import Path

import pytest
from tests.support.app import octop_client
from tests.support.auth import bootstrap_admin

from octop.infra.control.desktop.dashboard_release import write_release
from octop.infra.utils.paths import PathLayout


def _make_zip(tmp_path: Path) -> Path:
    archive = tmp_path / "bundle.zip"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("index.html", "<html></html>")
    return archive


@pytest.mark.asyncio
async def test_manifest_is_404_when_nothing_is_published(tmp_octop_home: Path) -> None:
    """A 404 is what the shell reads as "nothing to do" (§8)."""
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get("/api/desktop/dashboard-manifest?channel=stable")
        assert response.status_code == 404


@pytest.mark.asyncio
async def test_manifest_needs_no_credentials(tmp_octop_home: Path) -> None:
    """The check is armed before sign-in, so it must not demand a token.

    An auth wall here would be read by the shell as a failed check, which
    counts towards the cut-off and eventually suspends the automatic check.
    """
    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get("/api/desktop/dashboard-manifest?channel=stable")
        assert response.status_code == 404
        assert "AUTH_FAILED" not in response.text


@pytest.mark.asyncio
async def test_manifest_carries_version_contract_and_sha256(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    paths = PathLayout(root=tmp_octop_home)
    release = write_release(
        paths,
        version="0.4.3",
        contract_version=3,
        archive_source=_make_zip(tmp_path),
        published_at="2026-12-02T04:00:00Z",
    )

    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        response = await client.get("/api/desktop/dashboard-manifest?channel=stable&contract=3")
        assert response.status_code == 200
        body = response.json()
        assert body["version"] == "0.4.3"
        assert body["minContract"] == 3
        assert body["maxContract"] == 3
        assert body["zip"]["sha256"] == release.sha256
        assert body["zip"]["bytes"] == release.bytes
        # The shell only accepts https (or loopback in dev) — the URL has to be
        # absolute, built from the request.
        assert body["zip"]["url"].endswith("/api/desktop/dashboard-bundle/stable/0.4.3")


@pytest.mark.asyncio
async def test_the_bundle_is_downloadable_and_matches_the_manifest(
    tmp_octop_home: Path, tmp_path: Path
) -> None:
    paths = PathLayout(root=tmp_octop_home)
    release = write_release(
        paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path)
    )

    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home)
        body = (await client.get("/api/desktop/dashboard-manifest?channel=stable")).json()
        url = body["zip"]["url"]
        path = url.split("/", 3)[-1] if url.startswith("http") else url

        downloaded = await client.get(path)
        assert downloaded.status_code == 200
        assert hashlib.sha256(downloaded.content).hexdigest() == release.sha256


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

    The shell downloads the zip from the URL the manifest carries, so that URL
    has to carry the prefix too — otherwise the download 404s on the very
    deployment this feature exists for.
    """
    from tests.support.app import write_octop_config

    write_octop_config(tmp_octop_home, base_path="/videogen")
    paths = PathLayout(root=tmp_octop_home)
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))

    async with octop_client(tmp_octop_home) as (client, _srv):
        await bootstrap_admin(client, tmp_octop_home, prefix="/videogen")
        response = await client.get("/videogen/api/desktop/dashboard-manifest?channel=stable")
        assert response.status_code == 200
        url = response.json()["zip"]["url"]
        assert "/videogen/api/desktop/dashboard-bundle/stable/0.4.3" in url

        # And the prefixed URL actually serves the archive.
        path = url.split("/", 3)[-1]
        assert path.startswith("videogen/")
        downloaded = await client.get(f"/{path}")
        assert downloaded.status_code == 200
