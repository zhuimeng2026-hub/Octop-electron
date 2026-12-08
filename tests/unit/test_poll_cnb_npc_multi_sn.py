"""Multi-sn polling for the CNB NPC dispatch script.

``poll_cnb_npc.py`` may be given more than one dispatch serial number so a
batch of builds can be watched together. These cases pin down the contract:
every sn is tracked independently, an sn that reaches a final state stops
being polled, and the exit code is 0 only when every dispatch succeeded.
"""

from __future__ import annotations

import sys
from collections.abc import Mapping, Sequence
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

import poll_cnb_npc  # noqa: E402


class _FakeTime:
    """Deterministic stand-in for the ``time`` module.

    Sleep advances the clock by the requested amount so a loop that would
    otherwise spin never does, and a scripted sequence that runs dry simply
    exhausts the timeout instead of looping forever.
    """

    def __init__(self) -> None:
        self.now = 0.0

    def time(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


def _run(
    monkeypatch: pytest.MonkeyPatch,
    argv: list[str],
    responses: Sequence[Sequence[Mapping[str, object]]],
) -> tuple[int, int]:
    """Drive main() with a scripted sequence of log-list responses."""
    clock = _FakeTime()
    monkeypatch.setattr(sys, "argv", ["poll_cnb_npc.py", "repo", *argv])
    monkeypatch.setattr(poll_cnb_npc, "resolve_cnb_token", lambda: "t")
    monkeypatch.setattr(poll_cnb_npc, "time", clock)

    calls = list(responses)
    fetched: list[int] = []

    def fake_fetch_logs(_repo: str, _token: str) -> list[dict[str, object]]:
        fetched.append(1)
        return [dict(row) for row in calls.pop(0)] if calls else []

    monkeypatch.setattr(poll_cnb_npc, "fetch_logs", fake_fetch_logs)
    return poll_cnb_npc.main(), len(fetched)


def test_two_sns_are_reported_and_both_must_succeed(monkeypatch: pytest.MonkeyPatch) -> None:
    responses = [
        [{"sn": "a", "status": "running"}, {"sn": "b", "status": "running"}],
        [{"sn": "a", "status": "success"}, {"sn": "b", "status": "success"}],
    ]
    code, fetches = _run(monkeypatch, ["a", "b"], responses)
    assert code == 0
    # Both running on the first round, both final on the second.
    assert fetches == 2


def test_one_failure_makes_the_exit_code_nonzero(monkeypatch: pytest.MonkeyPatch) -> None:
    responses = [[{"sn": "a", "status": "success"}, {"sn": "b", "status": "error"}]]
    code, _ = _run(monkeypatch, ["a", "b"], responses)
    assert code == 1


def test_a_finished_sn_is_not_polled_again(monkeypatch: pytest.MonkeyPatch) -> None:
    responses = [
        [{"sn": "a", "status": "success"}],  # a finishes, b has not appeared yet
        [{"sn": "b", "status": "running"}],
        [{"sn": "b", "status": "success"}],
    ]
    code, fetches = _run(monkeypatch, ["a", "b"], responses)
    assert code == 0
    assert fetches == 3


def test_duplicate_sns_are_polled_once(monkeypatch: pytest.MonkeyPatch) -> None:
    responses = [[{"sn": "a", "status": "success"}]]
    code, fetches = _run(monkeypatch, ["a", "a"], responses)
    assert code == 0
    assert fetches == 1


def test_unfinished_sns_time_out(monkeypatch: pytest.MonkeyPatch) -> None:
    # Only "a" ever appears; "b" never shows up, so the run must time out with 2.
    responses = [[{"sn": "a", "status": "success"}]]
    code, _ = _run(monkeypatch, ["a", "b", "--timeout", "60", "--interval", "30"], responses)
    assert code == 2
