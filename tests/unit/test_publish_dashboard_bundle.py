"""The Dashboard bundle publish script, exercised as a release runs it.

The script is the last gate before a bundle reaches the shells, so the cases
that matter are the ones where a bundle is *wrong in a way the shell cannot
report*: a sub-path asset base (the window would come up blank after a
successful download and activation) and a version that disagrees with the
build.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "publish-dashboard-bundle.py"


def _load_script():
    spec = importlib.util.spec_from_file_location("publish_dashboard_bundle", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture()
def dashboard_tree(tmp_path: Path) -> Path:
    """A minimal built dashboard tree."""
    tree = tmp_path / "dashboard"
    (tree / "assets").mkdir(parents=True)
    (tree / "index.html").write_text(
        "<!doctype html><html><head>"
        '<script type="module" crossorigin src="/assets/index.abc123.js"></script>'
        '<link rel="icon" href="/favico.svg">'
        "</head><body></body></html>",
        encoding="utf-8",
    )
    (tree / "assets" / "index.abc123.js").write_text("console.log(1)", encoding="utf-8")
    (tree / "favico.svg").write_text("<svg/>", encoding="utf-8")
    (tree / "build-info.json").write_text(
        json.dumps({"version": "0.4.3", "contractVersion": 3, "builtAt": "2026-12-02T00:00:00Z"}),
        encoding="utf-8",
    )
    return tree


def _prefix_the_references(tree: Path) -> None:
    """Rewrite the asset references the way a ``BASE_URL=/videogen/`` build does."""
    html = tree / "index.html"
    html.write_text(
        html.read_text(encoding="utf-8")
        .replace('src="/', 'src="/videogen/')
        .replace('href="/', 'href="/videogen/'),
        encoding="utf-8",
    )


def _asset_base(tree: Path) -> str:
    return _load_script()._asset_base(tree)


def test_a_root_based_build_is_accepted(dashboard_tree: Path) -> None:
    assert _asset_base(dashboard_tree) == "/"


def test_a_sub_path_build_is_detected(dashboard_tree: Path) -> None:
    """A bundle built with ``BASE_URL=/videogen/`` must not pass unnoticed."""
    _prefix_the_references(dashboard_tree)
    assert _asset_base(dashboard_tree) == "/videogen"


def test_a_real_vite_prefixed_build_is_detected(tmp_path: Path) -> None:
    """The shape vite emits for ``base: "/videogen/"``, taken from a real build.

    Vite only prefixes the URLs it writes; ``vite build`` output layout does not
    depend on ``base``. The HTML below is what vite 8 emitted for
    ``BASE_URL=/videogen/`` (a module script plus two public-dir files), so the
    tree keeps ``assets/…`` at its root and only ``index.html`` grows the
    prefix. The shell would look for ``<dashboardDir>/videogen/assets/…`` and
    find nothing.
    """
    tree = tmp_path / "dashboard"
    (tree / "assets").mkdir(parents=True)
    (tree / "index.html").write_text(
        "<!doctype html><html><head>"
        '<script type="module" crossorigin src="/videogen/assets/index-CWM5153G.js"></script>'
        '<link rel="icon" href="/videogen/favico.svg">'
        '<link rel="manifest" href="/videogen/manifest.json">'
        "</head><body></body></html>",
        encoding="utf-8",
    )
    (tree / "assets" / "index-CWM5153G.js").write_text("console.log(1)", encoding="utf-8")
    (tree / "favico.svg").write_text("<svg/>", encoding="utf-8")
    (tree / "manifest.json").write_text("{}", encoding="utf-8")
    assert _asset_base(tree) == "/videogen"


def test_a_missing_favicon_does_not_make_a_root_build_look_prefixed(tmp_path: Path) -> None:
    """A single-segment reference the build never emitted proves nothing.

    ``public/manifest.json`` is emitted, but nothing checks that; a build with
    a stale ``/favico.svg`` reference and no such file must still pass.
    """
    tree = tmp_path / "dashboard"
    (tree / "assets").mkdir(parents=True)
    (tree / "index.html").write_text(
        "<!doctype html><html><head>"
        '<link rel="icon" href="/favico.svg">'
        '<script type="module" crossorigin src="/assets/index-CWM5153G.js"></script>'
        "</head><body></body></html>",
        encoding="utf-8",
    )
    (tree / "assets" / "index-CWM5153G.js").write_text("console.log(1)", encoding="utf-8")
    assert _asset_base(tree) == "/"


def test_publishing_a_sub_path_build_fails_loudly(dashboard_tree: Path, tmp_path: Path) -> None:
    """The shell would activate it and then render a blank window."""
    _prefix_the_references(dashboard_tree)

    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--tree",
            str(dashboard_tree),
            "--root",
            str(tmp_path / "home"),
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        timeout=120,
        cwd=str(REPO_ROOT),
    )
    assert result.returncode != 0
    assert "octop://app" in result.stdout + result.stderr


def test_publishing_a_root_build_reports_the_version(dashboard_tree: Path, tmp_path: Path) -> None:
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--tree",
            str(dashboard_tree),
            "--root",
            str(tmp_path / "home"),
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        timeout=120,
        cwd=str(REPO_ROOT),
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "0.4.3" in result.stdout


def test_a_version_that_disagrees_with_the_build_is_refused(
    dashboard_tree: Path, tmp_path: Path
) -> None:
    """The shell cross-checks ``build-info.json`` after extraction."""
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--tree",
            str(dashboard_tree),
            "--root",
            str(tmp_path / "home"),
            "--version",
            "9.9.9",
            "--dry-run",
        ],
        capture_output=True,
        text=True,
        timeout=120,
        cwd=str(REPO_ROOT),
    )
    assert result.returncode != 0
    assert "disagrees" in result.stdout + result.stderr
