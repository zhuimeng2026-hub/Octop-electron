#!/usr/bin/env python3
"""夜间编排的端到端演练：隔离仓库 + 假远端 + 假 runner + 假测试。

六种情形逐个走一遍（对应 Issue 的验收条目）：

1. 正常合并；
2. 有冲突且能解；
3. 模型超时 → 跳过该 PR 及其依赖项，继续处理别的；
4. 测试失败 → ``main`` 保持原位；
5. 局部测试/预检 → 发布被拦住；
6. 测试期间 ``develop`` 前进 → 仍只推进已验证的 SHA。

**门禁只有一套**：测试脚本写出的 ``run-state.json``（字段与
``scripts/nightly/full-test/run-full-test.sh`` 的 ``write_run_state`` 一一对应）。
本文件里的替身造的是**同一种形状**的证据，核验口径与真实路径共用
``gate.py``。

跑法：``python3 -m unittest discover -s tests -t .``
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ORCH = HERE.parent
for _path in (str(ORCH), str(HERE)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

import conflict as conflict_mod  # noqa: E402
import gate as gate_mod  # noqa: E402
import harness  # noqa: E402
import orchestrator as orch_mod  # noqa: E402
import plan as plan_mod  # noqa: E402
import promote as promote_mod  # noqa: E402
from config import OrchestratorConfig  # noqa: E402
from gitops import Git  # noqa: E402

# 完整范围下必须**真实执行并通过**的前端/桌面壳阶段。后端不在这里——它的结论
# 已经折进 run-state.json 的 status（脚本自己拿后端报告复核过 commit+final）。
FULL_STAGES = (
    ("fe-typecheck", 0),
    ("fe-test", 0),
    ("desktop-typecheck", 0),
    ("desktop-test", 0),
)

# 真实脚本里 write_run_state 写下的 scope 字符串（脚本改了这里，测试必须跟着改）。
SCRIPT = Path(__file__).resolve().parents[2] / "full-test" / "run-full-test.sh"


class FakeRunner:
    """指向 ``tests/fake_runner.py`` 的可执行替身。"""

    def __init__(self, root: Path, mode: str = "fix", resolution: str = "both\n") -> None:
        self.root = root
        self.path = root / f"fake-{mode}"
        self.mode = mode
        self.resolution = root / "resolution.txt"
        self.resolution.write_text(resolution, encoding="utf-8")
        self.calls = root / "calls.log"
        self.path.write_text(
            "#!/usr/bin/env python3\n"
            f"import sys\nsys.path.insert(0, {str(HERE)!r})\n"
            "from fake_runner import main\n"
            f"raise SystemExit(main([{mode!r}, {str(self.resolution)!r}, {str(self.calls)!r}]))\n",
            encoding="utf-8",
        )
        self.path.chmod(0o755)

    def spec(self) -> conflict_mod.RunnerSpec:
        return conflict_mod.RunnerSpec("luna", str(self.path))


def make_evidence(
    *,
    run_id: str = "r",
    commit: str = "",
    scope: str = gate_mod.SCOPE_FULL,
    status: str = gate_mod.STATUS_PASS,
    stages=(),
    source: str = "",
) -> gate_mod.GateEvidence:
    """造一份证据——形状与 ``run-state.json`` + 阶段台账完全一致。"""
    state = gate_mod.RunState(
        run_id=run_id,
        scheduled_date="2026-12-02",
        timezone="Asia/Shanghai",
        commit=commit,
        scope=scope,
        status=status,
        reason="演练",
    )
    return gate_mod.GateEvidence(
        state=state,
        stages=[gate_mod.StageRecord(id=sid, rc=rc) for sid, rc in stages],
        source=source,
    )


def gate_factory(overrides: dict | None = None):
    """造门禁证据的工厂：默认「完整范围全绿」。"""

    def _make(cfg: OrchestratorConfig, sha: str, run_dir: Path) -> gate_mod.GateEvidence:
        data = dict(overrides or {})
        stages = data.get("stages", FULL_STAGES)
        return make_evidence(
            run_id=data.get("run_id", run_dir.name),
            commit=data.get("sha", sha),
            scope=data.get("scope", gate_mod.SCOPE_FULL),
            status=data.get("status", gate_mod.STATUS_PASS),
            stages=stages,
            source=data.get("source", str(run_dir / "fulltest" / "run-state.json")),
        )

    return _make


class ScenarioBase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="nightly-orch-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.fx = harness.init_fixture(self.tmp / "repo")
        self.home = self.tmp / "home"
        self.runner = FakeRunner(self.tmp)
        self.mirror = self.tmp / "mirror.git"
        subprocess.run(["git", "init", "--bare", "-q", str(self.mirror)], check=True)

    def make_config(self, **overrides) -> OrchestratorConfig:
        cfg = OrchestratorConfig.from_env()
        cfg.anchor_repo = self.fx.source
        cfg.workspace = self.tmp / "worktree"
        cfg.home = self.home
        cfg.source_remote = "source"
        cfg.mirror_remote = "mirror"
        cfg.develop_branch = "develop"
        cfg.main_branch = "main"
        cfg.merge_label = "nightly-merge"
        cfg.require_approved = True
        cfg.allowed_authors = ("*",)
        cfg.conflict_retries = 1
        cfg.conflict_timeout_s = 30
        for key, value in overrides.items():
            setattr(cfg, key, value)
        return cfg

    def make_orchestrator(self, cfg, *, test_runner=None, runner="default"):
        source_git = Git(self.fx.source)
        cfg.remote_urls = {"source": str(self.fx.source), "mirror": str(self.mirror)}  # type: ignore[attr-defined]
        return orch_mod.Orchestrator(
            cfg,
            source_git=source_git,
            integration_git=source_git,
            # runner=False 表示「这台机器上没有任何 ACP runner」
            runner=self.runner.spec() if runner == "default" else (runner or None),
            log=lambda _m: None,
            test_runner=test_runner or gate_factory(),
        )

    def plan_for(self, orch, numbers: list[int]) -> plan_mod.Plan:
        p = orch.build_plan(plan_mod.load_inventory(harness.inventory_path(self.fx)))
        self.assertEqual(p.numbers(), numbers, "入队顺序与预期不符")
        return p

    def push_source(self, sha: str, branch: str) -> None:
        """把本地提交推回「GitHub」（显式 ``<sha>:refs/heads/<branch>``）。"""
        Git(self.fx.source, remote_urls={"source": str(self.fx.source)}).push_sha(
            "source", sha, branch
        )

    def main_sha(self) -> str:
        return self.fx.source_sha("main")

    def develop_sha(self) -> str:
        return self.fx.source_sha("develop")


class TestNormalMerge(ScenarioBase):
    """1. 正常合并。"""

    def test_two_clean_prs_merge_in_order(self) -> None:
        harness.make_pr(self.fx, 101, files={"one.txt": "one\n"}, title="feat: one")
        harness.make_pr(self.fx, 102, files={"two.txt": "two\n"}, title="feat: two")
        cfg = self.make_config()
        orch = self.make_orchestrator(cfg)
        p = self.plan_for(orch, [101, 102])
        integ = orch.integrate(p)

        self.assertEqual([r.status for r in integ.per_pr], ["merged", "merged"])
        self.assertEqual(integ.integrated_count, 2)
        self.assertNotEqual(integ.develop_sha, integ.base_sha)
        self.assertTrue((Path(cfg.workspace) / "one.txt").exists())
        self.assertTrue((Path(cfg.workspace) / "two.txt").exists())
        subjects = Git(self.fx.source)._run("log", "--format=%s", "-4", integ.develop_sha)
        self.assertIn("feat: one", subjects)
        self.assertIn("feat: two", subjects)

    def test_promote_after_clean_merge(self) -> None:
        harness.make_pr(self.fx, 103, files={"one.txt": "one\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        orch = self.make_orchestrator(cfg)
        integ = orch.integrate(self.plan_for(orch, [103]))
        self.push_source(integ.develop_sha, "develop")

        evidence = orch.test(integ.develop_sha)
        promo = orch.promote(evidence, integ.develop_sha)
        self.assertEqual(promo.status, promote_mod.PROMOTED, promo.reason)
        self.assertEqual(self.main_sha(), integ.develop_sha)

    def test_ineligible_prs_are_not_queued(self) -> None:
        harness.make_pr(self.fx, 201, files={"a.txt": "a\n"}, labels=("ready",))
        harness.make_pr(self.fx, 202, files={"b.txt": "b\n"}, review="REVIEW_REQUIRED")
        harness.make_pr(self.fx, 203, files={"c.txt": "c\n"}, draft=True)
        harness.make_pr(self.fx, 204, files={"d.txt": "d\n"}, base="main")
        harness.make_pr(self.fx, 205, files={"e.txt": "e\n"}, author="stranger")
        orch = self.make_orchestrator(self.make_config(allowed_authors=("trusted",)))
        p = orch.build_plan(plan_mod.load_inventory(harness.inventory_path(self.fx)))
        self.assertEqual(p.queued, [])
        reasons = {s.number: s.reason for s in p.skipped}
        self.assertIn("nightly-merge", reasons[201])
        self.assertIn("APPROVED", reasons[202])
        self.assertIn("草稿", reasons[203])
        self.assertIn("不是 develop", reasons[204])
        self.assertIn("允许列表", reasons[205])


class TestResolvableConflict(ScenarioBase):
    """2. 有冲突且能解。"""

    def test_conflict_resolved_on_temp_branch(self) -> None:
        harness.make_pr(self.fx, 301, files={"app.txt": "from pr\n"}, title="feat: change app")
        harness.advance_develop(self.fx, "app.txt", "from develop\n", "chore: develop changes app")

        cfg = self.make_config()
        orch = self.make_orchestrator(cfg)
        integ = orch.integrate(self.plan_for(orch, [301]))

        rep = integ.per_pr[0]
        self.assertEqual(rep.status, orch_mod.FIXED, rep.reason)
        self.assertEqual(rep.attempts, 1)
        self.assertIn("app.txt", rep.conflict_paths)
        content = (Path(cfg.workspace) / "app.txt").read_text(encoding="utf-8")
        self.assertEqual(content.strip(), "both", "解冲突要保留双方意图")
        self.assertNotIn("<<<<<<<", content)
        parents = Git(self.fx.source)._run("log", "--format=%P", "-1", rep.integrated_sha).split()
        self.assertEqual(len(parents), 2, "冲突修复应产生一个合并提交")
        # 临时分支上的提交没有推回 PR 分支
        self.assertEqual(self.fx.source_sha("develop"), integ.base_sha)

    def test_decision_needed_skips_pr(self) -> None:
        harness.make_pr(self.fx, 302, files={"app.txt": "from pr\n"})
        harness.advance_develop(self.fx, "app.txt", "from develop\n", "chore: develop changes app")
        self.runner = FakeRunner(self.tmp, mode="decision")
        orch = self.make_orchestrator(self.make_config())
        integ = orch.integrate(self.plan_for(orch, [302]))
        rep = integ.per_pr[0]
        self.assertEqual(rep.status, conflict_mod.NEED_DECISION)
        self.assertIn("NEED_DECISION", rep.reason)
        self.assertEqual(integ.develop_sha, integ.base_sha)
        self.assertEqual(integ.integrated_count, 0)

    def test_revalidator_binds_each_pr_separately(self) -> None:
        """复核回调必须绑**自己**那个 PR——否则会拿别的 PR 的 SHA 去复核。"""

        class _FakeSource:
            def __init__(self, heads: dict[int, str]) -> None:
                self.heads = heads

            def pr_head(self, number: int) -> str:
                return self.heads.get(number, "")

            def ls_remote_sha(self, remote: str, ref: str) -> str:
                return ""

        pr_a = plan_mod.PullRequest(
            number=1,
            title="a",
            author="trusted",
            head_ref="feature/a",
            head_repo="src",
            head_sha="a" * 40,
            base_ref="develop",
        )
        pr_b = plan_mod.PullRequest(
            number=2,
            title="b",
            author="trusted",
            head_ref="feature/b",
            head_repo="src",
            head_sha="b" * 40,
            base_ref="develop",
        )
        # PR #1 的 HEAD 变了，#2 没变。
        source = _FakeSource({1: "c" * 40})
        check_a = orch_mod.make_revalidator(source, "source", pr_a)  # type: ignore[arg-type]
        check_b = orch_mod.make_revalidator(source, "source", pr_b)  # type: ignore[arg-type]

        msg_a = check_a()
        msg_b = check_b()
        self.assertIsNotNone(msg_a, "PR #1 的 HEAD 变了，必须被拦下")
        self.assertIn("a" * 8, msg_a)
        self.assertIsNone(msg_b, "PR #2 没变，不该被 #1 的变化牵连（ruff B023 修的就是这个）")


class TestModelTimeout(ScenarioBase):
    """3. 模型超时 → 跳过该 PR 及其依赖项，继续处理别的。"""

    def test_timeout_skips_pr_and_dependents(self) -> None:
        harness.make_pr(self.fx, 401, files={"app.txt": "from 401\n"}, title="feat: 401")
        harness.advance_develop(self.fx, "app.txt", "from develop\n", "chore: develop changes app")
        harness.make_pr(
            self.fx, 402, files={"z.txt": "z\n"}, title="feat: 402", body="depends on #401"
        )
        harness.make_pr(self.fx, 403, files={"ok.txt": "ok\n"}, title="feat: 403")

        self.runner = FakeRunner(self.tmp, mode="timeout")
        cfg = self.make_config(conflict_timeout_s=1, conflict_retries=1)
        orch = self.make_orchestrator(cfg)
        integ = orch.integrate(self.plan_for(orch, [401, 402, 403]))

        statuses = {r.number: r.status for r in integ.per_pr}
        self.assertEqual(statuses[401], conflict_mod.TIMEOUT)
        self.assertEqual(statuses[402], orch_mod.SKIPPED_DEPENDENCY)
        self.assertEqual(statuses[403], "merged", "无依赖的 PR 必须继续处理")
        self.assertEqual(integ.integrated_count, 1, "只有 403 合进去了")
        self.assertEqual(integ.blocked, [401, 402], "被跳过 PR 的依赖项也要记进 blocked")

    def test_missing_runner_skips_without_crashing(self) -> None:
        harness.make_pr(self.fx, 411, files={"app.txt": "from 411\n"})
        harness.advance_develop(self.fx, "app.txt", "from develop\n", "chore: develop changes app")
        orch = self.make_orchestrator(self.make_config(), runner=False)
        integ = orch.integrate(self.plan_for(orch, [411]))
        rep = integ.per_pr[0]
        self.assertEqual(rep.status, conflict_mod.MODEL_UNAVAILABLE)
        self.assertEqual(integ.develop_sha, integ.base_sha)


class TestTestFailureKeepsMain(ScenarioBase):
    """4. 测试失败 → main 保持原位。"""

    def test_failed_gate_blocks_promotion(self) -> None:
        harness.make_pr(self.fx, 501, files={"a.txt": "a\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        main_before = self.main_sha()
        failing = (
            ("fe-typecheck", 0),
            ("fe-test", 1),
            ("desktop-typecheck", 0),
            ("desktop-test", 0),
        )
        orch = self.make_orchestrator(
            cfg, test_runner=gate_factory({"status": gate_mod.STATUS_FAIL, "stages": failing})
        )
        integ = orch.integrate(self.plan_for(orch, [501]))
        self.push_source(integ.develop_sha, "develop")
        evidence = orch.test(integ.develop_sha)
        self.assertEqual(evidence.conclusion, gate_mod.STATUS_FAIL)
        promo = orch.promote(evidence, integ.develop_sha)
        self.assertFalse(promo.ok)
        self.assertEqual(promo.status, promote_mod.NO_GATE)
        self.assertEqual(self.main_sha(), main_before, "main 不得因失败的一轮前进")


class TestPartialRunBlocked(ScenarioBase):
    """5. 局部测试 / 预检 → 发布被拦住。"""

    def _assert_blocked(self, result, sha: str, expect: str = "") -> None:
        verdict = gate_mod.verify_promotable(result, expect_sha=sha, current_develop_sha=sha)
        self.assertFalse(verdict.ok, "局部/预检结果不得当作发布门禁")
        if expect:
            self.assertIn(expect, verdict.as_text())

    def _result(self, sha: str, **kw) -> gate_mod.GateEvidence:
        return make_evidence(
            commit=kw.pop("commit", sha),
            run_id=kw.pop("run_id", "r"),
            scope=kw.pop("scope", gate_mod.SCOPE_FULL),
            status=kw.pop("status", gate_mod.STATUS_PASS),
            stages=kw.pop("stages", FULL_STAGES),
        )

    def test_missing_run_state_is_an_error(self) -> None:
        """预检 / 被杀 / 阻塞都落不到终态——**没有**状态文件就是证据缺失。"""
        with self.assertRaises(gate_mod.GateError):
            gate_mod.RunState.load(Path("/nonexistent/run-state.json"))

    def test_backend_only_cannot_promote(self) -> None:
        sha = self.develop_sha()
        self._assert_blocked(self._result(sha, scope=gate_mod.SCOPE_BACKEND), sha, "完整范围")

    def test_js_only_cannot_promote(self) -> None:
        sha = self.develop_sha()
        self._assert_blocked(self._result(sha, scope=gate_mod.SCOPE_JS), sha, "完整范围")

    def test_blocked_status_cannot_promote(self) -> None:
        sha = self.develop_sha()
        self._assert_blocked(
            self._result(sha, status=gate_mod.STATUS_BLOCKED), sha, "结论不是 pass"
        )

    def test_running_status_cannot_promote(self) -> None:
        sha = self.develop_sha()
        self._assert_blocked(
            self._result(sha, status=gate_mod.STATUS_RUNNING), sha, "结论不是 pass"
        )

    def test_full_label_but_missing_stages_cannot_promote(self) -> None:
        sha = self.develop_sha()
        self._assert_blocked(self._result(sha, stages=[("fe-typecheck", 0)]), sha, "缺少阶段结果")

    def test_run_id_mismatch_cannot_promote(self) -> None:
        sha = self.develop_sha()
        verdict = gate_mod.verify_release_gate(
            self._result(sha, run_id="other"), expect_sha=sha, expect_run_id="mine"
        )
        self.assertFalse(verdict.ok)
        self.assertIn("run_id 不符", verdict.as_text())

    def test_orchestrator_refuses_partial_gate(self) -> None:
        harness.make_pr(self.fx, 601, files={"a.txt": "a\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        main_before = self.main_sha()
        orch = self.make_orchestrator(
            cfg,
            test_runner=gate_factory(
                {"scope": gate_mod.SCOPE_BACKEND, "stages": (("fe-typecheck", 0),)}
            ),
        )
        integ = orch.integrate(self.plan_for(orch, [601]))
        self.push_source(integ.develop_sha, "develop")
        evidence = orch.test(integ.develop_sha)
        promo = orch.promote(evidence, integ.develop_sha)
        self.assertEqual(promo.status, promote_mod.NO_GATE)
        self.assertIn("完整范围", promo.reason)
        self.assertEqual(self.main_sha(), main_before)

    def test_evidence_from_outside_this_run_is_rejected(self) -> None:
        """证据不在本轮的报告目录里 → 不采信（哪怕内容看着对）。"""
        harness.make_pr(self.fx, 602, files={"a.txt": "a\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        main_before = self.main_sha()
        orch = self.make_orchestrator(
            cfg,
            test_runner=gate_factory({"source": str(self.tmp / "elsewhere" / "run-state.json")}),
        )
        integ = orch.integrate(self.plan_for(orch, [602]))
        self.push_source(integ.develop_sha, "develop")
        evidence = orch.test(integ.develop_sha)
        promo = orch.promote(evidence, integ.develop_sha)
        self.assertEqual(promo.status, promote_mod.NO_GATE)
        self.assertIn("不在本轮的报告目录", promo.reason)
        self.assertEqual(self.main_sha(), main_before)


class TestDevelopMovedDuringTest(ScenarioBase):
    """6. 测试期间 develop 前进 → 仍只推进已验证的 SHA。"""

    def test_only_tested_sha_is_promoted(self) -> None:
        harness.make_pr(self.fx, 701, files={"a.txt": "a\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        orch = self.make_orchestrator(cfg)
        integ = orch.integrate(self.plan_for(orch, [701]))
        tested = integ.develop_sha
        self.push_source(tested, "develop")

        evidence = orch.test(tested)
        moved = harness.advance_develop(self.fx, "late.txt", "late\n", "chore: 测试期间前进")
        self.assertNotEqual(moved, tested)

        # 用户的要求是「测试期间 develop 前进 → 仍只允许推进已验证 SHA」：
        # 推进照常发生，但目标必须是 tested，不能是后到的 moved。
        promo = orch.promote(evidence, tested)
        self.assertIn(promo.status, (promote_mod.PROMOTED, promote_mod.NO_GATE))
        if promo.status == promote_mod.PROMOTED:
            self.assertEqual(self.main_sha(), tested, "只能推进被测 SHA，不能搭车推未验证的提交")
            self.assertFalse(Git(self.fx.source).is_ancestor(moved, self.main_sha()))
        else:
            self.assertEqual(self.main_sha(), self.fx.source_sha("main"))
            self.assertIn("不得推进未经本轮验证的提交", promo.reason)

    def test_gate_for_other_sha_is_rejected(self) -> None:
        harness.make_pr(self.fx, 702, files={"a.txt": "a\n"})
        cfg = self.make_config(promote_mode="direct", push_enabled=True)
        orch = self.make_orchestrator(cfg, test_runner=gate_factory({"sha": "f" * 40}))
        integ = orch.integrate(self.plan_for(orch, [702]))
        self.push_source(integ.develop_sha, "develop")
        evidence = orch.test(integ.develop_sha)
        promo = orch.promote(evidence, integ.develop_sha)
        self.assertEqual(promo.status, promote_mod.NO_GATE)
        self.assertIn("被测 SHA 不符", promo.reason)


class TestPromoteGuards(ScenarioBase):
    """推进段的其它守卫。"""

    def test_diverged_main_blocks_promotion(self) -> None:
        main_before = self.main_sha()
        res = promote_mod.Promoter(
            Git(
                self.fx.source,
                remote_urls={"source": str(self.fx.source), "mirror": str(self.mirror)},
            ),
            source_remote="source",
            mirror_remote="mirror",
            main_branch="main",
            mode="direct",
            push_enabled=True,
        ).promote("a" * 40)
        self.assertEqual(res.status, promote_mod.DIVERGED)
        self.assertEqual(self.main_sha(), main_before)

    def test_never_mode_does_not_push(self) -> None:
        main_before = self.main_sha()
        ahead = harness.advance_develop(self.fx, "n.txt", "n\n", "chore: develop ahead of main")
        res = promote_mod.Promoter(
            Git(
                self.fx.source,
                remote_urls={"source": str(self.fx.source), "mirror": str(self.mirror)},
            ),
            source_remote="source",
            mirror_remote="mirror",
            main_branch="main",
            mode="never",
            push_enabled=True,
        ).promote(ahead)
        self.assertEqual(res.status, promote_mod.DRY_RUN, res.reason)
        self.assertEqual(self.main_sha(), main_before)

    def test_push_disabled_does_not_push(self) -> None:
        main_before = self.main_sha()
        ahead = harness.advance_develop(self.fx, "p.txt", "p\n", "chore: develop ahead of main")
        res = promote_mod.Promoter(
            Git(
                self.fx.source,
                remote_urls={"source": str(self.fx.source), "mirror": str(self.mirror)},
            ),
            source_remote="source",
            mirror_remote="mirror",
            main_branch="main",
            mode="direct",
            push_enabled=False,
        ).promote(ahead)
        self.assertEqual(res.status, promote_mod.DRY_RUN, res.reason)
        self.assertEqual(self.main_sha(), main_before)

    def test_already_promoted_is_not_an_error(self) -> None:
        main = self.main_sha()
        res = promote_mod.Promoter(
            Git(
                self.fx.source,
                remote_urls={"source": str(self.fx.source), "mirror": str(self.mirror)},
            ),
            source_remote="source",
            mirror_remote="mirror",
            main_branch="main",
            mode="direct",
            push_enabled=True,
        ).promote(main)
        self.assertEqual(res.status, promote_mod.ALREADY)
        self.assertTrue(res.ok)

    def test_mirror_status_reports_behind(self) -> None:
        """镜像落后 = 期望的 SHA 以镜子 HEAD 为祖先；只读、只报告，不影响推进。"""
        mirror = self.tmp / "mirror.git"
        subprocess.run(["git", "init", "--bare", "-q", str(mirror)], check=True)
        work = self.tmp / "mirror-work"
        subprocess.run(["git", "clone", "-q", str(mirror), str(work)], check=True)
        harness.git(
            work,
            "-c",
            "user.name=m",
            "-c",
            "user.email=m@e.invalid",
            "checkout",
            "-q",
            "-b",
            "main",
        )
        harness.write(work, "m.txt", "m\n")
        harness.git(work, "add", "-A")
        harness.git(work, "commit", "-q", "-m", "chore: mirror 第一次同步")
        harness.git(work, "push", "-q", "origin", "HEAD:refs/heads/main")
        first = harness.rev(work, "HEAD")

        harness.write(work, "m2.txt", "m2\n")
        harness.git(work, "add", "-A")
        harness.git(work, "commit", "-q", "-m", "chore: GitHub 又前进了一步")
        harness.git(work, "push", "-q", "origin", "HEAD:refs/heads/main")
        second = harness.rev(work, "HEAD")

        # 同一个提交两边都有：镜子与 GitHub 推的是同一批对象
        harness.git(
            work, "push", "-q", str(self.fx.source), f"{first}:refs/heads/nightly-tmp", check=False
        )
        harness.git(
            work,
            "push",
            "-q",
            str(self.fx.source),
            f"{second}:refs/heads/nightly-tmp2",
            check=False,
        )
        git = Git(
            self.fx.source, remote_urls={"mirror": str(mirror), "source": str(self.fx.source)}
        )
        # 镜子停在 first，GitHub 已到 second
        harness.git(work, "reset", "-q", "--hard", first)
        harness.git(work, "push", "-q", "--force", "origin", f"{first}:refs/heads/main")
        status, sha = promote_mod.mirror_status(git, "mirror", "main", second, "source")
        self.assertEqual(status, promote_mod.MIRROR_BEHIND, sha)
        self.assertEqual(sha, first)

        harness.git(work, "push", "-q", "--force", "origin", f"{second}:refs/heads/main")
        synced, sha2 = promote_mod.mirror_status(git, "mirror", "main", second, "source")
        self.assertEqual(synced, promote_mod.MIRROR_SYNCED, sha2)

    def test_mirror_unreachable_is_unknown_not_failure(self) -> None:
        git = Git(self.fx.source, remote_urls={"mirror": "/nonexistent/mirror.git"})
        status, sha = promote_mod.mirror_status(git, "mirror", "main", self.main_sha())
        self.assertEqual(status, promote_mod.MIRROR_UNKNOWN)
        self.assertEqual(sha, "")


class TestPlanOrdering(ScenarioBase):
    """依赖排序与环检测。"""

    def test_dependencies_are_respected(self) -> None:
        harness.make_pr(self.fx, 802, files={"b.txt": "b\n"}, body="depends on #801")
        harness.make_pr(self.fx, 801, files={"a.txt": "a\n"})
        orch = self.make_orchestrator(self.make_config())
        integ = orch.integrate(self.plan_for(orch, [801, 802]))
        self.assertEqual([r.number for r in integ.per_pr], [801, 802])
        self.assertEqual([r.status for r in integ.per_pr], ["merged", "merged"])

    def test_cycle_is_skipped(self) -> None:
        harness.make_pr(self.fx, 811, files={"a.txt": "a\n"}, body="blocked by #812")
        harness.make_pr(self.fx, 812, files={"b.txt": "b\n"}, body="blocked by #811")
        orch = self.make_orchestrator(self.make_config())
        p = orch.build_plan(plan_mod.load_inventory(harness.inventory_path(self.fx)))
        self.assertEqual(p.queued, [])
        self.assertTrue(all("成环" in s.reason for s in p.skipped))

    def test_new_commit_after_queue_is_deferred(self) -> None:
        harness.make_pr(self.fx, 821, files={"a.txt": "a\n"}, title="feat: 821")
        cfg = self.make_config()
        orch = self.make_orchestrator(cfg)
        p = orch.build_plan(plan_mod.load_inventory(harness.inventory_path(self.fx)))
        # 入队后 PR 又推了一个提交
        new_sha = harness.make_pr(
            self.fx, 821, files={"a.txt": "a\n", "b.txt": "b\n"}, title="feat: 821 v2"
        )
        self.assertNotEqual(new_sha, p.queued[0].head_sha)
        integ = orch.integrate(p)
        rep = integ.per_pr[0]
        self.assertEqual(rep.status, orch_mod.DEFERRED)
        self.assertEqual(integ.new_commits, [821])
        self.assertEqual(integ.integrated_count, 0)


class TestRunStateFile(unittest.TestCase):
    """``run-state.json`` 的读写与命令行核验。"""

    def test_write_and_verify_roundtrip(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="gate-"))
        self.addCleanup(shutil.rmtree, tmp, True)
        stages = tmp / "stages.tsv"
        stages.write_text(
            "\n".join(f"{sid}\t{rc}\t{1}\t\t\tlog\t摘要" for sid, rc in FULL_STAGES) + "\n",
            encoding="utf-8",
        )
        out = tmp / "run-state.json"
        gate_mod.write_run_state(
            out,
            run_id="run-1",
            commit="b" * 40,
            scope=gate_mod.SCOPE_FULL,
            status=gate_mod.STATUS_PASS,
            scheduled_date="2026-12-02",
            reason="所选阶段通过",
        )
        self.assertTrue(out.exists())
        state = gate_mod.RunState.load(out)
        self.assertEqual(state.run_id, "run-1")
        self.assertEqual(state.commit, "b" * 40)
        self.assertEqual(state.scope, gate_mod.SCOPE_FULL)
        self.assertEqual(state.status, gate_mod.STATUS_PASS)
        rc = gate_mod.main(
            [
                "verify",
                "--state",
                str(out),
                "--sha",
                "b" * 40,
                "--stages",
                str(stages),
            ]
        )
        self.assertEqual(rc, 0)
        self.assertEqual(
            gate_mod.main(
                [
                    "verify",
                    "--state",
                    str(out),
                    "--sha",
                    "b" * 40,
                    "--run-id",
                    "run-2",
                    "--stages",
                    str(stages),
                ]
            ),
            1,
        )

    def test_missing_run_state_file_is_an_error(self) -> None:
        with self.assertRaises(gate_mod.GateError):
            gate_mod.RunState.load(Path("/nonexistent/run-state.json"))

    def test_incomplete_run_state_is_an_error(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="gate-"))
        self.addCleanup(shutil.rmtree, tmp, True)
        out = tmp / "run-state.json"
        out.write_text('{"run_id":"r","commit":"x"}', encoding="utf-8")
        with self.assertRaises(gate_mod.GateError):
            gate_mod.RunState.load(out)

    def test_short_sha_is_rejected(self) -> None:
        evidence = make_evidence(commit="abc1234", stages=FULL_STAGES)
        verdict = gate_mod.verify_release_gate(evidence, expect_sha="abc1234")
        self.assertFalse(verdict.ok)
        self.assertIn("完整 40 位", verdict.as_text())

    def test_unknown_scope_is_rejected(self) -> None:
        evidence = make_evidence(scope="随便什么范围", stages=FULL_STAGES)
        verdict = gate_mod.verify_release_gate(evidence, expect_sha="a" * 40)
        self.assertFalse(verdict.ok)
        self.assertIn("未知范围", verdict.as_text())


class TestSchemaMatchesScript(unittest.TestCase):
    """门禁口径必须与**真实脚本**对得上——脚本改了，这里必须跟着改。"""

    def setUp(self) -> None:
        self.text = SCRIPT.read_text(encoding="utf-8")

    def test_script_writes_the_same_fields(self) -> None:
        for field_name in gate_mod.RUN_STATE_FIELDS:
            self.assertIn(f'"{field_name}"', self.text, f"脚本不再写字段 {field_name}")

    def test_script_scope_strings_match(self) -> None:
        self.assertIn(f'scope="{gate_mod.SCOPE_FULL}"', self.text)
        self.assertIn(f'scope="{gate_mod.SCOPE_BACKEND}"', self.text)
        self.assertIn(f'scope="{gate_mod.SCOPE_JS}"', self.text)

    def test_script_supports_report_dir_override(self) -> None:
        self.assertIn("OCTOP_RUN_REPORT_DIR", self.text, "编排器需要把状态写到自己的目录")

    def test_script_keeps_the_develop_pointer_guard(self) -> None:
        """``last-tested-rev`` 的收紧版（develop 那份）必须在，别被分支那份覆盖。"""
        self.assertIn(
            'if [ "$BACKEND_ONLY" != 1 ] && [ "$JS_ONLY" != 1 ] && [ "$FINAL_RC" = 0 ]; then',
            self.text,
        )

    def test_orchestrator_does_not_emit_its_own_gate(self) -> None:
        """编排器只读 ``run-state.json``，不另立 ``--emit-gate`` 门禁。

        脚本自己那份 ``--emit-gate``（develop 的既有功能）继续留着，与编排无关；
        这里守的是**编排器**不再调它——否则又会出现两套「这一轮绿没绿」的真相源。
        """
        for name in ("orchestrator.py", "run-orchestrator.sh"):
            source = (ORCH / name).read_text(encoding="utf-8")
            self.assertNotIn("--emit-gate", source, f"{name} 不应再调 --emit-gate")


if __name__ == "__main__":
    unittest.main(verbosity=2)
