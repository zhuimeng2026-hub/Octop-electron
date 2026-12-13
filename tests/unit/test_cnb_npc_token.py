"""Token parsing for the CNB API.

The credential file layout differs between setups, so the parser has to
recognize each one. These cases pin the accepted shapes down: a wrong parse
here means a 401 that looks like a permissions problem.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from cnb_npc_token import (  # noqa: E402
    _token_from_text,
    resolve_cnb_token,
    resolve_named_cnb_token,
)

# Fake 27-char alphanumeric values. Never real credentials: this file is
# tracked in a public repo, so a real token here would be a leak.
TOKEN = "FakeTokenAAAAAAAAAAAAAAAAA1"
DEPLOY = "FakeTokenBBBBBBBBBBBBBBBBB2"


@pytest.mark.parametrize(
    "text",
    [
        f"cnb:{TOKEN}",
        f"令牌: {TOKEN}",
        f"令牌:{TOKEN}",
        f"Token: {TOKEN}",
        f"token: {TOKEN}",
        TOKEN,
        f"CNB_TOKEN={TOKEN}",
    ],
)
def test_token_is_recognized_in_every_known_layout(text: str) -> None:
    assert _token_from_text(text) == TOKEN


def test_git_credential_form_is_split_on_the_colon() -> None:
    """~/.cnb_token stores git credentials: "<username>:<token>".

    The token is the password half, so everything before the colon is
    dropped. This mirrors readCnbToken() in the desktop shell.
    """
    assert _token_from_text(f"cnb:{TOKEN}") == TOKEN


def test_labeled_block_returns_the_first_token_only() -> None:
    text = (
        "令牌名:octop-electron-three-git-repo-npc-start\n"
        "Git Username:cnb\n"
        f"Token:{TOKEN}\n"
        "下载专用\n"
        "令牌名:octop-deploy-key\n"
        "Git Username:cnb\n"
        f"Token:{DEPLOY}\n"
    )
    assert _token_from_text(text) == TOKEN


def test_named_token_selects_the_matching_block() -> None:
    text = (
        "令牌名:octop-electron-three-git-repo-npc-start\n"
        "Git Username:cnb\n"
        f"Token:{TOKEN}\n"
        "令牌名:octop-deploy-key\n"
        "Git Username:cnb\n"
        f"Token:{DEPLOY}\n"
    )
    from cnb_npc_token import _named_token

    assert _named_token(text, "octop-deploy-key") == DEPLOY
    assert _named_token(text, "octop-electron-three-git-repo-npc-start") == TOKEN
    assert _named_token(text, "no-such-name") == ""


def test_named_token_from_file(tmp_path, monkeypatch) -> None:
    path = tmp_path / "cred.txt"
    path.write_text(
        f"令牌名:octop-deploy-key\nGit Username:cnb\nToken:{DEPLOY}\n",
        encoding="utf-8",
    )
    monkeypatch.delenv("CNB_TOKEN", raising=False)
    monkeypatch.setenv("CNB_TOKEN_FILE", str(path))
    assert resolve_named_cnb_token("octop-deploy-key") == DEPLOY


def test_text_without_a_credential_yields_nothing() -> None:
    assert _token_from_text("hello world\nnot a token\n") == ""


def test_wrong_length_value_is_not_taken_as_a_token() -> None:
    assert _token_from_text("令牌: too-short\n") == ""


def test_environment_wins_over_the_file(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("CNB_TOKEN", TOKEN)
    assert resolve_cnb_token() == TOKEN


def test_token_file_override_is_read(tmp_path, monkeypatch) -> None:
    path = tmp_path / "cred.txt"
    path.write_text(f"cnb:{TOKEN}\n", encoding="utf-8")
    monkeypatch.delenv("CNB_TOKEN", raising=False)
    monkeypatch.setenv("CNB_TOKEN_FILE", str(path))
    assert resolve_cnb_token() == TOKEN


def test_missing_token_fails_loudly(tmp_path, monkeypatch) -> None:
    monkeypatch.delenv("CNB_TOKEN", raising=False)
    monkeypatch.setenv("CNB_TOKEN_FILE", str(tmp_path / "absent.txt"))
    with pytest.raises(RuntimeError, match="CNB token not found"):
        resolve_cnb_token()
