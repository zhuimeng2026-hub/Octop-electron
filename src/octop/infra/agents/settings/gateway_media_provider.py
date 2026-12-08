"""New API gateway adapter for image and video generation.

The gateway speaks OpenAI-style ``/v1/images/generations`` and ``/v1/videos``,
while octop-harness' built-in MiniMax adapter calls MiniMax' private endpoints
(``/v1/image_generation`` and ``/v2/video_generation``) that the gateway does
not implement. This adapter lives in Octop because it is a deployment-specific
protocol translation, not a change to harness behaviour.
"""

from __future__ import annotations

from typing import Any

from octop_harness.media.base import BaseMediaProvider
from octop_harness.media.errors import MediaGenerationError
from octop_harness.media.http import (
    BearerJsonMediaProvider,
    provider_payload_error,
)
from octop_harness.media.models import (
    ImageGenerationRequest,
    MediaCapabilities,
    MediaJobUpdate,
    MediaSubmission,
    ProviderTask,
    RemoteArtifact,
    VideoGenerationRequest,
)


class NewApiGatewayMediaProvider(BearerJsonMediaProvider, BaseMediaProvider):
    """Media provider for a New API gateway exposing OpenAI-style media endpoints."""

    provider_id = "newapi"
    capabilities = MediaCapabilities(
        image_generation=True,
        video_generation=True,
    )

    async def _request_json(
        self,
        client: Any,
        method: str,
        path: str,
        *,
        json: dict[str, Any] | None = None,
        headers: Any = None,
        provider_task_id: str | None = None,
    ) -> dict[str, Any]:
        # Reuse harness' auth, timeout and error taxonomy, but join URLs against
        # the gateway root: harness appends paths like ``/v1/videos`` while the
        # configured base already ends in ``/v1``.
        original = self._config.base_url
        self._config.base_url = original.rstrip("/").removesuffix("/v1")
        try:
            return await super()._request_json(
                client,
                method,
                path,
                json=json,
                headers=headers,
                provider_task_id=provider_task_id,
            )
        finally:
            self._config.base_url = original

    async def _submit_image(
        self,
        client: Any,
        request: ImageGenerationRequest,
    ) -> MediaSubmission:
        body: dict[str, Any] = {
            "model": self.image_model,
            "prompt": request.prompt,
            "n": request.count,
            # The gateway accepts OpenAI's format names, not harness' "base64".
            "response_format": "b64_json",
        }
        if request.size:
            body["size"] = request.size
        if request.seed is not None:
            body["seed"] = request.seed
        payload = await self._request_json(client, "POST", "/v1/images/generations", json=body)
        artifacts = tuple(
            self._image_artifact(item)
            for item in (payload.get("data") or [])
            if isinstance(item, dict)
        )
        if not artifacts:
            raise MediaGenerationError("New API gateway image generation returned no usable images")
        return MediaSubmission(artifacts=artifacts)

    async def _submit_video(
        self,
        client: Any,
        request: VideoGenerationRequest,
    ) -> MediaSubmission:
        body: dict[str, Any] = {
            "model": self.video_model,
            "prompt": request.prompt,
            "duration": request.duration,
            "aspect_ratio": request.aspect_ratio,
            "resolution": request.resolution,
        }
        if request.first_frame:
            body["first_frame_image"] = request.first_frame
        payload = await self._request_json(client, "POST", "/v1/videos", json=body)
        task = payload.get("id") or payload.get("task_id")
        if not isinstance(task, str) or not task:
            error = payload.get("error")
            if error:
                raise provider_payload_error(error, fallback="New API video generation failed")
            raise MediaGenerationError("New API gateway video generation returned no task id")
        return MediaSubmission(
            task=ProviderTask(task_id=task, kind="video", model=self.video_model)
        )

    async def _poll_task(
        self,
        client: Any,
        task: ProviderTask,
    ) -> MediaJobUpdate:
        payload = await self._request_json(
            client,
            "GET",
            f"/v1/videos/{task.task_id}",
            provider_task_id=task.task_id,
        )
        status = str(payload.get("status") or "").lower()
        if status in {"succeeded", "completed"}:
            url = payload.get("video_url") or payload.get("url")
            if not isinstance(url, str) or not url:
                error = payload.get("error")
                if error:
                    raise provider_payload_error(
                        error,
                        fallback="New API video task completed without a download URL",
                        provider_task_id=task.task_id,
                    )
                raise MediaGenerationError("New API video task completed without a download URL")
            artifact = RemoteArtifact(url=url, media_type="video/mp4", extension="mp4")
            return MediaJobUpdate(status="succeeded", artifacts=(artifact,))
        if status in {"failed", "cancelled"}:
            error = provider_payload_error(
                payload.get("error"),
                fallback=f"New API video task {task.task_id} {status}",
                provider_task_id=task.task_id,
            )
            if status == "cancelled":
                error.code = "generation_cancelled"
            raise error
        return MediaJobUpdate(status="running" if status == "running" else "pending")

    @staticmethod
    def _image_artifact(item: dict[str, Any]) -> RemoteArtifact:
        import base64

        encoded = item.get("b64_json")
        if isinstance(encoded, str) and encoded:
            return RemoteArtifact(
                data=base64.b64decode(encoded), media_type="image/png", extension="png"
            )
        url = item.get("url")
        if isinstance(url, str) and url:
            return RemoteArtifact(url=url, media_type="image/png", extension="png")
        raise MediaGenerationError(
            "New API gateway image generation returned an item without an image"
        )


def register_gateway_provider() -> None:
    """Register the adapter with harness so media tools can route to it.

    Harness validates ``MediaProviderConfig.provider`` against a fixed defaults
    table, so that table needs an entry before a newapi config can be built.
    """
    import octop_harness.config as harness_config
    from octop_harness.media.registry import BUILTIN_MEDIA_PROVIDERS

    defaults = getattr(harness_config, "_MEDIA_PROVIDER_DEFAULTS", None)
    if defaults is not None:
        defaults.setdefault(
            "newapi",
            (
                "NEWAPI_API_KEY",
                "https://aikey4k.mengxa.com:8443/v1",
                "image-01",
                "MiniMax-Hailuo-2.3",
            ),
        )
    if "newapi" not in BUILTIN_MEDIA_PROVIDERS:
        BUILTIN_MEDIA_PROVIDERS["newapi"] = NewApiGatewayMediaProvider


__all__ = ["NewApiGatewayMediaProvider", "register_gateway_provider"]
