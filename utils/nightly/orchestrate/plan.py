#!/usr/bin/env python3
"""PR 清单 → 本轮处理名单。

这一层的职责只有三件：**筛准入、锁 SHA、排顺序**。

- 筛准入：base=develop、已批准（可配）、带 ``nightly-merge`` 标签、作者允许、
  未 draft、不来自 fork（fork 的头在 ``refs/pull`` 里取得到，但推不回去）。
- 锁 SHA：清单一旦确定，每个 PR 记下它的 HEAD SHA。之后 PR 上再来提交不影响
  本轮——**入队后有新提交的 PR 留到下一轮**，本轮不用第二个版本。
- 排顺序：把「目标提交依赖另一个入队 PR 的提交」当作依赖边，按依赖顺序处理。
  没有显式依赖时，新分支内互相无依赖，顺序退化成稳定的编号序。
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

REVIEW_APPROVED = "APPROVED"
ADVISORY_HINTS = ("depend on", "depends on", "blocked by", "depends-by", "after #")

# 「depends on #12」「blocked by #7」「after #9, #10」——只认仓库内 PR 引用。
_DEP_RE = re.compile(
    r"(?:depends?\s+on|blocked\s+by|after)\s*:?\s*((?:#\d+[\s,]*)+)",
    re.IGNORECASE,
)
_PR_NUM_RE = re.compile(r"#(\d+)")


class PlanError(RuntimeError):
    """PR 清单不合法（比如存在环）。"""


@dataclass
class PullRequest:
    """夜间合并的一个候选。字段只留编排真正要用的。"""

    number: int
    title: str
    author: str
    head_ref: str
    head_repo: str
    head_sha: str
    base_ref: str
    is_draft: bool = False
    mergeable: bool = True
    labels: tuple[str, ...] = ()
    review_decision: str = ""
    body: str = ""
    files: tuple[str, ...] = ()
    depends_on: tuple[int, ...] = ()

    @property
    def key(self) -> str:
        return f"#{self.number}"

    def to_dict(self) -> dict[str, Any]:
        return {
            "number": self.number,
            "title": self.title,
            "author": self.author,
            "head_ref": self.head_ref,
            "head_repo": self.head_repo,
            "head_sha": self.head_sha,
            "base_ref": self.base_ref,
            "depends_on": list(self.depends_on),
        }


def _as_list(raw: Any) -> list[Any]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return raw
    return [raw]


def parse_dependencies(text: str) -> tuple[int, ...]:
    """从 PR 正文里读显式依赖。找不到就是空——不猜。"""
    found: list[int] = []
    for match in _DEP_RE.finditer(text or ""):
        for num in _PR_NUM_RE.findall(match.group(1)):
            n = int(num)
            if n not in found:
                found.append(n)
    return tuple(found)


def has_advisory_hint(text: str) -> bool:
    """正文里提到「依赖」但没写成可解析的 PR 引用——记录下来，不做边。"""
    low = (text or "").lower()
    return any(h in low for h in ADVISORY_HINTS)


def from_api(raw: Mapping[str, Any]) -> PullRequest:
    """把 ``gh pr list --json`` 的一条记录转成 :class:`PullRequest`。"""
    head_repo = ""
    head = raw.get("headRepository")
    if isinstance(head, Mapping):
        head_repo = str(head.get("nameWithOwner") or "")
    elif isinstance(head, str):
        head_repo = head
    return PullRequest(
        number=int(raw["number"]),
        title=str(raw.get("title") or ""),
        author=str(
            (raw.get("author") or {}).get("login", "")
            if isinstance(raw.get("author"), Mapping)
            else raw.get("author", "")
        ),
        head_ref=str(raw.get("headRefName") or ""),
        head_repo=head_repo,
        head_sha=str(raw.get("headRefOid") or ""),
        base_ref=str(raw.get("baseRefName") or ""),
        is_draft=bool(raw.get("isDraft")),
        mergeable=str(raw.get("mergeable") or "UNKNOWN").upper() != "CONFLICTING",
        labels=tuple(
            str(lab.get("name") if isinstance(lab, Mapping) else lab)
            for lab in _as_list(raw.get("labels"))
        ),
        review_decision=str(raw.get("reviewDecision") or ""),
        body=str(raw.get("body") or ""),
        files=tuple(str(f) for f in _as_list(raw.get("files"))),
        depends_on=parse_dependencies(str(raw.get("body") or "")),
    )


def load_inventory(path) -> list[PullRequest]:
    """读 ``gh pr list --json …`` 落盘的 JSON（也接受只含 ``pull_requests`` 的对象）。"""
    from pathlib import Path

    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if isinstance(data, Mapping):
        data = data.get("pull_requests") or data.get("pullRequests") or []
    return [from_api(item) for item in data]


@dataclass
class Skip:
    """没进队的 PR 及原因。报告里原样输出——**为什么没做**和做了什么一样重要。"""

    number: int
    reason: str

    def to_dict(self) -> dict[str, str]:
        return {"pr": f"#{self.number}", "reason": self.reason}


@dataclass
class Plan:
    """本轮名单。"""

    queued: list[PullRequest] = field(default_factory=list)
    skipped: list[Skip] = field(default_factory=list)

    def sha_map(self) -> dict[str, str]:
        return {str(pr.number): pr.head_sha for pr in self.queued}

    def numbers(self) -> list[int]:
        return [pr.number for pr in self.queued]


def _author_allowed(author: str, allowed: Sequence[str]) -> bool:
    if not allowed or "*" in allowed:
        return True
    low = author.lower()
    return any(low == a.lower().lstrip("@") for a in allowed)


def build_plan(
    prs: Iterable[PullRequest],
    *,
    develop_branch: str,
    merge_label: str,
    require_approved: bool = True,
    allowed_authors: Sequence[str] = ("*",),
    repo_full_name: str = "",
    max_prs: int = 0,
) -> Plan:
    """筛准入并排顺序。

    顺序规则：有依赖边的先处理被依赖的；同一层里按 PR 编号升序（稳定，
    重跑同一份名单得到同一顺序，报告可比）。
    """
    plan = Plan()
    candidates: dict[int, PullRequest] = {}

    for pr in prs:
        if pr.is_draft:
            plan.skipped.append(Skip(pr.number, "草稿 PR"))
            continue
        if pr.base_ref != develop_branch:
            plan.skipped.append(
                Skip(pr.number, f"目标是 {pr.base_ref or '?'}，不是 {develop_branch}")
            )
            continue
        if repo_full_name and pr.head_repo and pr.head_repo != repo_full_name:
            plan.skipped.append(Skip(pr.number, f"来自 fork（{pr.head_repo}），夜间不推外部分支"))
            continue
        if merge_label not in pr.labels:
            plan.skipped.append(Skip(pr.number, f"缺 {merge_label} 标签（未显式允许夜间合并）"))
            continue
        if require_approved and pr.review_decision != REVIEW_APPROVED:
            plan.skipped.append(
                Skip(pr.number, f"评审结论 {pr.review_decision or 'NONE'}，不是 {REVIEW_APPROVED}")
            )
            continue
        if not _author_allowed(pr.author, allowed_authors):
            plan.skipped.append(Skip(pr.number, f"作者 {pr.author or '?'} 不在允许列表"))
            continue
        if not re.fullmatch(r"[0-9a-f]{40}", pr.head_sha or ""):
            plan.skipped.append(Skip(pr.number, f"HEAD SHA 不可用：{pr.head_sha or '空'}"))
            continue
        candidates[pr.number] = pr

    ordered, dropped = topological_order(candidates, plan.skipped)
    plan.queued = ordered
    plan.skipped = dropped
    if max_prs and len(plan.queued) > max_prs:
        for pr in plan.queued[max_prs:]:
            plan.skipped.append(Skip(pr.number, f"超出本轮上限 MAX_PRS={max_prs}"))
        plan.queued = plan.queued[:max_prs]
    return plan


def topological_order(
    candidates: Mapping[int, PullRequest], skipped: list[Skip] | None = None
) -> tuple[list[PullRequest], list[Skip]]:
    """按依赖排序；依赖不在名单里的边直接忽略（已有人合过或没进队）。

    发现环时整组不处理——猜一个顺序去合，等于赌能不能解冲突，夜间不该赌。
    """
    skipped = skipped if skipped is not None else []
    numbers = set(candidates)

    # 指向名单外的依赖不算边：要么那一版已经在 develop 里，要么它没通过准入。
    deps: dict[int, set[int]] = {
        n: {d for d in pr.depends_on if d in numbers and d != n} for n, pr in candidates.items()
    }

    indeg: dict[int, int] = {n: len(deps[n]) for n in numbers}
    ready = sorted(n for n, cnt in indeg.items() if cnt == 0)
    ordered: list[PullRequest] = []

    while ready:
        n = ready.pop(0)
        ordered.append(candidates[n])
        for other in sorted(numbers):
            if n in deps[other]:
                deps[other].discard(n)
                indeg[other] -= 1
                if indeg[other] == 0:
                    ready.append(other)
        ready.sort()

    remaining = sorted(numbers - {pr.number for pr in ordered})
    for n in remaining:
        skipped.append(
            Skip(
                n,
                "依赖成环：" + " → ".join(f"#{x}" for x in [*remaining, remaining[0]]),
            )
        )
    return ordered, skipped
