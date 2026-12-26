#!/usr/bin/env python3
"""推进 ``main``：只到本轮**实际通过测试**的那个 SHA。

规则按「宁可不动」排序：

1. 没有门禁证据 / 证据不是完整范围 / 不是 pass → 不推。
2. ``main`` 已经分叉（不是被测 SHA 的祖先）→ 停止推进并报告，不强推。
3. 推送前重新问远端 ``main`` 现在指哪儿；和刚才读的不一样 → 远端在动，
   停止推进，下一次再说。
4. ``main`` 受保护需要走 PR 时：先把**最终候选提交**测过，再开 PR、等结果。
   仓库规则（``restrict-pr-authors.yml``）只接受本仓 ``release/*`` 与
   ``hotfix/*`` 开向 main 的 PR，所以这条路径走的是 ``release/nightly-*``。

GitHub 的推进结果与 CNB 的同步状态**分开记**——它们本来就是两件事：
CNB 是单向镜像，编排放不动它，只能读回来报告。
"""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field

from gitops import Git

# ── 推进结局 ────────────────────────────────────────────────────────────────
PROMOTED = "promoted"
ALREADY = "already"
NO_GATE = "no-gate"
DIVERGED = "diverged"
REMOTE_MOVED = "remote-moved"
PR_OPENED = "pr-opened"
PR_PENDING = "pr-pending"
DRY_RUN = "dry-run"
FAILED = "failed"

# CNB 侧同步状态
MIRROR_SYNCED = "synced"
MIRROR_BEHIND = "behind"
MIRROR_UNKNOWN = "unknown"


@dataclass
class PromoteResult:
    status: str
    sha: str = ""
    main_before: str = ""
    main_after: str = ""
    reason: str = ""
    pr_url: str = ""
    mirror: str = MIRROR_UNKNOWN
    mirror_sha: str = ""
    steps: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.status in (PROMOTED, ALREADY, PR_OPENED)

    def to_dict(self) -> dict[str, object]:
        return {
            "status": self.status,
            "sha": self.sha,
            "main_before": self.main_before,
            "main_after": self.main_after,
            "reason": self.reason,
            "pr_url": self.pr_url,
            "mirror": {"status": self.mirror, "sha": self.mirror_sha},
            "steps": list(self.steps),
        }


def mirror_status(
    git: Git, remote: str, branch: str, expected_sha: str, source_remote: str = "origin"
) -> tuple[str, str]:
    """只读地问镜像远端：它那边的 ``branch`` 是不是已经等于 ``expected_sha``。

    读不到（无凭据 / 网络）记 ``unknown``，不判失败——镜像不是推进的前提。
    """
    try:
        sha = git.ls_remote_sha(remote, f"refs/heads/{branch}")
    except (subprocess.SubprocessError, OSError):
        return MIRROR_UNKNOWN, ""
    if not sha:
        return MIRROR_UNKNOWN, ""
    if expected_sha and sha == expected_sha:
        return MIRROR_SYNCED, sha
    # 祖先判定要有对象：镜子那边的提交可能还没抓到本仓库里。
    # 祖先判定要有两个对象。镜子那边的提交不在本仓库时，先只读拉一次。
    if expected_sha and not git.rev(sha):
        try:
            git.fetch(remote, f"+refs/heads/{branch}:refs/remotes/{remote}/{branch}")
        except Exception:  # noqa: BLE001 —— 拉不下来就是 unknown，不影响推进
            return MIRROR_UNKNOWN, sha
    if expected_sha and not git.rev(expected_sha):
        # 祖先判定要两边都有对象。源侧的对象一般在锚定仓库里，没有就只读拉一次。
        try:
            git.fetch(source_remote, f"+refs/heads/*:refs/remotes/{source_remote}/*")
        except Exception:  # noqa: BLE001
            return MIRROR_UNKNOWN, sha
    if (
        expected_sha
        and git.rev(sha)
        and git.rev(expected_sha)
        and git.is_ancestor(sha, expected_sha)
    ):
        return MIRROR_BEHIND, sha
    return MIRROR_UNKNOWN, sha


class Promoter:
    """把已验证的 SHA 推进 ``main``。"""

    def __init__(
        self,
        git: Git,
        *,
        source_remote: str = "origin",
        mirror_remote: str = "cnb",
        main_branch: str = "main",
        mode: str = "never",
        push_enabled: bool = False,
        open_release_pr: Callable[[str, str, str], tuple[str, str]] | None = None,
        poll_pr_merged: Callable[[str, int], bool] | None = None,
        log: Callable[[str], None] | None = None,
    ) -> None:
        self.git = git
        self.source_remote = source_remote
        self.mirror_remote = mirror_remote
        self.main_branch = main_branch
        self.mode = mode
        self.push_enabled = push_enabled
        self.open_release_pr = open_release_pr
        self.poll_pr_merged = poll_pr_merged
        self._log = log or (lambda _m: None)

    def promote(self, gate_sha: str) -> PromoteResult:
        res = PromoteResult(status=FAILED, sha=gate_sha)
        if not gate_sha:
            res.status = NO_GATE
            res.reason = "没有已验证的 SHA"
            return res

        remote_main_ref = f"refs/heads/{self.main_branch}"
        try:
            self.git.fetch(
                self.source_remote,
                f"+{remote_main_ref}:refs/remotes/{self.source_remote}/{self.main_branch}",
            )
        except subprocess.SubprocessError as exc:
            res.status = FAILED
            res.reason = f"取不到 {self.source_remote}/{self.main_branch}：{exc}"
            return res

        remote_main = self.git.ls_remote_sha(self.source_remote, remote_main_ref) or self.git.rev(
            f"refs/remotes/{self.source_remote}/{self.main_branch}"
        )
        res.main_before = remote_main
        res.main_after = remote_main

        if remote_main == gate_sha:
            res.status = ALREADY
            res.main_after = remote_main
            res.reason = "main 已在被测 SHA 上"
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, gate_sha, self.source_remote
            )
            return res

        if not remote_main or not self.git.is_ancestor(remote_main, gate_sha):
            res.status = DIVERGED
            res.reason = (
                f"main（{remote_main[:8] or '?'}）不是被测 SHA {gate_sha[:8]} 的祖先；本轮不推进"
            )
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, remote_main, self.source_remote
            )
            return res

        if self.mode == "never":
            res.status = DRY_RUN
            res.reason = "PROMOTE_MODE=never：只测不推"
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, remote_main, self.source_remote
            )
            return res

        if not self.push_enabled:
            res.status = DRY_RUN
            res.reason = "OCTOP_NIGHTLY_PUSH 未开启：不写远端"
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, remote_main, self.source_remote
            )
            return res

        # 写之前再问一次：远端可能在读完之后动了。
        current = self.git.ls_remote_sha(self.source_remote, remote_main_ref)
        if current != remote_main:
            res.status = REMOTE_MOVED
            res.reason = (
                f"远端 {self.main_branch} 在读之后变了：{remote_main[:8] or '?'} → "
                f"{current[:8] or '?'}；本轮停止推进"
            )
            return res

        if self.mode == "direct":
            try:
                self.git.push_sha(self.source_remote, gate_sha, self.main_branch)
            except subprocess.SubprocessError as exc:
                res.status = FAILED
                res.reason = f"推送被拒：{exc}"
                return res
            res.status = PROMOTED
            res.main_after = gate_sha
            res.steps.append(f"push {self.source_remote} {gate_sha}:{remote_main_ref}")
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, gate_sha, self.source_remote
            )
            return res

        # mode == auto：main 受保护，走 release/* 开头的 PR（仓库规则只收这个前缀）
        if self.open_release_pr is None or self.poll_pr_merged is None:
            res.status = FAILED
            res.reason = "PROMOTE_MODE=auto 但没有配置 PR 通道（open_release_pr / poll_pr_merged）"
            return res
        branch = f"release/nightly-{gate_sha[:12]}"
        title = f"release(nightly): 推进 main 到 {gate_sha[:12]}"
        body = (
            "夜间编排的自动发布 PR。\n\n"
            f"- 被测 SHA：`{gate_sha}`\n"
            "- 门禁：完整范围（Python 后端 / Dashboard / Electron 桌面壳）全部通过\n"
        )
        try:
            url, number = self.open_release_pr(branch, title, body)
        except (subprocess.SubprocessError, OSError) as exc:
            res.status = FAILED
            res.reason = f"开 PR 失败：{exc}"
            return res
        res.pr_url = url
        res.steps.append(f"open PR {url}")

        if not self.poll_pr_merged(number, gate_sha):
            res.status = PR_PENDING
            res.reason = "PR 已开，但没在超时窗口内合并；main 未推进"
            res.mirror, res.mirror_sha = mirror_status(
                self.git, self.mirror_remote, self.main_branch, remote_main, self.source_remote
            )
            return res

        after = self.git.ls_remote_sha(self.source_remote, remote_main_ref)
        res.main_after = after
        if after and after != gate_sha:
            # 合并提交 / squash 都会让结果 SHA 不等于被测 SHA：这是**必须**
            # 提前测最终候选的原因，也是这里只报告不硬认的原因。
            res.status = PR_OPENED
            res.reason = f"PR 已合并，但 main 上是 {after[:8]}，不是被测的 {gate_sha[:8]}"
        else:
            res.status = PROMOTED
        res.mirror, res.mirror_sha = mirror_status(
            self.git, self.mirror_remote, self.main_branch, after or gate_sha, self.source_remote
        )
        return res


def promotion_gate_sha(gate_sha: str, main_sha: str) -> str:
    """``main`` 受保护需要 PR 时，真正要测的是**最终候选提交**。

    现在这套推进本身是快进（不造合并提交），所以候选就是被测 SHA。
    保留这个函数是为了让「候选 ≠ 被测」的规则有一处显式落点：将来若改成
    生成合并提交，这里必须换成候选 SHA，而不是顺手把被测 SHA 推上去。
    """
    del main_sha
    return gate_sha


def render_promote_section(res: PromoteResult) -> str:
    """报告里的一段固定格式：GitHub 结果与 CNB 同步状态**分别**记。"""
    lines = [
        "## main 推进",
        "",
        f"- GitHub：`{res.status}`" + (f" —— {res.reason}" if res.reason else ""),
        f"  - main 之前：`{res.main_before or '?'}`",
        f"  - main 之后：`{res.main_after or '?'}`",
        f"  - 被测 SHA：`{res.sha or '?'}`",
    ]
    if res.pr_url:
        lines.append(f"  - PR：{res.pr_url}")
    lines += [
        f"- CNB 镜像：`{res.mirror}`" + (f"（`{res.mirror_sha}`）" if res.mirror_sha else ""),
        "  - 镜像由 GitHub → CNB 的单向同步负责，编排放不动它，只读回来记录。",
    ]
    if res.steps:
        lines += ["", "步骤：", *[f"1. {s}" for s in res.steps]]
    return "\n".join(lines)
