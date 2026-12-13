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
    # H3 gateway switches now travel with the credentials; the shell must not
    # hard-code them any more. Defaults apply until settings override them.
    assert body["capsule_h3_allowed_models"] == "MiniMax-H3,MiniMax-H3-Max"
    assert body["capsule_h3_video_model"] == "MiniMax-H3-Max"


async def test_runtime_model_hands_out_configured_h3_switches(env):
    """Settings override the H3 defaults so ops can retune without a new client."""
    c, srv, auth = env
    created = await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [{"id": "MiniMax-M2.5", "name": "MiniMax", "enabled": True}],
        },
    )
    assert created.status_code == 201
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "gateway", "model": "MiniMax-M2.5"},
    )
    srv.services.settings_repo.set("capsule_h3_allowed_models", "MiniMax-H3")
    srv.services.settings_repo.set("capsule_h3_video_model", "MiniMax-H3")

    r = await c.get("/api/providers/runtime-model", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["capsule_h3_allowed_models"] == "MiniMax-H3"
    assert body["capsule_h3_video_model"] == "MiniMax-H3"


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
            "base_url": "https://gateway.invalid/v1",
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


async def test_runtime_model_uses_app_ticket_and_fixed_model_grant(env):
    """Each application gets the model the server assigned to it.

    One backend serves several clients, so the model of a local tool is
    chosen per application and handed out with a short-lived ticket.
    """
    c, _, admin_auth = env
    await c.post(
        "/api/admin/providers",
        headers=admin_auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [
                {"id": "model-a", "enabled": True, "input": ["text"]},
                {"id": "model-b", "enabled": True, "input": ["text"]},
            ],
        },
    )
    configured = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={
            "apps": [
                {
                    "app_id": "ocbot_modeler",
                    "enabled": True,
                    "provider_name": "gateway",
                    "model": "model-a",
                    "max_tokens": 8192,
                    "timeout_ms": 60000,
                    "allowed_user_ids": [],
                },
                {
                    "app_id": "ocbot_renderer",
                    "enabled": True,
                    "provider_name": "gateway",
                    "model": "model-b",
                    "max_tokens": 4096,
                    "timeout_ms": 30000,
                    "allowed_user_ids": [],
                },
            ]
        },
    )
    assert configured.status_code == 200
    session = await c.post(
        "/api/auth/app-session",
        headers=admin_auth,
        json={"app_id": "ocbot_modeler"},
    )
    assert session.status_code == 200
    token = session.json()["app_token"]
    result = await c.get(
        "/api/providers/runtime-model",
        headers={**admin_auth, "X-Octop-App-Session": token},
    )
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    assert result.json()["app_id"] == "ocbot_modeler"
    assert result.json()["model"] == "model-a"
    assert result.json()["max_tokens"] == 8192
    assert result.json()["protocol"] == "openai"
    assert result.json()["api_key"] == "sk-secret"
    session_b = await c.post(
        "/api/auth/app-session",
        headers=admin_auth,
        json={"app_id": "ocbot_renderer"},
    )
    result_b = await c.get(
        "/api/providers/runtime-model",
        headers={**admin_auth, "X-Octop-App-Session": session_b.json()["app_token"]},
    )
    assert result_b.status_code == 200
    assert result_b.json()["model"] == "model-b"
    assert result_b.json()["max_tokens"] == 4096

    other_auth = await create_user(c, admin_auth, username="other-runtime-user")
    cross_user = await c.get(
        "/api/providers/runtime-model",
        headers={**other_auth, "X-Octop-App-Session": token},
    )
    assert cross_user.status_code == 401
    query_ticket = await c.get(
        "/api/providers/runtime-model",
        params={"app_id": "ocbot_modeler"},
        headers=admin_auth,
    )
    assert query_ticket.status_code == 401

    apps = configured.json()["apps"]
    apps[0]["enabled"] = False
    await c.put("/api/admin/providers/runtime-apps", headers=admin_auth, json={"apps": apps})
    disabled = await c.get(
        "/api/providers/runtime-model",
        headers={**admin_auth, "X-Octop-App-Session": token},
    )
    assert disabled.status_code == 403


async def test_disabled_legacy_app_cannot_fall_back_to_global_model(env):
    """A disabled application fails; it never falls back to the global model."""
    c, _, auth = env
    await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [{"id": "model-a", "enabled": True}],
        },
    )
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "gateway", "model": "model-a"},
    )
    configured = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=auth,
        json={
            "apps": [
                {
                    "app_id": "octop_electron",
                    "enabled": False,
                    "provider_name": "gateway",
                    "model": "model-a",
                    "max_tokens": 8192,
                    "timeout_ms": 60000,
                    "allowed_user_ids": [],
                }
            ]
        },
    )
    assert configured.status_code == 200
    assert (await c.get("/api/providers/runtime-model", headers=auth)).status_code == 403


async def test_app_session_requires_runtime_model_permission(env):
    c, _, admin_auth = env
    await c.post(
        "/api/admin/providers",
        headers=admin_auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [{"id": "model-a", "enabled": True}],
        },
    )
    await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={
            "apps": [
                {
                    "app_id": "ocbot_modeler",
                    "enabled": True,
                    "provider_name": "gateway",
                    "model": "model-a",
                    "max_tokens": 8192,
                    "timeout_ms": 60000,
                    "allowed_user_ids": [],
                }
            ]
        },
    )
    user_auth = await create_user(c, admin_auth, username="no-runtime-permission", permissions=[])
    response = await c.post(
        "/api/auth/app-session",
        headers=user_auth,
        json={"app_id": "ocbot_modeler"},
    )
    assert response.status_code == 403


async def test_electron_app_is_seeded_from_the_active_model(env):
    """The shipped client works before anyone configures it.

    The shell asks for its application model by id. An instance that had
    never registered ``octop_electron`` answered every such request with
    403, and the client reported it as "your account may not use this model" —
    a server-configuration gap dressed up as a permission verdict. The binding
    is now seeded from the active model and saved, so the admin panel shows it
    as an ordinary entry that can be retargeted later.
    """
    c, _, auth = env
    await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [{"id": "model-a", "enabled": True, "input": ["text"]}],
        },
    )
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "gateway", "model": "model-a"},
    )

    session = await c.post(
        "/api/auth/app-session",
        headers=auth,
        json={"app_id": "octop_electron"},
    )
    assert session.status_code == 200
    token = session.json()["app_token"]

    result = await c.get(
        "/api/providers/runtime-model",
        headers={**auth, "X-Octop-App-Session": token},
    )
    assert result.status_code == 200
    body = result.json()
    assert body["app_id"] == "octop_electron"
    assert body["provider_name"] == "gateway"
    assert body["model"] == "model-a"
    assert body["protocol"] == "openai"
    assert body["api_key"] == "sk-secret"

    listed = await c.get("/api/admin/providers/runtime-apps", headers=auth)
    assert listed.status_code == 200
    seeded = [app for app in listed.json()["apps"] if app["app_id"] == "octop_electron"]
    assert len(seeded) == 1
    assert seeded[0]["enabled"] is True
    assert seeded[0]["provider_name"] == "gateway"
    assert seeded[0]["model"] == "model-a"

    # A second request reuses the saved binding instead of seeding again.
    again = await c.post(
        "/api/auth/app-session",
        headers=auth,
        json={"app_id": "octop_electron"},
    )
    assert again.status_code == 200
    listed_again = await c.get("/api/admin/providers/runtime-apps", headers=auth)
    assert (
        len([app for app in listed_again.json()["apps"] if app["app_id"] == "octop_electron"]) == 1
    )


async def test_an_unregistered_application_is_a_configuration_error(env):
    """An id this deployment does not run is the server's gap, not the account's.

    It used to answer 403, which the desktop shell read as "your account is
    not allowed to use this model" — advice no account could act on.
    """
    c, _, auth = env
    response = await c.post(
        "/api/auth/app-session",
        headers=auth,
        json={"app_id": "ocbot_modeler"},
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "RUNTIME_APP_NOT_CONFIGURED"


async def test_a_registered_electron_app_keeps_its_own_model(env):
    """A binding an administrator chose is never replaced by the seeded one."""
    c, _, auth = env
    await c.post(
        "/api/admin/providers",
        headers=auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [
                {"id": "model-a", "enabled": True, "input": ["text"]},
                {"id": "model-b", "enabled": True, "input": ["text"]},
            ],
        },
    )
    await c.put(
        "/api/providers/active-model",
        headers=auth,
        json={"provider_name": "gateway", "model": "model-a"},
    )
    await c.put(
        "/api/admin/providers/runtime-apps",
        headers=auth,
        json={
            "apps": [
                {
                    "app_id": "octop_electron",
                    "enabled": True,
                    "provider_name": "gateway",
                    "model": "model-b",
                    "max_tokens": 4096,
                    "timeout_ms": 30000,
                    "allowed_user_ids": [],
                }
            ]
        },
    )
    session = await c.post(
        "/api/auth/app-session",
        headers=auth,
        json={"app_id": "octop_electron"},
    )
    assert session.status_code == 200
    result = await c.get(
        "/api/providers/runtime-model",
        headers={**auth, "X-Octop-App-Session": session.json()["app_token"]},
    )
    assert result.status_code == 200
    assert result.json()["model"] == "model-b"
    assert result.json()["max_tokens"] == 4096


async def test_shipped_application_config_cannot_be_removed(env):
    """A shipped client keeps its grant.

    The shipped clients identify themselves with a fixed app id. Dropping
    their row would leave them without a model, so a save that omits a
    registered shipped application is refused. Applications the operator
    registered himself stay removable.
    """
    c, _, admin_auth = env
    await c.post(
        "/api/admin/providers",
        headers=admin_auth,
        json={
            "name": "gateway",
            "kind": "openai",
            "base_url": "https://gateway.invalid/v1",
            "api_key": "sk-secret",
            "models": [{"id": "model-a", "enabled": True, "input": ["text"]}],
        },
    )
    electron = {
        "app_id": "octop_electron",
        "enabled": True,
        "provider_name": "gateway",
        "model": "model-a",
        "max_tokens": 8192,
        "timeout_ms": 60000,
        "allowed_user_ids": [],
    }
    blender = {**electron, "app_id": "octop_blender"}
    saved = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={"apps": [electron, blender]},
    )
    assert saved.status_code == 200

    dropped_electron = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={"apps": [blender]},
    )
    assert dropped_electron.status_code == 403
    dropped_blender = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={"apps": [electron]},
    )
    assert dropped_blender.status_code == 403

    # The refused save changed nothing.
    current = await c.get("/api/admin/providers/runtime-apps", headers=admin_auth)
    assert {app["app_id"] for app in current.json()["apps"]} == {
        "octop_blender",
        "octop_electron",
    }

    # An operator-registered application is not protected.
    own = {**electron, "app_id": "ocbot_modeler"}
    replaced = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={"apps": [electron, blender, own]},
    )
    assert replaced.status_code == 200
    removed = await c.put(
        "/api/admin/providers/runtime-apps",
        headers=admin_auth,
        json={"apps": [electron, blender]},
    )
    assert removed.status_code == 200
