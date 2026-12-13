"""Settings-backed per-application runtime model grants.

This backend is shared by the shipped desktop clients. Each client asks for
its own model coordinates with a short-lived application ticket, so the relay
station address, key and model live in one place — the server — instead of
being pinned inside a client build.
"""

from __future__ import annotations

import ipaddress
import json
from typing import Any
from urllib.parse import urlsplit

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    ValidationError,
    field_validator,
)

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.permissions import user_has_permission

SETTINGS_KEY = "provider_runtime_apps"

# The shipped clients have a fixed identity. Their grant must survive a save
# that omits them: a client without its row fails with "runtime application is
# not configured" and stops working.
BLENDER_APP_ID = "octop_blender"
ELECTRON_APP_ID = "octop_electron"
PROTECTED_APP_IDS = frozenset({BLENDER_APP_ID, ELECTRON_APP_ID})

# Both clients ship with the product, so their binding is seeded from the
# active model when the server has never registered it: a fresh instance can
# serve the desktop shells without an administrator filling the panel first.
# The seeded row is an ordinary application entry — an admin can retarget it at
# a dedicated provider and model later, and the per-application isolation the
# design wants is preserved from that point on.
AUTO_PROVISION_APP_IDS = frozenset({BLENDER_APP_ID, ELECTRON_APP_ID})
AUTO_PROVISION_MAX_TOKENS = 2048
AUTO_PROVISION_TIMEOUT_MS = 120_000


class RuntimeAppConfig(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    app_id: StrictStr = Field(min_length=2, max_length=64, pattern=r"^[a-z][a-z0-9_]{1,63}$")
    enabled: StrictBool
    provider_name: StrictStr = Field(min_length=1, max_length=128)
    model: StrictStr = Field(min_length=1, max_length=256)
    max_tokens: StrictInt = Field(ge=1, le=1048576)
    timeout_ms: StrictInt = Field(ge=1000, le=600000)
    allowed_user_ids: list[StrictInt]

    @field_validator("allowed_user_ids")
    @classmethod
    def positive_user_ids(cls, user_ids: list[int]) -> list[int]:
        if any(user_id < 1 for user_id in user_ids):
            raise ValueError("allowed_user_ids must be positive")
        return user_ids


class RuntimeAppsBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    apps: list[RuntimeAppConfig]

    @field_validator("apps")
    @classmethod
    def unique_app_ids(cls, apps: list[RuntimeAppConfig]) -> list[RuntimeAppConfig]:
        ids = [app.app_id for app in apps]
        if len(ids) != len(set(ids)):
            raise ValueError("app_id values must be unique")
        return apps


def load_runtime_apps(settings_repo: Any) -> list[dict[str, Any]]:
    raw = settings_repo.get(SETTINGS_KEY)
    if raw is None:
        return []
    if not raw:
        raise OctopError(ErrorCode.INTERNAL_ERROR, "runtime application registry is invalid")
    try:
        parsed = RuntimeAppsBody.model_validate_json(raw)
    except (TypeError, ValidationError) as exc:
        raise OctopError(
            ErrorCode.INTERNAL_ERROR,
            "runtime application registry is invalid",
        ) from exc
    return [item.model_dump() for item in parsed.apps]


def save_runtime_apps(settings_repo: Any, apps: list[dict[str, Any]]) -> None:
    registered = {str(app.get("app_id")) for app in load_runtime_apps(settings_repo)}
    kept = {str(app.get("app_id")) for app in apps}
    removed = sorted((PROTECTED_APP_IDS & registered) - kept)
    if removed:
        raise OctopError(
            ErrorCode.FORBIDDEN,
            "shipped application configuration cannot be removed: " + ", ".join(removed),
        )
    settings_repo.set(SETTINGS_KEY, json.dumps({"apps": apps}, ensure_ascii=False))


def validate_runtime_app_models(provider_repo: Any, apps: list[dict[str, Any]]) -> None:
    """Require enabled apps to reference an existing saved provider model."""
    providers = {row.name: row for row in provider_repo.list_all()}
    for app in apps:
        if not app["enabled"]:
            continue
        row = providers.get(app["provider_name"])
        if row is None or app["model"] not in {
            str(model.get("id") or "") for model in row.get_models()
        }:
            raise OctopError(ErrorCode.NOT_FOUND, "runtime application model not found")


def find_runtime_app(settings_repo: Any, app_id: str) -> dict[str, Any] | None:
    return next(
        (app for app in load_runtime_apps(settings_repo) if app.get("app_id") == app_id),
        None,
    )


def require_runtime_app(server: Any, app_id: str) -> dict[str, Any]:
    """Return the binding for ``app_id``, seeding the built-in applications.

    An id this deployment does not run is a server-configuration gap, not a
    decision about the requesting account, so it is reported as such instead of
    as a permission failure the account can never clear.
    """
    app = find_runtime_app(server.services.settings_repo, app_id)
    if app is not None:
        return app
    seeded = provision_runtime_app(server, app_id)
    if seeded is not None:
        return seeded
    raise OctopError(
        ErrorCode.RUNTIME_APP_NOT_CONFIGURED,
        "runtime application is not configured",
        details={"app_id": app_id},
    )


def provision_runtime_app(server: Any, app_id: str) -> dict[str, Any] | None:
    """Seed a built-in application from the active model.

    Returns ``None`` when there is no active model to bind to. The binding is
    validated before it is stored, so an unusable provider fails with its own
    reason instead of leaving a broken row behind.
    """
    if app_id not in AUTO_PROVISION_APP_IDS:
        return None
    settings_repo = server.services.settings_repo
    provider_name, model_id = settings_repo.get_active_model()
    if not provider_name or not model_id:
        return None
    app = {
        "app_id": app_id,
        "enabled": True,
        "provider_name": provider_name,
        "model": model_id,
        "max_tokens": AUTO_PROVISION_MAX_TOKENS,
        "timeout_ms": AUTO_PROVISION_TIMEOUT_MS,
        "allowed_user_ids": [],
    }
    validate_runtime_app_binding(server, str(provider_name), str(model_id))
    apps = load_runtime_apps(settings_repo)
    if any(item.get("app_id") == app_id for item in apps):
        return find_runtime_app(settings_repo, app_id)
    apps.append(app)
    save_runtime_apps(settings_repo, apps)
    return app


def assert_runtime_app_user(app: dict[str, Any], user: Any) -> None:
    allowed = app.get("allowed_user_ids")
    if not app.get("enabled") or not user_has_permission(user, "runtime_model"):
        raise OctopError(ErrorCode.FORBIDDEN, "runtime model access denied")
    if isinstance(allowed, list) and allowed and user.id not in allowed:
        raise OctopError(ErrorCode.FORBIDDEN, "runtime model access denied")


def validate_runtime_app_binding(server: Any, provider_name: str, model_id: str) -> dict[str, Any]:
    """Check that a provider and model can serve a local tool.

    Returns the parts of the runtime configuration that do not depend on the
    requesting account; the caller adds the account's own visibility.
    """
    from octop.infra.agents.providers.model_flags import is_chat_eligible_model
    from octop.infra.agents.providers.probe import parse_provider_extra

    row = server.services.provider_repo.get_by_name(provider_name)
    if row is None or not row.enabled or row.kind != "openai":
        raise OctopError(ErrorCode.NOT_FOUND, "runtime application provider is unavailable")
    try:
        parsed_url = urlsplit((row.base_url or "").strip())
        port = parsed_url.port
    except ValueError as exc:
        raise OctopError(
            ErrorCode.NOT_FOUND,
            "runtime application provider URL is invalid",
        ) from exc
    host = (parsed_url.hostname or "").lower().rstrip(".")
    try:
        host_ip = ipaddress.ip_address(host)
    except ValueError:
        host_ip = None
    if (
        parsed_url.scheme != "https"
        or not host
        or parsed_url.username
        or parsed_url.password
        or parsed_url.query
        or parsed_url.fragment
        or host in {"localhost", "::1"}
        or host.startswith("127.")
        or host.endswith(".localhost")
        or "%" in host
        or (host_ip is not None and not host_ip.is_global)
        or (port is not None and not 1 <= port <= 65535)
    ):
        raise OctopError(
            ErrorCode.NOT_FOUND,
            "runtime application provider URL must use public HTTPS",
        )
    api_key = (row.api_key or "").strip()
    if not api_key:
        raise OctopError(ErrorCode.NOT_FOUND, "runtime application provider has no API key")
    models = row.get_models()
    model_extra = next((m for m in models if str(m.get("id") or "") == model_id), None)
    if model_extra is None or not is_chat_eligible_model(
        model_extra, provider_name=provider_name, provider_api_key=api_key
    ):
        raise OctopError(ErrorCode.NOT_FOUND, "runtime application model is unavailable")
    extra = parse_provider_extra(row)
    if extra.get("api_mode") == "responses" or model_extra.get("api_mode") == "responses":
        raise OctopError(ErrorCode.NOT_FOUND, "runtime application model protocol is unavailable")
    return {
        "model_extra": model_extra,
        "base_url": parsed_url.geturl().rstrip("/"),
        "api_key": api_key,
    }


def resolve_runtime_model(server: Any, user: Any, app: dict[str, Any]) -> dict[str, Any]:
    """Validate the configured model and return credentials for one app."""
    from octop.infra.agents.providers.model_flags import is_vision_model
    from octop.infra.users.groups import RESOURCE_MODEL, GroupAccess, model_resource_key

    provider_name = str(app["provider_name"])
    model_id = str(app["model"])
    binding = validate_runtime_app_binding(server, provider_name, model_id)
    model_extra = binding["model_extra"]
    visible = GroupAccess(server.services.repos).filter_rows(
        [{"provider_name": provider_name, "model": model_id}],
        user_id=user.id,
        is_admin=bool(user.is_admin),
        resource_type=RESOURCE_MODEL,
        key_of=lambda item: model_resource_key(str(item["provider_name"]), str(item["model"])),
        is_owner=lambda _item: False,
    )
    if not visible:
        raise OctopError(ErrorCode.FORBIDDEN, "runtime application model is not visible")
    modalities = model_extra.get("input")
    return {
        "app_id": str(app["app_id"]),
        "provider_name": provider_name,
        "model": model_id,
        "base_url": binding["base_url"],
        "api_key": binding["api_key"],
        "input_modalities": list(modalities) if isinstance(modalities, list) else ["text"],
        "vision_models": [model_id] if is_vision_model(model_extra) else [],
        "protocol": "openai",
        "max_tokens": int(app["max_tokens"]),
        "timeout_ms": int(app["timeout_ms"]),
    }
