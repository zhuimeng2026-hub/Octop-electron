"""tests/integration/test_runtime_model_desktop_handoff.py"""

from __future__ import annotations


async def test_desktop_shell_can_turn_the_server_model_into_a_tool_environment(env):
    """The shell reads the active model and hands it to the local studio.

    This is the coordinator step: the server keeps the credentials, the shell
    reads them once, and the studio receives them as environment variables —
    so the studio never needs its own copy of the model settings.
    """
    c, _, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "minimax",
            "kind": "openai",
            "base_url": "https://api.minimaxi.com/v1",
            "api_key": "sk-live-secret",
            "models": [
                {
                    "id": "MiniMax-M3",
                    "name": "MiniMax M3",
                    "enabled": True,
                    "input": ["text"],
                }
            ],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "minimax", "model": "MiniMax-M3"},
    )

    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    body = r.json()

    # The shell turns the answer into the environment the studio reads.
    env_for_tool = {
        "CREW_MODEL_NAME": body["model"],
        "CREW_API_KEY": body["api_key"],
        "CREW_BASE_URL": body["base_url"],
    }
    assert env_for_tool["CREW_MODEL_NAME"] == "MiniMax-M3"
    assert env_for_tool["CREW_API_KEY"] == "sk-live-secret"
    assert env_for_tool["CREW_BASE_URL"] == "https://api.minimaxi.com/v1"
    # The studio reads exactly these names.
    assert set(env_for_tool) == {"CREW_MODEL_NAME", "CREW_API_KEY", "CREW_BASE_URL"}


async def test_the_provider_list_still_hides_the_key(env):
    """The handoff route does not widen what the provider list exposes."""
    c, _, auth = env
    await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "minimax",
            "kind": "openai",
            "base_url": "https://api.minimaxi.com/v1",
            "api_key": "sk-live-secret",
            "models": [
                {
                    "id": "MiniMax-M3",
                    "name": "MiniMax M3",
                    "enabled": True,
                    "input": ["text"],
                }
            ],
        },
    )

    listed = await c.get("/api/providers", headers=auth)
    assert listed.status_code == 200
    row = next(p for p in listed.json() if p["name"] == "minimax")
    assert row["api_key"] is None
    assert row["api_key_set"] is True
