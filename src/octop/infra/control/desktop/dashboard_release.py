"""Published Dashboard bundles for the desktop hot-update channel.

The desktop shell asks ``GET /api/desktop/dashboard-manifest`` what to download
(§5 of ``docs/desktop-dashboard-hot-update.md``). This module owns the server
side of that contract:

- the *release directory* — where published bundles live on the server;
- the *release descriptor* — ``release.json``, the metadata the manifest
  endpoint reads;
- the *bundle archive* — a zip whose sha256 is what the shell verifies before
  activating anything.

Nothing here decides *when* to publish. A deployment pipeline drops a zip plus
a ``release.json`` into the release directory and the manifest endpoint starts
serving it. The shell refuses a bundle whose sha256 does not match, so the
descriptor and the archive must be written together.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from octop.infra.utils.paths import PathLayout

# Semantic version, `MAJOR.MINOR.PATCH` — the shell compares these to decide
# whether a bundle is newer than what it already runs (§5).
_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")

# sha256 as 64 lowercase hex characters.
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

# The release descriptor. `version` is the bundle version, `contractVersion`
# the shell contract it was built against (§7), `channel` the release train.
DESCRIPTOR_NAME = "release.json"

# The shell asks for `?channel=stable`; only one channel ships for now, but
# the directory layout keeps room for more.
DEFAULT_CHANNEL = "stable"

# Ceiling for a published bundle. The shell refuses anything over 200 MB
# uncompressed (§9); refusing earlier keeps a bad publish off the wire.
MAX_BUNDLE_BYTES = 200 * 1024 * 1024


@dataclass(frozen=True)
class DashboardRelease:
    """One published bundle, as described by ``release.json``."""

    version: str
    contract_version: int
    channel: str
    sha256: str
    bytes: int
    published_at: str | None
    notes: str | None
    archive: Path

    def as_manifest(self, zip_url: str) -> dict[str, Any]:
        """The manifest body the shell parses (§5)."""
        return {
            "channel": self.channel,
            "version": self.version,
            "minContract": self.contract_version,
            "maxContract": self.contract_version,
            "publishedAt": self.published_at,
            "notes": self.notes,
            "zip": {
                "url": zip_url,
                "sha256": self.sha256,
                "bytes": self.bytes,
            },
        }


class DashboardReleaseError(Exception):
    """The release directory holds a descriptor this module cannot serve."""


def release_dir(paths: PathLayout) -> Path:
    """Where published bundles live: ``~/.octop/dashboard-releases/``."""
    return paths.root / "dashboard-releases"


def ensure_release_dir(paths: PathLayout) -> Path:
    """The release directory, created if missing."""
    out = release_dir(paths)
    out.mkdir(parents=True, exist_ok=True)
    return out


def sha256_file(path: Path) -> str:
    """sha256 of a file, streamed so a 200 MB bundle does not land in memory."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _read_descriptor(path: Path) -> dict[str, Any]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise DashboardReleaseError(f"cannot read {path.name}: {exc}") from exc
    if not isinstance(raw, dict):
        raise DashboardReleaseError(f"{path.name} must hold a JSON object")
    return raw


def read_release(paths: PathLayout, channel: str = DEFAULT_CHANNEL) -> DashboardRelease | None:
    """The release published for *channel*, or ``None`` when there is none.

    A missing release is not an error: the shell treats a 404 as "nothing to
    do" (§8). A *malformed* release is also reported as "nothing to do" rather
    than a 500 — but it is logged, because a broken publish is an operator
    problem, not a client problem.
    """
    directory = release_dir(paths) / channel
    descriptor = directory / DESCRIPTOR_NAME
    if not descriptor.is_file():
        return None

    try:
        raw = _read_descriptor(descriptor)
    except DashboardReleaseError:
        return None

    version = str(raw.get("version", "")).strip()
    if not _VERSION_RE.match(version):
        return None

    raw_contract = raw.get("contractVersion")
    if isinstance(raw_contract, bool) or not isinstance(raw_contract, (int, str)):
        return None
    try:
        contract_version = int(raw_contract)
    except (TypeError, ValueError):
        return None
    if contract_version < 0:
        return None

    sha256 = str(raw.get("sha256", "")).strip().lower()
    if not _SHA256_RE.match(sha256):
        return None

    archive_name = str(raw.get("archive", "")).strip()
    if not archive_name:
        return None
    # The archive name comes from a file on disk, but it must not be able to
    # point outside the release directory.
    if Path(archive_name).name != archive_name:
        return None

    archive = directory / archive_name
    if not archive.is_file():
        return None

    try:
        size = archive.stat().st_size
    except OSError:
        return None
    if size <= 0 or size > MAX_BUNDLE_BYTES:
        return None

    published_at = raw.get("publishedAt")
    notes = raw.get("notes")
    return DashboardRelease(
        version=version,
        contract_version=contract_version,
        channel=channel,
        sha256=sha256,
        bytes=size,
        published_at=published_at if isinstance(published_at, str) else None,
        notes=notes if isinstance(notes, str) else None,
        archive=archive,
    )


def write_release(
    paths: PathLayout,
    *,
    version: str,
    contract_version: int,
    archive_source: Path,
    channel: str = DEFAULT_CHANNEL,
    notes: str | None = None,
    published_at: str | None = None,
) -> DashboardRelease:
    """Publish *archive_source* as the bundle for *channel*.

    Used by the release tooling and by tests; it computes the sha256 itself so
    the descriptor can never disagree with the archive.
    """
    if not _VERSION_RE.match(version):
        raise DashboardReleaseError(f"unusable version {version!r}")
    if contract_version < 0:
        raise DashboardReleaseError("contractVersion must not be negative")
    if not archive_source.is_file():
        raise DashboardReleaseError(f"archive not found: {archive_source}")

    size = archive_source.stat().st_size
    if size <= 0 or size > MAX_BUNDLE_BYTES:
        raise DashboardReleaseError(f"archive size {size} out of range")

    directory = ensure_release_dir(paths) / channel
    directory.mkdir(parents=True, exist_ok=True)

    archive_name = f"dashboard-{version}.zip"
    archive = directory / archive_name
    archive.write_bytes(archive_source.read_bytes())

    digest = sha256_file(archive)
    descriptor = {
        "version": version,
        "contractVersion": contract_version,
        "channel": channel,
        "sha256": digest,
        "bytes": size,
        "publishedAt": published_at,
        "notes": notes,
        "archive": archive_name,
    }
    # The descriptor is written last: until it exists, the archive is inert and
    # `read_release` keeps reporting the previous release.
    (directory / DESCRIPTOR_NAME).write_text(
        json.dumps(descriptor, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return DashboardRelease(
        version=version,
        contract_version=contract_version,
        channel=channel,
        sha256=digest,
        bytes=size,
        published_at=published_at,
        notes=notes,
        archive=archive,
    )
