#!/usr/bin/env python3
"""上游移植批次的冲突解算器（脚本 + 大模型）。

设计目标：把「合上游」这件事拆成**机器能判定的**与**必须判断的**两部分，
只有后者交给模型，且模型只输出**冲突块的解**，不输出整个文件——
这样模型不可能把文件里没冲突的部分改掉。

分工：
  * 机器：拆冲突块、拼装回文件、校验无残留标记、``git add``、出报告。
  * 模型：只解「双方都改了同一处」的块，规则是**取并集**（两侧新增能力都保留）。

文件模型（关键）：冲突文件是**片段序列**，不是「前段 + 若干块 + 后段」。
块与块之间还有普通文本，必须按原顺序保留，否则拼回去的文本是乱的。
    [text0, hunk0, text1, hunk1, ..., textN]

JSON 文件**不走模型**，走确定性深合并（见 ``deep_merge_json``）。

退出码：
  0 = 全部冲突块已解算并落盘
  1 = 有块模型没解出来（保留现场，不 commit）
  2 = 环境/模型不可用（连不上、凭据缺失）—— 不得改写成 pass
  3 = 没有待解冲突（本轮无事可做）
"""

from __future__ import annotations

import argparse
import ast
import concurrent.futures
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

# ── 配置（全部可用环境变量覆盖，默认值对齐 scripts/cnb_branch_analysis.py）──
SETTINGS_FILE = os.environ.get("CLAUDE_SETTINGS", "/root/.claude/settings.json")
LLM_MODEL = os.environ.get("LLM_MODEL", "group/claude")
LLM_FALLBACK_MODEL = os.environ.get("LLM_FALLBACK_MODEL", "qiniu/conatus-free")
LLM_TIMEOUT = int(os.environ.get("LLM_TIMEOUT", "120"))
LLM_MAX_RETRY = int(os.environ.get("LLM_MAX_RETRY", "4"))
LLM_WORKERS = int(os.environ.get("LLM_WORKERS", "4"))
LLM_MIN_INTERVAL = float(os.environ.get("LLM_MIN_INTERVAL", "2.0"))
HUNK_MAX_TOKENS = int(os.environ.get("HUNK_MAX_TOKENS", "4000"))
MAX_TOKENS_CEILING = int(os.environ.get("MAX_TOKENS_CEILING", "16000"))

CONFLICT_START = "<<<<<<<"
CONFLICT_BASE = "|||||||"
CONFLICT_SEP = "======="
CONFLICT_END = ">>>>>>>"
MARKERS = (CONFLICT_START, CONFLICT_BASE, CONFLICT_SEP, CONFLICT_END)

# 锁文件不交给模型：它的正确做法是**重新生成**（uv lock），不是解冲突。
# 解算器跳过它，由 port_upstream_finalize.py 在收尾时重解。
SKIP_FILES = {"uv.lock"}

port = "port-batch"


def log(msg: str) -> None:
    ts = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {port}: {msg}", flush=True)


# ── 模型调用（house 范式：Anthropic 兼容 /v1/messages + 错峰闸门 + 退避）──
class RateGate:
    """全局最小请求间隔闸门。

    免费通道同时有「全局限流」和「并发限流」两种 429，错开发起时刻比少开线程管用。
    """

    def __init__(self, min_interval: float):
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self._next = 0.0

    def wait(self) -> None:
        with self._lock:
            now = time.monotonic()
            if now < self._next:
                time.sleep(self._next - now)
                now = time.monotonic()
            self._next = max(now, self._next) + self.min_interval


GATE = RateGate(LLM_MIN_INTERVAL)


def load_llm_config() -> tuple[str, str]:
    with open(SETTINGS_FILE, encoding="utf-8") as f:
        env = json.load(f).get("env", {})
    base = env.get("ANTHROPIC_BASE_URL", "").rstrip("/")
    token = env.get("ANTHROPIC_AUTH_TOKEN", "")
    if not base or not token:
        raise RuntimeError(f"{SETTINGS_FILE} 里缺少 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN")
    return base, token


def _is_rate_limit(text: str) -> bool:
    low = text.lower()
    return any(
        marker in low
        for marker in ("429", "rate limit", "rate_limit", "too many requests", "overloaded")
    )


def llm_call(base: str, token: str, prompt: str, max_tokens: int) -> tuple[bool, str]:
    """调一次模型。返回 (成功, 文本)。

    免费通道整片 429 时退避重试；``stop_reason == "max_tokens"`` 说明正文被截断，
    此时把预算翻倍重试，**不把半截文本当成功结果**。
    """
    delay = 5.0
    last_err = ""
    budget = max_tokens
    models = [LLM_MODEL] + ([LLM_FALLBACK_MODEL] if LLM_FALLBACK_MODEL else [])
    for model in models:
        for _attempt in range(1, LLM_MAX_RETRY + 1):
            payload = json.dumps(
                {
                    "model": model,
                    "max_tokens": budget,
                    "messages": [{"role": "user", "content": prompt}],
                }
            ).encode()
            GATE.wait()
            req = urllib.request.Request(f"{base}/v1/messages", data=payload, method="POST")
            req.add_header("Authorization", f"Bearer {token}")
            req.add_header("x-api-key", token)
            req.add_header("anthropic-version", "2023-06-01")
            req.add_header("content-type", "application/json")
            try:
                with urllib.request.urlopen(req, timeout=LLM_TIMEOUT) as resp:
                    data = json.loads(resp.read().decode())
            except urllib.error.HTTPError as exc:
                body = exc.read().decode(errors="replace")
                last_err = f"HTTP {exc.code}: {body[:300]}"
                if exc.code == 429 or _is_rate_limit(body):
                    time.sleep(delay)
                    delay = min(delay * 2, 60)
                    continue
                break
            except Exception as exc:  # noqa: BLE001
                last_err = f"{type(exc).__name__}: {exc}"
                time.sleep(delay)
                delay = min(delay * 2, 60)
                continue

            if data.get("stop_reason") == "max_tokens":
                if budget >= MAX_TOKENS_CEILING:
                    last_err = "max_tokens 截断且预算已到上限"
                    break
                budget = min(budget * 2, MAX_TOKENS_CEILING)
                continue
            text = "".join(
                c.get("text", "") for c in data.get("content", []) if c.get("type") == "text"
            ).strip()
            if text:
                return True, text
            last_err = "模型返回空文本"
            break
        log(f"模型 {model} 重试耗尽，尝试下一个候选（最后错误：{last_err[:160]}）")
    return False, last_err or "未知错误"


# ── 冲突文件模型 ──
@dataclass
class Hunk:
    index: int
    ours: str
    base: str | None
    theirs: str
    pre: str = ""
    post: str = ""
    resolved: str | None = None
    error: str = ""
    decision: str = ""


@dataclass
class Segment:
    kind: str  # "text" | "hunk"
    text: str = ""
    hunk: Hunk | None = None


@dataclass
class FileTask:
    path: str
    segments: list[Segment] = field(default_factory=list)
    status: str = "pending"
    note: str = ""
    json_conflicts: list[str] = field(default_factory=list)
    json_text: str = ""

    @property
    def hunks(self) -> list[Hunk]:
        return [s.hunk for s in self.segments if s.kind == "hunk" and s.hunk is not None]


def split_segments(text: str) -> list[Segment]:
    """把冲突文件拆成有序片段序列。

    支持 diff3 样式（有 ``||||||| base`` 段）与 merge 样式（无 base 段）。
    """
    lines = text.splitlines(keepends=True)
    segments: list[Segment] = []
    buf: list[str] = []

    def flush_text() -> None:
        nonlocal buf
        if buf:
            segments.append(Segment(kind="text", text="".join(buf)))
            buf = []

    i = 0
    n = len(lines)
    while i < n:
        if lines[i].startswith(CONFLICT_START):
            flush_text()
            ours: list[str] = []
            base: list[str] = []
            theirs: list[str] = []
            saw_base = False
            state = "ours"
            i += 1
            while i < n and not lines[i].startswith(CONFLICT_END):
                line = lines[i]
                if line.startswith(CONFLICT_BASE):
                    state = "base"
                    saw_base = True
                elif line.startswith(CONFLICT_SEP):
                    state = "theirs"
                elif state == "ours":
                    ours.append(line)
                elif state == "base":
                    base.append(line)
                elif state == "theirs":
                    theirs.append(line)
                i += 1
            hunk = Hunk(
                index=len(segments),
                ours="".join(ours),
                base="".join(base) if saw_base else None,
                theirs="".join(theirs),
            )
            segments.append(Segment(kind="hunk", hunk=hunk))
            i += 1  # 跳过 >>>>>>> 行
            continue
        buf.append(lines[i])
        i += 1
    flush_text()
    return segments


def attach_context(segments: list[Segment]) -> None:
    """给每个冲突块补前后文（供模型判断用），不改变顺序。"""
    for idx, seg in enumerate(segments):
        if seg.kind != "hunk" or seg.hunk is None:
            continue
        pre_parts: list[str] = []
        for j in range(idx - 1, -1, -1):
            if segments[j].kind != "text":
                break
            pre_parts.insert(0, segments[j].text)
        post_parts: list[str] = []
        for j in range(idx + 1, len(segments)):
            if segments[j].kind != "text":
                break
            post_parts.append(segments[j].text)
        seg.hunk.pre = "".join(pre_parts)[-2000:]
        seg.hunk.post = "".join(post_parts)[:2000]


def rebuild(segments: list[Segment]) -> str:
    out: list[str] = []
    for seg in segments:
        if seg.kind == "text":
            out.append(seg.text)
        elif seg.hunk is not None:
            resolved = seg.hunk.resolved
            if resolved is None:
                continue
            out.append(resolved)
            if resolved and not resolved.endswith("\n"):
                out.append("\n")
    return "".join(out)


def build_prompt(path: str, hunk: Hunk, feedback: str = "") -> str:
    lang = {
        ".py": "Python",
        ".ts": "TypeScript",
        ".tsx": "TypeScript/React",
        ".sql": "SQL",
        ".md": "Markdown",
        ".json": "JSON",
        ".yml": "YAML",
        ".yaml": "YAML",
        ".toml": "TOML",
        ".lock": "锁文件",
        ".sh": "Shell",
    }.get(Path(path).suffix, "文本")
    ours = hunk.ours.rstrip("\n")
    theirs = hunk.theirs.rstrip("\n")
    base = (hunk.base or "").rstrip("\n")
    base_block = (
        f"--- 共同祖先 BASE（分叉点 1.0.3b6）---\n{base}\n--- BASE 结束 ---"
        if hunk.base is not None
        else ""
    )
    reference = hunk.ours if hunk.ours.strip() else hunk.theirs
    ref_lines = reference.splitlines()
    want_indent = _indent_of(ref_lines[0]) if ref_lines else ""
    indent_block = (
        f"输出的第一行必须以这 {len(want_indent)} 个空格开头（即：{want_indent!r}）：\n"
        f"```\n{want_indent}第一行的内容\n```"
        if want_indent
        else "输出的第一行不要缩进。"
    )
    return f"""你在解一个 git 三方合并冲突。

## 背景（必读，决定怎么解）
仓库是 Octop —— TencentCloud/Octop 的下游二开分支。
- **OURS（我方）** = 下游二开线的版本（产品化改动：产品库、视频向导、桌面端、备份等）。
- **THEIRS（对方）** = 上游 1.0.3b8 的版本。
- 两侧通常**各自新增了不同的能力**，不是同一件事的两个版本。

## 解法规则（按优先级）
1. **默认取并集**：两侧新增的内容都保留。上游加的字段/函数/表 与 下游加的字段/函数/表
   是不同的东西，就把两边都放进同一个结构里（同名才需要合并成一个）。
2. **只有当两侧做的是同一件事且语义互斥**（同名同义、取值不同）才择一。
   此时优先保下游的产品化语义。
3. 不要丢任何一侧的功能，也不要引入两侧都没有的新功能。
4. 保持原文件的语言、缩进、命名风格、注释语言（中文注释就写中文）。
5. **缩进必须原样保留**：输出的第一行必须与参考侧第一行有**完全相同的前导空格**，
   不要把第一行的缩进顶格。后续每一行的缩进也照抄原冲突块。
6. **不要在代码里写任何说明性注释**（尤其不要写 `<!-- ... -->`，那在 Python 里是语法错误）。
   如果需要说明取舍，把说明单独写成答案的**最后一行**，格式严格为：
   `@decision: 一句话说明`
7. 只输出**这个冲突块的最终内容**，不要输出整个文件，不要加代码围栏，不要加解释性前后文。

## 文件
{path}（{lang}）

## 冲突块前文（上下文，不要重复输出）
```
{hunk.pre.rstrip()}
```

## 冲突块
```
<<<<<<< OURS（下游二开）
{ours}
||||||| BASE（分叉点 1.0.3b6）
{base}
=======
THEIRS（上游 1.0.3b8）
{theirs}
>>>>>>> 结束
```
{base_block}
## 冲突块后文（上下文，不要重复输出）
```
{hunk.post.rstrip()}
```

## 缩进要求
{indent_block}
{feedback}
## 输出
直接给出该冲突块的最终文本（多行）。如果这个块应当整体丢弃，只输出空行。
"""


def strip_fence(text: str) -> str:
    """去掉模型偶尔加的代码围栏。"""
    t = text.strip()
    if t.startswith("```"):
        lines = t.splitlines()[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        t = "\n".join(lines)
    return t


def _indent_of(line: str) -> str:
    return line[: len(line) - len(line.lstrip())]


def repair_indent(ours: str, theirs: str, resolved: str) -> str:
    """把模型吃掉的**首行缩进**补回来。

    实测（2026-11-28）：模型对冲突块的语义解法是对的，但几乎每次都会把**第一行**
    的前导缩进归零，后续行缩进却是对的。这会让合并结果语法错误。

    参考侧要**两侧都试**：模型可能首行取自 OURS，也可能取自 THEIRS。
    只在「模型首行去空白后与某一侧首行完全一致」时才按那一侧的缩进补齐；
    否则一律不动（宁可交给人工，也不做猜测式改写）。
    """
    if not resolved.strip():
        return resolved
    r_lines = resolved.splitlines(keepends=True)
    if not r_lines:
        return resolved
    r_indent = _indent_of(r_lines[0])
    r_body = r_lines[0].strip()
    for reference in (ours, theirs):
        if not reference.strip():
            continue
        o_lines = reference.splitlines(keepends=True)
        if not o_lines:
            continue
        o_indent = _indent_of(o_lines[0])
        if not o_indent or r_indent == o_indent:
            continue
        if r_body != o_lines[0].strip():
            continue
        r_lines[0] = o_indent + r_lines[0].lstrip()
        return "".join(r_lines)
    return resolved


DECISION_PREFIX = "@decision:"


def split_decision(text: str) -> tuple[str, str]:
    """把模型写的决策说明行摘出来。

    约定：模型若需要说明取舍，在答案**最后**单独写一行 ``@decision: 说明``。
    脚本把这一行摘走存进报告——这样代码里不会混进非法注释（实测模型爱写
    ``<!-- 决策: ... -->``，在 Python 里是语法错误）。
    """
    lines = text.splitlines(keepends=True)
    keep: list[str] = []
    notes: list[str] = []
    for line in lines:
        if line.strip().startswith(DECISION_PREFIX):
            notes.append(line.strip()[len(DECISION_PREFIX) :].strip())
        else:
            keep.append(line)
    body = "".join(keep)
    body = re.sub(r"<!--\s*决策[:：].*?-->\n?", "", body, flags=re.S)
    return body, " | ".join(n for n in notes if n)


def deep_merge_json(ours: Any, theirs: Any, conflicts: list[str], path: str = "") -> Any:
    """两个 JSON 对象的深合并。

    规则：
      * 两侧都是对象 → 逐键递归合并（**取并集**）。
      * 键只在一侧 → 保留。
      * 两侧同名但叶子值不同 → **保 ours（下游产品化语义）**，并把该键记进 conflicts 供人工复核。
      * 类型不同（一侧对象一侧标量）→ 保 ours，同样记录。

    为什么 JSON 不用模型：实测（2026-11-28）模型解 ``dashboard/src/locales/en.json``
    时把两侧的尾段拼在一起，**多输出一个 ``}``**，产出非法 JSON。
    JSON 是可机械判定的结构，深合并比模型可靠得多。
    """
    if isinstance(ours, dict) and isinstance(theirs, dict):
        out = dict(ours)
        for key, tval in theirs.items():
            if key in out:
                out[key] = deep_merge_json(out[key], tval, conflicts, f"{path}.{key}")
            else:
                out[key] = tval
        return out
    if ours != theirs:
        conflicts.append(f"{path or '<root>'}: 保 ours={ours!r} / theirs={theirs!r}")
    return ours


def resolve_json_deterministically(repo: Path, path: str) -> tuple[bool, str, list[str]]:
    """用深合并解 JSON 冲突。返回 (成功, 合并后的文本, 冲突键列表)。"""
    def read_ref(spec: str) -> str | None:
        out = subprocess.run(
            ["git", "-C", str(repo), "show", spec],
            capture_output=True, text=True, check=False,
        )
        return out.stdout if out.returncode == 0 else None

    ours_text = read_ref(f":2:{path}")
    theirs_text = read_ref(f":3:{path}")
    if ours_text is None or theirs_text is None:
        return False, "取不到 ours/theirs（合并暂存区已消失）", []
    try:
        ours = json.loads(ours_text)
        theirs = json.loads(theirs_text)
    except json.JSONDecodeError as exc:
        return False, f"某一侧 JSON 非法：{exc}", []
    conflicts: list[str] = []
    merged = deep_merge_json(ours, theirs, conflicts)
    indent = 2
    for line in ours_text.splitlines()[:40]:
        stripped = line.lstrip()
        if stripped and line[:1] == " ":
            indent = len(line) - len(stripped)
            break
    text = json.dumps(merged, ensure_ascii=False, indent=indent) + "\n"
    return True, text, conflicts


def validate(path: str, text: str) -> str:
    if path.endswith(".py"):
        try:
            ast.parse(text)
        except SyntaxError as exc:
            return f"Python 语法错误：{exc}"
    for marker in MARKERS:
        if marker in text:
            return f"残留冲突标记 {marker}"
    return ""


def resolve_file(task: FileTask, base: str, token: str, repo: Path | None = None,
                 max_attempts: int = 3) -> FileTask:
    """解一个文件的所有冲突块，**带错误反馈重试**。

    为什么要重试：模型第一遍常犯三类错——首行缩进归零、把中文说明写进代码、
    语法错误。这些都能机器判定，所以把错误信息回灌给模型让它自己改，
    比让脚本去做猜测式修复安全得多。

    JSON 走**确定性深合并**，不用模型（见 ``deep_merge_json`` 的说明）。
    """
    if task.path.endswith(".json") and repo is not None:
        ok, text, conflicts = resolve_json_deterministically(repo, task.path)
        if ok:
            task.status = "ok"
            task.note = ""
            task.json_conflicts = conflicts
            task.json_text = text
            return task
        task.status = "failed"
        task.note = text
        return task

    feedback = ""
    last_error = ""
    for attempt in range(1, max_attempts + 1):
        for seg in task.segments:
            if seg.kind != "hunk" or seg.hunk is None:
                continue
            hunk = seg.hunk
            prompt = build_prompt(task.path, hunk, feedback)
            ok, text = llm_call(base, token, prompt, HUNK_MAX_TOKENS)
            if not ok:
                hunk.error = text
                task.status = "failed"
                return task
            resolved, decision = split_decision(strip_fence(text))
            resolved = repair_indent(hunk.ours, hunk.theirs, resolved)
            if decision:
                hunk.decision = decision
            hunk.resolved = resolved + ("\n" if resolved and not resolved.endswith("\n") else "")
        merged = rebuild(task.segments)
        err = validate(task.path, merged)
        if not err:
            task.status = "ok"
            return task
        last_error = err
        feedback = (
            f"\n\n## 上一次尝试失败（必须修正）\n"
            f"你上一版答案合进文件后，校验报错：\n{err}\n"
            f"常见原因：首行缩进被顶格；把中文说明写进了代码；多行结构没闭合。\n"
            f"请只重出这个冲突块的修正版内容（仍然不要写任何说明性注释）。\n"
        )
        log(f"    校验失败（第 {attempt}/{max_attempts} 次）：{task.path} → {err[:120]}")
    task.status = "failed"
    task.note = last_error
    return task


def main() -> int:
    global port
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--report-dir", default="")
    ap.add_argument("--only", default="", help="只解这些文件（逗号分隔）；默认解全部")
    ap.add_argument("--dry-run", action="store_true", help="只报告不落盘")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    report_dir = Path(args.report_dir) if args.report_dir else repo / ".port-batch"
    report_dir.mkdir(parents=True, exist_ok=True)
    run_id = datetime.now().astimezone().strftime("%Y%m%dT%H%M%S")
    port = f"port-batch {run_id}"

    out = subprocess.run(
        ["git", "-C", str(repo), "diff", "--name-only", "--diff-filter=U"],
        capture_output=True, text=True, check=False,
    )
    files = [f for f in out.stdout.splitlines() if f and f not in SKIP_FILES]
    skipped = [f for f in out.stdout.splitlines() if f in SKIP_FILES]
    if skipped:
        log(f"跳过锁文件（由收尾阶段重新生成）：{', '.join(skipped)}")
    if args.only:
        wanted = {f.strip() for f in args.only.split(",") if f.strip()}
        files = [f for f in files if f in wanted]
    if not files:
        log("没有待解冲突文件，本轮无事可做")
        return 3

    tasks: list[FileTask] = []
    for rel in files:
        p = repo / rel
        if not p.exists():
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        segments = split_segments(text)
        if not any(s.kind == "hunk" for s in segments):
            continue
        attach_context(segments)
        tasks.append(FileTask(path=rel, segments=segments))

    total_hunks = sum(len(t.hunks) for t in tasks)
    log(f"待解：{len(tasks)} 文件 / {total_hunks} 冲突块")
    for t in tasks:
        log(f"  {len(t.hunks):2d} 块  {t.path}")

    try:
        base_url, token = load_llm_config()
    except Exception as exc:  # noqa: BLE001
        log(f"模型配置不可用：{exc}")
        return 2
    log(f"模型={LLM_MODEL}（fallback={LLM_FALLBACK_MODEL}） workers={LLM_WORKERS}")

    results: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=LLM_WORKERS) as pool:
        futures = {pool.submit(resolve_file, t, base_url, token, repo): t for t in tasks}
        for fut in concurrent.futures.as_completed(futures):
            t = futures[fut]
            try:
                t = fut.result()
            except Exception as exc:  # noqa: BLE001
                t.status = "failed"
                t.note = f"{type(exc).__name__}: {exc}"
            done = sum(1 for h in t.hunks if h.resolved is not None)
            log(f"  [{done}/{len(t.hunks)}] {t.path} → {t.status}")
            results.append(
                {
                    "path": t.path,
                    "status": t.status,
                    "hunks": len(t.hunks),
                    "resolved": sum(1 for h in t.hunks if h.resolved is not None),
                    "errors": [h.error for h in t.hunks if h.error],
                    "decisions": [
                        {"hunk": h.index, "note": h.decision} for h in t.hunks if h.decision
                    ],
                    "json_conflicts": t.json_conflicts,
                }
            )

    written = 0
    invalid: list[str] = []
    for t in tasks:
        if t.status != "ok":
            continue
        if t.path.endswith(".json") and t.json_text:
            merged = t.json_text
        else:
            if any(h.resolved is None for h in t.hunks):
                continue
            merged = rebuild(t.segments)
        err = validate(t.path, merged)
        if err:
            invalid.append(f"{t.path}: {err}")
            continue
        if not args.dry_run:
            (repo / t.path).write_text(merged, encoding="utf-8")
            subprocess.run(["git", "-C", str(repo), "add", "--", t.path], check=False)
        written += 1

    summary = {
        "run_id": run_id,
        "repo": str(repo),
        "model": LLM_MODEL,
        "files": len(tasks),
        "hunks": total_hunks,
        "resolved_files": written,
        "invalid": invalid,
        "results": sorted(results, key=lambda r: r["path"]),
    }
    (report_dir / f"batch-{run_id}.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    unresolved = [r for r in results if r["status"] != "ok"]
    log(f"落盘 {written}/{len(tasks)} 文件；未解 {len(unresolved)}；非法 {len(invalid)}")
    for r in unresolved:
        log(f"  未解：{r['path']} {r['errors'][:1]}")
    for i in invalid:
        log(f"  非法：{i}")
    return 0 if (not unresolved and not invalid) else 1


if __name__ == "__main__":
    sys.exit(main())
