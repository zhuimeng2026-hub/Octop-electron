"""The CNB publish path, exercised end to end against a mock CNB API.

This path had never run in CI, so its failure modes were invisible: a
progress line landing in stdout poisoned the release's ``target_commitish``,
a download page still pointing at the previous release was published
silently, and a rejected token surfaced as "release not found".

``CNB_API_BASE`` makes the scripts talk to a configurable base, so pointing
them at :mod:`tests.support.cnb_mock` drives the real scripts the way a
release does.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from tests.support.bash import resolve_bash
from tests.support.cnb_mock import CnbMock

REPO_ROOT = Path(__file__).resolve().parents[2]
CNB_DIR = REPO_ROOT / "scripts" / "cnb-release"
PUSH_README = CNB_DIR / "push_readme.py"
PUBLISH_RELEASE = CNB_DIR / "publish_release.sh"
PUBLISH_FROM_GITHUB = CNB_DIR / "publish_from_github.sh"

TAG = "v1.6.0"
REPO = "mengxa.com/ZHIYINGJIANG"

bash = resolve_bash()
needs_bash = pytest.mark.skipif(bash is None, reason="needs a bash that can open a Windows path")


@pytest.fixture
def python3_shim(tmp_path: Path) -> Path:
    """A ``python3`` on PATH that is the interpreter running this test."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    shim = bin_dir / "python3"
    shim.write_text(f'#!/bin/sh\nexec "{sys.executable}" "$@"\n', encoding="utf-8")
    shim.chmod(0o755)
    return bin_dir


@pytest.fixture
def git_repo(tmp_path: Path) -> Path:
    """A local git repository standing in for the CNB release repository.

    The download page is pushed with git (CNB has no contents-write API),
    so the test needs a real repository to push to.
    """
    remote = tmp_path / "remote.git"
    seed = tmp_path / "seed"
    seed.mkdir()
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    subprocess.run(["git", "init", "--quiet", "-b", "main", str(seed)], check=True, env=env)
    subprocess.run(["git", "config", "user.name", "seed"], cwd=seed, check=True, env=env)
    subprocess.run(["git", "config", "user.email", "seed@local"], cwd=seed, check=True, env=env)
    (seed / "README.md").write_text("seed\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=seed, check=True, env=env)
    subprocess.run(["git", "commit", "--quiet", "-m", "seed"], cwd=seed, check=True, env=env)
    subprocess.run(
        ["git", "clone", "--quiet", "--bare", str(seed), str(remote)], check=True, env=env
    )
    return remote


@pytest.fixture
def cnb() -> CnbMock:
    with CnbMock() as mock:
        yield mock


def _env(mock: CnbMock, shim: Path, git_base: Path | None = None) -> dict[str, str]:
    env = dict(os.environ)
    env["CNB_API_BASE"] = mock.api_base
    env["GITHUB_API_BASE"] = mock.github_api_base
    env["CNB_TOKEN"] = "test-token"
    env["GH_TOKEN"] = "test-token"
    if git_base is not None:
        env["CNB_GIT_BASE"] = str(git_base)
    env["PATH"] = f"{shim}{os.pathsep}{env.get('PATH', '')}"
    return env


def _push_readme(
    mock: CnbMock,
    shim: Path,
    git_base: Path,
    tag: str = TAG,
    template_dir: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    args = [
        sys.executable,
        str(PUSH_README),
        "--repo",
        REPO,
        "--tag",
        tag,
    ]
    if template_dir is not None:
        args += ["--dir", str(template_dir)]
    return subprocess.run(
        args,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_env(mock, shim, git_base),
        timeout=120,
        check=False,
    )


@needs_bash
def _publish_release(
    mock: CnbMock, shim: Path, assets_dir: Path, notes: Path
) -> subprocess.CompletedProcess[str]:
    args = [
        bash,
        str(PUBLISH_RELEASE),
        "--tag",
        TAG,
        "--repo",
        REPO,
        "--assets-dir",
        str(assets_dir),
        "--body-file",
        str(notes),
    ]
    return subprocess.run(
        args,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_env(mock, shim),
        timeout=180,
        check=False,
    )


@pytest.fixture
def release_inputs(tmp_path: Path) -> tuple[Path, Path]:
    assets = tmp_path / "assets"
    assets.mkdir()
    (assets / "Octop-desktop-windows-amd64-1.6.0.zip").write_bytes(b"x" * 2048)
    (assets / "Octop-video-components-windows-x64-1.6.0.zip").write_bytes(b"y" * 1024)
    notes = tmp_path / "notes.md"
    notes.write_text("# 1.6.0\n\nNOTES-MARKER-42\n", encoding="utf-8")
    return assets, notes


def test_push_readme_prints_only_the_sha(cnb: CnbMock, python3_shim: Path, git_repo: Path) -> None:
    """The caller pipes stdout into the release step: anything else is garbage."""
    result = _push_readme(cnb, python3_shim, git_repo)

    assert result.returncode == 0, result.stderr
    assert re.fullmatch(r"[0-9a-f]{40}", result.stdout.strip())
    assert len(result.stdout.strip().splitlines()) == 1
    # The progress belongs on stderr, not in the captured sha.
    assert "updated" in result.stderr


def test_download_page_points_at_this_release(
    cnb: CnbMock, python3_shim: Path, git_repo: Path
) -> None:
    """A page that still names another release would send users to old installers."""
    result = _push_readme(cnb, python3_shim, git_repo)
    assert result.returncode == 0, result.stderr

    page = _read_remote_file(git_repo, "README.md")
    assert TAG in page
    assert "v1.4.0" not in page
    assert set(re.findall(r"\d+\.\d+\.\d+", page)) == {"1.6.0"}
    # The download link must point at CNB, not at the old Gitee host.
    assert "cnb.cool" in page or "releases/download" in page
    assert "gitee.com" not in page


def test_download_page_offers_one_entry_only(
    cnb: CnbMock, python3_shim: Path, git_repo: Path
) -> None:
    """A second entry for the same program reads as a second build."""
    result = _push_readme(cnb, python3_shim, git_repo)
    assert result.returncode == 0, result.stderr

    page = _read_remote_file(git_repo, "README.md")
    assert "Octop-desktop-windows-amd64-1.6.0.zip" in page
    # Both templates (zh + en): no second download entry for the exe.
    assert "/Octop.exe" not in page


def test_download_page_with_a_stale_tag_is_refused(
    cnb: CnbMock, python3_shim: Path, git_repo: Path, tmp_path: Path
) -> None:
    """A template that did not follow the release must stop the publish."""
    poisoned = tmp_path / "poisoned"
    poisoned.mkdir()
    for name in ("REPO_README.md", "REPO_README.en.md"):
        text = (CNB_DIR / name).read_text(encoding="utf-8").replace("{{TAG}}", "v1.4.0")
        (poisoned / name).write_text(text, encoding="utf-8")

    result = _push_readme(cnb, python3_shim, git_repo, template_dir=poisoned)

    assert result.returncode != 0
    assert "v1.4.0" in (result.stdout + result.stderr)


@needs_bash
def test_release_carries_a_clean_target_commitish(
    cnb: CnbMock, python3_shim: Path, release_inputs: tuple[Path, Path]
) -> None:
    """The release must point at a commit of the RELEASE repository."""
    assets, notes = release_inputs

    result = _publish_release(cnb, python3_shim, assets, notes)

    assert result.returncode == 0, result.stdout + result.stderr
    created = cnb.calls("POST", "/-/releases")
    assert len(created) == 1
    payload = json.loads(created[0]["body"])
    assert payload["tag_name"] == TAG
    # CNB only accepts a commitish that exists in the release repository, so
    # this is a branch name — not a SHA from the code repository.
    assert payload["target_commitish"] in ("main", "master")
    # The notes are published verbatim, so they must not carry the CR of a
    # file written on Windows.
    assert "\r" not in payload["body"]
    assert payload["body"] == notes.read_text(encoding="utf-8").replace("\r\n", "\n").rstrip("\n")


@needs_bash
def test_the_upload_walks_the_three_step_handshake(
    cnb: CnbMock, python3_shim: Path, release_inputs: tuple[Path, Path]
) -> None:
    """CNB uploads in three steps: slot → presigned PUT → verification."""
    assets, notes = release_inputs

    result = _publish_release(cnb, python3_shim, assets, notes)

    assert result.returncode == 0, result.stdout + result.stderr
    # 1. the slot request, 2. the presigned PUT, 3. the confirmation.
    assert len(cnb.calls("POST", "/asset-upload-url")) == 2
    assert len(cnb.calls("PUT", "")) == 2
    # The confirmations are POSTs to /verify/<token>/<name>.
    assert len(cnb.calls("POST", "")) == 5  # 1 release + 2 slots + 2 confirmations
    assert cnb.uploaded_names() == [
        "Octop-desktop-windows-amd64-1.6.0.zip",
        "Octop-video-components-windows-x64-1.6.0.zip",
    ]


@needs_bash
def test_republish_is_idempotent_and_refreshes_the_notes(
    cnb: CnbMock, python3_shim: Path, release_inputs: tuple[Path, Path]
) -> None:
    """Re-running must not create a second release."""
    assets, notes = release_inputs
    assert _publish_release(cnb, python3_shim, assets, notes).returncode == 0

    notes.write_text("# 1.6.0\n\nNOTES-MARKER-43\n", encoding="utf-8")
    assert _publish_release(cnb, python3_shim, assets, notes).returncode == 0

    assert len(cnb.calls("POST", "/-/releases")) == 1
    # The body carries the download links — a re-publish must refresh it.
    assert len(cnb.calls("PATCH", "")) == 1
    assert cnb.releases[TAG]["body"].endswith("NOTES-MARKER-43")


@needs_bash
def test_a_rejected_token_fails_loudly(
    python3_shim: Path, release_inputs: tuple[Path, Path]
) -> None:
    """401/403 is not "the release does not exist" — the token is the problem."""
    assets, notes = release_inputs
    with CnbMock(fault="403:releases") as mock:
        result = _publish_release(mock, python3_shim, assets, notes)

    output = result.stdout + result.stderr
    assert result.returncode != 0
    assert "rejected the token" in output
    # The real cause must not be reported as "could not create the release".
    assert "could not create the release" not in output


# -- the whole script, GitHub side included ----------------------------------
@needs_bash
def _publish_from_github(
    mock: CnbMock, shim: Path, git_base: Path, tmp_path: Path
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            bash,
            str(PUBLISH_FROM_GITHUB),
            "--tag",
            TAG,
            "--source-repo",
            "owner/Octop",
            "--repo",
            REPO,
            "--work-dir",
            str(tmp_path / "work"),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=_env(mock, shim, git_base),
        timeout=300,
        check=False,
    )


@needs_bash
def test_the_whole_publish_script_runs_end_to_end(
    cnb: CnbMock, python3_shim: Path, git_repo: Path, tmp_path: Path
) -> None:
    """Download the assets, build the notes, sync the page, create the release."""
    cnb.set_github_asset("Octop-desktop-windows-amd64-1.6.0.zip", b"x" * 2048)
    cnb.set_github_asset("Octop-video-components-windows-x64-1.6.0.zip", b"y" * 1024)

    result = _publish_from_github(cnb, python3_shim, git_repo, tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    created = cnb.calls("POST", "/-/releases")
    assert len(created) == 1
    payload = json.loads(created[0]["body"])
    assert payload["tag_name"] == TAG
    assert payload["target_commitish"]
    assert "Octop-desktop-windows-amd64-1.6.0.zip" in payload["body"]
    # The download page was pushed for this tag.
    assert TAG in _read_remote_file(git_repo, "README.md")


@needs_bash
def test_a_truncated_download_is_refused(
    cnb: CnbMock, python3_shim: Path, git_repo: Path, tmp_path: Path
) -> None:
    """A half-downloaded installer must never reach CNB."""
    cnb.set_github_asset("Octop-desktop-windows-amd64-1.6.0.zip", b"x" * 100, reported_size=2048)

    result = _publish_from_github(cnb, python3_shim, git_repo, tmp_path)

    assert result.returncode != 0
    assert "truncated" in (result.stdout + result.stderr)
    assert not cnb.releases


@needs_bash
def test_a_missing_asset_is_refused(
    cnb: CnbMock, python3_shim: Path, git_repo: Path, tmp_path: Path
) -> None:
    """A 404 must abort the download instead of saving the error page."""
    cnb.set_github_asset("Octop-desktop-windows-amd64-1.6.0.zip", b"x" * 2048)
    # The release promises an asset the server does not serve.
    cnb.github_missing.add("Octop-video-components-windows-x64-1.6.0.zip")

    result = _publish_from_github(cnb, python3_shim, git_repo, tmp_path)

    assert result.returncode != 0
    assert not cnb.releases


def _read_remote_file(remote: Path, name: str) -> str:
    """Read a file from the local repository standing in for the CNB remote."""
    result = subprocess.run(
        ["git", "show", f"main:{name}"],
        cwd=remote,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return result.stdout
