"""The audio-only re-narration path: lines in, clips + plan out."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import pytest

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.product_library import narration_clips as clips

SCRIPT = {
    "title": "Camera",
    "fps": 30,
    "width": 1080,
    "height": 1920,
    "scenes": [
        {"id": "s1", "type": "title", "duration": 3, "text": "通勤相机", "subtitle": "轻量"},
        {"id": "s2", "type": "image", "duration": 4, "asset": "a.jpg", "caption": "防泼水"},
        {"id": "s3", "type": "bullets", "duration": 3, "bullets": ["大容量", "轻便"]},
        {"id": "s4", "type": "endcard", "duration": 2, "text": ""},
    ],
}


def test_lines_follow_scene_order_and_the_shared_narration_text() -> None:
    lines = clips.narration_lines(SCRIPT)
    assert [scene_id for scene_id, _ in lines] == ["s1", "s2", "s3"]
    # Same helper the package exporter uses, so a rendered clip always reads
    # the text the user confirmed.
    assert lines[0][1] == "通勤相机。轻量"
    assert lines[2][1] == "大容量，轻便"


def test_lines_are_capped_so_one_line_cannot_blow_up_the_request() -> None:
    script = {"scenes": [{"id": "s1", "type": "text", "text": "长" * 9000}]}
    ((_, line),) = clips.narration_lines(script)
    assert len(line) == clips.MAX_LINE_CHARS


def test_plan_only_overrides_scene_audio() -> None:
    plan = clips.audio_plan(SCRIPT, {"s1": "voice-s1.mp3", "s2": "voice-s2.mp3"})
    assert plan["narration"] == {"mode": "bundled"}
    assert set(plan["scenes"]) == {"s1", "s2"}
    assert plan["scenes"]["s1"] == {"audio": {"src": "voice-s1.mp3", "volume": 1.0}}
    # Timing, title and assets stay untouched: the picture is already approved.
    assert "duration" not in json.dumps(plan)


def test_plan_digest_is_stable_across_key_order() -> None:
    one = clips.audio_plan(SCRIPT, {"s1": "a.mp3", "s2": "b.mp3"})
    two = {"scenes": dict(reversed(list(one["scenes"].items()))), "narration": one["narration"]}
    assert clips.plan_digest(one) == clips.plan_digest(two)


def test_clip_name_is_scene_scoped_and_path_safe() -> None:
    assert clips.clip_name("s1", "audio/mpeg") == "voice-s1.mp3"
    assert clips.clip_name("../evil id", "audio/wav") == "voice-evil_id.wav"
    assert clips.clip_name("", "audio/x-wav") == "voice-scene.wav"


def test_clip_dir_refuses_a_traversing_project_id(tmp_path: Path) -> None:
    assert clips.clip_dir(tmp_path, 7, "local-123").name == "local-123"
    with pytest.raises(ValueError):
        clips.clip_dir(tmp_path, 7, "../other")


def test_write_clip_returns_the_sha256_of_the_bytes(tmp_path: Path) -> None:
    digest = clips.write_clip(tmp_path / "clips", "voice-s1.mp3", b"abc")
    assert digest == hashlib.sha256(b"abc").hexdigest()
    assert (tmp_path / "clips" / "voice-s1.mp3").read_bytes() == b"abc"


def test_new_api_settings_need_all_three_values(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OCTOP_NEW_API_BASE_URL", "https://api.example.com/")
    monkeypatch.setenv("OCTOP_NEW_API_KEY", "k")
    monkeypatch.delenv("OCTOP_NEW_API_TTS_MODEL", raising=False)
    assert clips.new_api_settings() is None
    monkeypatch.setenv("OCTOP_NEW_API_TTS_MODEL", "tts-1")
    assert clips.new_api_settings() == ("https://api.example.com", "k", "tts-1")


def test_empty_provider_output_is_an_error_not_a_silent_clip() -> None:
    with pytest.raises(OctopError) as caught:
        clips._checked(b"")
    assert caught.value.code == ErrorCode.VOICE_PROVIDER_ERROR


@pytest.mark.asyncio
async def test_unconfigured_new_api_falls_back_to_the_server_voice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in ("OCTOP_NEW_API_BASE_URL", "OCTOP_NEW_API_KEY", "OCTOP_NEW_API_TTS_MODEL"):
        monkeypatch.delenv(name, raising=False)

    class _Manager:
        def __init__(self) -> None:
            self.seen: list[str] = []

        async def synthesize(self, text: str, *, voice_id: str | None = None):
            self.seen.append(text)
            yield b"ID3audio"

        def media_type(self, _provider: str | None) -> str:
            return "audio/mpeg"

    manager = _Manager()
    audio, media_type = await clips.synthesize_line(
        line="轻量通勤", voice_id="female-shaonv", manager=manager
    )
    assert audio == b"ID3audio"
    assert media_type == "audio/mpeg"
    assert manager.seen == ["轻量通勤"]
    assert os.environ.get("OCTOP_NEW_API_KEY") is None
