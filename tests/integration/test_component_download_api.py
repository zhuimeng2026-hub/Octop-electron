"""tests/integration/test_component_download_api.py"""

from __future__ import annotations

from octop.api.routers.providers import (
    COMPONENT_DOWNLOAD_TOKEN_SETTINGS_KEY,
    COMPONENT_MANIFEST_URL_SETTINGS_KEY,
    REMOTION_MANIFEST_URL_SETTINGS_KEY,
    RUNTIME_MANIFEST_URL_SETTINGS_KEY,
)


async def test_component_download_hands_out_the_stored_coordinates(env):
    """GET /providers/component-download gives the shell the live catalog URL
    and repository token, so an operator can repoint a fleet without a rebuild.
    """
    c, srv, auth = env

    # Nothing configured yet: the route says so instead of guessing.
    missing = await c.get("/api/providers/component-download", headers=auth)
    assert missing.status_code == 404

    srv.services.settings_repo.set(
        COMPONENT_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/git/raw/main/release-manifest.json",
    )
    srv.services.settings_repo.set(
        REMOTION_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
    )
    srv.services.settings_repo.set(
        RUNTIME_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/releases/download/runtime-shards-1.4.0/manifest.json",
    )
    srv.services.settings_repo.set(COMPONENT_DOWNLOAD_TOKEN_SETTINGS_KEY, "cnb-secret")

    r = await c.get("/api/providers/component-download", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["manifest_url"] == (
        "https://api.cnb.cool/org/repo/-/git/raw/main/release-manifest.json"
    )
    assert body["remotion_manifest_url"] == (
        "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json"
    )
    assert body["runtime_manifest_url"] == (
        "https://api.cnb.cool/org/repo/-/releases/download/runtime-shards-1.4.0/manifest.json"
    )
    assert body["token"] == "cnb-secret"


async def test_component_download_token_is_optional(env):
    """A public repository needs no token; the field is present but empty."""
    c, srv, auth = env
    srv.services.settings_repo.set(
        COMPONENT_MANIFEST_URL_SETTINGS_KEY,
        "https://dw.example.com/video-components/manifest.json",
    )

    r = await c.get("/api/providers/component-download", headers=auth)
    assert r.status_code == 200
    assert r.json()["token"] == ""


async def test_component_download_reaches_a_plain_user(env_admin_alice):
    """A logged-in user without the providers permission still gets the
    coordinates. The shell installs the components on behalf of whoever is
    signed in, so requiring an admin here would push every non-admin client
    back to the build-time fallback URL.
    """
    c, srv, admin_auth, alice_auth = env_admin_alice
    srv.services.settings_repo.set(
        COMPONENT_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/releases/download/video-components-1.4.4/manifest.json",
    )
    srv.services.settings_repo.set(COMPONENT_DOWNLOAD_TOKEN_SETTINGS_KEY, "cnb-secret")

    # The admin has the providers permission, so it must work for them too.
    admin_response = await c.get("/api/providers/component-download", headers=admin_auth)
    assert admin_response.status_code == 200

    alice_response = await c.get("/api/providers/component-download", headers=alice_auth)
    assert alice_response.status_code == 200
    assert alice_response.json()["manifest_url"].endswith("manifest.json")
    assert alice_response.json()["token"] == "cnb-secret"


async def test_component_download_requires_a_session(env):
    """No token at all: the route must not hand out the repository secret."""
    c, _srv, _auth = env
    r = await c.get("/api/providers/component-download")
    assert r.status_code == 401


async def test_component_download_accepts_only_the_remotion_catalog(env):
    """A deployment that only needs the renderer needs no MCP component URL."""
    c, srv, auth = env
    srv.services.settings_repo.set(
        REMOTION_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/git/raw/main/remotion-manifest.json",
    )
    r = await c.get("/api/providers/component-download", headers=auth)
    assert r.status_code == 200
    assert r.json()["manifest_url"] == ""
    assert r.json()["remotion_manifest_url"].endswith("remotion-manifest.json")


async def test_component_download_accepts_only_the_runtime_catalog(env):
    """The Python runtime shards live in their own catalog. A deployment that
    only installs shards needs no component or renderer URL.
    """
    c, srv, auth = env
    srv.services.settings_repo.set(
        RUNTIME_MANIFEST_URL_SETTINGS_KEY,
        "https://api.cnb.cool/org/repo/-/releases/download/runtime-shards-1.4.0/manifest.json",
    )
    r = await c.get("/api/providers/component-download", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["manifest_url"] == ""
    assert body["remotion_manifest_url"] == ""
    assert body["runtime_manifest_url"].endswith("runtime-shards-1.4.0/manifest.json")
