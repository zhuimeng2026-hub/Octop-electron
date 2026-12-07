"""Per-scene narration clips the desktop client re-attaches after a narration edit.

The MVP ("可改文案 + 可确认 + 只回灌 audio") never touches the picture:

1. the client edits the lines and confirms the storyboard;
2. the server renders one clip per scene;
3. the client writes an ``audio.json`` plan and re-renders the same script.

This module is the step between 1 and 2: it resolves which line a scene speaks,
which voice reads it, and where the clip bytes land.

**Placeholder provider.** The audio is meant to come from the ``new-api``
gateway the deployed backend fronts (``OCTOP_NEW_API_BASE_URL`` /
``OCTOP_NEW_API_KEY`` / ``OCTOP_NEW_API_TTS_MODEL``). Those coordinates are not
contracted yet, so an unconfigured deployment falls back to the server's own
TTS provider chain — the very provider the paid-tier storyboard package already
uses. A deployment with neither configured is not an error: the clips are
reported as missing and the client keeps its local voice.

Contract gaps and the work that closes them are tracked in
``docs/backlog.md`` B-009.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from typing import Any

import httpx

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.product_library.audio import scene_narration_text
from octop.infra.utils.ssrf_guard import validate_https_url_resolved

logger = logging.getLogger(__name__)

#: Scene lines travel through a JSON body; one clip per scene, so the cap on
#: a single line is what actually keeps the request bounded.
MAX_LINE_CHARS = 4000

#: Nothing longer than this is accepted from an upstream provider. A 30-second
#: line at 128 kbps is well under 1 MB; a stray stream is not.
MAX_CLIP_BYTES = 8 * 1024 * 1024


class NarrationUnavailable(OctopError):
    """No provider is configured, so the caller must fall back to local voice."""

    def __init__(self) -> None:
        super().__init__(
            ErrorCode.VOICE_KIND_UNSUPPORTED,
            "no narration provider is configured",
        )


def narration_lines(script: dict[str, Any]) -> list[tuple[str, str]]:
    """The ``(scene_id, line)`` pairs a narrator would read, in scene order.

    ``scene_narration_text`` is the single authority on what a scene says — the
    same helper the package exporter uses — so an edited line and a rendered
    clip can never disagree about which text was read.
    """
    scenes = script.get("scenes")
    if not isinstance(scenes, list):
        return []
    lines: list[tuple[str, str]] = []
    for scene in scenes:
        if not isinstance(scene, dict):
            continue
        scene_id = str(scene.get("id") or "").strip()
        if not scene_id:
            continue
        line = scene_narration_text(scene).strip()
        if not line:
            continue
        lines.append((scene_id, line[:MAX_LINE_CHARS]))
    return lines


def new_api_settings() -> tuple[str, str, str] | None:
    """``(base_url, api_key, model)`` of the new-api gateway, or None.

    All three have to be present: a partial configuration is a deployment
    mistake, and silently calling a default host would be worse than saying
    nothing is set up.
    """
    base = (os.environ.get("OCTOP_NEW_API_BASE_URL") or "").strip().rstrip("/")
    key = (os.environ.get("OCTOP_NEW_API_KEY") or "").strip()
    model = (os.environ.get("OCTOP_NEW_API_TTS_MODEL") or "").strip()
    if not base or not key or not model:
        return None
    return base, key, model


async def synthesize_line(
    *,
    line: str,
    voice_id: str | None,
    manager: Any,
) -> tuple[bytes, str]:
    """Render one line; returns ``(audio, media_type)``.

    The new-api route wins when it is configured, because that is where the
    backend is expected to spend its paid budget. Otherwise the server's own
    TTS chain is used, which is exactly what a paid narration package does.
    """
    settings = new_api_settings()
    if settings is not None:
        base, key, model = settings
        await validate_https_url_resolved(f"{base}/v1/audio/speech", field="new-api")
        payload: dict[str, Any] = {"model": model, "input": line}
        if voice_id:
            payload["voice"] = voice_id
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(
                f"{base}/v1/audio/speech",
                headers={"Authorization": f"Bearer {key}"},
                json=payload,
            )
        if resp.status_code >= 400:
            raise OctopError(
                ErrorCode.VOICE_PROVIDER_ERROR,
                "new-api narration synthesis failed",
                details={"status": resp.status_code},
            )
        audio = resp.content
        media_type = (resp.headers.get("content-type") or "audio/mpeg").split(";")[0]
        return _checked(audio), media_type

    chunks: list[bytes] = []
    async for chunk in manager.synthesize(line, voice_id=voice_id):
        chunks.append(chunk)
    return _checked(b"".join(chunks)), manager.media_type(None)


def _checked(audio: bytes) -> bytes:
    if not audio:
        raise OctopError(ErrorCode.VOICE_PROVIDER_ERROR, "narration returned no audio")
    if len(audio) > MAX_CLIP_BYTES:
        raise OctopError(ErrorCode.VOICE_PROVIDER_ERROR, "narration clip is too large")
    return audio


#: Extension per media type, so the file name matches what the renderer reads.
_EXTENSIONS = {"audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav"}


def clip_name(scene_id: str, media_type: str) -> str:
    """Stable asset name of one scene's clip.

    It carries the scene id, so the plan and the file list can be matched up
    without trusting the order two independent code paths produced.
    """
    safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in scene_id).strip("_")
    ext = _EXTENSIONS.get(media_type, "mp3")
    return f"voice-{(safe or 'scene')[:60]}.{ext}"


def clip_dir(home: Path, owner_id: int, project_id: str) -> Path:
    """Where one project's clips live.

    Keyed by the project, not by a job: re-editing a line overwrites the clip
    for that scene and leaves the others alone.
    """
    # The id becomes a directory name, so it must survive the round trip
    # unchanged: `local-123` is fine, `../other` is not.
    safe = re.sub(r"[^A-Za-z0-9_-]+", "", project_id)
    if not safe or safe != project_id:
        raise ValueError("invalid project id")
    return home / "product-library" / "narration-clips" / str(owner_id) / safe


def write_clip(root: Path, name: str, audio: bytes) -> str:
    """Store one clip under ``root`` and return its sha256."""
    root.mkdir(parents=True, exist_ok=True)
    target = root / name
    tmp = target.with_suffix(target.suffix + ".part")
    tmp.write_bytes(audio)
    tmp.replace(target)
    return hashlib.sha256(audio).hexdigest()


def audio_plan(script: dict[str, Any], clips: dict[str, str]) -> dict[str, Any]:
    """The ``audio.json`` plan that plays one clip per scene.

    Deliberately narrow: the plan only overrides scene-level audio. The picture
    timing, the title and the assets stay exactly what the user confirmed, so a
    re-render can never alter the approved frames.
    """
    scenes: dict[str, Any] = {}
    for scene in script.get("scenes") or []:
        if not isinstance(scene, dict):
            continue
        scene_id = str(scene.get("id") or "").strip()
        name = clips.get(scene_id)
        if not scene_id or not name:
            continue
        scenes[scene_id] = {"audio": {"src": name, "volume": 1.0}}
    plan: dict[str, Any] = {"scenes": scenes}
    if clips:
        plan["narration"] = {"mode": "bundled"}
    return plan


def plan_digest(plan: dict[str, Any]) -> str:
    """Stable hash of a plan, so a client can skip a re-attach it already did."""
    canonical = json.dumps(plan, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
