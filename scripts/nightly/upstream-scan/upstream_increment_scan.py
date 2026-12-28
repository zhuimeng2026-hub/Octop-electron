#!/usr/bin/env python3
"""上游增量巡检 —— 回答「上游有什么是二开还没接的，接进来会撞什么」。

与旧的夜间移植批次（已删除，2026-12-01）的区别：
旧批次把上游**整个分支**合进二开线再跑验收，产出一棵合并树；
本脚本**只读**：不 merge、不 cherry-pick 进二开、不 commit、不 push、不建 PR，
只在临时工作树里「试摘」，量完就把现场清掉。

判定「二开有没有接」用三道证据，从强到弱：

1. **patch-id 相同**：同一个补丁，最硬的证据。
2. **标题相同**：二开实际是**逐个 cherry-pick 上游 PR** 接的（二开侧那批对应物
   都是单父提交、且按上游顺序首尾串联），cherry-pick 时解过冲突改了内容，
   patch-id 就不等了，但标题（含上游 PR 号）会原样带过来。
3. **内容已经在**：二开侧该提交涉及的文件，逐个比对 blob 与上游提交处的 blob，
   全等即视为已包含。只作**充分**条件用——不等只能说明「没把握」，不能说明没接。

三道证据都不成立才算「待接」：宁可多列一条给人看，也不要漏。

⚠ 为什么不用 ``git cherry``：它的「等价提交」处理随 base 的形状而变——
同样的 cherry-pick，有时打 ``-`` 标成已接，有时整条从输出里消失。判定口径
不能建立在一个版本相关的行��上，所以这里自己算 patch-id。

冲突面用**试摘**测出来：在临时工作树里以二开 tip 为基线，按上游时间顺序
逐个 cherry-pick，记录每个提交撞到的文件。试摘只发生在临时工作树里。

退出码：
    0 = 巡检完成（**有没有待接提交都不算失败**——待接是正常产出，不是异常）
    2 = 环境/命令异常（取不到 ref、算不出 merge-base、建不出工作树等）
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

SCAN_NAME = "upstream-scan"

# 试摘工作树里造提交用的身份：cron 的最小环境里没有 user.name/user.email，
# 不显式给的话 `git cherry-pick` 会因为「不知道你是谁」直接失败。
PROBE_IDENTITY = (
    "-c",
    "user.name=octop-scan",
    "-c",
    "user.email=scan@localhost",
)


class ScanError(RuntimeError):
    """巡检自身跑不动（区别于「有待接提交」）。"""


# ── git 薄封装 ────────────────────────────────────────────────────────────────
def git(cwd: str | Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        ["git", "-C", str(cwd), *args],
        capture_output=True,
        text=True,
        check=False,
        # git 的输出是仓库里的原始字节（提交标题等中文是 UTF-8）。Windows 上
        # 默认按 cp1252 解码会抛 UnicodeDecodeError——巡检直接跑不起来。
        encoding="utf-8",
        errors="replace",
    )
    if check and proc.returncode != 0:
        raise ScanError(f"git {' '.join(args)} 失败：{proc.stderr.strip() or proc.stdout.strip()}")
    return proc


def git_out(cwd: str | Path, *args: str) -> str:
    return git(cwd, *args).stdout.strip()


def resolve_rev(repo: str | Path, ref: str) -> str:
    proc = git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}", check=False)
    if proc.returncode != 0:
        raise ScanError(f"取不到 ref：{ref}（{proc.stderr.strip()}）")
    return proc.stdout.strip()


def patch_ids(repo: str | Path, log_args: list[str]) -> dict[str, str]:
    """算一批提交的 patch-id，返回 {commit_sha: patch_id}。

    走 ``git log -p | git patch-id --stable`` 一条管道，不逐个起进程。
    """
    reader = subprocess.Popen(
        ["git", "-C", str(repo), "log", "-p", "--no-merges", "--pretty=format:%H", *log_args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert reader.stdout is not None
    writer = subprocess.Popen(
        ["git", "patch-id", "--stable"],
        stdin=reader.stdout,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    reader.stdout.close()
    out, err = writer.communicate()
    reader.wait()
    if writer.returncode != 0:
        raise ScanError(f"git patch-id 失败：{err.decode('utf-8', 'replace').strip()}")
    mapping: dict[str, str] = {}
    for line in out.decode("utf-8", "replace").splitlines():
        parts = line.split()
        if len(parts) == 2:
            mapping[parts[1]] = parts[0]
    return mapping


# ── 数据结构 ──────────────────────────────────────────────────────────────────
@dataclass
class UpstreamCommit:
    sha: str
    subject: str
    date: str
    files: list[str] = field(default_factory=list)
    status: str = "pending"  # integrated | pending
    reason: str = ""  # patch-id | title | content
    counterpart: str = ""  # 二开侧的对应提交
    conflict_files: list[str] = field(default_factory=list)
    probe: str = "skipped"  # clean | conflict | empty | error | skipped

    @property
    def short(self) -> str:
        return self.sha[:8]


# ── 采集 ──────────────────────────────────────────────────────────────────────
def candidate_commits(repo: str | Path, base_sha: str, upstream_sha: str) -> list[str]:
    """上游自分叉以来、二开线还没接的提交（按上游历史的倒序）。

    这里只做**枚举**，不判断接没接——判定见 :func:`classify`。
    """
    out = git_out(repo, "rev-list", "--no-merges", upstream_sha, f"^{base_sha}")
    return [line.strip() for line in out.splitlines() if line.strip()]


def upstream_order(repo: str | Path, base_sha: str, upstream_sha: str) -> list[str]:
    """上游侧提交的历史顺序（最早在前）——「建议按这个顺序接」的依据。"""
    out = git_out(repo, "rev-list", "--reverse", "--no-merges", upstream_sha, f"^{base_sha}")
    return [line.strip() for line in out.splitlines() if line.strip()]


def subject_index(repo: str | Path, base_sha: str) -> dict[str, str]:
    """二开线上的 标题 → sha，用来认「已接但内容微调」的提交。"""
    out = git_out(repo, "log", "--format=%H%x1f%s", base_sha)
    index: dict[str, str] = {}
    for line in out.splitlines():
        if "\x1f" not in line:
            continue
        sha, subject = line.split("\x1f", 1)
        index.setdefault(subject.strip(), sha.strip())
    return index


def changed_files(repo: str | Path, sha: str) -> list[str]:
    out = git_out(repo, "diff-tree", "--no-commit-id", "--name-only", "-r", "-M", sha)
    return [line.strip() for line in out.splitlines() if line.strip()]


def blob_of(repo: str | Path, rev: str, path: str) -> str | None:
    proc = git(repo, "rev-parse", f"{rev}:{path}", check=False)
    if proc.returncode != 0:
        return None
    return proc.stdout.strip()


def content_present(repo: str | Path, base_sha: str, sha: str) -> bool:
    """该提交涉及的文件，在二开 tip 上是否已经全是同样的内容。"""
    files = changed_files(repo, sha)
    if not files:
        return False
    for path in files:
        left = blob_of(repo, base_sha, path)
        right = blob_of(repo, sha, path)
        if left is None or right is None or left != right:
            return False
    return True


def commit_meta(repo: str | Path, sha: str) -> tuple[str, str]:
    out = git_out(repo, "log", "-1", "--format=%cI%x1f%s", sha)
    if "\x1f" not in out:
        return "", ""
    date, subject = out.split("\x1f", 1)
    return date.strip(), subject.strip()


def classify(
    repo: str | Path,
    base_sha: str,
    upstream_sha: str,
) -> list[UpstreamCommit]:
    """枚举上游提交并逐个判定「二开接了没有」。"""
    shas = candidate_commits(repo, base_sha, upstream_sha)
    base_pids = patch_ids(repo, [base_sha])
    cand_pids = patch_ids(repo, [upstream_sha, f"^{base_sha}"])
    pid_to_base = {pid: sha for sha, pid in base_pids.items()}
    subjects = subject_index(repo, base_sha)

    commits: list[UpstreamCommit] = []
    for sha in shas:
        date, subject = commit_meta(repo, sha)
        commit = UpstreamCommit(
            sha=sha,
            subject=subject,
            date=date,
            files=changed_files(repo, sha),
        )
        pid = cand_pids.get(sha)
        if pid and pid in pid_to_base:
            commit.status = "integrated"
            commit.reason = "patch-id"
            commit.counterpart = pid_to_base[pid]
        else:
            counterpart = subjects.get(subject)
            if counterpart:
                commit.status = "integrated"
                commit.reason = "title"
                commit.counterpart = counterpart
            elif content_present(repo, base_sha, sha):
                commit.status = "integrated"
                commit.reason = "content"
        commits.append(commit)
    return commits


def order_pending(
    repo: str | Path, base_sha: str, upstream_sha: str, commits: list[UpstreamCommit]
) -> list[UpstreamCommit]:
    """待接提交按上游历史顺序排——这就是报告里给的「建议顺序」。"""
    pending = {c.sha: c for c in commits if c.status == "pending"}
    ordered: list[UpstreamCommit] = []
    for sha in upstream_order(repo, base_sha, upstream_sha):
        commit = pending.get(sha)
        if commit is not None:
            ordered.append(commit)
    # 上游顺序里没出现的（理论上不该有）兜底排后面，避免漏报
    ordered.extend(c for c in commits if c.status == "pending" and c not in ordered)
    return ordered


# ── 试摘（量冲突面）───────────────────────────────────────────────────────────
class ProbeTree:
    """临时工作树：所有试摘都发生在这里，二开一个文件都不动。"""

    def __init__(self, repo: str | Path, path: str | Path, base: str) -> None:
        self.repo = str(repo)
        self.path = str(path)
        self.base = base
        self._prepare()

    def _prepare(self) -> None:
        if (Path(self.path) / ".git").exists():
            git(self.path, "checkout", "--detach", "--force", self.base, check=False)
            self.reset()
            return
        Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        proc = git(
            self.repo,
            "worktree",
            "add",
            "--detach",
            "--force",
            self.path,
            self.base,
            check=False,
        )
        if proc.returncode != 0:
            raise ScanError(f"建试摘工作树失败：{self.path}（{proc.stderr.strip()}）")

    def reset(self) -> None:
        git(self.path, "reset", "--hard", self.base, check=False)
        git(self.path, "clean", "-fdq", check=False)

    def try_pick(self, sha: str) -> tuple[str, list[str]]:
        """试摘一个提交。返回 (状态, 冲突文件)。

        状态：clean = 干净摘上；conflict = 撞了，冲突文件在第二个返回值里；
        empty = 摘上去没变化（补丁二开侧已经有了）；
        error = 试摘本身没跑起来（不能当成「已经有了」）。
        """
        proc = git(self.path, *PROBE_IDENTITY, "cherry-pick", sha, check=False)
        if proc.returncode == 0:
            return "clean", []
        out = git_out(self.path, "diff", "--name-only", "--diff-filter=U")
        conflicts = [line.strip() for line in out.splitlines() if line.strip()]
        if conflicts:
            git(self.path, "cherry-pick", "--abort", check=False)
            return "conflict", conflicts
        # 没有冲突文件却失败：要么是「摘上去没变化」，要么是命令压根没跑起来。
        # 这两者必须分开——把「命令没起来」读成「二开已经有了」是误判。
        combined = proc.stdout + proc.stderr
        git(self.path, "cherry-pick", "--quit", check=False)
        if "now empty" in combined or "nothing to commit" in combined:
            return "empty", []
        return "error", []

    def close(self) -> None:
        """把现场清回基线——留着半摘状态会误导下一个人。"""
        self.reset()


def probe_conflicts(tree: ProbeTree, commits: list[UpstreamCommit]) -> None:
    """按上游顺序逐个试摘，就地回填每个提交的冲突面。

    量的是「照上游的顺序接，会先卡在哪、卡在哪些文件」——这正是接之前要知道的。
    撞了就 abort 跳过，继续试下一个（后面那些的冲突面会受前面已接的影响，
    报告里如实呈现，不做美化）。
    """
    for commit in commits:
        status, conflicts = tree.try_pick(commit.sha)
        commit.probe = status
        commit.conflict_files = conflicts
    tree.reset()


# ── 巡检主流程 ────────────────────────────────────────────────────────────────
def read_gate_summary(path: str | Path | None) -> dict[str, str]:
    """尽力读一份二开 tip 的门禁结论做上下文；读不到就算了，不影响巡检本身。"""
    if not path:
        return {}
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError:
        return {}
    if Path(path).suffix == ".json":
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return {"note": "全量测试状态文件格式无效"}
        return {
            "version": str(data.get("commit", "")),
            "verdict": str(data.get("status", "未知")),
            "date": str(data.get("scheduled_date", "")),
            "scope": str(data.get("scope", "")),
            "run_id": str(data.get("run_id", "")),
            "reason": str(data.get("reason", "")),
        }
    found: dict[str, str] = {}
    version = re.search(r"被测版本：([0-9a-f]{7,40})", text)
    if version:
        found["version"] = version.group(1)
    verdict = re.search(r"- 结论：\*\*(.+?)\*\*", text)
    if not verdict:
        verdict = re.search(r"后端结论：\*\*(.+?)\*\*", text)
    if verdict:
        found["verdict"] = verdict.group(1)
    return found


PROBE_LABEL = {
    "clean": "干净",
    "conflict": "冲突",
    "empty": "无变化",
    "error": "试摘未跑起来",
    "skipped": "未试摘",
}


def render_markdown(payload: dict[str, object]) -> str:
    lines: list[str] = []
    add = lines.append
    add("# 上游增量巡检报告")
    add("")
    add(f"- run_id：{payload['run_id']}")
    add(f"- 生成时间：{payload['generated_at']}")
    add(f"- 二开基线：`{payload['base_ref']}` @ `{payload['base_sha'][:8]}`")
    add(f"- 上游：`{payload['upstream_ref']}` @ `{payload['upstream_sha'][:8]}`")
    add(f"- merge-base：`{str(payload['merge_base'])[:8]}`")
    gate = payload.get("gate") or {}
    if isinstance(gate, dict) and gate:
        if gate.get("note"):
            add(f"- 二开 tip 门禁参考：{gate['note']}")
        else:
            reason = f"；{gate['reason']}" if gate.get("reason") else ""
            add(
                f"- 二开 tip 门禁参考：日期 `{gate.get('date', 'legacy')}`，"
                f"版本 `{str(gate.get('version', ''))[:8]}`，范围 `{gate.get('scope', 'legacy')}`，"
                f"全局结论 **{gate.get('verdict', '未知')}**（run `{gate.get('run_id', 'legacy')}`）"
                f"{reason}"
            )
    add("")
    summary = payload["summary"]
    assert isinstance(summary, dict)
    add("## 结论")
    add("")
    add(
        f"上游自分叉以来共 **{summary['examined']}** 个提交与二开线有关："
        f"**已接 {summary['integrated']}** 个，**待接 {summary['pending']}** 个；"
        f"待接部分的冲突面共 **{summary['conflict_files']}** 处。"
    )
    add("")
    add("「已接」的判定依据：`patch-id` = 补丁相同；`title` = 同标题（解过冲突改了内容）；")
    add("`content` = 相关文件内容二开侧已全等。")
    add("")

    pending = payload["pending"]
    assert isinstance(pending, list)
    add("## 待接提交（建议按此顺序接）")
    add("")
    if not pending:
        add("无。上游当前没有二开线还没接的提交。")
        add("")
    else:
        add("| # | 上游提交 | 标题 | 试摘 | 冲突文件 |")
        add("|---|---|---|---|---|")
        for idx, item in enumerate(pending, 1):
            files = item["conflict_files"]
            conflict = "、".join(f"`{f}`" for f in files) if files else "—"
            probe = PROBE_LABEL.get(item["probe"], item["probe"])
            add(f"| {idx} | `{item['sha'][:8]}` | {item['subject']} | {probe} | {conflict} |")
        add("")
        add("试摘在临时工作树里以二开 tip 为基线做，不改动二开任何文件。")
        add("")

    integrated = payload["integrated"]
    assert isinstance(integrated, list)
    add("## 已接提交")
    add("")
    if not integrated:
        add("无。")
        add("")
    else:
        add("| 上游提交 | 依据 | 二开侧对应物 | 标题 |")
        add("|---|---|---|---|")
        for item in integrated:
            counterpart = f"`{item['counterpart'][:8]}`" if item["counterpart"] else "—"
            add(f"| `{item['sha'][:8]}` | {item['reason']} | {counterpart} | {item['subject']} |")
        add("")
    return "\n".join(lines) + "\n"


def build_payload(
    run_id: str,
    repo: str,
    base_ref: str,
    base_sha: str,
    upstream_ref: str,
    upstream_sha: str,
    merge_base: str,
    commits: list[UpstreamCommit],
    pending: list[UpstreamCommit],
    gate: dict[str, str],
) -> dict[str, object]:
    def dump(commit: UpstreamCommit) -> dict[str, object]:
        return {
            "sha": commit.sha,
            "subject": commit.subject,
            "date": commit.date,
            "status": commit.status,
            "reason": commit.reason,
            "counterpart": commit.counterpart,
            "files": commit.files,
            "conflict_files": commit.conflict_files,
            "probe": commit.probe,
        }

    integrated = [c for c in commits if c.status == "integrated"]
    return {
        "run_id": run_id,
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "repo": repo,
        "base_ref": base_ref,
        "base_sha": base_sha,
        "upstream_ref": upstream_ref,
        "upstream_sha": upstream_sha,
        "merge_base": merge_base,
        "gate": gate,
        "summary": {
            "examined": len(commits),
            "integrated": len(integrated),
            "pending": len(pending),
            "conflict_files": sum(len(c.conflict_files) for c in pending),
        },
        "integrated": [dump(c) for c in integrated],
        "pending": [dump(c) for c in pending],
    }


def run_scan(args: argparse.Namespace) -> tuple[int, dict[str, object]]:
    repo = str(Path(args.repo).resolve())
    base_sha = resolve_rev(repo, args.base)
    upstream_sha = resolve_rev(repo, args.upstream)
    merge_base = git_out(repo, "merge-base", base_sha, upstream_sha)
    if not merge_base:
        raise ScanError(f"算不出 merge-base：{args.base} × {args.upstream}")

    commits = classify(repo, base_sha, upstream_sha)
    pending = order_pending(repo, base_sha, upstream_sha, commits)

    if pending:
        tree = ProbeTree(repo, args.probe_dir, base_sha)
        try:
            probe_conflicts(tree, pending)
        finally:
            tree.close()

    gate = read_gate_summary(args.gate_summary)
    if args.gate_note:
        gate = {"note": args.gate_note}
    payload = build_payload(
        run_id=args.run_id,
        repo=repo,
        base_ref=args.base,
        base_sha=base_sha,
        upstream_ref=args.upstream,
        upstream_sha=upstream_sha,
        merge_base=merge_base,
        commits=commits,
        pending=pending,
        gate=gate,
    )

    report_dir = Path(args.report_dir) / args.run_id
    report_dir.mkdir(parents=True, exist_ok=True)
    (report_dir / "upstream-scan.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (report_dir / "upstream-scan.md").write_text(render_markdown(payload), encoding="utf-8")
    shutil.copyfile(report_dir / "upstream-scan.md", Path(args.report_dir) / "latest.md")
    return 0, payload


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo_default = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        prog=SCAN_NAME,
        description="上游增量巡检：算出二开还没接的上游提交，并量出冲突面。只读，不改代码。",
    )
    parser.add_argument("--repo", default=str(repo_default), help="二开仓库路径")
    parser.add_argument("--base", default="origin/develop", help="二开基线 ref")
    parser.add_argument("--upstream", default="upstream/develop", help="上游 ref")
    parser.add_argument(
        "--probe-dir",
        default="/opt/octop-scan/probe",
        help="试摘工作树路径（临时工作树，不动二开）",
    )
    parser.add_argument("--report-dir", default="/opt/octop-scan-reports", help="报告输出目录")
    parser.add_argument("--run-id", default=datetime.now().strftime("%Y%m%dT%H%M%S"))
    parser.add_argument(
        "--gate-summary",
        default="",
        help="可选：二开 tip 的全量门禁汇总文件，用来做上下文",
    )
    parser.add_argument("--gate-note", default="", help="未找到当日匹配门禁时的说明")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        _, payload = run_scan(args)
    except ScanError as exc:
        print(f"[{SCAN_NAME}] 巡检失败：{exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"[{SCAN_NAME}] 巡检失败：{exc}", file=sys.stderr)
        return 2
    summary = payload["summary"]
    assert isinstance(summary, dict)
    print(
        f"[{SCAN_NAME}] 上游 {payload['upstream_sha'][:8]} vs 二开 {payload['base_sha'][:8]}："
        f"已接 {summary['integrated']} 个，待接 {summary['pending']} 个，"
        f"冲突面 {summary['conflict_files']} 处"
    )
    print(f"[{SCAN_NAME}] 报告：{Path(args.report_dir) / args.run_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
