"""pre-commit hook 的步骤顺序：re-stage（刷新索引）必须在前端格式化之后。

背景
----
pre-commit 里有一段 re-stage 逻辑（把「本来就已经暂存的文件」重新 ``git add``
一遍），用来把格式化器改写后的内容带进 commit。它原本排在
``make format-frontend``（prettier）**之前**，于是：

- prettier 在 dashboard 源码上的改写只落在工作区，索引里还是 prettier 之前
  的形态；
- 于是 commit 存的并不是 prettier-clean 的形态，HEAD 永远不是；
- 下一个碰这些文件的 commit 又会被 prettier 改一遍 —— 「格式化跑步机」。

这个测试用临时 git 仓库 + 假的 ``make`` / ``npm`` 跑**真的** hook 脚本，
断言：

1. 步骤顺序是 ``format`` -> ``restore-lock`` -> ``format-frontend`` -> build；
2. prettier 的改写进了索引，且工作区与索引一致（没有残留漂移）；
3. ``uv.lock`` 的私网索引 URL 没有被 stage 进索引
   （``restore-lock`` 必须在 re-stage 之前，失败必须中止提交）；
4. ``SKIP_FRONTEND=1`` 时跳过前端步骤，但后端的改写照样进索引；
5. 文档-only 提交（只改 README）完全跳过代码检查；
6. ``SKIP_PRECOMMIT=1`` 直接跳过。
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
HOOK = REPO_ROOT / ".githooks" / "pre-commit"

needs_posix = pytest.mark.skipif(
    os.name == "nt" or shutil.which("bash") is None or shutil.which("git") is None,
    reason="the hook is a POSIX bash script and needs git",
)

# 假的 make：记录调用顺序，并模拟各步骤对工作区的改写。
FAKE_MAKE = """#!/usr/bin/env bash
set -euo pipefail
echo "make $*" >> "$HOOK_LOG"
case "$1" in
  format)
    # 模拟 ruff 改写后端源码
    printf '\\n# ruff formatted\\n' >> src/app.py
    # 模拟 `uv run` 把 lock 的索引改写成本机的私网镜像
    printf 'version = 1\\nsource = { registry = "http://192.168.20.173:4874/simple" }\\n' > uv.lock
    ;;
  restore-lock)
    # 模拟 scripts/restore_lock.py 还原成规范形态
    printf 'version = 1\\nsource = { registry = "https://pypi.org/simple" }\\n' > uv.lock
    ;;
  format-frontend)
    # 模拟 prettier 把 dashboard 源码改写成规范形态
    printf 'export const App = () => null;\\n' > dashboard/src/App.tsx
    ;;
esac
"""

# 假的 npm：只记录调用（build 不做真构建）。
FAKE_NPM = """#!/usr/bin/env bash
set -euo pipefail
echo "npm $*" >> "$HOOK_LOG"
"""

APP_PY = "print('hello')\n"
UV_LOCK = 'version = 1\nsource = { registry = "https://pypi.org/simple" }\n'
# prettier 不认的形态：多空格、缺分号。
APP_TSX_UGLY = "export const App  =  ( ) => null\n"
APP_TSX_PRETTY = "export const App = () => null;\n"


def _run(cmd: list[str], cwd: Path) -> str:
    proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True)
    assert proc.returncode == 0, f"{cmd} failed: {proc.stdout}\n{proc.stderr}"
    return proc.stdout


def _make_repo(tmp_path: Path) -> Path:
    """建一个只含最小文件集的 git 仓库，并预置假的 make/npm。"""
    repo = tmp_path / "repo"
    (repo / "src").mkdir(parents=True)
    (repo / "dashboard" / "src").mkdir(parents=True)
    (repo / "bin").mkdir()

    (repo / "src" / "app.py").write_text(APP_PY)
    (repo / "uv.lock").write_text(UV_LOCK)
    (repo / "dashboard" / "src" / "App.tsx").write_text(APP_TSX_UGLY)
    (repo / "README.md").write_text("# demo\n")

    _run(["git", "init", "-q", "-b", "main"], repo)
    _run(["git", "config", "user.email", "hook@example.com"], repo)
    _run(["git", "config", "user.name", "hook test"], repo)
    _run(["git", "config", "commit.gpgsign", "false"], repo)

    for name, body in (("make", FAKE_MAKE), ("npm", FAKE_NPM)):
        script = repo / "bin" / name
        script.write_text(body)
        script.chmod(0o755)

    return repo


def _run_hook(repo: Path, *, hook: Path = HOOK, env_extra: dict[str, str] | None = None):
    """在临时仓库里跑真 hook。返回 (日志行列表, 进程)。"""
    log = repo / "hook.log"
    env = dict(os.environ)
    env["PATH"] = f"{repo / 'bin'}:{env['PATH']}"
    env["HOOK_LOG"] = str(log)
    env.pop("SKIP_PRECOMMIT", None)
    env.pop("SKIP_FRONTEND", None)
    if env_extra:
        env.update(env_extra)

    proc = subprocess.run(
        ["bash", str(hook)],
        cwd=str(repo),
        capture_output=True,
        text=True,
        env=env,
    )
    lines = log.read_text().splitlines() if log.exists() else []
    return lines, proc


def _index_blob(repo: Path, path: str) -> str:
    """读索引里的内容（即将进入 commit 的内容）。"""
    proc = subprocess.run(
        ["git", "show", f":{path}"], cwd=str(repo), capture_output=True, text=True
    )
    assert proc.returncode == 0, f"{path} not in index: {proc.stderr}"
    return proc.stdout


@needs_posix
def test_prettier_rewrite_reaches_the_index(tmp_path: Path) -> None:
    """prettier 的改写必须进索引，且步骤顺序是 format -> restore-lock -> format-frontend。"""
    repo = _make_repo(tmp_path)
    _run(["git", "add", "src/app.py", "uv.lock", "dashboard/src/App.tsx"], repo)

    lines, proc = _run_hook(repo)

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert lines == [
        "make format",
        "make lint",
        "make typecheck",
        "make test-smoke",
        "make restore-lock",
        "make format-frontend",
        "npm run build",
    ]

    # prettier 的改写进了索引（这是本 bug 的核心断言）。
    assert _index_blob(repo, "dashboard/src/App.tsx") == APP_TSX_PRETTY
    # 工作区与索引一致 —— 没有「prettier 改写滞留在工作区」的漂移。
    assert _run(["git", "diff", "--", "dashboard/src/App.tsx"], repo) == ""
    # 后端 ruff 的改写同样进了索引。
    assert _index_blob(repo, "src/app.py") == APP_PY + "\n# ruff formatted\n"
    # restore-lock 跑在 re-stage 之前：索引里的 lock 是规范形态，不是私网索引。
    assert "pypi.org/simple" in _index_blob(repo, "uv.lock")
    assert "192.168.20.173" not in _index_blob(repo, "uv.lock")


@needs_posix
def test_skip_frontend_still_restages_backend(tmp_path: Path) -> None:
    """SKIP_FRONTEND=1 时跳过前端步骤，但后端改写照样进索引。"""
    repo = _make_repo(tmp_path)
    _run(["git", "add", "src/app.py", "dashboard/src/App.tsx"], repo)

    lines, proc = _run_hook(repo, env_extra={"SKIP_FRONTEND": "1"})

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "make format-frontend" not in lines
    assert "npm run build" not in lines
    # 前端文件未被 prettier 改写，因此索引里仍是原样。
    assert _index_blob(repo, "dashboard/src/App.tsx") == APP_TSX_UGLY
    # 后端改写照样进了索引。
    assert _index_blob(repo, "src/app.py") == APP_PY + "\n# ruff formatted\n"


@needs_posix
def test_docs_only_commit_skips_everything(tmp_path: Path) -> None:
    """只改 README.md 的提交不跑任何代码检查。"""
    repo = _make_repo(tmp_path)
    (repo / "README.md").write_text("# demo\n\n改点东西\n")
    _run(["git", "add", "README.md"], repo)

    lines, proc = _run_hook(repo)

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert lines == []
    assert "Documentation-only" in proc.stdout


@needs_posix
def test_skip_precommit_env_short_circuits(tmp_path: Path) -> None:
    """SKIP_PRECOMMIT=1 直接跳过。"""
    repo = _make_repo(tmp_path)
    _run(["git", "add", "src/app.py"], repo)

    lines, proc = _run_hook(repo, env_extra={"SKIP_PRECOMMIT": "1"})

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert lines == []
    assert "SKIP_PRECOMMIT=1" in proc.stdout


@needs_posix
def test_restage_does_not_sweep_in_unrelated_files(tmp_path: Path) -> None:
    """re-stage 只重新 add 本来就已暂存的文件，不把无关文件带进索引。"""
    repo = _make_repo(tmp_path)
    # 两个已跟踪的文件：一个会被暂存并被 ruff 改写，一个改了但不暂存。
    (repo / "src" / "unrelated.py").write_text("x = 0\n")
    (repo / "src" / "app.py").write_text(APP_PY)
    _run(["git", "add", "."], repo)
    _run(["git", "commit", "-q", "-m", "baseline"], repo)

    # 改了但没暂存的文件：格式化器不碰它，但也不能被卷进 commit。
    (repo / "src" / "unrelated.py").write_text("x = 1\n")
    # 真正要提交的改动（暂存）。
    (repo / "src" / "app.py").write_text(APP_PY + "# edited\n")
    _run(["git", "add", "src/app.py"], repo)

    lines, proc = _run_hook(repo)

    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "src/unrelated.py" not in _run(["git", "diff", "--cached", "--name-only"], repo).split()
    # 未暂存的文件仍然保持未暂存。
    assert "src/unrelated.py" in _run(["git", "diff", "--name-only"], repo).split()
    # 被暂存的文件确实被 re-stage 了（ruff 的改写进了索引）。
    assert _index_blob(repo, "src/app.py") == (APP_PY + "# edited\n" + "\n# ruff formatted\n")
