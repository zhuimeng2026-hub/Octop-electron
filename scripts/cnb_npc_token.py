"""Resolve the CNB API token without ever hard-coding it.

The token is a credential: it must not live in the source tree. It is read
from the environment first (``CNB_TOKEN``), and otherwise from a local
credentials file the operator fills in once.

The credential file is the CNB page's copy-paste form, which is not a single
value — it is a small block of text per token::

    名称: <name>
    创建时间: <timestamp>
    令牌: <the token>

so the token is the value after the ``令牌:`` label, not the whole file. Two
tokens may be listed; the first one wins so the documented layout keeps
working. Both the Chinese and English labels are accepted.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

# Labels the CNB page uses for the token value, Chinese and English.
_TOKEN_LABELS = ("令牌", "Token", "token", "TOKEN")

# A CNB token is a 27-character alphanumeric string. Matching the shape keeps
# a stray label or timestamp from being mistaken for the credential.
_TOKEN_RE = re.compile(r"^[A-Za-z0-9]{27}$")

DEFAULT_TOKEN_FILE = Path.home() / ".ssh" / ".cnb_token"


def _token_from_text(text: str) -> str:
    """Return the first token in a CNB credential block, or an empty string."""
    for line in text.splitlines():
        for label in _TOKEN_LABELS:
            marker = f"{label}:"
            if line.strip().startswith(marker):
                value = line.split(marker, 1)[1].strip()
                if _TOKEN_RE.match(value):
                    return value
    # The file may also be a bare token (or a KEY=VALUE line); accept a lone
    # 27-character value anywhere so that form works too.
    for line in text.splitlines():
        value = line.strip()
        if value.startswith("CNB_TOKEN="):
            value = value.split("=", 1)[1].strip()
        if _TOKEN_RE.match(value):
            return value
    return ""


def resolve_cnb_token() -> str:
    """The CNB API token from the environment, else from the credential file.

    Raises ``RuntimeError`` with an actionable message when neither has it, so
    a caller fails loudly instead of calling the API unauthenticated.
    """
    from_env = os.environ.get("CNB_TOKEN", "").strip()
    if from_env:
        return from_env

    path = Path(os.environ.get("CNB_TOKEN_FILE", DEFAULT_TOKEN_FILE))
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        text = ""
    token = _token_from_text(text)
    if token:
        return token

    raise RuntimeError(
        "CNB token not found. Set CNB_TOKEN, or put the token in "
        f"{path} (the line labelled 令牌:), or point CNB_TOKEN_FILE at it."
    )


__all__ = ["DEFAULT_TOKEN_FILE", "resolve_cnb_token"]
