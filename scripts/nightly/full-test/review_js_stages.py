#!/usr/bin/env python3
"""nightly 的 JS / 桌面壳阶段 LLM 复核。

复用被测仓库里 scripts/linux_full_test_llm_review.py 的**同一套**代码：
模型解析（resolve_default_model）、提示词拼装（build_review_prompt）、
调用（call_llm）。请求构造、鉴权、错误分类一概不重写——上游改了归因口径，
这里跟着改。

阶段结果由 run-full-test.sh 以 TSV 写过来（id / 退出码 / 用时 / 日志路径 / 摘要），
本脚本把它还原成上游的 Stage 对象再喂给同一套提示词。

用法：
    review_js_stages.py --worktree <工作树> --tsv <阶段 TSV> --out <复核 md>
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
import time
from pathlib import Path

# 退避档：第 1/2/3 次失败分别等这么久再试。
RETRY_DELAYS = (5, 20, 60)


def load_upstream(worktree: str):
    """动态加载工作树里的上游脚本（它不在包内，不能直接 import）。"""
    path = Path(worktree) / "scripts" / "linux_full_test_llm_review.py"
    if not path.exists():
        raise SystemExit(f"上游脚本不存在：{path}")
    spec = importlib.util.spec_from_file_location("lftr", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"加载不了上游脚本：{path}")
    mod = importlib.util.module_from_spec(spec)
    # 必须先注册进 sys.modules：上游模块里的 @dataclass 装饰器会回查
    # sys.modules[cls.__module__]，没注册会抛
    # AttributeError: 'NoneType' object has no attribute '__dict__'。
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def read_tsv(tsv: Path) -> list[dict]:
    rows: list[dict] = []
    for line in tsv.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) < 5:
            continue
        rows.append(
            {
                "name": parts[0],
                "exit_code": int(parts[1]) if parts[1].lstrip("-").isdigit() else None,
                "duration_s": float(parts[2] or 0),
                "log_path": parts[5] if len(parts) > 6 else parts[3],
                "summary": parts[6] if len(parts) > 6 else parts[4],
                "skipped": "",
            }
        )
    return rows


def call_with_retry(mod, endpoint, prompt: str, timeout: int, out: Path) -> tuple[bool, str]:
    """调上游的 call_llm，外面套一层退避重试。

    429 / 5xx / 网络抖动会自己恢复，重试几次；**配额型 2056**（Token Plan 用量上限）
    再试也是 429，直接放弃，别把等待和额度浪费在注定失败的请求上。
    """
    last = ""
    for attempt in range(len(RETRY_DELAYS) + 1):
        ok, review = mod.call_llm(endpoint, prompt, timeout)
        if ok:
            out.write_text(review, encoding="utf-8")
            print(f"[review-js] 复核完成：{out}", flush=True)
            return True, review
        last = review
        if "2056" in last:
            print(f"[review-js] 配额用尽，不再重试：{last[:160]}", flush=True)
            break
        if attempt < len(RETRY_DELAYS):
            wait = RETRY_DELAYS[attempt]
            print(f"[review-js] 第 {attempt + 1} 次失败（{last[:120]}），{wait}s 后重试", flush=True)
            time.sleep(wait)
    out.write_text(f"复核未完成：{last}\n", encoding="utf-8")
    return False, last


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="JS / 桌面壳阶段的 LLM 复核")
    parser.add_argument("--worktree", required=True)
    parser.add_argument("--tsv", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--llm-timeout", type=int, default=600)
    args = parser.parse_args(argv)

    mod = load_upstream(args.worktree)
    rows = read_tsv(Path(args.tsv))
    if not rows:
        print("[review-js] 没有阶段可复核", flush=True)
        return 0

    stages = [
        mod.Stage(
            name=r["name"],
            cmd=[r["name"]],
            log_path=Path(r["log_path"]),
            exit_code=r["exit_code"],
            duration_s=r["duration_s"],
            summary=r["summary"],
            skipped=r["skipped"],
        )
        for r in rows
    ]

    endpoint = mod.resolve_default_model()
    meta = {
        "stamp": time.strftime("%Y%m%d-%H%M%S"),
        "repo": args.worktree,
        "branch": os.environ.get("NIGHTLY_BRANCH", "?"),
        "commit": os.environ.get("NIGHTLY_COMMIT", "?"),
        "platform": sys.platform,
        "python_version": sys.version.split()[0],
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "model_ref": endpoint.ref,
        "model_source": endpoint.source,
    }

    prompt = mod.build_review_prompt(stages, meta)
    print(f"[review-js] 请求复核（{len(prompt)} 字符，模型 {endpoint.ref}）", flush=True)
    out = Path(args.out)
    ok, _review = call_with_retry(mod, endpoint, prompt, args.llm_timeout, out)
    if ok:
        return 0
    # 复核调用失败（网络 / 限流 / 额度）**不应该**让整轮 nightly 判红：
    # 测试门禁是硬结论，复核只是附加意见。失败原因写进复核文件，
    # 让汇总报告里能看到，但不计入退出码。
    print("[review-js] 复核未完成（不计入门禁判定）", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
