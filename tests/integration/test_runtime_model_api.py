"""tests/integration/test_runtime_model_api.py"""

from __future__ import annotations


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
            "models": [
                {
                    "id": "gpt-4o",
                    "name": "GPT-4o",
                    "enabled": True,
                    "input": ["text", "image"],
                }
            ],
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
    assert body["input_modalities"] == ["text", "image"]


async def test_runtime_model_reports_text_only_modalities(env):
    """A text-only active model must not advertise image input to local tools."""
    c, _, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "text-only",
            "kind": "openai",
            "base_url": "https://api.openai.com/v1",
            "api_key": "sk-secret",
            "models": [{"id": "gpt-4o-mini", "name": "mini", "enabled": True, "input": ["text"]}],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "text-only", "model": "gpt-4o-mini"},
    )
    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    assert r.json()["input_modalities"] == ["text"]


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
