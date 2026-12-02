"""Tests for the Dashboard hot-update release store.

Covers the server half of the contract in
``docs/desktop-dashboard-hot-update.md`` §5: what the manifest endpoint may
serve and what it must refuse.
"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest

from octop.infra.control.desktop.dashboard_release import (
    DashboardReleaseError,
    read_release,
    release_dir,
    sha256_file,
    write_release,
)
from octop.infra.utils.paths import PathLayout


@pytest.fixture()
def paths(tmp_path: Path) -> PathLayout:
    return PathLayout(root=tmp_path / "octop")


def _make_zip(tmp_path: Path, name: str = "bundle.zip") -> Path:
    archive = tmp_path / name
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("index.html", "<html></html>")
        zf.writestr("build-info.json", json.dumps({"version": "0.4.3", "contractVersion": 3}))
    return archive


def test_no_release_reads_as_none(paths: PathLayout) -> None:
    assert read_release(paths) is None


def test_write_then_read_round_trips(paths: PathLayout, tmp_path: Path) -> None:
    archive = _make_zip(tmp_path)
    written = write_release(
        paths,
        version="0.4.3",
        contract_version=3,
        archive_source=archive,
        notes="拆解结论面板支持取消任务",
        published_at="2026-12-02T04:00:00Z",
    )

    read = read_release(paths)
    assert read is not None
    assert read.version == "0.4.3"
    assert read.contract_version == 3
    assert read.sha256 == written.sha256
    assert read.sha256 == sha256_file(read.archive)
    assert read.bytes == archive.stat().st_size
    assert read.notes == "拆解结论面板支持取消任务"


def test_manifest_body_carries_the_contract_range(paths: PathLayout, tmp_path: Path) -> None:
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))
    release = read_release(paths)
    assert release is not None

    manifest = release.as_manifest("https://example.test/bundle.zip")
    assert manifest["version"] == "0.4.3"
    assert manifest["minContract"] == 3
    assert manifest["maxContract"] == 3
    assert manifest["zip"]["url"] == "https://example.test/bundle.zip"
    assert manifest["zip"]["sha256"] == release.sha256


def test_a_broken_descriptor_reads_as_none(paths: PathLayout, tmp_path: Path) -> None:
    """A malformed publish must not turn into a manifest the shell trusts."""
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))
    descriptor = release_dir(paths) / "stable" / "release.json"
    raw = json.loads(descriptor.read_text(encoding="utf-8"))
    raw["sha256"] = "not-a-sha256"
    descriptor.write_text(json.dumps(raw), encoding="utf-8")

    assert read_release(paths) is None


def test_a_missing_archive_reads_as_none(paths: PathLayout, tmp_path: Path) -> None:
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))
    release = read_release(paths)
    assert release is not None
    release.archive.unlink()

    assert read_release(paths) is None


def test_an_archive_name_cannot_escape_the_release_directory(
    paths: PathLayout, tmp_path: Path
) -> None:
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))
    descriptor = release_dir(paths) / "stable" / "release.json"
    raw = json.loads(descriptor.read_text(encoding="utf-8"))
    raw["archive"] = "../../evil.zip"
    descriptor.write_text(json.dumps(raw), encoding="utf-8")

    assert read_release(paths) is None


def test_write_rejects_an_unusable_version(paths: PathLayout, tmp_path: Path) -> None:
    archive = _make_zip(tmp_path)
    with pytest.raises(DashboardReleaseError):
        write_release(paths, version="0.4", contract_version=3, archive_source=archive)


def test_write_rejects_a_missing_archive(paths: PathLayout, tmp_path: Path) -> None:
    with pytest.raises(DashboardReleaseError):
        write_release(
            paths,
            version="0.4.3",
            contract_version=3,
            archive_source=tmp_path / "nope.zip",
        )


def test_a_newer_release_replaces_the_previous_one(paths: PathLayout, tmp_path: Path) -> None:
    write_release(paths, version="0.4.3", contract_version=3, archive_source=_make_zip(tmp_path))
    write_release(paths, version="0.4.4", contract_version=3, archive_source=_make_zip(tmp_path))

    release = read_release(paths)
    assert release is not None
    assert release.version == "0.4.4"
