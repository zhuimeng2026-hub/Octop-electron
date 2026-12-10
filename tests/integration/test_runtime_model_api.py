"""tests/integration/test_runtime_model_api.py"""

from __future__ import annotations

from tests.support.auth import create_user


async def test_runtime_model_hands_out_the_active_providers_credentials(env):
    """GET /providers/runtime-model gives the shell what a local tool needs.

    The browser never sees a key through the provider list; this route is the
    one place a stored key is returned, and it exists so the desktop shell
    can hand the coordinates to a tool that calls the model itself.
    """
    c, _, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "openai",
            "kind": "openai",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-secret",
            "models": [{"id": "gpt-4o", "name": "GPT-4o", "enabled": True, "input": ["text"]}],
        },
    )
    assert created.status_code == 201

    # No active model yet: the route says so instead of guessing.
    missing = await c.get("/api/providers/runtime-model", headers=auth)
    assert missing.status_code == 404

    activated = await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "openai", "model": "gpt-4o"},
    )
    assert activated.status_code == 200

    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["provider_name"] == "openai"
    assert body["model"] == "gpt-4o"
    assert body["base_url"] == "https://api.openai.com/v1"
    assert body["api_key"] == "sk-secret"


async def test_runtime_model_refuses_a_provider_without_a_key(env):
    """A provider with no key is not a usable model, so the route reports it."""
    c, _, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "keyless",
            "kind": "openai",
            "base_url": "https://api.openai.com/v1",
            "models": [{"id": "gpt-4o", "name": "GPT-4o", "enabled": True, "input": ["text"]}],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "keyless", "model": "gpt-4o"},
    )

    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 404


async def test_runtime_model_reports_vision_capabilities(env):
    """A local VLM consumer needs to know which model can accept images.

    The active model may be text-only; the shell must not inject it as a VLM.
    The full list of vision-capable models on the provider lets it pick one.
    """
    c, _, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://aikey4k.mengxa.com:8443/v1",
            "api_key": "sk-secret",
            "models": [
                {
                    "id": "MiniMax-M3.1-Flash-Preview",
                    "name": "MiniMax M3.1 Flash",
                    "enabled": True,
                    "input": ["text", "image"],
                },
                {
                    "id": "MiniMax-M2.5",
                    "name": "MiniMax M2.5",
                    "enabled": True,
                    "input": ["text"],
                },
            ],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "gateway", "model": "MiniMax-M2.5"},
    )

    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["input_modalities"] == ["text"]
    assert body["vision_models"] == ["MiniMax-M3.1-Flash-Preview"]


async def test_runtime_model_is_readable_by_a_regular_user(env):
    """The desktop shell calls this route with a normal user's token.

    The shell is not an admin, so gating the route on the admin ``providers``
    permission made the desktop tool see no model at all. It asks for its own
    ``runtime_model`` key, which every signed-in user holds by default.
    """
    c, _, admin_auth = env
    await c.post(
        "/api/admin/providers",
        headers=admin_auth,
        json={
            "name": "openai",
            "kind": "openai",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-secret",
            "models": [{"id": "gpt-4o", "name": "GPT-4o", "enabled": True, "input": ["text"]}],
        },
    )
    await c.put(
        "/api/providers/active-model",
        headers=admin_auth,
        json={"provider_name": "openai", "model": "gpt-4o"},
    )

    user_auth = await create_user(c, admin_auth, username="shell-user")
    r = await c.get("/api/providers/runtime-model", headers=user_auth)
    assert r.status_code == 200
    assert r.json()["model"] == "gpt-4o"


async def test_runtime_model_is_denied_without_the_credential_key(env):
    """The key is revocable: an account without it gets 403, not the model."""
    c, _, admin_auth = env
    await c.post(
        "/api/admin/providers",
        headers=admin_auth,
        json={
            "name": "openai",
            "kind": "openai",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-secret",
            "models": [{"id": "gpt-4o", "name": "GPT-4o", "enabled": True, "input": ["text"]}],
        },
    )
    await c.put(
        "/api/providers/active-model",
        headers=admin_auth,
        json={"provider_name": "openai", "model": "gpt-4o"},
    )

    user_auth = await create_user(c, admin_auth, username="no-cred-user", permissions=[])
    r = await c.get("/api/providers/runtime-model", headers=user_auth)
    assert r.status_code == 403
