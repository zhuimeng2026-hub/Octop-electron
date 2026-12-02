"""Unit tests for the published Dashboard bundle store.

The shell verifies the archive's sha256 before activating anything, so the one
thing this store must never do is hand out a descriptor that disagrees with the
bytes on disk. Every case below is a way a publish can go wrong silently.
"""

from __future__ import annotations

import hashlib
import json
import zipfile
from pathlib import Path

import pytest

from octop.infra.control.desktop.dashboard_release import (
    DESCRIPTOR_NAME,
    DashboardReleaseError,
    is_valid_channel,
    read_release,
    release_dir,
    sha256_file,
    write_release,
)
from octop.infra.utils.paths import PathLayout


def _bundle(tmp_path: Path, name: str = "bundle.zip") -> Path:
    archive = tmp_path / name
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("index.html", "<!doctype html><title>hot</title>")
    return archive


def _paths(home: Path) -> PathLayout:
    return PathLayout(root=home)


def test_publishing_writes_the_descriptor_beside_the_archive(tmp_path: Path) -> None:
    paths = _paths(tmp_path)
    release = write_release(
        paths,
        version="0.4.3",
        contract_version=3,
        archive_source=_bundle(tmp_path),
        notes="拆解结论面板支持取消任务",
        published_at="2026-12-02T04:00:00Z",
    )

    descriptor = json.loads(
        (release_dir(paths) / "stable" / DESCRIPTOR_NAME).read_text(encoding="utf-8")
    )
    assert descriptor["version"] == "0.4.3"
    assert descriptor["contractVersion"] == 3
    assert descriptor["sha256"] == release.sha256
    assert descriptor["archive"] == "dashboard-0.4.3.zip"
    assert release.archive.is_file()


def test_the_recorded_digest_is_the_digest_of_the_published_bytes(tmp_path: Path) -> None:
    """The descriptor must be computed, never copied from the caller."""
    release = write_release(
        _paths(tmp_path), version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path)
    )
    assert release.sha256 == hashlib.sha256(release.archive.read_bytes()).hexdigest()
    assert release.sha256 == sha256_file(release.archive)


def test_publishing_twice_keeps_one_active_descriptor(tmp_path: Path) -> None:
    paths = _paths(tmp_path)
    write_release(paths, version="0.4.2", contract_version=3, archive_source=_bundle(tmp_path))
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path))

    release = read_release(paths)
    assert release is not None
    assert release.version == "0.4.3"


def test_nothing_published_reads_as_none(tmp_path: Path) -> None:
    assert read_release(_paths(tmp_path)) is None


def test_an_unknown_channel_reads_as_none(tmp_path: Path) -> None:
    paths = _paths(tmp_path)
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path))
    assert read_release(paths, channel="beta") is None


@pytest.mark.parametrize(
    "channel", ["../stable", "stable/../..", "Stable", "", ".hidden", "a" * 40]
)
def test_unusable_channel_names_are_refused(tmp_path: Path, channel: str) -> None:
    """Channel names become directory names and URL path segments."""
    assert not is_valid_channel(channel)
    assert read_release(_paths(tmp_path), channel=channel) is None
    with pytest.raises(DashboardReleaseError):
        write_release(
            _paths(tmp_path),
            version="0.4.3",
            contract_version=3,
            archive_source=_bundle(tmp_path),
            channel=channel,
        )


def test_an_archive_that_does_not_match_the_descriptor_is_not_served(tmp_path: Path) -> None:
    """A half-copied publish would give every shell a bundle it discards."""
    paths = _paths(tmp_path)
    release = write_release(
        paths, version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path)
    )
    release.archive.write_bytes(b"not the published bytes")

    assert read_release(paths) is None


@pytest.mark.parametrize(
    "patch",
    [
        {"version": "0.4"},
        {"version": "0.4.3-beta.1"},
        {"sha256": "deadbeef"},
        {"contractVersion": -1},
        {"contractVersion": "three"},
        {"archive": "../etc/passwd"},
        {"archive": ""},
    ],
)
def test_a_malformed_descriptor_reads_as_none(tmp_path: Path, patch: dict[str, object]) -> None:
    paths = _paths(tmp_path)
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path))
    descriptor = release_dir(paths) / "stable" / DESCRIPTOR_NAME
    payload = json.loads(descriptor.read_text(encoding="utf-8"))
    payload.update(patch)
    descriptor.write_text(json.dumps(payload), encoding="utf-8")

    assert read_release(paths) is None


def test_a_descriptor_pointing_outside_the_channel_is_not_served(tmp_path: Path) -> None:
    paths = _paths(tmp_path)
    release = write_release(
        paths, version="0.4.3", contract_version=3, archive_source=_bundle(tmp_path)
    )
    outside = tmp_path / "elsewhere.zip"
    outside.write_bytes(release.archive.read_bytes())

    descriptor = release_dir(paths) / "stable" / DESCRIPTOR_NAME
    payload = json.loads(descriptor.read_text(encoding="utf-8"))
    payload["archive"] = str(outside)
    descriptor.write_text(json.dumps(payload), encoding="utf-8")

    assert read_release(paths) is None


@pytest.mark.parametrize("version", ["0.4", "v0.4.3", "0.4.3.1", "", "latest"])
def test_unusable_versions_are_refused(tmp_path: Path, version: str) -> None:
    with pytest.raises(DashboardReleaseError):
        write_release(
            _paths(tmp_path),
            version=version,
            contract_version=3,
            archive_source=_bundle(tmp_path),
        )


def test_the_manifest_body_carries_what_the_shell_validates(tmp_path: Path) -> None:
    release = write_release(
        _paths(tmp_path),
        version="0.4.3",
        contract_version=3,
        archive_source=_bundle(tmp_path),
        notes="n",
        published_at="2026-12-02T04:00:00Z",
    )
    body = release.as_manifest(
        "https://example.test/videogen/api/desktop/dashboard-bundle/stable/0.4.3"
    )

    assert body["version"] == "0.4.3"
    assert body["minContract"] == 3
    assert body["maxContract"] == 3
    assert body["zip"] == {
        "url": "https://example.test/videogen/api/desktop/dashboard-bundle/stable/0.4.3",
        "sha256": release.sha256,
        "bytes": release.bytes,
    }
