#!/usr/bin/env python3
"""发布门禁证据：把「哪一轮、哪个 SHA、跑了什么范围、结论如何」写成机器可读文件。

存在的理由：``run-full-test.sh`` 的退出码表达不了它的全部结论。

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
全量跑完但 ``last-tested-rev`` 仍被写入（脚本原有行为）
============================  ==========================================

所以 ``exit 0`` 既不证明跑的是完整范围，也不证明跑的是哪个 SHA——夜间推进
``main`` 不能拿它当依据。本模块产出 ``gate-<run_id>.json``，由编排器**逐项**
核验：run_id 相同、被测 SHA 相同、``scope == "full"``、``conclusion == "pass"``，
以及每个必跑阶段都有真实的通过记录。任何一项缺失即「不得推进」。

同时 ``last-tested-rev`` 只在门禁真正通过时才更新——失败、阻塞、partial、
dry-run 一律不写，避免「上一次通过」被误读成「这一版通过」。
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping

GATE_VERSION = 1

SCOPE_FULL = "full"
SCOPE_BACKEND = "backend"
SCOPE_JS = "js"
SCOPE_DRY_RUN = "dry-run"
SCOPES = (SCOPE_FULL, SCOPE_BACKEND, SCOPE_JS, SCOPE_DRY_RUN)

CONCL_PASS = "pass"
CONCL_FAIL = "fail"
CONCL_BLOCKED = "blocked"
CONCL_SKIPPED = "skipped"

# 完整模式的必跑阶段。缺任何一个都不算「完整范围」。
FULL_REQUIRED_STAGES = ("backend", "fe-typecheck", "fe-test", "desktop-typecheck", "desktop-test")

# 各范围下必须**真实执行并通过**的阶段集合。
REQUIRED_PASS_STAGES: dict[str, tuple[str, ...]] = {
    SCOPE_FULL: FULL_REQUIRED_STAGES,
    SCOPE_BACKEND: ("backend",),
    SCOPE_JS: ("fe-typecheck", "fe-test", "desktop-typecheck", "desktop-test"),
}


class GateError(RuntimeError):
    """门禁证据不可用或不可采信。调用方据此**不推进** ``main``。"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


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
    def from_dict(cls, raw: Mapping[str, Any]) -> "StageRecord":
        return cls(
            id=str(raw.get("id", "")),
            rc=int(raw.get("rc", -1)),
            duration_s=int(raw.get("duration_s", 0) or 0),
            log=str(raw.get("log", "")),
            summary=str(raw.get("summary", "")),
        )


@dataclass
class GateResult:
    """一轮全量测试的门禁证据。"""

    run_id: str
    sha: str
    scope: str
    conclusion: str
    stages: list[StageRecord] = field(default_factory=list)
    target_ref: str = ""
    started_at: str = ""
    finished_at: str = field(default_factory=_utc_now)
    summary_path: str = ""
    gate_version: int = GATE_VERSION
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "gate_version": self.gate_version,
            "run_id": self.run_id,
            "sha": self.sha,
            "scope": self.scope,
            "conclusion": self.conclusion,
            "target_ref": self.target_ref,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "summary_path": self.summary_path,
            "stages": [s.to_dict() for s in self.stages],
        }
        if self.extra:
            data["extra"] = dict(self.extra)
        return data

    def write(self, path: Path) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(self.to_dict(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)
        return path

    @classmethod
    def load(cls, path: Path) -> "GateResult":
        try:
            raw = json.loads(Path(path).read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise GateError(f"门禁文件不存在：{path}") from exc
        except json.JSONDecodeError as exc:
            raise GateError(f"门禁文件不是合法 JSON：{path}（{exc}）") from exc
        if not isinstance(raw, dict):
            raise GateError(f"门禁文件顶层不是对象：{path}")
        try:
            stages = [StageRecord.from_dict(s) for s in raw.get("stages", []) or []]
            return cls(
                run_id=str(raw["run_id"]),
                sha=str(raw["sha"]),
                scope=str(raw["scope"]),
                conclusion=str(raw["conclusion"]),
                stages=stages,
                target_ref=str(raw.get("target_ref", "")),
                started_at=str(raw.get("started_at", "")),
                finished_at=str(raw.get("finished_at", "")),
                summary_path=str(raw.get("summary_path", "")),
                gate_version=int(raw.get("gate_version", 0) or 0),
                extra=dict(raw.get("extra", {}) or {}),
            )
        except KeyError as exc:
            raise GateError(f"门禁文件缺字段 {exc}：{path}") from exc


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


def _stage_ids(result: GateResult) -> set[str]:
    return {s.id for s in result.stages}


def verify_release_gate(
    result: GateResult,
    *,
    expect_run_id: str,
    expect_sha: str,
    require_full: bool = True,
) -> GateVerdict:
    """核验门禁四件套并落实「完整范围 + 真实通过」。

    ``expect_sha`` 必须**恰好**等于本轮测试的完整 SHA——不带缩写、不靠
    ``last-tested-rev`` 之类的共享文件推断（那正是原脚本的坑）。
    """
    reasons: list[str] = []

    if not result.run_id:
        reasons.append("门禁文件缺 run_id")
    elif not expect_run_id:
        reasons.append("调用方没给本轮 run_id（无法证明这份证据属于本轮）")
    elif result.run_id != expect_run_id:
        reasons.append(f"run_id 不符：期望 {expect_run_id}，实际 {result.run_id}")

    if not result.sha:
        reasons.append("门禁文件缺被测 SHA")
    elif not expect_sha:
        reasons.append("调用方没给被测 SHA")
    elif result.sha != expect_sha:
        reasons.append(f"被测 SHA 不符：期望 {expect_sha}，实际 {result.sha}")
    elif len(result.sha) != 40:
        reasons.append(f"被测 SHA 不是完整 40 位：{result.sha}")

    if result.scope not in SCOPES:
        reasons.append(f"未知范围：{result.scope}")

    if require_full:
        if result.scope == SCOPE_DRY_RUN:
            reasons.append("本轮是 --dry-run，没有执行任何检查")
        elif result.scope != SCOPE_FULL:
            reasons.append(f"本轮只跑了 {result.scope}，不是完整范围")

    if result.conclusion != CONCL_PASS:
        reasons.append(f"结论不是 pass：{result.conclusion}")

    if result.gate_version != GATE_VERSION:
        reasons.append(f"门禁文件版本不匹配：{result.gate_version} != {GATE_VERSION}")

    required = REQUIRED_PASS_STAGES.get(result.scope, ())
    ids = _stage_ids(result)
    missing = [sid for sid in required if sid not in ids]
    if missing:
        reasons.append("缺少阶段结果：" + "、".join(missing))
    failed = [s.id for s in result.stages if s.rc != 0]
    if failed:
        reasons.append("阶段未通过：" + "、".join(failed))

    return GateVerdict(ok=not reasons, reasons=reasons)


def verify_promotable(
    result: GateResult,
    *,
    expect_run_id: str,
    expect_sha: str,
    current_develop_sha: str,
    require_full: bool = True,
) -> GateVerdict:
    """在 :func:`verify_release_gate` 之上加一条：验证的就是要推进的那个 SHA。

    「测试期间 ``develop`` 前进了」不算失败——本轮照常推进已验证的 SHA；
    但**没有**被测的提交绝不能搭车推上去。
    """
    verdict = verify_release_gate(
        result, expect_run_id=expect_run_id, expect_sha=expect_sha, require_full=require_full
    )
    reasons = list(verdict.reasons)
    if not current_develop_sha:
        reasons.append("拿不到当前 develop SHA，无法确认要推进哪个提交")
    elif result.sha != current_develop_sha:
        reasons.append(
            f"本轮验证的是 {result.sha}，而 develop 已到 {current_develop_sha}；"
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


def render_stage_tsv(stages: Iterable[StageRecord], dest: Path) -> None:
    """把阶段结果写成 ``run-full-test.sh`` 认的 TSV（id / rc / 用时 / 起 / 止 / 日志 / 摘要）。"""
    rows = []
    for s in stages:
        rows.append(
            "\t".join([s.id, str(s.rc), str(s.duration_s), "", "", s.log, s.summary.replace("\t", " ")])
        )
    dest.write_text("\n".join(rows) + ("\n" if rows else ""), encoding="utf-8")


def _load_stage_file(path: Path) -> list[StageRecord]:
    stages: list[StageRecord] = []
    if not path.exists():
        return stages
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
                summary=parts[3] if len(parts) > 3 else "",
            )
        )
    return stages


def main(argv: list[str] | None = None) -> int:
    """供 ``run-full-test.sh`` 与编排器调用的最小命令行。

    子命令：

    ``emit``   写门禁文件（``--stages`` 读 TSV：id / rc / 用时 / 摘要）。
    ``verify`` 核验门禁文件，不通过即非零退出；全部理由打到 stdout。
    """
    import argparse
    import sys

    parser = argparse.ArgumentParser(prog="octop_nightly_gate")
    sub = parser.add_subparsers(dest="cmd", required=True)

    emit = sub.add_parser("emit", help="写 gate-<run_id>.json")
    emit.add_argument("--out", required=True)
    emit.add_argument("--run-id", required=True)
    emit.add_argument("--sha", required=True)
    emit.add_argument("--scope", required=True, choices=SCOPES)
    emit.add_argument("--conclusion", required=True)
    emit.add_argument("--target-ref", default="")
    emit.add_argument("--started-at", default="")
    emit.add_argument("--summary-path", default="")
    emit.add_argument("--stages", default="")

    verify = sub.add_parser("verify", help="核验 gate 文件是否为可推进的发布门禁")
    verify.add_argument("--gate", required=True)
    verify.add_argument("--run-id", required=True)
    verify.add_argument("--sha", required=True)
    verify.add_argument("--full", action="store_true", default=True)
    verify.add_argument("--allow-partial", dest="full", action="store_false")

    args = parser.parse_args(argv)
    if args.cmd == "emit":
        result = GateResult(
            run_id=args.run_id,
            sha=args.sha,
            scope=args.scope,
            conclusion=args.conclusion,
            stages=_load_stage_file(Path(args.stages)) if args.stages else [],
            target_ref=args.target_ref,
            started_at=args.started_at,
            summary_path=args.summary_path,
        )
        result.write(Path(args.out))
        return 0

    verdict = verify_release_gate(
        GateResult.load(Path(args.gate)),
        expect_run_id=args.run_id,
        expect_sha=args.sha,
        require_full=args.full,
    )
    print(verdict.as_text())
    return 0 if verdict.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
