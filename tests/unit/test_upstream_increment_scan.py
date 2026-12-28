"""tests/unit/test_upstream_increment_scan.py — 上游增量巡检脚本的回归测试。

巡检脚本要回答的是一个决策问题：「上游有什么是二开还没接的，接进来会撞什么」。
判错的代价是双向的：

- **漏报**（已接却报成待接）：人白接一遍，还可能把二开已经有的改动改回去。
- **误报**（待接却报成已接）：上游的修复悄悄漏掉，直到线上出问题才发现。

所以三道证据各自都要钉住：

1. ``patch-id`` —— 同一个补丁（最硬）。
2. ``title``  —— 二开逐个 cherry-pick 上游 PR，解过冲突改了内容，patch-id 不等了，
   但标题（含上游 PR 号）会原样带过来。
3. ``content`` —— 二开用别的方式做了同一件事：最终文件内容一致，但补丁不同。

外加一条口径：**试摘的冲突面要真的量出来**，不能只说「有冲突」。
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

_SCRIPT = (
    Path(__file__).resolve().parents[2]
    / "scripts"
    / "nightly"
    / "upstream-scan"
    / "upstream_increment_scan.py"
)


def _load():
    spec = importlib.util.spec_from_file_location("upstream_increment_scan", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _load_gate_context():
    path = _SCRIPT.with_name("gate_context.py")
    spec = importlib.util.spec_from_file_location("gate_context", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _git(repo: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        check=False,
        # Windows 的默认编码是 cp1252，解不出中文提交信息；统一按 UTF-8 解码。
        encoding="utf-8",
        errors="replace",
    )
    assert proc.returncode == 0, f"git {' '.join(args)} 失败：{proc.stderr}"
    return proc.stdout.strip()


def _commit(repo: Path, message: str, files: dict[str, str]) -> str:
    for name, content in files.items():
        path = repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-m", message)
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def scenario(tmp_path: Path) -> dict[str, str | Path]:
    """造一个「上游 / 二开」两线分叉的仓库，覆盖三道证据 + 待接 + 冲突。

    上游线（``upstream`` 分支，自分叉点起 5 个提交）：

    - ``up1`` 二开逐字 cherry-pick 了 → 应判已接（patch-id）
    - ``up2`` 二开 cherry-pick 后改了内容 → 应判已接（title）
    - ``up3`` 二开没接，且二开改过同一行 → 应判待接 + 冲突
    - ``up4`` 二开没接，落在别的文件 → 应判待接 + 干净
    - ``up5`` 二开用「删了重建」的方式做了同一件事 → 应判已接（content）

    二开线（``base`` 分支）。
    """
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "--quiet")
    _git(repo, "symbolic-ref", "HEAD", "refs/heads/main")
    _git(repo, "config", "user.name", "octop-test")
    _git(repo, "config", "user.email", "octop-test@example.com")
    # Windows 上默认 CRLF 会把同一份内容存成两个 blob，patch-id 就对不上了
    _git(repo, "config", "core.autocrlf", "false")
    _git(repo, "config", "commit.gpgsign", "false")

    root = _commit(
        repo,
        "base: initial",
        {"f.txt": "line1\nline2 base\nline3\n", "m.txt": "m base\n"},
    )

    # ── 上游线 ────────────────────────────────────────────────────────────
    _git(repo, "checkout", "--quiet", "-b", "upstream")
    up1 = _commit(repo, "feat: upstream one (#1)", {"f.txt": "line1\nline2 base\nline3 up1\n"})
    up2 = _commit(repo, "feat: upstream two (#2)", {"g.txt": "g up2\n"})
    # up3 改的是第 2 行——二开后来也改了同一行，接的时候必撞
    up3 = _commit(repo, "feat: upstream three (#3)", {"f.txt": "line1\nline2 up3\nline3 up1\n"})
    up4 = _commit(repo, "feat: upstream four (#4)", {"h.txt": "h up4\n"})
    up5 = _commit(repo, "feat: upstream five (#5)", {"m.txt": "m up5\n"})

    # ── 二开线 ────────────────────────────────────────────────────────────
    _git(repo, "checkout", "--quiet", "-b", "base", root)
    _git(repo, "cherry-pick", up1)  # 逐字 → patch-id 相同
    # 补一句提交说明：让二开侧的 SHA 与上游不同。
    # 不补的话，同一秒、同一身份下的 cherry-pick 会复现出**完全相同的 SHA**，
    # 上游那个提交就成了二开的祖先，压根不进候选集——测不到「已接但 SHA 不同」。
    _git(repo, "commit", "--amend", "-m", "feat: upstream one (#1)\n\n二开侧 cherry-pick")
    _git(repo, "cherry-pick", up2)  # 接着改了内容 → patch-id 不同，标题相同
    (repo / "g.txt").write_text("g up2\n二开自己加的一行\n", encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "--amend", "--no-edit")
    # 二开自己也改了 f.txt 的同一行 → 将来接 up3 必冲突
    _commit(repo, "feat: 二开自己的改动", {"f.txt": "line1\nline2 二开\nline3 up1\n"})
    # 二开把 m.txt 删了重建，内容与上游 up5 之后一致，但补丁形态不同
    _git(repo, "rm", "--quiet", "m.txt")
    _commit(repo, "chore: 删掉 m.txt", {})
    _commit(repo, "chore: 重建 m.txt", {"m.txt": "m up5\n"})

    return {
        "repo": repo,
        "root": root,
        "up1": up1,
        "up2": up2,
        "up3": up3,
        "up4": up4,
        "up5": up5,
    }


def _run_scan(scenario: dict[str, str | Path], tmp_path: Path) -> dict:
    module = _load()
    report_dir = tmp_path / "reports"
    rc = module.main(
        [
            "--repo",
            str(scenario["repo"]),
            "--base",
            "base",
            "--upstream",
            "upstream",
            "--probe-dir",
            str(tmp_path / "probe"),
            "--report-dir",
            str(report_dir),
            "--run-id",
            "test",
        ]
    )
    assert rc == 0
    payload = json.loads((report_dir / "test" / "upstream-scan.json").read_text(encoding="utf-8"))
    return payload


def test_identical_pick_is_integrated_by_patch_id(scenario, tmp_path):
    """二开逐字 cherry-pick 过的上游提交 → 已接，依据是 patch-id。"""
    payload = _run_scan(scenario, tmp_path)
    integrated = {item["sha"]: item for item in payload["integrated"]}
    assert scenario["up1"] in integrated
    assert integrated[scenario["up1"]]["reason"] == "patch-id"


def test_edited_pick_is_integrated_by_title(scenario, tmp_path):
    """二开 cherry-pick 后改过内容 → patch-id 不等，但标题相同，仍算已接。"""
    payload = _run_scan(scenario, tmp_path)
    integrated = {item["sha"]: item for item in payload["integrated"]}
    assert scenario["up2"] in integrated
    assert integrated[scenario["up2"]]["reason"] == "title"


def test_rebuilt_content_is_integrated_by_content(scenario, tmp_path):
    """二开用别的补丁做到同一份内容 → 内容全等即算已接。"""
    payload = _run_scan(scenario, tmp_path)
    integrated = {item["sha"]: item for item in payload["integrated"]}
    assert scenario["up5"] in integrated
    assert integrated[scenario["up5"]]["reason"] == "content"


def test_gate_summary_uses_aggregate_status_not_backend_status(tmp_path):
    """JS failure must prevent a backend-pass report from appearing globally green."""
    report = tmp_path / "summary.md"
    report.write_text(
        "- 被测版本：" + "a" * 40 + "\n- 结论：**fail**\n- 后端结论：**pass**\n",
        encoding="utf-8",
    )
    gate = _load().read_gate_summary(report)
    assert gate["verdict"] == "fail"
    state = tmp_path / "run-state.json"
    state.write_text(
        json.dumps({"commit": "a" * 40, "status": "fail", "scheduled_date": "2026-12-01"}),
        encoding="utf-8",
    )
    assert _load().read_gate_summary(state)["verdict"] == "fail"


def test_gate_state_rejects_stale_mismatched_and_partial_runs(tmp_path):
    """The 01:15 context must never fall back to yesterday or a partial run."""
    select = _load_gate_context().select_gate_state
    scope = "Python backend, Dashboard, Electron desktop"

    def write(run_id, date, sha, run_scope, status="pass"):
        path = tmp_path / run_id / "run-state.json"
        path.parent.mkdir(parents=True)
        path.write_text(
            json.dumps(
                {
                    "run_id": run_id,
                    "scheduled_date": date,
                    "commit": sha,
                    "scope": run_scope,
                    "status": status,
                }
            ),
            encoding="utf-8",
        )
        return path

    sha = "a" * 40
    write("yesterday", "2026-11-30", sha, scope)
    path, note = select(tmp_path, sha, "2026-12-01")
    assert path == "" and "当日没有" in note

    wrong_sha = "b" * 40
    write("wrong-sha", "2026-12-01", wrong_sha, scope)
    path, note = select(tmp_path, sha, "2026-12-01")
    assert path == "" and "SHA" in note
    (tmp_path / "wrong-sha" / "run-state.json").unlink()

    write("partial", "2026-12-01", sha, "Python backend")
    path, note = select(tmp_path, sha, "2026-12-01")
    assert path == "" and "范围不完整" in note
    (tmp_path / "partial" / "run-state.json").unlink()

    write("running", "2026-12-01", sha, scope, status="running")
    path, note = select(tmp_path, sha, "2026-12-01")
    assert path == "" and "仍在运行" in note
    (tmp_path / "running" / "run-state.json").unlink()

    full = write("full", "2026-12-01", sha, scope, status="fail")
    path, note = select(tmp_path, sha, "2026-12-01")
    assert path == str(full) and not note


def test_unpicked_commits_are_pending_in_upstream_order(scenario, tmp_path):
    """没接的上游提交按上游历史顺序列出——这就是「建议的接法顺序」。"""
    payload = _run_scan(scenario, tmp_path)
    pending = [item["sha"] for item in payload["pending"]]
    assert pending == [scenario["up3"], scenario["up4"]]
    assert payload["summary"]["integrated"] == 3
    assert payload["summary"]["pending"] == 2


def test_conflicting_commit_reports_the_conflicting_file(scenario, tmp_path):
    """冲突面要真的量出来：报出撞到的文件，不能只说「有冲突」。"""
    payload = _run_scan(scenario, tmp_path)
    pending = {item["sha"]: item for item in payload["pending"]}
    up3 = pending[scenario["up3"]]
    assert up3["probe"] == "conflict"
    assert up3["conflict_files"] == ["f.txt"]

    up4 = pending[scenario["up4"]]
    assert up4["probe"] == "clean"
    assert up4["conflict_files"] == []
    assert payload["summary"]["conflict_files"] == 1


def test_report_files_are_written(scenario, tmp_path):
    """报告要同时出机器可读（json）和人看的（md），外加一份 latest 便于翻。"""
    _run_scan(scenario, tmp_path)
    report_dir = tmp_path / "reports"
    assert (report_dir / "test" / "upstream-scan.json").is_file()
    assert (report_dir / "test" / "upstream-scan.md").is_file()
    assert (report_dir / "latest.md").is_file()
    markdown = (report_dir / "test" / "upstream-scan.md").read_text(encoding="utf-8")
    assert "上游增量巡检报告" in markdown
    assert "待接提交" in markdown


def test_probe_leaves_the_repo_untouched(scenario, tmp_path):
    """巡检是只读的：跑完二开线的树必须还是原样。"""
    repo = Path(scenario["repo"])
    before = _git(repo, "rev-parse", "base")
    status_before = _git(repo, "status", "--porcelain", "base")
    _run_scan(scenario, tmp_path)
    assert _git(repo, "rev-parse", "base") == before
    assert _git(repo, "status", "--porcelain", "base") == status_before
