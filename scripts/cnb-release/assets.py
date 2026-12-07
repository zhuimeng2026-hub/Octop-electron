"""Which release assets belong on the CNB release.

Two rules decide it:

* the release carries what a remote-client reader needs: the client itself
  plus the video components. The slim build (it runs a local runtime the user
  fetches separately) and the Python packages stay on the GitHub Release —
  the download page and the release notes do not offer them, so carrying them
  here would leave attachments nobody links to;
* CNB accepts a release attachment up to 5 GB, so unlike Gitee (100 MB) there
  is no size-based split: everything that belongs on the release is uploaded.
  The limit is only enforced as a guard, because uploading far past it wastes
  time and the attachment would be rejected anyway.

This round delivers the Windows client only (see
``docs/desktop-windows-build.md``), so the macOS and Linux artifacts are
left out as well.

Both the download page and the release notes use these rules, so they live
here instead of being written twice.
"""

from __future__ import annotations

# CNB accepts a release attachment up to 5 GB.
# https://docs.cnb.cool/zh/develops/openapi.html — the attachments plugin
# documents "暂支持 5GB 以内的文件上传".
CNB_ATTACHMENT_LIMIT_MB = 5120
CNB_ATTACHMENT_LIMIT_BYTES = CNB_ATTACHMENT_LIMIT_MB * 1024 * 1024

# The platform tokens the release asset names carry.
PLATFORMS = ("windows", "darwin", "linux")

# Artifacts that are not distributed as release attachments.
NOT_ON_RELEASE = ("slim", ".whl", ".tar.gz")


def is_on_release(name: str) -> bool:
    """Whether this artifact is distributed as a release attachment."""
    lowered = name.lower()
    return not any(marker in lowered for marker in NOT_ON_RELEASE)


def is_small(asset: dict) -> bool:
    """Whether the asset fits the CNB attachment limit (5 GB).

    Everything that belongs on the release fits — the split that Gitee
    needed no longer applies. The check stays as a guard so an oversized
    file is reported instead of being uploaded and rejected.
    """
    return asset.get("size", 0) < CNB_ATTACHMENT_LIMIT_BYTES


def platform_of(name: str) -> str | None:
    """The platform an asset belongs to, None when it fits every platform."""
    lowered = name.lower()
    for platform in PLATFORMS:
        if platform in lowered:
            return platform
    return None


def matches_platform(name: str, platform: str | None) -> bool:
    """Whether an asset belongs to the platform this round delivers.

    An empty platform or ``all`` keeps every asset. Assets without a
    platform token (the wheel, the sdist, the fnOS package) always belong.
    """
    if not platform or platform == "all":
        return True
    asset_platform = platform_of(name)
    return asset_platform is None or asset_platform == platform


def select(assets: list[dict], platform: str | None) -> tuple[list[dict], list[dict]]:
    """Split the assets into the ones the release carries and the ones it links.

    The first list holds everything that belongs on the release and fits the
    attachment limit. The second holds anything past the limit — with a 5 GB
    cap that is normally empty, but it keeps the "link it from the body"
    path alive for the rare oversized artifact.

    Assets that are not distributed on the release at all (the slim build,
    the Python packages) are in neither list.
    """
    wanted = [
        a
        for a in assets
        if is_on_release(a.get("name", "")) and matches_platform(a.get("name", ""), platform)
    ]
    small = [a for a in wanted if is_small(a)]
    large = [a for a in wanted if not is_small(a)]
    return small, large
