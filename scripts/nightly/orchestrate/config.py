#!/usr/bin/env python3
"""编排器配置：全部来自环境变量，缺省值向「安全」倾斜。

为什么不用配置文件：夜间作业跑在 crond 的最小环境里，凭据本来就放
``/opt/octop-nightly/*.env``（不进仓库）。再加一层配置文件只会多一处要同步的
真相。这里只做「环境变量 → 结构化配置 + 必填校验」，校验失败即拒绝启动，
不留隐性默认。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

# 合并策略：与 GitHub 的三种合并方式对齐。
MERGE_STRATEGIES = ("merge", "squash", "rebase")

# 冲突修复可用的 ACP runner。``luna`` 与 codebuddy / claude 走同一套 ACP 协议
# （`--acp`），谁先可用就用谁——把某一个写死会让整条链在该机器没装时变死代码。
CONFLICT_RUNNERS = ("codebuddy", "claude", "luna")


class ConfigError(RuntimeError):
    """配置缺失或不合法。宁可开跑前失败，也不要跑到一半才发现推不上去。"""


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _env_int(name: str, default: int) -> int:
    raw = _env(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError as exc:
        raise ConfigError(f"{name} 必须是整数：{raw!r}") from exc


def _env_bool(name: str, default: bool) -> bool:
    raw = _env(name).lower()
    if not raw:
        return default
    return raw in ("1", "true", "yes", "on")


@dataclass
class OrchestratorConfig:
    """一轮夜间编排的全部可调项。"""

    # ── 仓库与引用 ──────────────────────────────────────────────────────────
    anchor_repo: Path = Path("/opt/Octop-electron")
    """取对象、推送用的锚定仓库（不进它的工作树改文件）。"""

    source_remote: str = "origin"
    """PR 来源（GitHub）。编排读的 PR、检查、合并在这一侧。"""

    mirror_remote: str = "cnb"
    """镜像（CNB）。只读校验同步状态，绝不在这里写。"""

    develop_branch: str = "develop"
    main_branch: str = "main"

    workspace: Path = Path("/opt/octop-nightly/orchestrate/worktree")
    """集成用的普通工作树：合并、解冲突都发生在这一棵里，锚定仓库只取对象。"""

    integration_branch: str = "develop"

    # ── 目录 ────────────────────────────────────────────────────────────────
    home: Path = Path("/opt/octop-nightly/orchestrate")

    # ── 准入闸门 ────────────────────────────────────────────────────────────
    merge_label: str = "nightly-merge"
    """PR 必须带这个标签才进夜间合并——**显式允许**，不靠「没被拒就等于同意」。"""

    require_approved: bool = True

    allowed_authors: tuple[str, ...] = ()
    """允许的 PR 作者列表（含 ``*`` 表示不限）。作者是最弱的一环：
    契约里写的是「已批准、明确标记允许夜间合并」的 PR，作者维度不额外收紧，
    但要能配置。"""

    # ── 冲突修复 ────────────────────────────────────────────────────────────
    conflict_runner: str = ""
    """显式指定 ACP runner；空 = 按 CONFLICT_RUNNERS 顺序取第一个可用的。"""

    conflict_timeout_s: int = 900
    conflict_retries: int = 2
    conflict_model: str = ""

    # ── 全量测试 ────────────────────────────────────────────────────────────
    full_test_script: str = "scripts/nightly/full-test/run-full-test.sh"
    test_timeout_s: int = 14400

    full_test_home: Path = Path("/opt/octop-nightly")
    """全量测试的运行根目录——和 ``run-full-test.sh`` 的 ``OCTOP_FULLTEST_HOME``
    是同一个。阶段台账 ``stages-<run_id>.tsv`` 就在它下面的 ``logs/`` 里。"""

    # ── main 推进 ───────────────────────────────────────────────────────────
    # auto   = main 受保护需要 PR 时自动开 PR 并等合并结果
    # direct = 直接快进推送 main
    # never  = 只测不推（演练 / 首次接入的默认）
    promote_mode: str = "never"

    promote_pr_base: str = "main"
    promote_pr_branch_prefix: str = "nightly/promote-"
    promote_pr_timeout_s: int = 1800

    push_enabled: bool = False
    """没有这个开关，演练和误配都会真的动远端；默认关。"""

    dry_run: bool = False

    # ── 调度 ────────────────────────────────────────────────────────────────
    max_prs: int = 0
    """0 = 不限。用于人工压测或短窗口演练。"""

    extra: dict[str, str] = field(default_factory=dict)

    remote_urls: dict[str, str] = field(default_factory=dict)
    """远端名 → URL。空表示用 ``git remote get-url`` 解析（正常部署就是这样）；
    演练时指向本地裸库，连 remote 都不用配。"""

    @classmethod
    def from_env(cls) -> OrchestratorConfig:
        cfg = cls(
            anchor_repo=Path(_env("OCTOP_NIGHTLY_REPO", "/opt/Octop-electron")),
            source_remote=_env("OCTOP_NIGHTLY_SOURCE_REMOTE", "origin"),
            mirror_remote=_env("OCTOP_NIGHTLY_MIRROR_REMOTE", "cnb"),
            develop_branch=_env("OCTOP_NIGHTLY_DEVELOP_BRANCH", "develop"),
            main_branch=_env("OCTOP_NIGHTLY_MAIN_BRANCH", "main"),
            workspace=Path(
                _env("OCTOP_NIGHTLY_WORKSPACE", "/opt/octop-nightly/orchestrate/worktree")
            ),
            integration_branch=_env("OCTOP_NIGHTLY_INTEGRATION_BRANCH", "develop"),
            home=Path(_env("OCTOP_NIGHTLY_ORCH_HOME", "/opt/octop-nightly/orchestrate")),
            merge_label=_env("OCTOP_NIGHTLY_MERGE_LABEL", "nightly-merge"),
            require_approved=_env_bool("OCTOP_NIGHTLY_REQUIRE_APPROVED", True),
            allowed_authors=tuple(
                a for a in (_env("OCTOP_NIGHTLY_ALLOWED_AUTHORS") or "*").split(",") if a
            ),
            conflict_runner=_env("OCTOP_NIGHTLY_CONFLICT_RUNNER"),
            conflict_timeout_s=_env_int("OCTOP_NIGHTLY_CONFLICT_TIMEOUT", 900),
            conflict_retries=_env_int("OCTOP_NIGHTLY_CONFLICT_RETRIES", 2),
            conflict_model=_env("OCTOP_NIGHTLY_CONFLICT_MODEL"),
            full_test_script=_env(
                "OCTOP_NIGHTLY_FULL_TEST", "scripts/nightly/full-test/run-full-test.sh"
            ),
            test_timeout_s=_env_int("OCTOP_NIGHTLY_TEST_TIMEOUT", 14400),
            full_test_home=Path(_env("OCTOP_FULLTEST_HOME", "/opt/octop-nightly")),
            promote_mode=_env("OCTOP_NIGHTLY_PROMOTE_MODE", "never").lower(),
            promote_pr_base=_env("OCTOP_NIGHTLY_PROMOTE_PR_BASE", "main"),
            promote_pr_branch_prefix=_env("OCTOP_NIGHTLY_PROMOTE_PR_PREFIX", "nightly/promote-"),
            promote_pr_timeout_s=_env_int("OCTOP_NIGHTLY_PROMOTE_PR_TIMEOUT", 1800),
            push_enabled=_env_bool("OCTOP_NIGHTLY_PUSH", False),
            dry_run=_env_bool("OCTOP_NIGHTLY_DRY_RUN", False),
            max_prs=_env_int("OCTOP_NIGHTLY_MAX_PRS", 0),
        )
        if cfg.promote_mode not in ("auto", "direct", "never"):
            raise ConfigError(
                f"OCTOP_NIGHTLY_PROMOTE_MODE 只能是 auto / direct / never：{cfg.promote_mode!r}"
            )
        if cfg.conflict_runner and cfg.conflict_runner not in CONFLICT_RUNNERS:
            raise ConfigError(
                f"OCTOP_NIGHTLY_CONFLICT_RUNNER 只能是 {'/'.join(CONFLICT_RUNNERS)}：{cfg.conflict_runner!r}"
            )
        if cfg.conflict_timeout_s <= 0:
            raise ConfigError("OCTOP_NIGHTLY_CONFLICT_TIMEOUT 必须为正数")
        if cfg.conflict_retries < 0:
            raise ConfigError("OCTOP_NIGHTLY_CONFLICT_RETRIES 不能为负")
        return cfg

    def missing_for_live_run(self) -> list[str]:
        """真实启用时还缺哪些东西——写进报告，让维护者照着配。"""
        missing: list[str] = []
        if not self.push_enabled:
            missing.append("OCTOP_NIGHTLY_PUSH=1（当前关闭，只演练不推送）")
        if self.promote_mode == "never":
            missing.append("OCTOP_NIGHTLY_PROMOTE_MODE=direct 或 auto（当前 never，只测不推 main）")
        if not _env("GITHUB_TOKEN") and not _env("GH_TOKEN"):
            missing.append("GITHUB_TOKEN 或 GH_TOKEN（读 PR / 写检查 / 开 PR）")
        if not self.conflict_runner:
            missing.append(
                "OCTOP_NIGHTLY_CONFLICT_RUNNER（可选值 " + "/".join(CONFLICT_RUNNERS) + "）"
            )
        return missing
