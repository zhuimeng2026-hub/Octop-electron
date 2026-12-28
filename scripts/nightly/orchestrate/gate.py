#!/usr/bin/env python3
"""发布门禁核验：**只读** ``run-state.json``，判这一轮能不能推进 ``main``。

============================  ==========================================
情形                          退出码
============================  ==========================================
完整模式 全部通过              0
完整模式 有失败                1
运行阻塞（环境/依赖/证据缺失） 2
已有一轮在跑（拿不到锁）       3
``--dry-run`` 预检通过         0   ← 什么都没测
``--backend-only`` 通过        0   ← 只测了后端
``--js-only`` 通过             0   ← 没测后端（后端结论记 skipped）
============================  ==========================================

所以 ``exit 0`` 既不证明跑的是完整范围，也不证明跑的是哪个 SHA——夜间推进
``main`` 不能拿它当依据。

**为什么不再另立一套门禁格式**
──────────────────────────────
``scripts/nightly/full-test/run-full-test.sh`` 已经在每轮写下 ``run-state.json``，
字段固定为 ``run_id`` / ``scheduled_date`` / ``timezone`` / ``commit`` / ``scope`` /
``status`` / ``reason``。那是仓库里**唯一**的门禁状态格式——夜间巡检、汇总报告、
其它作业都按它读。编排器如果自己再造一套 ``gate-<run_id>.json``，就会有两个
「这一轮到底绿没绿」的真相源，迟早对不上。

所以本模块**只读不改**：解析那份 ``run-state.json``，逐项核验——

1. ``commit`` 恰好是本轮要推进的那个**完整 40 位 SHA**（不靠 ``last-tested-rev``
   之类的共享指针推断，那正是原脚本的坑）；
2. ``scope`` 是**完整范围**（``--backend-only`` / ``--js-only`` 一律不算，
   ``--dry-run`` 根本不写状态文件，所以是「证据缺失」而不是「范围不对」）；
3. ``status == "pass"``（``fail`` / ``blocked`` / ``running`` 都不算）；
4. 完整范围下的四个前端/桌面壳阶段都有 ``rc=0`` 的实测记录（读脚本自己写的
   ``stages-<run_id>.tsv``），少一个都不放行。

任何一项缺失即「不得推进」。**口径只有这一处实现**，编排器与
``python -m gate verify`` 命令行共用。
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# ── 与 run-full-test.sh 的 write_run_state 一一对应 ──────────────────────────
# 字段名与顺序照抄脚本里的 printf；少一个字段就是证据不完整，不接受。
RUN_STATE_FIELDS = (
    "run_id",
    "scheduled_date",
    "timezone",
    "commit",
    "scope",
    "status",
    "reason",
)

# scope 是脚本里的人类可读字符串。三种取值的**全集**——出现别的就是脚本改过
# 口径了，本模块必须跟着改，否则只能判「范围不认识」并拒绝推进。
SCOPE_FULL = "Python backend, Dashboard, Electron desktop"
SCOPE_BACKEND = "Python backend"
SCOPE_JS = "Dashboard, Electron desktop"
SCOPES = (SCOPE_FULL, SCOPE_BACKEND, SCOPE_JS)

STATUS_PASS = "pass"
STATUS_FAIL = "fail"
STATUS_BLOCKED = "blocked"
STATUS_RUNNING = "running"
STATUSES = (STATUS_PASS, STATUS_FAIL, STATUS_BLOCKED, STATUS_RUNNING)

# 完整范围下必须**真实执行并通过**的前端/桌面壳阶段。后端不在这里——它的结论
# 已经折进 run-state.json 的 status（脚本自己拿后端报告的 commit+final 复核过）。
FULL_REQUIRED_STAGES = ("fe-typecheck", "fe-test", "desktop-typecheck", "desktop-test")

# 各范围下必须通过的阶段集合。
REQUIRED_PASS_STAGES: dict[str, tuple[str, ...]] = {
    SCOPE_FULL: FULL_REQUIRED_STAGES,
    SCOPE_JS: FULL_REQUIRED_STAGES,
    SCOPE_BACKEND: (),
}


def _utc_now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class GateError(RuntimeError):
    """门禁证据不可用或不可采信。调用方据此**不推进** ``main``。"""


@dataclass
class StageRecord:
    """一个检查阶段的实测结果。"""

    id: str
    rc: int
    duration_s: int = 0
    log: str = ""
    summary: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "rc": self.rc,
            "duration_s": self.duration_s,
            "log": self.log,
            "summary": self.summary,
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> StageRecord:
        return cls(
            id=str(raw.get("id", "")),
            rc=int(raw.get("rc", -1)),
            duration_s=int(raw.get("duration_s", 0) or 0),
            log=str(raw.get("log", "")),
            summary=str(raw.get("summary", "")),
        )


@dataclass
class RunState:
    """``run-state.json`` 的原样映射——**字段与脚本写出的完全一致**。

    这里不做任何换算：``scope`` 保留脚本的人类可读字符串，``status`` 保留
    pass/fail/blocked/running。换算只发生在核验时（:func:`verify_release_gate`），
    免得「读出来的」和「写下去的」两套口径。
    """

    run_id: str
    scheduled_date: str
    timezone: str
    commit: str
    scope: str
    status: str
    reason: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "scheduled_date": self.scheduled_date,
            "timezone": self.timezone,
            "commit": self.commit,
            "scope": self.scope,
            "status": self.status,
            "reason": self.reason,
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> RunState:
        missing = [f for f in RUN_STATE_FIELDS if f not in raw]
        if missing:
            raise GateError("run-state.json 缺字段：" + "、".join(missing))
        return cls(
            run_id=str(raw["run_id"]),
            scheduled_date=str(raw["scheduled_date"]),
            timezone=str(raw["timezone"]),
            commit=str(raw["commit"]),
            scope=str(raw["scope"]),
            status=str(raw["status"]),
            reason=str(raw["reason"]),
        )

    @classmethod
    def load(cls, path: Path) -> RunState:
        """读一份 ``run-state.json``。读不到 / 不是 JSON / 缺字段，一律 :class:`GateError`。"""
        try:
            raw = json.loads(Path(path).read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise GateError(f"运行状态文件不存在：{path}") from exc
        except json.JSONDecodeError as exc:
            raise GateError(f"运行状态文件不是合法 JSON：{path}（{exc}）") from exc
        if not isinstance(raw, dict):
            raise GateError(f"运行状态文件顶层不是对象：{path}")
        return cls.from_dict(raw)


@dataclass
class GateEvidence:
    """一份可核验的门禁证据：``run-state.json`` + 阶段实测结果。

    ``source`` 记的是那份状态文件的路径——编排器要求它落在**本轮自己建的**目录里，
    这样「这份证据属于本轮」不靠推断，靠路径说话。
    """

    state: RunState
    stages: list[StageRecord] = field(default_factory=list)
    source: str = ""

    @property
    def run_id(self) -> str:
        return self.state.run_id

    @property
    def commit(self) -> str:
        return self.state.commit

    @property
    def scope(self) -> str:
        return self.state.scope

    @property
    def conclusion(self) -> str:
        """兼容旧叫法：``status`` 就是这一轮的结论。"""
        return self.state.status

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_state": self.state.to_dict(),
            "stages": [s.to_dict() for s in self.stages],
            "source": self.source,
        }


@dataclass
class GateVerdict:
    """核验结论。``reasons`` 非空即不得推进。"""

    ok: bool
    reasons: list[str] = field(default_factory=list)

    def require(self) -> None:
        if not self.ok:
            raise GateError("；".join(self.reasons))

    def as_text(self) -> str:
        return "通过" if self.ok else "不通过：" + "；".join(self.reasons)


def load_stage_tsv(path: Path) -> list[StageRecord]:
    """读脚本自己写的 ``stages-<run_id>.tsv``（id / rc / 用时 / 起 / 止 / 日志 / 摘要）。

    文件不存在不是错误——返回空列表，由核验环节按「缺少阶段结果」拒掉。
    """
    path = Path(path)
    if not path.exists():
        return []
    stages: list[StageRecord] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        parts = line.split("\t")
        if len(parts) < 3 or not parts[0]:
            continue
        try:
            rc = int(parts[1])
            duration = int(parts[2] or 0)
        except ValueError:
            continue
        stages.append(
            StageRecord(
                id=parts[0],
                rc=rc,
                duration_s=duration,
                log=parts[5] if len(parts) > 5 else "",
                summary=parts[6] if len(parts) > 6 else "",
            )
        )
    return stages


def _stage_ids(evidence: GateEvidence) -> set[str]:
    return {s.id for s in evidence.stages}


def verify_release_gate(
    evidence: GateEvidence,
    *,
    expect_sha: str,
    expect_run_id: str = "",
    require_full: bool = True,
) -> GateVerdict:
    """核验门禁证据并落实「完整范围 + 真实通过」。

    ``expect_sha`` 必须**恰好**等于本轮测试的完整 SHA——不带缩写、不靠
    ``last-tested-rev`` 之类的共享文件推断（那正是原脚本的坑）。
    """
    reasons: list[str] = []
    state = evidence.state

    if not state.run_id:
        reasons.append("运行状态缺 run_id")
    elif expect_run_id and state.run_id != expect_run_id:
        reasons.append(f"run_id 不符：期望 {expect_run_id}，实际 {state.run_id}")

    if not state.commit:
        reasons.append("运行状态缺被测 SHA")
    elif not expect_sha:
        reasons.append("调用方没给被测 SHA")
    elif state.commit != expect_sha:
        reasons.append(f"被测 SHA 不符：期望 {expect_sha}，实际 {state.commit}")
    elif len(state.commit) != 40:
        reasons.append(f"被测 SHA 不是完整 40 位：{state.commit}")

    if state.scope not in SCOPES:
        reasons.append(f"未知范围：{state.scope}")

    if require_full and state.scope != SCOPE_FULL:
        reasons.append(f"本轮只跑了 {state.scope}，不是完整范围")

    if state.status != STATUS_PASS:
        reasons.append(f"结论不是 pass：{state.status}")
    elif state.status not in STATUSES:
        reasons.append(f"未知结论：{state.status}")

    required = REQUIRED_PASS_STAGES.get(state.scope, ())
    ids = _stage_ids(evidence)
    missing = [sid for sid in required if sid not in ids]
    if missing:
        reasons.append("缺少阶段结果：" + "、".join(missing))
    failed = [s.id for s in evidence.stages if s.rc != 0]
    if failed:
        reasons.append("阶段未通过：" + "、".join(failed))

    return GateVerdict(ok=not reasons, reasons=reasons)


def verify_promotable(
    evidence: GateEvidence,
    *,
    expect_sha: str,
    current_develop_sha: str,
    expect_run_id: str = "",
    require_full: bool = True,
) -> GateVerdict:
    """在 :func:`verify_release_gate` 之上加一条：验证的就是要推进的那个 SHA。

    「测试期间 ``develop`` 前进了」不算失败——本轮照常推进已验证的 SHA；
    但**没有**被测的提交绝不能搭车推上去。
    """
    verdict = verify_release_gate(
        evidence,
        expect_sha=expect_sha,
        expect_run_id=expect_run_id,
        require_full=require_full,
    )
    reasons = list(verdict.reasons)
    if not current_develop_sha:
        reasons.append("拿不到当前 develop SHA，无法确认要推进哪个提交")
    elif evidence.commit != current_develop_sha:
        reasons.append(
            f"本轮验证的是 {evidence.commit}，而 develop 已到 {current_develop_sha}；"
            "不得推进未经本轮验证的提交"
        )
    return GateVerdict(ok=not reasons, reasons=reasons)


def promote_ancestor_ok(gate_sha: str, main_sha: str, merge_base: str | None) -> GateVerdict:
    """快进前置判断：被测 SHA 必须能快进 ``main``。

    ``main`` 已分叉（``merge_base != main_sha``）时不得强推，本轮停止推进。
    """
    reasons: list[str] = []
    if not gate_sha:
        reasons.append("没有已验证的 SHA")
    if not main_sha:
        reasons.append("拿不到 main 当前 SHA")
    if merge_base is None:
        reasons.append("两个 SHA 没有共同祖先")
    elif main_sha and merge_base != main_sha:
        reasons.append(f"main（{main_sha}）已分叉，共同祖先只有 {merge_base}；本轮不推进")
    elif gate_sha and main_sha and gate_sha == main_sha:
        reasons.append("main 已在被测 SHA 上，无需推进")
    return GateVerdict(ok=not reasons, reasons=reasons)


def write_run_state(
    path: Path,
    *,
    run_id: str,
    commit: str,
    scope: str,
    status: str,
    scheduled_date: str = "",
    timezone: str = "Asia/Shanghai",
    reason: str = "",
) -> Path:
    """按 develop 的 ``run-state.json`` 格式原子写一份状态。

    **编排器不用它**——状态由 ``run-full-test.sh`` 自己写，编排器只读。
    留着这个函数是为了让「格式只有一处」：谁要写状态，都写同一种形状。
    """
    payload = {
        "run_id": run_id,
        "scheduled_date": scheduled_date or datetime.now(UTC).strftime("%Y-%m-%d"),
        "timezone": timezone,
        "commit": commit,
        "scope": scope,
        "status": status,
        "reason": reason,
    }
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    return path


def main(argv: list[str] | None = None) -> int:
    """``python -m gate verify --state <run-state.json> --sha <sha>``。

    核验一份运行状态是不是可推进的发布门禁；不通过即非零退出，全部理由打到
    stdout。**没有** ``emit`` 子命令——状态由测试脚本自己写，编排器只读。
    """
    import argparse

    parser = argparse.ArgumentParser(prog="octop_nightly_gate")
    sub = parser.add_subparsers(dest="cmd", required=True)

    verify = sub.add_parser("verify", help="核验 run-state.json 是否为可推进的发布门禁")
    verify.add_argument("--state", required=True, help="run-state.json 的路径")
    verify.add_argument("--sha", required=True, help="期望的被测完整 SHA")
    verify.add_argument("--run-id", default="", help="期望的 run_id（给了才核对）")
    verify.add_argument("--stages", default="", help="stages-<run_id>.tsv 的路径")
    verify.add_argument("--full", action="store_true", default=True)
    verify.add_argument("--allow-partial", dest="full", action="store_false")

    args = parser.parse_args(argv)

    state = RunState.load(Path(args.state))
    stages = load_stage_tsv(Path(args.stages)) if args.stages else []
    evidence = GateEvidence(state=state, stages=stages, source=str(args.state))
    verdict = verify_release_gate(
        evidence,
        expect_sha=args.sha,
        expect_run_id=args.run_id,
        require_full=args.full,
    )
    print(verdict.as_text())
    return 0 if verdict.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
