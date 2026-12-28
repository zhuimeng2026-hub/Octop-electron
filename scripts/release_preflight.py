#!/usr/bin/env python3
"""Read-only evidence check before preparing a release PR.

This checks only the release path's source and full-test evidence. It does not
create branches, change refs, inspect product acceptance, or publish anything.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

FULL_SCOPE = "Python 后端、Dashboard、Electron 桌面壳"
FULL_STAGES = {"fe-typecheck", "fe-test", "desktop-typecheck", "desktop-test"}
SHA_RE = re.compile(r"(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})")
VERSION_RE = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")

# 汇总报告的「范围」行在范围名后面挂一段括号说明，写法随模式而变：
#   Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）  完整范围
#   Python 后端（--backend-only，**不可**作为发布门禁）                局部范围
#   Dashboard、Electron 桌面壳（--js-only，**不可**作为发布门禁）      局部范围
#   Python 后端、Dashboard、Electron 桌面壳                          完整范围（无说明）
# 判定只认范围名——它才是「这一轮覆盖了哪几个组件」的事实；说明是措辞，
# 写报告的人改一次（29a9c9a0 给 --full 加了后缀），预检不该跟着改一次。
#
# 说明里写着「不可作为发布门禁」的报告一律不认：范围名相同也不代表这一轮
# 产出的是完整证据。
NOT_GATE_MARKER = "不可"


@dataclass(frozen=True)
class Evidence:
    sha: str
    run_id: str
    path: Path


def split_scope(scope: str) -> tuple[str, str]:
    """Split a 范围 line into (scope name, trailing note).

    The note is a parenthesized suffix such as ``（--full，可作为发布门禁）``.
    Both full-width and half-width parentheses are accepted; an unterminated
    parenthesis leaves the whole string as the scope name.
    """
    text = scope.strip()
    for opening, closing in (("（", "）"), ("(", ")")):
        head, sep, tail = text.partition(opening)
        if sep and tail.rstrip().endswith(closing):
            return head.strip(), tail.rstrip()[: -len(closing)].strip()
    return text, ""


def covers_full_scope(scope: str) -> bool:
    """Whether a 范围 line describes the complete three-component scope.

    The scope name must match exactly -- a partial run lists fewer
    components. A note that says the run cannot serve as a release gate
    disqualifies it regardless of the name.
    """
    name, note = split_scope(scope)
    if name != FULL_SCOPE:
        return False
    return NOT_GATE_MARKER not in note


def read_evidence(path: Path) -> Evidence:
    try:
        content = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ValueError(f"cannot read report {path}: {exc}") from exc

    fields: dict[str, str] = {}
    lines = content.splitlines()
    for line in lines:
        if line.startswith("## "):
            break
        match = re.match(r"^\s*-\s*([^：:]+)[：:]\s*(.*?)\s*$", line)
        if match:
            key = match.group(1).strip().lower()
            if key in fields:
                raise ValueError(f"{path}: duplicate summary metadata field {key}")
            fields[key] = match.group(2).strip()

    run_id = fields.get("run id")
    tested_sha = fields.get("被测版本")
    conclusion = fields.get("结论", "").strip("* ").lower()
    scope = fields.get("范围", "")
    if not run_id:
        raise ValueError(f"{path}: missing Run ID")
    if not tested_sha or not SHA_RE.fullmatch(tested_sha):
        raise ValueError(f"{path}: missing or invalid tested SHA")
    if conclusion != "pass":
        raise ValueError(
            f"{path}: full-test conclusion must be pass (found {conclusion or 'missing'})"
        )
    if not covers_full_scope(scope):
        raise ValueError(f"{path}: report must cover the full scope: {FULL_SCOPE}")
    backend = fields.get("后端结论", "").strip()
    if not re.match(r"^\*\*pass\*\*(?:$|[（(\s])", backend, re.IGNORECASE):
        raise ValueError(f"{path}: backend conclusion must be pass")

    # Check the four command results in addition to the summary conclusion.
    section_at = next((i for i, line in enumerate(lines) if line == "## 前端 / 桌面壳阶段"), None)
    if section_at is None:
        raise ValueError(f"{path}: missing frontend / desktop stage table")
    stage_rows = []
    for line in lines[section_at + 1 :]:
        if line.startswith("## "):
            break
        if line.startswith("|") and not re.match(r"^\|\s*(?:阶段\s*\||-)", line):
            columns = [part.strip() for part in line.strip().strip("|").split("|")]
            if len(columns) >= 2:
                stage_rows.append((columns[0], columns[1]))
    if (
        len(stage_rows) != len(FULL_STAGES)
        or {name for name, _ in stage_rows} != FULL_STAGES
        or any(code != "0" for _, code in stage_rows)
    ):
        raise ValueError(f"{path}: expected four frontend / desktop stages with exit code 0")
    return Evidence(tested_sha.lower(), run_id, path)


def git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], text=True, capture_output=True, check=False
    )
    if result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        raise ValueError(f"git {' '.join(args)} failed: {detail}")
    return result.stdout.strip()


def resolve_branch(repo: Path, name: str, branch: str) -> str:
    local_ref = f"refs/heads/{branch}"
    remote_match = re.fullmatch(r"(?:refs/remotes/)?([A-Za-z0-9_.-]+)/" + re.escape(branch), name)
    if name in {branch, local_ref}:
        ref = local_ref
    elif remote_match:
        ref = f"refs/remotes/{remote_match[1]}/{branch}"
    else:
        raise ValueError(f"branch must be {branch} or a matching remote-tracking branch: {name}")
    object_id = git(repo, "show-ref", "--verify", "--hash", ref)
    return git(repo, "rev-parse", "--verify", "--end-of-options", f"{object_id}^{{commit}}")


def is_ancestor(repo: Path, ancestor: str, descendant: str) -> bool:
    result = subprocess.run(
        ["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant],
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise ValueError(result.stderr.strip() or "git merge-base failed")
    return result.returncode == 0


def preflight(
    repo: Path,
    version: str,
    baseline_path: Path,
    candidate_path: Path,
    candidate_ref: str,
    develop_ref: str,
) -> list[str]:
    if not VERSION_RE.fullmatch(version):
        raise ValueError("version must use x.y.z format, without a leading v")
    baseline = read_evidence(baseline_path)
    candidate_report = read_evidence(candidate_path)
    develop_sha = resolve_branch(repo, develop_ref, "develop")
    candidate_sha = resolve_branch(repo, candidate_ref, f"release/{version}")

    if len(baseline.sha) != len(develop_sha):
        raise ValueError(f"{baseline.path}: baseline must use the repository's full commit SHA")
    if not is_ancestor(repo, baseline.sha, develop_sha):
        raise ValueError(f"baseline tested SHA {baseline.sha} is not on develop")
    if not is_ancestor(repo, baseline.sha, candidate_sha):
        raise ValueError(
            f"candidate {candidate_ref} does not descend from the tested develop baseline"
        )
    if candidate_report.sha != candidate_sha:
        raise ValueError(
            f"candidate report SHA {candidate_report.sha} does not match {candidate_ref} "
            f"({candidate_sha}). Rerun full tests on the exact candidate."
        )
    return [
        f"Version: {version}",
        f"Develop baseline: {baseline.sha} (report {baseline.run_id}: {baseline.path})",
        f"Candidate: {candidate_ref} at {candidate_sha} (report {candidate_report.run_id}: {candidate_report.path})",
        "Preflight passed: release branch ancestry and full-test reports match.",
        "Next: complete product acceptance and PR review.",
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True, help="release version x.y.z")
    parser.add_argument(
        "--baseline-report", required=True, type=Path, help="full-test summary for a SHA on develop"
    )
    parser.add_argument(
        "--candidate-report",
        required=True,
        type=Path,
        help="full-test summary for the exact release candidate SHA",
    )
    parser.add_argument("--candidate", help="candidate ref (default: release/<version>)")
    parser.add_argument(
        "--develop-ref", default="develop", help="develop branch/ref (default: develop)"
    )
    parser.add_argument(
        "--repo", type=Path, default=Path.cwd(), help="repository path (default: current directory)"
    )
    args = parser.parse_args(argv)
    candidate_ref = args.candidate or f"release/{args.version}"
    try:
        lines = preflight(
            args.repo,
            args.version,
            args.baseline_report,
            args.candidate_report,
            candidate_ref,
            args.develop_ref,
        )
        print("\n".join(lines))
    except (OSError, ValueError) as exc:
        print(f"Preflight blocked: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
