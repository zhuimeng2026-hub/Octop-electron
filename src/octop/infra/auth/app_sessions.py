"""Short-lived tickets bound to one app and the requesting access JWT."""

from __future__ import annotations

import hashlib
from typing import Any

from octop.infra.auth.tokens import PURPOSE_APP_SESSION, InvalidToken, decode_token, sign_token
from octop.infra.errors import ErrorCode, OctopError

APP_SESSION_TTL_SECONDS = 300


def issue_app_session(secret: bytes, user: Any, access_token: str, app_id: str) -> str:
    return sign_token(
        secret,
        sub=user.id,
        uname=user.username,
        role=user.role,
        purpose=PURPOSE_APP_SESSION,
        ttl_seconds=APP_SESSION_TTL_SECONDS,
        app_id=app_id,
        binding=hashlib.sha256(access_token.encode("utf-8")).hexdigest(),
    )


def resolve_app_session(secret: bytes, app_token: str, *, user_id: int, access_token: str) -> str:
    try:
        payload = decode_token(secret, app_token)
    except InvalidToken as exc:
        raise OctopError(ErrorCode.AUTH_FAILED, "invalid application session") from exc
    app_id = payload.get("app_id")
    if (
        payload.get("purpose") != PURPOSE_APP_SESSION
        or payload.get("sub") != user_id
        or payload.get("binding") != hashlib.sha256(access_token.encode("utf-8")).hexdigest()
        or not isinstance(app_id, str)
    ):
        raise OctopError(ErrorCode.AUTH_FAILED, "invalid application session")
    return app_id
