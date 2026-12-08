"""The New API gateway adapter uses the endpoints the gateway actually serves."""

from __future__ import annotations

import httpx
import pytest
from octop_harness.config import MediaProviderConfig
from octop_harness.media.models import ImageGenerationRequest, VideoGenerationRequest

from octop.infra.agents.settings.gateway_media_provider import (
    NewApiGatewayMediaProvider,
    register_gateway_provider,
)

pytestmark = pytest.mark.anyio


@pytest.fixture(autouse=True)
def _register() -> None:
    register_gateway_provider()


def _config() -> MediaProviderConfig:
    return MediaProviderConfig(
        id="gw",
        provider="newapi",
        api_key="sk-test",
        base_url="https://aikey4k.mengxa.com:8443/v1",
        image_model="image-01",
        video_model="MiniMax-Hailuo-2.3",
    )


async def test_image_submission_uses_the_standard_endpoint() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        import json

        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"data": [{"b64_json": "aGVsbG8="}], "metadata": {"success_count": 1}},
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = NewApiGatewayMediaProvider(_config(), client=client)
        submission = await provider.submit_image(
            ImageGenerationRequest(prompt="a blue circle", count=1)
        )

    assert seen["url"] == "https://aikey4k.mengxa.com:8443/v1/images/generations"
    body = seen["body"]
    assert isinstance(body, dict)
    assert body["response_format"] == "b64_json"
    assert body["model"] == "image-01"
    assert len(submission.artifacts) == 1


async def test_video_submission_uses_the_standard_endpoint() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        return httpx.Response(200, json={"id": "task-1", "status": "queued"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = NewApiGatewayMediaProvider(_config(), client=client)
        submission = await provider.submit_video(VideoGenerationRequest(prompt="a blue circle"))

    assert seen["url"] == "https://aikey4k.mengxa.com:8443/v1/videos"
    assert submission.task is not None
    assert submission.task.task_id == "task-1"
