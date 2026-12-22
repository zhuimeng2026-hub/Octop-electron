#!/usr/bin/env python3
"""隔离仓库 + 假远端的演练台。

**为什么不用真仓库演练**：这套编排会推 ``main``、合 ``develop``、跑全量测试。
演练必须能在「什么都不会真的发生」的前提下，把六种情形逐个走一遍：

1. 正常合并；
2. 有冲突且能解；
3. 模型超时 → 跳过该 PR 及其依赖项，继续处理别的；
4. 测试失败 → ``main`` 保持原位；
5. 局部测试返回 ``0`` → 发布被拦住；
6. 测试期间 ``develop`` 前进 → 仍只推进已验证的 SHA。

**怎么造**：一个裸库当「GitHub」，另建一个裸库当「集成远端」，再用若干普通
工作树造出带冲突的分支与 ``refs/pull/<n>/head``。所有 remote 都是本地路径，
网络与凭据完全不在场。
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

IDENTITY = [
    "-c",
    "user.name=harness",
    "-c",
    "push.autoSetupRemote=true",
    "-c",
    "push.default=current",
    "-c",
    "user.email=harness@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "tag.gpgsign=false",
]


def git(cwd: Path, *args: str, check: bool = True, input_text: str | None = None) -> str:
    proc = subprocess.run(
        ["git", "-C", str(cwd), *IDENTITY, *args],
        input=input_text,
        capture_output=True,
        text=True,
        check=False,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{proc.stderr or proc.stdout}")
    return proc.stdout


def rev(cwd: Path, ref: str) -> str:
    return git(cwd, "rev-parse", ref, check=False).strip()


def write(root: Path, name: str, text: str) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@dataclass
class Fixture:
    """一套隔离的远端 + 工作树。"""

    root: Path
    source: Path  # 裸库，扮演 GitHub
    work: Path  # 造 PR 用

    # 便于断言
    def source_sha(self, branch: str) -> str:
        return rev(self.source, f"refs/heads/{branch}")


def init_fixture(root: Path) -> Fixture:
    """建一套「GitHub + 集成远端 + 造 PR 的工作树」。"""
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    source = root / "github.git"
    integration = root / "integration.git"
    work = root / "work"

    # push.autoSetupRemote：clone 一个还没提交的空库时不会有远程追踪分支，
    # 不设这个标志的话第一次 `git push -q origin HEAD:refs/heads/main` 会被静默跳过。
    subprocess.run(
        ["git", "init", "--bare", "-q", "--initial-branch=main", str(source)], check=True
    )
    subprocess.run(
        ["git", "init", "--bare", "-q", "--initial-branch=develop", str(integration)], check=True
    )
    subprocess.run(["git", "init", "-q", "--initial-branch=develop", str(work)], check=True)
    # 工作树以裸库为 remote：编排在工作树里 fetch / merge，远端名必须是它认识的。
    subprocess.run(["git", "-C", str(work), "remote", "add", "source", str(source)], check=True)
    mirror = root / "mirror.git"
    subprocess.run(["git", "init", "--bare", "-q", str(mirror)], check=True)
    subprocess.run(["git", "-C", str(work), "remote", "add", "mirror", str(mirror)], check=True)
    subprocess.run(
        ["git", "-C", str(work), "remote", "add", "integration", str(integration)], check=True
    )

    write(work, "README.md", "# demo\n\ndemo repo for nightly orchestrator tests\n")
    write(work, "app.txt", "base line\n")
    git(work, "add", "-A")
    git(work, "commit", "-q", "-m", "chore: base")
    git(work, "push", "-q", "source", "develop:refs/heads/develop")
    git(work, "push", "-q", "source", "develop:refs/heads/main")
    git(work, "push", "-q", "integration", "develop:refs/heads/develop")
    return Fixture(root=root, source=source, work=work)


def make_pr(
    fx: Fixture,
    number: int,
    *,
    files: dict[str, str],
    title: str = "",
    body: str = "",
    draft: bool = False,
    labels: tuple[str, ...] = ("nightly-merge",),
    review: str = "APPROVED",
    base: str = "develop",
    author: str = "dev",
    from_branch: str | None = None,
) -> str:
    """在 ``work`` 里造一条 PR 分支并推到 ``refs/pull/<n>/head``。

    返回 PR 头 SHA。工作树最后回到 develop，方便下一次调用。
    """
    work = fx.work
    git(work, "fetch", "-q", "source", "develop:refs/remotes/source/develop")
    git(work, "checkout", "-q", "-B", from_branch or f"feature/pr{number}", "source/develop")
    for name, content in files.items():
        write(work, name, content)
    git(work, "add", "-A")
    git(work, "commit", "-q", "-m", title or f"feat: pr {number}")
    head = rev(work, "HEAD")
    # PR 头是可变引用：同一 PR 再推一次就是「入队后有新提交」的情形。
    git(work, "push", "-q", "--force", "source", f"{head}:refs/pull/{number}/head")
    git(work, "checkout", "-q", "develop")
    inv = fx.root / "inventory.json"
    entries: list[dict[str, object]] = []
    if inv.exists():
        entries = json.loads(inv.read_text(encoding="utf-8"))
    entries.append(
        {
            "number": number,
            "title": title or f"feat: pr {number}",
            "author": {"login": author},
            "headRefName": from_branch or f"feature/pr{number}",
            "headRefOid": head,
            "headRepository": {"nameWithOwner": "demo/demo"},
            "baseRefName": base,
            "isDraft": draft,
            "labels": [{"name": lab} for lab in labels],
            "reviewDecision": review,
            "body": body,
        }
    )
    inv.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    # 真实 GitHub 上 PR 头同时是分支 tip；这里造出来的头只在 refs/pull 里，
    # 补一条分支让锚定仓库有对象（祖先判定要用）。
    git(work, "push", "-q", "--force", "source", f"{head}:refs/heads/nightly/pr-{number}")
    return head


def inventory_path(fx: Fixture) -> Path:
    return fx.root / "inventory.json"


def advance_develop(
    fx: Fixture, name: str, content: str, message: str = "chore: move develop"
) -> str:
    """在 develop 上造一个新提交并推到「GitHub」。用于验证「测试期间 develop 前进」。"""
    work = fx.work
    git(work, "fetch", "-q", "source", "develop:refs/remotes/source/develop")
    git(work, "checkout", "-q", "-B", "develop", "source/develop")
    write(work, name, content)
    git(work, "add", "-A")
    git(work, "commit", "-q", "-m", message)
    head = rev(work, "HEAD")
    git(work, "push", "-q", "source", f"{head}:refs/heads/develop")
    git(work, "checkout", "-q", "develop")
    return head
