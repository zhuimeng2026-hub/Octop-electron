#!/usr/bin/env python3
"""上游移植批次的**确定性收尾**（第 3 段）。

这一段全是「机器能判定、不需要模型判断」的动作。模型只负责解冲突块
（``port_upstream_batch.py``），剩下的机械活在这里做。

做四件事：

1. **恢复被静默删掉的上游文件**（最危险的一坑）
   下游把 ``desktop/src/main/`` 整个目录删掉换成 Go 壳时，git 只会为
   **被上游改过的那几个文件**报 modify/delete，其余文件跟着目录被静默删掉，
   ``git status`` 一个提示都没有。判据：
       该路径在**分叉点**有、在**上游**有、在**合并结果**里没有
       → 说明是被目录级删除连带删掉的，恢复上游版本。
   这一条让「全面 Electron 化」有可移植的基线。

2. **modify/delete 冲突取上游**
   下游删了、上游保留并改过的文件 → 取上游版本。

3. **add/add 冲突取并集**
   两侧各自新增同一路径（如 ``desktop/src/.gitignore``）→ 按行合并，两边规则都留。

4. **锁文件重新生成**
   ``uv.lock`` 不靠模型解冲突，直接 ``uv lock`` 重解。

退出码：0 = 全部完成且无剩余冲突；1 = 有剩余冲突；2 = 环境不可用。
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

port = "port-finalize"


def log(msg: str) -> None:
    ts = datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {port}: {msg}", flush=True)


def git(repo: Path, *args: str, check: bool = True) -> str:
    proc = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败: {proc.stderr.strip()[:300]}")
    return proc.stdout


def ls_tree(repo: Path, ref: str, path: str = "") -> set[str]:
    args = ["ls-tree", "-r", "--name-only", ref]
    if path:
        args += ["--", path]
    out = git(repo, *args)
    return {x for x in out.splitlines() if x}


def merged_tree_paths(repo: Path) -> set[str]:
    """合并结果里实际存在的路径。

    必须读**索引**（``git ls-files``），不是 HEAD：合并未提交时，HEAD 还是合并前
    的下游树，而索引才是合并结果。用 HEAD 会把「上游新增、被合并正常加进来的文件」
    误判成「被静默删除」，从而错误地覆盖回去。
    """
    out = git(repo, "ls-files")
    return {x for x in out.splitlines() if x}


def restore_silently_deleted(repo: Path, base: str, upstream: str) -> list[str]:
    """恢复被「一侧删目录」连带删掉的上游文件。

    判据：路径在 merge-base 有、在上游有，但在**合并结果（索引）**里没有。
    这正是「下游删了整个目录、上游保留」时 git 静默删掉的那批文件。
    """
    base_files = ls_tree(repo, base)
    up_files = ls_tree(repo, upstream)
    merged_files = merged_tree_paths(repo)
    missing = sorted(
        p
        for p in up_files
        if p in base_files and p not in merged_files and not p.startswith(".git/")
    )
    if not missing:
        return []
    log(f"恢复被静默删除的上游文件 {len(missing)} 个")
    for p in missing[:20]:
        log(f"  + {p}")
    if len(missing) > 20:
        log(f"  … 其余 {len(missing) - 20} 个")
    subprocess.run(
        ["git", "-C", str(repo), "checkout", upstream, "--", *missing], check=False
    )
    subprocess.run(["git", "-C", str(repo), "add", "--", *missing], check=False)
    return missing


def resolve_modify_delete(repo: Path) -> list[str]:
    """modify/delete（下游删了、上游改了）→ 取上游版本。"""
    targets = []
    for line in git(repo, "status", "--porcelain").splitlines():
        code = line[:2]
        path = line[3:].strip()
        if code in ("DU", "UD") and path:
            targets.append(path)
    if not targets:
        return []
    log(f"modify/delete 冲突取上游：{len(targets)} 个")
    for p in targets:
        subprocess.run(["git", "-C", str(repo), "checkout", "--theirs", "--", p], check=False)
        subprocess.run(["git", "-C", str(repo), "add", "--", p], check=False)
        log(f"  ~ {p}")
    return targets


def resolve_add_add(repo: Path) -> list[str]:
    """add/add（两侧各自新增同一路径）→ 按行取并集，两边规则都留。"""
    targets = []
    for line in git(repo, "status", "--porcelain").splitlines():
        code = line[:2]
        path = line[3:].strip()
        if code == "AA" and path:
            targets.append(path)
    if not targets:
        return []
    log(f"add/add 冲突按行取并集：{len(targets)} 个")
    for p in targets:
        ours = git(repo, "show", f":2:{p}", check=False)
        theirs = git(repo, "show", f":3:{p}", check=False)
        if not ours or not theirs:
            continue
        merged = _union_lines(ours.splitlines(), theirs.splitlines())
        (repo / p).parent.mkdir(parents=True, exist_ok=True)
        (repo / p).write_text("\n".join(merged) + "\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "--", p], check=False)
        log(f"  + {p}（{len(ours.splitlines())} + {len(theirs.splitlines())} → {len(merged)} 行）")
    return targets


def _union_lines(ours: list[str], theirs: list[str]) -> list[str]:
    """按行取并集：保留 ours 的顺序，把 theirs 里没有的行追加在后面。"""
    out = list(ours)
    seen = {line.strip() for line in ours if line.strip()}
    for line in theirs:
        if line.strip() and line.strip() not in seen:
            seen.add(line.strip())
            out.append(line)
    return out


def relock(repo: Path, uv: str) -> bool:
    """锁文件重新生成，不靠模型解冲突。

    先把 uv.lock 的冲突态清掉（取上游版本当起点），否则 uv 解析不了带冲突标记的文件。
    """
    lock = repo / "uv.lock"
    if not lock.exists():
        return True
    status = git(repo, "status", "--porcelain", "--", "uv.lock")
    if status.startswith("UU") or "<<<<<<<" in lock.read_text(encoding="utf-8", errors="replace")[:4000]:
        log("清除 uv.lock 的冲突态（取上游版本当起点）")
        subprocess.run(["git", "-C", str(repo), "checkout", "--theirs", "--", "uv.lock"], check=False)
        subprocess.run(["git", "-C", str(repo), "add", "--", "uv.lock"], check=False)
    env = os.environ.copy()
    # 重解出来的 lock 必须用**规范索引**（公网 PyPI），不能用本机内网镜像：
    # lock 里记的是解析时用的索引 URL，用了内网源就会把整份 lock 改写成内网地址，
    # 提交后与其他环境互相冲突。各环境的索引源由 UV_INDEX_URL 决定，见
    # pyproject.toml [tool.uv] 的注释。
    env.setdefault("UV_INDEX_URL", "https://pypi.org/simple")
    env.setdefault("UV_CACHE_DIR", "/opt/octop-port/.uvcache")
    log("重新生成锁文件（uv lock）…")
    proc = subprocess.run(
        [uv, "lock"], cwd=str(repo), env=env, capture_output=True, text=True, check=False
    )
    if proc.returncode != 0:
        log(f"uv lock 失败：{(proc.stderr or proc.stdout).strip()[:300]}")
        return False
    tail = (proc.stdout or proc.stderr).strip().splitlines()
    log(f"uv lock 完成：{tail[-1] if tail else ''}")
    subprocess.run(["git", "-C", str(repo), "add", "--", "uv.lock"], check=False)
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--base", required=True, help="分叉点（merge-base）")
    ap.add_argument("--upstream", required=True, help="上游 ref")
    ap.add_argument("--uv", default=os.environ.get("UV_BIN", "/root/.pyenv/versions/3.11.8/bin/uv"))
    ap.add_argument("--report", default="")
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    actions: dict[str, list[str]] = {}

    try:
        actions["restored"] = restore_silently_deleted(repo, args.base, args.upstream)
        actions["modify_delete"] = resolve_modify_delete(repo)
        actions["add_add"] = resolve_add_add(repo)
    except Exception as exc:  # noqa: BLE001
        log(f"收尾失败：{type(exc).__name__}: {exc}")
        return 1

    if (repo / "uv.lock").exists() and args.uv:
        actions["uv_lock"] = ["ok"] if relock(repo, args.uv) else ["failed"]

    remaining = git(repo, "status", "--porcelain")
    unresolved = [
        line for line in remaining.splitlines()
        if line[:2] in ("UU", "AA", "DU", "UD", "AU", "UA", "DD")
    ]
    summary = {
        "actions": actions,
        "unresolved_conflicts": unresolved,
        "status": "ok" if not unresolved else "conflicts_remain",
    }
    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(
            json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    log(
        f"收尾完成：恢复 {len(actions.get('restored', []))} 个、"
        f"modify/delete {len(actions.get('modify_delete', []))} 个、"
        f"add/add {len(actions.get('add_add', []))} 个；剩余冲突 {len(unresolved)}"
    )
    return 0 if not unresolved else 1


if __name__ == "__main__":
    sys.exit(main())
