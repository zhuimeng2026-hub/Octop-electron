#!/usr/bin/env python3
"""冲突修复：临时分支 + ACP runner。

**做的是什么**：PR 与当前 ``develop`` 撞了，不硬合，也不扔回给人——在一条
临时分支上把冲突解掉，跑完相关检查再记录一条可复核的证据。

**不做什么**：不在原地合、不动 PR 分支、不在解冲突时改需求。模型只拿到三样
东西——PR 目标（要做什么）、共同基线、冲突双方的改动——然后被要求「只改
冲突块，别顺手重构」。它要是想改需求，唯一的出口是放弃（``NEED_DECISION``），
由编排器把原因记下来并跳过该 PR。

**安全边界**（每一条都在 ``ConflictFixer.fix`` 里落实）：

- 超时（``conflict_timeout_s``）与重试（``conflict_retries``）都有上限，
  超时即杀进程组，不留孤儿进程改文件；
- 修完必须**跑检查**（可配），不过就是不通过；
- 合并前**复核**原 PR HEAD 与 ``develop`` 的 SHA 都没变——变了说明本轮
  锁定的依据已经过期，宁可跳过也不合一个没验证过的组合；
- 失败即放弃：记录原因、跳过该 PR **及其依赖项**，继续处理别的 PR。

runner 用 ACP（Agent Client Protocol）的 stdio JSON-RPC 会话，与仓库里
``octop`` 的 outbound runner 是同一套协议；``codebuddy`` / ``claude`` /
``luna`` 都是这套的一员，默认按可用性挑一个，不把某一个写死。
"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import signal
import subprocess
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

from gitops import Git, identity_args

# ── 结果码 ──────────────────────────────────────────────────────────────────
FIXED = "fixed"
NEED_DECISION = "need-decision"
MODEL_UNAVAILABLE = "model-unavailable"
TIMEOUT = "timeout"
VERIFY_FAILED = "verify-failed"
NO_CONFLICT = "no-conflict"
BASE_MOVED = "base-moved"

# 这些结局**不是**错误，是「这个 PR 今晚不做」——照常继续处理别的 PR。
SKIP_REASONS = (NEED_DECISION, MODEL_UNAVAILABLE, TIMEOUT, VERIFY_FAILED, BASE_MOVED)

# 只认「是 / 否」两种回答：模型想讲道理就落到 NEED_DECISION，把人拉进来。
DECISION_MARKER = "NEED_DECISION"


@dataclass
class ConflictContext:
    """喂给模型的三样东西。"""

    pr_number: int
    pr_title: str
    pr_body: str
    target_branch: str
    base_sha: str
    head_sha: str
    conflicted_paths: tuple[str, ...] = ()

    def prompt(self, worktree: Path, attempt: int) -> str:
        files = (
            "\n".join(f"- {p}" for p in self.conflicted_paths)
            or "（git 未列出文件，见 git status）"
        )
        return f"""你正在为仓库 {worktree} 解决一次合并冲突。

## PR 目标
#{self.pr_number} {self.pr_title}
{(self.pr_body or "（PR 正文为空）").strip()[:4000]}

## 基线
目标分支：{self.target_branch}
共同基线 commit：{self.base_sha}
PR 头 commit：{self.head_sha}

## 已经做过什么
从基线开始把 PR 合进 {self.target_branch} 时发生冲突。当前工作树的 HEAD 是
{self.target_branch} 的最新提交，PR 的改动已经以合并冲突的形式留在工作区里。

冲突文件：
{files}

## 你的任务
1. 打开每个冲突文件，保留**双方意图**。冲突的另一边是 {self.target_branch}
   上的既有改动，不要为了让自己方便而删掉它。
2. 只改冲突块附近的代码。**不要**顺手重构、不要改格式、不要删无关代码、
   不要改依赖版本、不要新增功能。
3. 如果必须做需求取舍（两边都要改同一个行为且没法同时满足），或者拿不准
   某一边的意图，**停下来**，不要猜。此时唯一输出是：
   {DECISION_MARKER}: <一句话说明需要谁决定什么>
4. 解完所有冲突后，删除所有冲突标记（<<<<<<< ======= >>>>>>>），
   确认没有残留未解决的路径。

这是第 {attempt} 次尝试。完成后只回答一行 `DONE`，不要解释。"""


@dataclass
class RunnerSpec:
    """一个 ACP runner 的调用方式。"""

    name: str
    command: str
    args: tuple[str, ...] = ("--acp",)


DEFAULT_RUNNERS = (
    RunnerSpec("codebuddy", "codebuddy"),
    RunnerSpec("claude", "claude"),
    RunnerSpec("luna", "luna"),
)


def resolve_runner(
    preferred: str = "", runners: Sequence[RunnerSpec] = DEFAULT_RUNNERS
) -> RunnerSpec | None:
    """按偏好/可用性挑 runner。装不上就返回 None——调用方据此跳过，不报错。"""
    if preferred:
        for spec in runners:
            if spec.name == preferred:
                return spec if shutil.which(spec.command) else None
        return None
    for spec in runners:
        if shutil.which(spec.command):
            return spec
    return None


def run_agent(
    spec: RunnerSpec,
    prompt: str,
    cwd: Path,
    *,
    timeout_s: int,
    env: dict[str, str] | None = None,
) -> tuple[bool, str]:
    """跑一次 ACP runner，返回 ``(是否正常结束, 输出全文)``。

    超时**杀进程组**：模型跑起来会带子进程，只杀父进程会留下改文件的孤儿。
    """
    cmd = [spec.command, *spec.args]
    child_env = dict(os.environ)
    child_env.setdefault("GIT_TERMINAL_PROMPT", "0")
    if env:
        child_env.update(env)
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=child_env,
            start_new_session=True,
        )
    except OSError as exc:
        return False, f"runner 启动失败：{exc}"
    try:
        out, _ = proc.communicate(prompt, timeout=timeout_s)
        return proc.returncode == 0, out or ""
    except subprocess.TimeoutExpired:
        with contextlib.suppress(OSError):
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.communicate(timeout=10)
        return False, f"超时（{timeout_s}s）"
    finally:
        if proc.poll() is None:
            with contextlib.suppress(OSError):
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)


@dataclass
class FixResult:
    """一次冲突修复的结局。"""

    status: str
    sha: str = ""
    attempts: int = 0
    reason: str = ""
    conflicted_paths: tuple[str, ...] = ()
    log: str = ""
    checks: dict[str, int] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return self.status == FIXED

    def to_dict(self) -> dict[str, object]:
        return {
            "status": self.status,
            "sha": self.sha,
            "attempts": self.attempts,
            "reason": self.reason,
            "conflicted_paths": list(self.conflicted_paths),
            "checks": dict(self.checks),
        }


class ConflictFixer:
    """在临时分支上解冲突。不碰任何远端引用。"""

    def __init__(
        self,
        repo: Git,
        worktree: Path,
        *,
        runner: RunnerSpec | None,
        timeout_s: int = 900,
        retries: int = 2,
        check_command: Sequence[str] | None = None,
        check_timeout_s: int = 1800,
        git_identity: Sequence[str] = (),
        log: Callable[[str], None] | None = None,
    ) -> None:
        self.repo = repo
        self.worktree = Path(worktree)
        self.runner = runner
        self.timeout_s = timeout_s
        self.retries = retries
        self.check_command = list(check_command) if check_command else []
        self.check_timeout_s = check_timeout_s
        self.git_identity = list(git_identity)
        self._log = log or (lambda _m: None)

    # ── 对外 ────────────────────────────────────────────────────────────────
    def fix(
        self,
        ctx: ConflictContext,
        *,
        rebase_onto: str,
        revalidate: Callable[[], str | None] | None = None,
    ) -> FixResult:
        """尝试解冲突。

        ``revalidate`` 在**提交前**调用：返回 ``None`` 表示通过，返回字符串
        表示不通过的原因（SHA 变了 / PR 被关 / develop 前进了）。这是「合并前
        重新校验原 PR 和 develop 的 SHA」那一条的落点。
        """
        if self.runner is None:
            return FixResult(status=MODEL_UNAVAILABLE, reason="没有可用的 ACP runner")

        wt = Git(self.worktree, self._log)
        last: FixResult | None = None
        for attempt in range(1, self.retries + 2):
            outcome = self.repo.try_merge(rebase_onto, ctx.head_sha, strategy="merge")
            if outcome.ok:
                return FixResult(status=NO_CONFLICT, sha=outcome.sha, attempts=attempt)

            conflicts = outcome.conflicted_paths
            if not conflicts:
                return FixResult(
                    status=VERIFY_FAILED,
                    attempts=attempt,
                    reason=f"合并不成功但 git 没给出冲突文件：{outcome.detail[:300]}",
                    conflicted_paths=conflicts,
                )

            self._log(
                f"PR #{ctx.pr_number} 冲突文件 {len(conflicts)} 个，第 {attempt} 次调用 {self.runner.name}"
            )
            prompt = ConflictContext(
                pr_number=ctx.pr_number,
                pr_title=ctx.pr_title,
                pr_body=ctx.pr_body,
                target_branch=ctx.target_branch,
                base_sha=ctx.base_sha,
                head_sha=ctx.head_sha,
                conflicted_paths=conflicts,
            ).prompt(self.worktree, attempt)

            ok, output = run_agent(self.runner, prompt, self.repo.repo, timeout_s=self.timeout_s)
            if DECISION_MARKER in output:
                self.repo.abort_in_progress()
                return FixResult(
                    status=NEED_DECISION,
                    attempts=attempt,
                    reason=_decision_line(output),
                    conflicted_paths=conflicts,
                    log=output[-4000:],
                )
            if not ok:
                self.repo.abort_in_progress()
                last = FixResult(
                    status=TIMEOUT if "超时" in output else MODEL_UNAVAILABLE,
                    attempts=attempt,
                    reason=output.strip()[-500:] or "runner 非零退出",
                    conflicted_paths=conflicts,
                    log=output[-4000:],
                )
                continue

            # 模型说做完了：以 git 的状态为准，不以它的话为准。
            remaining = self._unmerged(wt)
            if remaining:
                self.repo.abort_in_progress()
                last = FixResult(
                    status=VERIFY_FAILED,
                    attempts=attempt,
                    reason="模型结束后仍有未解决的冲突：" + "、".join(remaining[:10]),
                    conflicted_paths=conflicts,
                    log=output[-4000:],
                )
                continue

            if self.check_command:
                rc = self._run_checks(wt)
                if rc != 0:
                    self.repo.abort_in_progress()
                    last = FixResult(
                        status=VERIFY_FAILED,
                        attempts=attempt,
                        reason=f"冲突修复后的检查失败（rc={rc}）",
                        conflicted_paths=conflicts,
                        checks={self.check_command[0]: rc},
                        log=output[-4000:],
                    )
                    continue

            if revalidate is not None:
                stale = revalidate()
                if stale:
                    self.repo.abort_in_progress()
                    return FixResult(
                        status=BASE_MOVED,
                        attempts=attempt,
                        reason=stale,
                        conflicted_paths=conflicts,
                        log=output[-4000:],
                    )

            sha = self._commit(wt, ctx)
            if sha:
                return FixResult(
                    status=FIXED, sha=sha, attempts=attempt, conflicted_paths=conflicts
                )
            self.repo.abort_in_progress()
            last = FixResult(
                status=VERIFY_FAILED,
                attempts=attempt,
                reason="提交冲突修复失败",
                conflicted_paths=conflicts,
                log=output[-4000:],
            )

        assert last is not None
        return last

    # ── 内部 ────────────────────────────────────────────────────────────────
    def _unmerged(self, wt: Git) -> tuple[str, ...]:
        # 冲突标记用 HEAD 里**没有**的锚点认，否则 git grep 会拿 HEAD 的版本比，
        # 把「文件在 HEAD 里不存在」也当成不匹配。
        # 模型改完文件**不会**自动 git add；索引里那条 unmerged 记录要显式清掉，
        # 否则文件内容已经解好了，git 仍然认为它有冲突。
        wt._run("add", "-A", check=False)
        out = wt._run("diff", "--name-only", "--diff-filter=U", check=False)
        found = [line.strip() for line in out.splitlines() if line.strip()]
        for path in _scan_markers(self.worktree):
            if path not in found:
                found.append(path)
        return tuple(found)

    def _run_checks(self, wt: Git) -> int:
        proc = subprocess.run(
            self.check_command,
            cwd=str(self.worktree),
            capture_output=True,
            text=True,
            check=False,
            timeout=self.check_timeout_s,
        )
        if proc.returncode != 0:
            self._log((proc.stderr or proc.stdout or "")[-1500:])
        return proc.returncode

    def _commit(self, wt: Git, ctx: ConflictContext) -> str:
        identity = identity_args(list(self.git_identity) or None)
        wt._run("add", "-A", check=False)
        # 没有暂存内容说明冲突本来就是空的 → 不造空提交。
        staged = subprocess.run(
            ["git", "-C", str(self.worktree), "diff", "--cached", "--quiet"],
            capture_output=True,
            check=False,
        )
        if staged.returncode == 0:
            return ""
        message = (
            f"merge(#{ctx.pr_number}): 夜间合并 {ctx.pr_title}\n\n"
            f"冲突由 {self.runner.name if self.runner else '?'} 在临时分支上解决；\n"
            f"基线 {ctx.base_sha}，PR 头 {ctx.head_sha}。\n"
        )
        wt._run(*identity, "commit", "--no-verify", "-m", message)
        return wt._run("rev-parse", "HEAD", check=False).strip()


MARKER_PREFIXES = ("<<<<<<< ", ">>>>>>> ", "||||||| ")

# 这些目录永远不看：依赖、构建产物、版本库内部。
_SKIP_DIRS = {".git", "node_modules", ".venv", "dist", "build", "__pycache__"}


def _scan_markers(root: Path, limit: int = 4000) -> list[str]:
    """扫工作树里残留的冲突标记。

    不用 ``git grep``：它默认比对 HEAD 里的版本，而冲突标记恰恰是 HEAD 里
    没有的东西——用它只会得到「不匹配」。直接读文件更准，代价是遍历一次目录树。
    """
    found: list[str] = []
    count = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for name in filenames:
            path = Path(dirpath) / name
            count += 1
            if count > limit:
                return found
            try:
                if path.stat().st_size > 2_000_000:
                    continue
                with path.open("r", encoding="utf-8", errors="ignore") as fh:
                    for line in fh:
                        if line.startswith(MARKER_PREFIXES):
                            found.append(str(path.relative_to(root)))
                            break
            except OSError:
                continue
    return found


def _decision_line(output: str) -> str:
    for line in output.splitlines():
        if DECISION_MARKER in line:
            return line.strip()[:500]
    return "模型要求人工决定"


def append_jsonl(path: Path, record: dict[str, object]) -> None:
    """追加一条记录。崩溃后可读，不需要解析半个 JSON 数组。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
