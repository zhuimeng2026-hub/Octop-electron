"""uv.lock 的索引 URL 还原：scripts/restore_lock.py。

背景：uv 会把 lock 里的 registry / 文件 URL 改写成当前索引源（本机是内网
镜像），任何一次 `uv run` 都会触发。仓库里只应保留一份规范形态的 lock，
所以 pre-commit 在门禁之后调 `scripts/restore_lock.py` 把它还原回去。

这个测试用真实的临时 git 仓库跑脚本的三个分支：
工作树污染、暂存区污染、依赖确有变化（不许动）。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "restore_lock.py"

needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")

# 规范形态（公网 PyPI）与被污染形态（内网镜像）只差索引主机。
CANON_LOCK = """version = 1
revision = 3
requires-python = ">=3.12"

[[package]]
name = "acme"
version = "5.6.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://files.pythonhosted.org/packages/e5/5e/acme-5.6.0.tar.gz", hash = "sha256:aaa" }
wheels = [
    { url = "https://files.pythonhosted.org/packages/e5/5e/acme-5.6.0-py3-none-any.whl", hash = "sha256:bbb" },
]
"""

MIRROR_LOCK = CANON_LOCK.replace(
    "https://pypi.org/simple", "http://192.168.20.173:4874/simple"
).replace("https://files.pythonhosted.org", "http://192.168.20.173:4874")

# 本机 uv（0.13）写出的 lock 头部 revision 是 5，仓库约定的形态是 3。
# 这不是依赖变更，只是本机工具版本差异——与索引 URL 污染同性质。
REVISION_DRIFT_LOCK = CANON_LOCK.replace("revision = 3", "revision = 5")

# revision 漂移 + 索引 URL 漂移同时出现（真实场景：门禁跑完 uv run 就是这个形态）
REVISION_AND_MIRROR_LOCK = REVISION_DRIFT_LOCK.replace(
    "https://pypi.org/simple", "http://192.168.20.173:4874/simple"
).replace("https://files.pythonhosted.org", "http://192.168.20.173:4874")

# 依赖确有变化：多一个包，索引源也跟着换。
CHANGED_LOCK = MIRROR_LOCK.replace(
    'name = "acme"\nversion = "5.6.0"',
    'name = "acme"\nversion = "5.7.0"',
).replace(
    "acme-5.6.0",
    "acme-5.7.0",
)

# bump 版本号的真实形态：uv 重写 lock 时同时改了头部 revision 和某个包的
# version。前者要剥、后者要留——两件事在同一份 lock 里，不能「全有或全无」。
BUMPED_LOCK = CHANGED_LOCK.replace("revision = 3", "revision = 5")


def _git(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        check=True,
        capture_output=True,
        text=True,
        # Windows 的默认编码是 cp1252，解不出中文输出；统一按 UTF-8 解码。
        encoding="utf-8",
        errors="replace",
    )


def _make_repo(tmp_path: Path, staged: str, worktree: str) -> Path:
    """搭一个仓库：HEAD 里是规范形态，暂存区/工作树按参数写入。"""
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    _git(repo, "config", "user.email", "t@example.com")
    _git(repo, "config", "user.name", "t")
    (repo / "uv.lock").write_text(CANON_LOCK, encoding="utf-8")
    (repo / "README.md").write_text("x\n", encoding="utf-8")
    _git(repo, "add", "uv.lock", "README.md")
    _git(repo, "commit", "-qm", "init")

    (repo / "uv.lock").write_text(staged, encoding="utf-8")
    _git(repo, "add", "uv.lock")
    (repo / "uv.lock").write_text(worktree, encoding="utf-8")
    return repo


def _run(repo: Path) -> subprocess.CompletedProcess[str]:
    """跑脚本。脚本按 git 询问仓库根，所以只要 cwd 对了就行。

    不把脚本拷进临时仓库——那样会在 `git status` 里留下未跟踪的 scripts/，
    干扰「工作树是否干净」的断言。
    """
    return subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=str(repo),
        capture_output=True,
        text=True,
        # 脚本按 UTF-8 输出中文；Windows 默认按 cp1252 解码会抛
        # UnicodeDecodeError。
        encoding="utf-8",
        errors="replace",
    )


@needs_git
def test_worktree_pollution_is_restored_to_index(tmp_path: Path) -> None:
    """工作树被 uv run 改写成镜像 URL → 还原成暂存区形态。"""
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=MIRROR_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "已还原成暂存形态" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    # 暂存区没被动过。
    assert _git(repo, "diff", "--cached", "--name-only").stdout.strip() == ""
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_staged_pollution_is_restored_to_head(tmp_path: Path) -> None:
    """暂存区里只有索引 URL 差异（多半是 `git add -A` 带进来的）→ 还原成 HEAD。"""
    repo = _make_repo(tmp_path, staged=MIRROR_LOCK, worktree=MIRROR_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "已从暂存区还原成 HEAD 形态" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    assert _git(repo, "diff", "--cached", "--name-only").stdout.strip() == ""
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_revision_drift_alone_is_treated_as_pollution(tmp_path: Path) -> None:
    """只有 revision 漂移（本机 uv 写成 5，仓库约定 3）→ 视为污染并还原。

    这不是依赖变更，只是本机 uv 的文件格式版本差异。不还原的话，bump
    版本时会把 revision = 5 提交进仓库——CNB 镜像侧 uv 版本不同，写回时
    又变回别的值，两边一提交就分叉（origin/main 的 uv.lock revision = 5
    就是这么来的）。
    """
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=REVISION_DRIFT_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    # 第 0 步剥掉工作树的 revision 漂移（5 → 3），随后暂存区与工作树
    # 内容一致，第 1 步再走一次索引还原。两条提示都会出现。
    assert "工作树的 uv.lock 的 revision" in proc.stdout
    assert "已还原为 revision = 3" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_revision_drift_on_crlf_worktree_is_still_stripped(tmp_path: Path) -> None:
    """工作树按 CRLF 检出时，revision 漂移仍然要被剥掉。

    回归用例：`_REVISION_RE` 曾用 `^revision = \\d+$`，在 CRLF 行尾下
    `$` 前还有一个 `\\r`，正则匹配不到，剥离被静默跳过——Windows 上
    这个分支从来没跑过，只有 Linux CI 绿。行尾捕获组修好后两边一致。
    """
    # 只把 revision 那一行改成 CRLF（真实场景：git 按 core.autocrlf 检出），
    # 其余行保持 LF，否则整份文件都算「实质改动」，走不到 revision 分支。
    # 必须用二进制写入：`write_text` 在 Windows 上会把 \n 再转成 \r\n，
    # 构造出来的是 \r\r\n，不是被测的形态。
    crlf_drift = REVISION_DRIFT_LOCK.replace("revision = 5\n", "revision = 5\r\n")
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=CANON_LOCK)
    (repo / "uv.lock").write_bytes(crlf_drift.encode("utf-8"))

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "工作树的 uv.lock 的 revision" in proc.stdout
    assert "已还原为 revision = 3" in proc.stdout
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_staged_revision_drift_is_restored_to_head(tmp_path: Path) -> None:
    """暂存区里只有 revision 漂移 → 剥掉，不让它进提交。

    行为说明：revision 在第 0 步被**单独剥掉**（只改这一个字段），而不是
    把整个暂存区还原成 HEAD——后者会连带丢掉同一份 lock 里的真实改动。
    """
    repo = _make_repo(tmp_path, staged=REVISION_DRIFT_LOCK, worktree=REVISION_DRIFT_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "revision" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    assert _git(repo, "diff", "--cached", "--name-only").stdout.strip() == ""
    # 暂存区里的 revision 也已剥掉。
    assert "revision = 3" in _git(repo, "show", ":uv.lock").stdout


@needs_git
def test_revision_and_index_drift_together_are_restored(tmp_path: Path) -> None:
    """revision 漂移 + 索引 URL 漂移同时出现（门禁跑完 uv run 的真实形态）。

    两者同性质，必须一起还原成暂存区形态，而不是只认其中一种。
    """
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=REVISION_AND_MIRROR_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "已还原成暂存形态" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_bump_keeps_real_change_but_strips_revision(tmp_path: Path) -> None:
    """bump 版本号的真实形态：真实变更保留，revision 漂移剥掉。

    uv 重写 lock 时同时改了头部 revision 和 octop 包的 version。这两件事
    性质不同：前者是本机 uv 造成的工具差异，后者是开发者的真实改动。
    混在一起时不能「全有或全无」——必须把 revision 剥掉、把真实变更留下。

    不剥 revision 的话，`revision = 5` 会跟着提交进仓库；CNB 镜像侧 uv 版本
    不同、写回时值不同，两边一提交就分叉。
    """
    # 索引源合规（公网 PyPI），否则会先被索引漂移检查拦下，看不到剥离行为。
    bumped_canon = BUMPED_LOCK.replace(
        "http://192.168.20.173:4874/simple", "https://pypi.org/simple"
    ).replace("http://192.168.20.173:4874", "https://files.pythonhosted.org")
    repo = _make_repo(tmp_path, staged=bumped_canon, worktree=bumped_canon)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "revision" in proc.stdout

    # 暂存区里：revision 回到 3，真实依赖变更（acme 5.7.0）保留。
    staged = _git(repo, "show", ":uv.lock").stdout
    assert "revision = 3" in staged
    assert "revision = 5" not in staged
    assert 'name = "acme"\nversion = "5.7.0"' in staged
    # 工作树同步还原。
    assert (repo / "uv.lock").read_text(encoding="utf-8") == bumped_canon.replace(
        "revision = 5", "revision = 3"
    )


@needs_git
def test_real_dependency_change_is_kept_and_blocks_commit(tmp_path: Path) -> None:
    """依赖确有变化 → 内容一个字都不动，但索引源不对时拦下这次提交。

    暂存的 lock 会被提交进仓库，索引源写进去别的环境就解析不了，私网地址
    也会跟着公开——所以这里必须失败，不能只警告。
    """
    repo = _make_repo(tmp_path, staged=CHANGED_LOCK, worktree=CHANGED_LOCK)

    proc = _run(repo)
    assert proc.returncode == 1, proc.stdout
    assert "依赖确有变化" in proc.stdout
    assert "192.168.20.173:4874" in proc.stdout
    assert "pypi.org/simple uv lock" in proc.stdout
    # 内容原样保留。
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CHANGED_LOCK
    assert _git(repo, "diff", "--cached", "--name-only").stdout.strip() == "uv.lock"


@needs_git
def test_real_dependency_change_with_canonical_index_passes(tmp_path: Path) -> None:
    """依赖确有变化、但索引源已是公网形态 → 放行。"""
    changed_canon = CHANGED_LOCK.replace(
        "http://192.168.20.173:4874/simple", "https://pypi.org/simple"
    ).replace("http://192.168.20.173:4874", "https://files.pythonhosted.org")
    repo = _make_repo(tmp_path, staged=changed_canon, worktree=changed_canon)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stdout
    assert "依赖确有变化" in proc.stdout
    assert "不是仓库的规范形态" not in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == changed_canon


@needs_git
def test_real_change_kept_while_worktree_pollution_is_cleared(tmp_path: Path) -> None:
    """暂存区是真实的依赖变更（公网形态），工作树被门禁改写成私网形态。

    两条分支要一起生效：污染的工作树被还原成暂存形态，而暂存区里的真实
    依赖变更一个字都不能动。
    """
    changed_canon = CHANGED_LOCK.replace(
        "http://192.168.20.173:4874/simple", "https://pypi.org/simple"
    ).replace("http://192.168.20.173:4874", "https://files.pythonhosted.org")
    repo = _make_repo(tmp_path, staged=changed_canon, worktree=CHANGED_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stdout
    assert "已还原成暂存形态" in proc.stdout
    # 工作树回到暂存形态（公网 URL + 新依赖），暂存区原样未动。
    assert (repo / "uv.lock").read_text(encoding="utf-8") == changed_canon
    assert _git(repo, "show", ":uv.lock").stdout == changed_canon
    assert "tomli" not in proc.stdout  # 不是「未暂存的实质改动」那一类


@needs_git
def test_clean_repo_is_left_alone(tmp_path: Path) -> None:
    """本来就干净 → 什么都不做，也不该报「依赖确有变化」。"""
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=CANON_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stderr
    assert "依赖确有变化" not in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CANON_LOCK
    assert _git(repo, "status", "--porcelain").stdout.strip() == ""


@needs_git
def test_unstaged_real_change_is_not_discarded(tmp_path: Path) -> None:
    """工作树里有未暂存的实质改动 → 不许把它连同污染一起清掉。

    未暂存的内容不进这次提交，所以不拦——只提醒。
    """
    repo = _make_repo(tmp_path, staged=CANON_LOCK, worktree=CHANGED_LOCK)

    proc = _run(repo)
    assert proc.returncode == 0, proc.stdout
    assert "未暂存的实质改动" in proc.stdout
    assert (repo / "uv.lock").read_text(encoding="utf-8") == CHANGED_LOCK
