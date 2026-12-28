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

# Older setups keep the token at the home directory root. Both are accepted so
# an existing machine keeps working after the path moved under .ssh/.
LEGACY_TOKEN_FILE = Path.home() / ".cnb_token"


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
    # Git credentials for cnb.cool use "<username>:<password>", where the
    # password is the token. ~/.cnb_token follows that layout, so the token
    # sits after the colon — same split the desktop shell does in
    # component-installer.ts.
    for line in text.splitlines():
        value = line.strip()
        if ":" not in value:
            continue
        candidate = value.split(":", 1)[1].strip()
        if _TOKEN_RE.match(candidate):
            return candidate
    return ""


def resolve_cnb_token() -> str:
    """The CNB API token from the environment, else from a credentials file.

    The file is looked up at ``CNB_TOKEN_FILE`` when set, then at the default
    location and the legacy one. Only the first file that actually carries a
    token counts, so an empty leftover does not mask the real one.

    Raises ``RuntimeError`` with an actionable message when no source has it,
    so a caller fails loudly instead of calling the API unauthenticated.
    """
    from_env = os.environ.get("CNB_TOKEN", "").strip()
    if from_env:
        return from_env

    override = os.environ.get("CNB_TOKEN_FILE", "").strip()
    candidates = [Path(override)] if override else [DEFAULT_TOKEN_FILE, LEGACY_TOKEN_FILE]
    for path in candidates:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        token = _token_from_text(text)
        if token:
            return token

    looked = ", ".join(str(p) for p in candidates)
    raise RuntimeError(
        "CNB token not found. Set CNB_TOKEN, or put the token in a "
        f"credentials file (the line labelled 令牌:) at one of: {looked}. "
        "CNB_TOKEN_FILE overrides the path."
    )


def _named_token(text: str, name: str) -> str:
    """Return the token of a named block in a multi-token credentials file.

    A file may carry several blocks of ``令牌名:<name>`` / ``Git Username:<...>``
    / ``Token:<value>``. This returns the ``Token:`` value of the block whose
    name matches, or an empty string when no block matches.
    """
    current = ""
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("令牌名:"):
            current = stripped.split(":", 1)[1].strip()
        elif current == name and stripped.startswith(_TOKEN_LABELS) and ":" in stripped:
            value = stripped.split(":", 1)[1].strip()
            if _TOKEN_RE.match(value):
                return value
    return ""


def resolve_named_cnb_token(name: str) -> str:
    """A specific CNB token by its credential-block name.

    Looks in ``CNB_TOKEN_FILE`` (when set), then the default and legacy files.
    Raises ``RuntimeError`` when no block carries that name.
    """
    from_env = os.environ.get(f"CNB_TOKEN_{name.upper().replace('-', '_')}", "").strip()
    if from_env:
        return from_env

    override = os.environ.get("CNB_TOKEN_FILE", "").strip()
    candidates = [Path(override)] if override else [DEFAULT_TOKEN_FILE, LEGACY_TOKEN_FILE]
    for path in candidates:
        try:
            text = path.read_text(encoding="utf-8")
        except OSError:
            continue
        token = _named_token(text, name)
        if token:
            return token

    looked = ", ".join(str(p) for p in candidates)
    raise RuntimeError(
        f"CNB token named {name!r} not found in a credentials file at: {looked}. "
        "CNB_TOKEN_FILE overrides the path."
    )


__all__ = [
    "DEFAULT_TOKEN_FILE",
    "LEGACY_TOKEN_FILE",
    "resolve_cnb_token",
    "resolve_named_cnb_token",
]
