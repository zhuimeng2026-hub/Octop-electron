#!/usr/bin/env python3
"""编排流程用到的全部 git 动作，集中一处，方便在模拟远端下替换/断言。

why 一个单独模块：夜间编排要动 ``develop`` 与 ``main``，而「动了什么」必须
可审计。所以这里每个写操作都是一个**显式方法**，跑完把命令与 SHA 记进调用方
给的日志，不留隐式行为（不读用户配置里的 push 规则，不用 ``git push origin``——
本仓 ``origin`` 挂了两个 pushurl，见 docs/cnb-mirror.md §5）。
"""

from __future__ import annotations

import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

# cron 的最小环境里没有 user.name / user.email，不显式给的话
# `git commit-tree` / `git cherry-pick` 会直接失败。
NIGHTLY_IDENTITY = (
    "-c",
    "user.name=octop-nightly",
    "-c",
    "user.email=octop-nightly@noreply.local",
    # 宿主的 user.signingkey / commit.gpgsign 会传进 cron 的子进程；夜间作业
    # 没有解锁的 GPG agent，签名会失败并让整个合并空转。这里显式关掉。
    "-c",
    "commit.gpgsign=false",
    "-c",
    "tag.gpgsign=false",
)


def identity_args(identity: Sequence[str] | None = None) -> list[str]:
    """统一的提交身份参数。

    测试与编排共用一处：``GIT_*_NAME/EMAIL`` 由环境给（cron 的最小环境里没有），
    任何调用方再往下传就只能覆盖显式项，没法「继承宿主的」。
    """
    return ["-c", "commit.gpgsign=false", *identity] if identity else list(NIGHTLY_IDENTITY)


class GitError(RuntimeError):
    """git 命令失败。``stderr`` 原样带上，方便编排报告定位。"""

    def __init__(self, args: Sequence[str], rc: int, stderr: str) -> None:
        self.args_ = list(args)
        self.rc = rc
        self.stderr = stderr.strip()
        super().__init__(f"git {' '.join(args)} 失败（rc={rc}）：{self.stderr}")


@dataclass
class MergeOutcome:
    """一次合并尝试的结果。"""

    ok: bool
    sha: str = ""
    conflicted_paths: tuple[str, ...] = ()
    detail: str = ""


class Git:
    """一个仓库（裸库或普通工作树都行）上的 git 门面。"""

    def __init__(self, repo: Path, log=None, remote_urls: dict[str, str] | None = None) -> None:
        self.repo = Path(repo)
        self._log = log or (lambda _msg: None)
        self._remote_urls = dict(remote_urls or {})

    # ── 基础 ────────────────────────────────────────────────────────────────
    def _run(self, *args: str, check: bool = True, input_text: str | None = None) -> str:
        cmd = ["git", "-C", str(self.repo), *args]
        proc = subprocess.run(
            cmd,
            input=input_text,
            capture_output=True,
            text=True,
            check=False,
        )
        if check and proc.returncode != 0:
            raise GitError(args, proc.returncode, proc.stderr or proc.stdout)
        return proc.stdout

    def _run_identity(self, *args: str, check: bool = True) -> str:
        return self._run(*identity_args(), *args, check=check)

    def remote_url(self, remote: str) -> str:
        """把远端名解析成 URL。

        锚定仓库可能是个没有 remote 的裸库（演练就是这样），此时直接调用它
        ``fetch`` 一个名字会失败。这里优先用配置的 URL，其次读 ``git remote
        get-url``；都拿不到就当它本来就是路径/URL。
        """
        configured = self._remote_urls.get(remote)
        if configured:
            return configured
        out = self._run("remote", "get-url", remote, check=False).strip()
        return out or remote

    def rev(self, ref: str) -> str:
        """解析 ref 或 SHA 的完整 40 位提交 ID；解析不了返回空串。"""
        out = self._run("rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}", check=False)
        return out.strip()

    def exists(self, ref: str) -> bool:
        return bool(self.rev(ref))

    def is_ancestor(self, older: str, newer: str) -> bool:
        proc = subprocess.run(
            ["git", "-C", str(self.repo), "merge-base", "--is-ancestor", older, newer],
            capture_output=True,
            text=True,
            check=False,
        )
        return proc.returncode == 0

    def merge_base(self, a: str, b: str) -> str | None:
        out = self._run("merge-base", a, b, check=False).strip()
        return out or None

    def log_oneline(self, rev_range: str, limit: int = 20) -> list[str]:
        out = self._run("log", "--oneline", f"-{limit}", rev_range, check=False)
        return [line for line in out.splitlines() if line.strip()]

    # ── 远端同步 ────────────────────────────────────────────────────────────
    def fetch(self, remote: str, refspec: str) -> None:
        self._run("fetch", "--prune", "--quiet", self.remote_url(remote), refspec)
        self._log(f"fetch {remote} {refspec}")

    def fetch_pr_heads(self, remote: str) -> None:
        """一次取回全部 PR 头。

        GitHub 的 ``refs/pull/<n>/head`` 是不可变快照；SHA 一旦取到就锁住了
        「本轮要合的是什么」，之后 PR 上再来提交也不影响本轮——那些留到下一轮。
        """
        self.fetch(
            remote,
            "+refs/pull/*/head:refs/nightly/pull/*/head",
        )

    def pr_head(self, number: int) -> str:
        return self.rev(f"refs/nightly/pull/{number}/head")

    def ls_remote_sha(self, remote: str, ref: str) -> str:
        """问远端某个 ref 现在指哪儿——不依赖本地可能过期的追踪引用。"""
        out = self._run("ls-remote", self.remote_url(remote), ref, check=False).strip()
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) == 2 and parts[1] == ref:
                return parts[0]
        return ""

    # ── 工作树 ──────────────────────────────────────────────────────────────
    def worktree_add(self, path: Path, sha: str) -> None:
        # 目录被删但注册还在时 add 会直接失败 → 先 prune。
        self._run("worktree", "prune", check=False)
        path = Path(path)
        if (path / ".git").exists():
            self.checkout_detach(path, sha)
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        self._run("worktree", "add", "--detach", str(path), sha)
        self._log(f"worktree add {path} @ {sha[:8]}")

    def worktree_remove(self, path: Path) -> None:
        self._run("worktree", "remove", "--force", str(path), check=False)
        self._run("worktree", "prune", check=False)

    def checkout_detach(self, worktree: Path, sha: str) -> None:
        wt = Git(worktree, self._log)
        wt._run("checkout", "--detach", "--force", sha)
        wt._run("reset", "--hard", sha)
        wt._run("clean", "-fdq")

    # ── 合并 ────────────────────────────────────────────────────────────────
    def try_merge(self, base_sha: str, head_sha: str, strategy: str = "merge") -> MergeOutcome:
        """在 ``base_sha`` 上尝试把 ``head_sha`` 合进来。

        只产生**本地**提交，不碰任何远端引用；成功与否都清理现场。
        ``strategy``：``merge`` 留合并提交、``squash`` 压成单提交、``rebase``
        把 PR 的提交重放到 base 之上。
        """
        self._run("checkout", "--detach", "--force", base_sha, check=False)
        self._run("reset", "--hard", base_sha, check=False)

        if strategy == "rebase":
            proc = subprocess.run(
                ["git", "-C", str(self.repo), *identity_args(), "rebase", head_sha],
                capture_output=True,
                text=True,
                check=False,
            )
        elif strategy == "squash":
            proc = subprocess.run(
                ["git", "-C", str(self.repo), *identity_args(), "merge", "--squash", head_sha],
                capture_output=True,
                text=True,
                check=False,
            )
        else:
            # 合并提交的说明用 PR 自己的标题，不用 git 默认的
            # 「Merge commit 'xxxx' into HEAD」——那是给机器看的，报告里读不出来。
            title = self._run("log", "-1", "--format=%s", head_sha, check=False).strip()
            merge_msg = f"{title or head_sha[:8]} (nightly merge {head_sha[:8]})"
            proc = subprocess.run(
                [
                    "git",
                    "-C",
                    str(self.repo),
                    *identity_args(),
                    "merge",
                    "--no-ff",
                    "--no-edit",
                    "-m",
                    merge_msg,
                    head_sha,
                ],
                capture_output=True,
                text=True,
                check=False,
            )

        if proc.returncode != 0:
            conflicted = tuple(
                line.strip()
                for line in self._run(
                    "diff", "--name-only", "--diff-filter=U", check=False
                ).splitlines()
                if line.strip()
            )
            detail = (proc.stderr or proc.stdout or "").strip()
            if not conflicted:
                # 没有任何冲突文件说明不是「撞了」而是别的问题（签名、
                # 钩子、锁文件……）——回滚现场，让调用方按失败处理。
                self.abort_in_progress()
                self._run("reset", "--hard", base_sha, check=False)
            # 有冲突就**保留**现场：解冲突需要一个真的处于冲突状态的树。
            return MergeOutcome(ok=False, conflicted_paths=conflicted, detail=detail[:2000])

        if strategy == "squash":
            title = self._run("log", "-1", "--format=%s", head_sha, check=False).strip()
            self._run_identity("commit", "--no-verify", "-m", title or f"nightly: {head_sha[:8]}")

        return MergeOutcome(ok=True, sha=self._run("rev-parse", "HEAD", check=False).strip())

    def abort_in_progress(self) -> None:
        """把可能残留的 merge / rebase / cherry-pick 现场清掉。"""
        for sub in ("merge", "rebase", "cherry-pick"):
            self._run(sub, "--abort", check=False)
        self._run("reset", "--hard", "HEAD", check=False)

    # ── 推送 ────────────────────────────────────────────────────────────────
    def push_sha(self, remote: str, sha: str, branch: str, force: bool = False) -> None:
        """显式 ``<sha>:refs/heads/<branch>`` 推送。

        不用 ``git push origin``：本仓 ``origin`` 挂两个 pushurl，多 pushurl 会
        污染远程追踪引用（docs/cnb-mirror.md §5）。这里只推给一个具名 remote。
        """
        refspec = f"{sha}:refs/heads/{branch}"
        args = ["push", "--porcelain", self.remote_url(remote), refspec]
        if force:
            args.insert(1, "--force-with-lease")
        self._run(*args)
        self._log(f"push {remote} {refspec}")
