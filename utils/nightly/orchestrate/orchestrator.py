#!/usr/bin/env python3
"""夜间编排主控：集成 → 冲突修复 → 全量测试 → 推进 main。

四段一条线，段与段之间靠**文件**交接（不是内存变量），所以中途崩了也能
从报告里看出走到了哪一段：

```
prs.json ──integration──▶ integration.json   （develop 集成提交，锁定 SHA）
                              │
                              ├─conflict──▶ conflict.jsonl（逐个 PR 的结局）
                              │
                              └─gate──────▶ gate-<run_id>.json（四件套）
                                              │
                                              └─promote──▶ promote.json
```

**幂等性**：每一段都只依「本轮锁定」的输入，不给上一轮留的中间态继承机会。
同一份 ``prs.json`` 重跑，得到的是同一组集成提交（内容相同，SHA 可能因时间戳
不同而不同——所以报告记的是「本轮实际产生」的 SHA，而不是推断的）。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import conflict as conflict_mod
import gate as gate_mod
import plan as plan_mod
import promote as promote_mod
from config import OrchestratorConfig
from gitops import Git

# ── 逐 PR 结局 ──────────────────────────────────────────────────────────────
MERGED = "merged"
NO_CONFLICT = "no-conflict"
FIXED = "fixed"
DEFERRED = "deferred"
SKIPPED_DEPENDENCY = "skipped-dependency"

# 合进去了的结局
INTEGRATED_STATUSES = (MERGED, FIXED, NO_CONFLICT)


def utc_stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def utc_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class PRReport:
    """一个 PR 本轮的完整处置记录。"""

    number: int
    title: str = ""
    head_sha: str = ""
    integrated_sha: str = ""
    status: str = ""
    reason: str = ""
    attempts: int = 0
    conflict_paths: tuple[str, ...] = ()
    depends_on: tuple[int, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "pr": self.number,
            "title": self.title,
            "head_sha": self.head_sha,
            "integrated_sha": self.integrated_sha,
            "status": self.status,
            "reason": self.reason,
            "attempts": self.attempts,
            "conflict_paths": list(self.conflict_paths),
            "depends_on": list(self.depends_on),
        }


@dataclass
class IntegrationResult:
    """集成段产出。"""

    base_sha: str = ""
    develop_sha: str = ""
    per_pr: list[PRReport] = field(default_factory=list)
    blocked: list[int] = field(default_factory=list)
    new_commits: list[int] = field(default_factory=list)
    skipped: list[plan_mod.Skip] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "base_sha": self.base_sha,
            "develop_sha": self.develop_sha,
            "per_pr": [p.to_dict() for p in self.per_pr],
            "blocked": list(self.blocked),
            "new_commits": list(self.new_commits),
            "skipped": [s.to_dict() for s in self.skipped],
        }

    @property
    def integrated_count(self) -> int:
        return sum(1 for p in self.per_pr if p.status in (MERGED, FIXED, NO_CONFLICT))

    def reached_sha(self) -> str:
        """本轮集成之后 develop 应当到达的 SHA（没合任何 PR 就是起点）。"""
        for p in reversed(self.per_pr):
            if p.status in (MERGED, FIXED, NO_CONFLICT) and p.integrated_sha:
                return p.integrated_sha
        return self.base_sha


class Orchestrator:
    """把四段串起来。所有外部交互（gh / runner / 测试脚本）都可注入。"""

    def __init__(
        self,
        cfg: OrchestratorConfig,
        *,
        source_git: Git,
        integration_git: Git,
        runner: conflict_mod.RunnerSpec | None = None,
        log: Callable[[str], None] | None = None,
        open_promote_pr: Callable[[str, str, str], tuple[str, str]] | None = None,
        poll_pr_merged: Callable[[str, int], bool] | None = None,
        test_runner: Callable[[OrchestratorConfig, str, Path], gate_mod.GateResult] | None = None,
    ) -> None:
        self.cfg = cfg
        self.source = source_git
        self.integration = integration_git
        # 远端名 → URL：锚定仓库可能没有 remote（演练的裸库就是这样），
        # 名称默认约定为 remote_<name> 环境变量，其次取名本身。
        configured = getattr(cfg, "remote_urls", None) or {}
        self.remote_urls = configured or {
            name: os.environ.get(f"OCTOP_NIGHTLY_REMOTE_{name.upper().replace('-', '_')}", name)
            for name in {cfg.source_remote, cfg.mirror_remote}
        }
        self.runner = runner
        self._log = log or (lambda m: print(m, flush=True))
        self.open_promote_pr = open_promote_pr
        self.poll_pr_merged = poll_pr_merged
        self.test_runner = test_runner or run_full_test
        for git_obj in (self.source, self.integration):
            git_obj._remote_urls.update(self.remote_urls)

        self.run_id = utc_stamp() + "-" + os.urandom(2).hex()
        self.run_dir = Path(cfg.home) / "runs" / self.run_id
        self.run_dir.mkdir(parents=True, exist_ok=True)

    # ── 报告 ────────────────────────────────────────────────────────────────
    def _write(self, name: str, payload: Any) -> Path:
        path = self.run_dir / name
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return path

    def log(self, msg: str) -> None:
        self._log(f"[{utc_iso()}] orchestrator: {msg}")

    # ── 第 1 段：清单 ───────────────────────────────────────────────────────
    def build_plan(self, inventory: Sequence[plan_mod.PullRequest]) -> plan_mod.Plan:
        p = plan_mod.build_plan(
            inventory,
            develop_branch=self.cfg.develop_branch,
            merge_label=self.cfg.merge_label,
            require_approved=self.cfg.require_approved,
            allowed_authors=self.cfg.allowed_authors,
            max_prs=self.cfg.max_prs,
        )
        self._write(
            "plan.json",
            {
                "run_id": self.run_id,
                "queued": [pr.to_dict() for pr in p.queued],
                "skipped": [s.to_dict() for s in p.skipped],
            },
        )
        self.log(f"名单：入队 {len(p.queued)} 个，跳过 {len(p.skipped)} 个")
        for s in p.skipped:
            self.log(f"  跳过 #{s.number}：{s.reason}")
        return p

    # ── 第 2 段：集成 ───────────────────────────────────────────────────────
    def ensure_workspace(self, base_sha: str) -> Git:
        """把集成工作树铺到本轮起点。合并、解冲突都在这棵普通工作树里发生。"""
        self.integration.worktree_add(self.cfg.workspace, base_sha)
        return Git(self.cfg.workspace, self.log, remote_urls=self.remote_urls)

    def integrate(self, p: plan_mod.Plan) -> IntegrationResult:
        base = self.source.ls_remote_sha(
            self.cfg.source_remote, f"refs/heads/{self.cfg.develop_branch}"
        ) or self.source.rev(f"refs/remotes/{self.cfg.source_remote}/{self.cfg.develop_branch}")
        if not base:
            raise RuntimeError(f"拿不到 {self.cfg.source_remote}/{self.cfg.develop_branch} 的 SHA")
        result = IntegrationResult(base_sha=base, develop_sha=base)
        result.skipped = list(p.skipped)

        self.source.fetch_pr_heads(self.cfg.source_remote)
        self.log(f"起点 develop={base[:8]}，集成工作树={self.cfg.workspace}")
        worktree = self.ensure_workspace(base)
        cursor = base
        blocked: set[int] = set()
        for pr in p.queued:
            rep = PRReport(number=pr.number, title=pr.title, head_sha=pr.head_sha, depends_on=pr.depends_on)
            # 依赖已被跳过 → 连带跳过，不猜。
            hit = [d for d in pr.depends_on if d in blocked]
            if hit:
                rep.status = SKIPPED_DEPENDENCY
                rep.reason = "依赖未完成：" + "、".join(f"#{d}" for d in hit)
                blocked.add(pr.number)
                result.per_pr.append(rep)
                self.log(f"跳过 #{pr.number}：{rep.reason}")
                continue

            head_now = self.source.pr_head(pr.number)
            if head_now and head_now != pr.head_sha:
                # 入队后有新提交 → 留到下一轮，不用第二个版本。
                rep.status = DEFERRED
                rep.reason = f"入队后 HEAD 从 {pr.head_sha[:8]} 变成 {head_now[:8]}，留到下一轮"
                result.new_commits.append(pr.number)
                result.per_pr.append(rep)
                self.log(f"推迟 #{pr.number}：{rep.reason}")
                continue

            outcome = worktree.try_merge(cursor, pr.head_sha, strategy="merge")
            if outcome.ok:
                rep.status = MERGED
                rep.integrated_sha = outcome.sha
                cursor = outcome.sha
                result.per_pr.append(rep)
                self.log(f"合并 #{pr.number}@{pr.head_sha[:8]} → {outcome.sha[:8]}")
                continue

            if self.runner is None:
                # 没有可用 runner 时先把冲突现场清掉，免得后面「自动合上了」
                # 变成一次没人看过的隐式解冲突。
                worktree.abort_in_progress()
                worktree._run("reset", "--hard", cursor, check=False)
                rep.status = conflict_mod.MODEL_UNAVAILABLE
                rep.reason = "没有可用的 ACP runner（codebuddy / claude / luna 都不在 PATH 上）"
                rep.conflict_paths = outcome.conflicted_paths
                blocked.add(pr.number)
                result.per_pr.append(rep)
                self.log(f"#{pr.number} → {rep.status}：{rep.reason}")
                continue

            fixer = conflict_mod.ConflictFixer(
                worktree,
                self.cfg.workspace,
                runner=self.runner,
                timeout_s=self.cfg.conflict_timeout_s,
                retries=self.cfg.conflict_retries,
                check_command=conflict_checks(self.cfg),
                log=self.log,
            )
            ctx = conflict_mod.ConflictContext(
                pr_number=pr.number,
                pr_title=pr.title,
                pr_body=pr.body,
                target_branch=self.cfg.integration_branch,
                base_sha=cursor,
                head_sha=pr.head_sha,
            )

            def _revalidate() -> str | None:
                # 合并前重新校验原 PR 和 develop 的 SHA。
                now_head = self.source.pr_head(pr.number)
                if now_head and now_head != pr.head_sha:
                    return f"PR HEAD 已从 {pr.head_sha[:8]} 变为 {now_head[:8]}"
                live = self.source.ls_remote_sha(
                    self.cfg.source_remote, f"refs/heads/{pr.head_ref}"
                )
                if live and live != pr.head_sha:
                    return f"PR 分支 {pr.head_ref} 已推进到 {live[:8]}"
                return None

            fix = fixer.fix(ctx, rebase_onto=cursor, revalidate=_revalidate)
            rep.attempts = fix.attempts
            rep.conflict_paths = fix.conflicted_paths
            if fix.ok:
                rep.status = FIXED
                rep.integrated_sha = fix.sha
                rep.reason = f"冲突由 {self.runner.name if self.runner else '?'} 解决"
                cursor = fix.sha
            else:
                rep.status = fix.status
                rep.reason = fix.reason
                blocked.add(pr.number)
            result.per_pr.append(rep)
            self.log(f"#{pr.number} → {rep.status}" + (f"：{rep.reason}" if rep.reason else ""))

        result.develop_sha = cursor
        result.blocked = sorted(blocked)
        self._write("integration.json", result.to_dict())
        return result

    # ── 第 3 段：全量测试 ───────────────────────────────────────────────────
    def test(self, integrated_sha: str) -> gate_mod.GateResult:
        self.log(f"全量测试被测 SHA：{integrated_sha}")
        result = self.test_runner(self.cfg, integrated_sha, self.run_dir)
        self._write("gate.json", result.to_dict())
        self.log(f"门禁结论：{result.conclusion}（scope={result.scope}，run_id={result.run_id}）")
        return result

    # ── 第 4 段：推进 ───────────────────────────────────────────────────────
    def promote(self, gate_result: gate_mod.GateResult, integrated_sha: str) -> promote_mod.PromoteResult:
        current_develop = self.source.ls_remote_sha(
            self.cfg.source_remote, f"refs/heads/{self.cfg.develop_branch}"
        )
        verdict = gate_mod.verify_promotable(
            gate_result,
            expect_run_id=self.run_id,
            expect_sha=integrated_sha,
            current_develop_sha=current_develop or integrated_sha,
            require_full=True,
        )
        if not verdict.ok:
            res = promote_mod.PromoteResult(
                status=promote_mod.NO_GATE, sha=integrated_sha, reason=verdict.as_text()
            )
            self._write("promote.json", res.to_dict())
            self.log(f"不推进 main：{verdict.as_text()}")
            return res

        main_sha = self.source.ls_remote_sha(
            self.cfg.source_remote, f"refs/heads/{self.cfg.main_branch}"
        )
        pre = gate_mod.promote_ancestor_ok(
            gate_result.sha, main_sha, self.source.merge_base(main_sha, gate_result.sha) if main_sha else None
        )
        promoter = promote_mod.Promoter(
            self.source,
            source_remote=self.cfg.source_remote,
            mirror_remote=self.cfg.mirror_remote,
            main_branch=self.cfg.main_branch,
            mode=self.cfg.promote_mode,
            push_enabled=self.cfg.push_enabled,
            open_release_pr=self.open_promote_pr,
            poll_pr_merged=self.poll_pr_merged,
            log=self.log,
        )
        if not pre.ok:
            # 「main 已在被测 SHA 上」不是错误，交给 promoter 记成 already；
            # 其余（分叉 / 没有共同祖先 / 拿不到 main）一律停手并报告。
            if "main 已在被测 SHA 上" not in pre.as_text():
                res = promote_mod.PromoteResult(
                    status=promote_mod.DIVERGED,
                    sha=gate_result.sha,
                    main_before=main_sha,
                    main_after=main_sha,
                    reason=pre.as_text(),
                )
                res.mirror, res.mirror_sha = promote_mod.mirror_status(
                    self.source, self.cfg.mirror_remote, self.cfg.main_branch, gate_result.sha
                )
                self._write("promote.json", res.to_dict())
                self.log(f"不推进 main：{res.reason}")
                return res

        res = promoter.promote(promote_mod.promotion_gate_sha(gate_result.sha, main_sha))
        self._write("promote.json", res.to_dict())
        self.log(f"main 推进：GitHub={res.status}，CNB 镜像={res.mirror}")
        return res

    # ── 报告 ────────────────────────────────────────────────────────────────
    def render_report(
        self,
        p: plan_mod.Plan,
        integ: IntegrationResult,
        gate_result: gate_mod.GateResult,
        promo: promote_mod.PromoteResult,
        missing: Sequence[str],
    ) -> Path:
        lines = [
            f"# 夜间编排报告 {self.run_id}",
            "",
            f"- 开始：{utc_iso()}",
            f"- 起点 develop：`{integ.base_sha}`",
            f"- 集成后 develop：`{integ.develop_sha}`",
            f"- 被测 SHA：`{gate_result.sha}`",
            f"- 门禁：`{gate_result.conclusion}`（scope=`{gate_result.scope}`，run_id=`{gate_result.run_id}`）",
            "",
            "## PR 处置",
            "",
            "| PR | HEAD | 结局 | 集成后 SHA | 说明 |",
            "|---|---|---|---|---|",
        ]
        for rep in integ.per_pr:
            lines.append(
                f"| #{rep.number} | `{rep.head_sha[:8]}` | {rep.status} | "
                f"`{rep.integrated_sha[:8] or '-'}` | {rep.reason or '-'} |"
            )
        if not integ.per_pr:
            lines.append("| — | — | — | — | 本轮没有入队 PR |")
        if integ.new_commits:
            lines += ["", "入队后有新提交、留到下一轮：" + "、".join(f"#{n}" for n in integ.new_commits)]
        if p.skipped:
            lines += ["", "## 未入队", "", "| PR | 原因 |", "|---|---|"]
            lines += [f"| #{s.number} | {s.reason} |" for s in p.skipped]
        lines += ["", promote_mod.render_promote_section(promo), ""]
        if missing:
            lines += ["## 启用前还需要配置", "", *[f"- {m}" for m in missing], ""]
        path = self.run_dir / "summary.md"
        path.write_text("\n".join(lines), encoding="utf-8")
        return path


def conflict_checks(cfg: OrchestratorConfig) -> list[str]:
    """冲突修复后的「相关检查」。

    默认不跑全量（那是第 3 段的事），只跑语法级、秒级就能判死的检查：
    冲突解坏了（残留标记、文件结构断了）在这一步就该被发现。可用
    ``OCTOP_NIGHTLY_CONFLICT_CHECKS`` 覆盖成项目自己的语句。
    """
    raw = os.environ.get("OCTOP_NIGHTLY_CONFLICT_CHECKS", "").strip()
    if raw:
        return ["sh", "-c", raw]
    return [
        "sh",
        "-c",
        'git diff --check && ! grep -rlE "^(<<<<<<< |>>>>>>> )" --include="*" . >/dev/null 2>&1',
    ]


def run_full_test(cfg: OrchestratorConfig, sha: str, run_dir: Path) -> gate_mod.GateResult:
    """调现有测试脚本，读回它写的门禁文件。

    被测 SHA 由编排器**显式**传给脚本（``PINNED_SHA`` + ``--full``），
    不从 ``last-tested-rev`` 之类的共享指针推断。
    """
    gate_path = run_dir / f"gate-{run_dir.name}.json"
    script = cfg.anchor_repo / cfg.full_test_script
    if not script.exists():
        script = Path(cfg.full_test_script)
    env = dict(os.environ)
    env["PINNED_SHA"] = sha
    env["OCTOP_JOB_SHA"] = sha
    cmd = [str(script), "--full", "--emit-gate", str(gate_path)]
    proc = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False, timeout=cfg.test_timeout_s)
    (run_dir / "full-test.log").write_text((proc.stdout or "") + (proc.stderr or ""), encoding="utf-8")
    if not gate_path.exists():
        # 没有门禁文件 = 证据缺失。**不**用退出码顶替它。
        raise gate_mod.GateError(
            f"测试脚本没有写出门禁文件（exit={proc.returncode}）：{gate_path}"
        )
    result = gate_mod.GateResult.load(gate_path)
    result.run_id = run_dir.name
    return result


def dispatch_test(cfg: OrchestratorConfig, sha: str, run_dir: Path) -> gate_mod.GateResult:
    """调度用的假测试（``--simulate`` 演练）：读 ``run_dir/sim-test.tsv``。

    演练时用它验证「门禁四件套」本身，而不是验证测试能不能跑——真正的测试
    执行由维护者在服务器上启用后发生。
    """
    spec = run_dir / "sim-test.tsv"
    if spec.exists():
        stages: list[gate_mod.StageRecord] = []
        for line in spec.read_text(encoding="utf-8").splitlines():
            parts = line.split("\t")
            if len(parts) >= 2 and parts[0]:
                stages.append(gate_mod.StageRecord(id=parts[0], rc=int(parts[1])))
    else:
        stages = [gate_mod.StageRecord(sid, 0) for sid in gate_mod.FULL_REQUIRED_STAGES]
    return gate_mod.GateResult(
        run_id=run_dir.name, sha=sha, scope=gate_mod.SCOPE_FULL, conclusion=gate_mod.CONCL_PASS, stages=stages
    )


def main(argv: Sequence[str] | None = None) -> int:
    """``python -m orchestrator --prs <json> [--simulate]`` —— 演练与服务入口。"""
    import argparse

    parser = argparse.ArgumentParser(prog="octop-nightly-orchestrator")
    parser.add_argument("--prs", required=True, help="gh pr list --json 落盘的清单")
    parser.add_argument("--simulate", action="store_true", help="用替身跑通流程，不碰真实凭据")
    parser.add_argument("--dry-run", action="store_true", help="只读：列名单、算依赖，不合并不测试不推送")
    args = parser.parse_args(argv)

    if args.dry_run:
        os.environ["OCTOP_NIGHTLY_DRY_RUN"] = "1"
        os.environ["OCTOP_NIGHTLY_PUSH"] = "0"
        os.environ["OCTOP_NIGHTLY_PROMOTE_MODE"] = "never"
    cfg = OrchestratorConfig.from_env()

    source = Git(cfg.anchor_repo)
    integration = Git(cfg.anchor_repo)
    inventory = plan_mod.load_inventory(args.prs)

    orch = Orchestrator(
        cfg,
        source_git=source,
        integration_git=integration,
        runner=conflict_mod.resolve_runner(cfg.conflict_runner),
        test_runner=dispatch_test if args.simulate else run_full_test,
        open_promote_pr=make_gh_pr_opener(cfg, source) if args.simulate is False and cfg.promote_mode == "auto" else None,
        poll_pr_merged=make_gh_pr_poller() if args.simulate is False and cfg.promote_mode == "auto" else None,
    )
    p = orch.build_plan(inventory)
    if args.dry_run:
        print(f"演练：入队 {len(p.queued)} 个，跳过 {len(p.skipped)} 个；未执行集成/测试/推进")
        return 0

    integ = orch.integrate(p)
    if integ.integrated_count == 0:
        orch.log("本轮没有合进任何 PR，跳过测试与推进")
        report = orch.render_report(
            p,
            integ,
            gate_mod.GateResult(
                run_id=orch.run_id,
                sha=integ.develop_sha,
                scope=gate_mod.SCOPE_FULL,
                conclusion=gate_mod.CONCL_SKIPPED,
            ),
            promote_mod.PromoteResult(status="not-needed", sha=integ.develop_sha, reason="本轮无集成"),
            cfg.missing_for_live_run(),
        )
        print(f"报告：{report}")
        return 4

    # 集成提交先回写 develop，再做门禁核验与推进——「被测 SHA 必须是 develop
    # 上真实存在的那个提交」，否则 verify_promotable 判为「未经本轮验证」。
    if cfg.push_enabled:
        source.push_sha(cfg.source_remote, integ.develop_sha, cfg.develop_branch)
        orch.log(f"集成结果已回写 {cfg.develop_branch}={integ.develop_sha[:8]}")

    gate_result = orch.test(integ.reached_sha())
    promo = orch.promote(gate_result, integ.reached_sha())
    report = orch.render_report(p, integ, gate_result, promo, cfg.missing_for_live_run())
    print(f"报告：{report}")
    return 0 if promo.status in (promote_mod.PROMOTED, promote_mod.ALREADY, promote_mod.DRY_RUN, promote_mod.PR_OPENED) else 1


def make_gh_pr_opener(cfg: OrchestratorConfig, git: Git) -> Callable[[str, str, str], tuple[str, str]]:
    """用 ``gh`` 开一条 ``release/nightly-*`` → main 的 PR。

    仓库规则只接受本仓 ``release/*`` / ``hotfix/*`` 开向 main（见
    ``.github/workflows/restrict-pr-authors.yml``），所以分支名必须落在那个前缀里。
    """

    def _open(branch: str, title: str, body: str) -> tuple[str, str]:
        git.push_sha(cfg.source_remote, git.rev("HEAD"), branch)
        proc = subprocess.run(
            ["gh", "pr", "create", "--base", cfg.main_branch, "--head", branch, "--title", title, "--body", body],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"gh pr create 失败：{proc.stderr.strip()}")
        url = proc.stdout.strip().splitlines()[-1]
        return url, int(url.rstrip("/").rsplit("/", 1)[-1])

    return _open


def make_gh_pr_poller() -> Callable[[str, int], bool]:
    """等 PR 合并。超时窗口由 ``promote_pr_timeout_s`` 决定，查不到即视为未合并。"""

    import time

    def _poll(url: str, _number: int) -> bool:
        deadline = time.time() + OrchestratorConfig.from_env().promote_pr_timeout_s
        while time.time() < deadline:
            proc = subprocess.run(
                ["gh", "pr", "view", url, "--json", "state,mergedAt"],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode == 0 and '"mergedAt"' in proc.stdout and "null" not in proc.stdout.split('"mergedAt"')[1][:40]:
                return True
            time.sleep(60)
        return False

    return _poll


if __name__ == "__main__":
    sys.exit(main())
