#!/usr/bin/env python3
"""把 uv.lock 还原成仓库的规范形态。

为什么需要这一步
----------------
`uv.lock` 记的是「解析时用的那个索引的 URL」。uv 每次按当前索引源解析依赖，
都会把 lock 里所有包的 registry 与文件 URL 改写成该索引的地址。本机的
`~/.config/uv/uv.toml` 指向机房内网镜像，于是任何一次 `uv run`（Makefile 的
format / lint / typecheck / test 全都走 `uv run`）都会把工作树里的 uv.lock
改写成内网 URL：

- `git status` 永远显示 ` M uv.lock`，每次提交前都要手工还原；
- 一旦 `git add -A`，内网索引地址就跟着提交进仓库，别的环境按它解析会失败。

判定口径与 `scripts/sync-deps.sh` 完全一致（把索引主机抹掉后两份 lock 相同，
说明差异只在索引 URL）：这种差异还原是安全的，不会丢掉任何依赖变更。

三种情形
--------
1. 工作树相对暂存区只有索引 URL 差异 → 从暂存区还原工作树。
   这是 pre-commit 自己的门禁（make format/lint/typecheck/test）造成的污染，
   也是最常见的一种。
2. 暂存区相对 HEAD 只有索引 URL 差异 → 把暂存区还原成 HEAD 形态。
   这种暂存内容本身不含任何依赖变更，留着只会把索引地址提交进仓库。
3. 暂存区的依赖确有变化 → 内容一个字都不动（那是开发者的真实改动），
   但如果它的索引源不是仓库的规范形态，就**拦下这次提交**：索引源写进了
   仓库，其他环境按它解析会失败，私网地址也会跟着公开出去。
   修法只有一条命令，见下面的提示。

用法
----
    python scripts/restore_lock.py

退出码：0 = 干净或已还原；1 = 暂存的 uv.lock 不该提交，提交被拦下。

pre-commit 在后端门禁之后、重新 stage 文件之前调用它——门禁本身（make
format/lint/typecheck/test）就是触发 uv run 的那一步；而还原必须早于重新
stage，否则被污染的 uv.lock 会被 `git add` 进这次提交。
"""

from __future__ import annotations

import contextlib
import re
import subprocess
import sys
from pathlib import Path

LOCK_NAME = "uv.lock"

# 索引主机：`https://pypi.org/simple` / `http://192.168.20.173:4874/simple`
# 用 bytes 而非 str：lock 是 UTF-8，且 Windows 上工作树可能是 CRLF，
# 字节比较才不会把换行差异误当成内容差异。
_INDEX_HOST_RE = re.compile(rb"https?://[^/\s\"']+")

# 只看 registry 那一行——它才是「索引源」。文件 URL 里的 CDN 主机
# （files.pythonhosted.org 等）跟着包走，不构成索引源，不该拿来判定。
_REGISTRY_RE = re.compile(rb'registry = "https?://([^/"\s]+)')

# lock 头部 `revision` 字段：记录写这份 lock 的 uv 的文件格式版本。
#
# 它跟索引 URL 一样属于「本机工具造成的差异」：uv 0.13 写 revision = 5，
# 仓库里约定的形态是 revision = 3（本机 uv 版本与仓库约定不一致）。
# 任何一次 `uv run`（门禁全走 uv run）都会把它改掉，与是否改依赖无关——
# 实测：不 bump 版本、只跑一次 uv lock，revision 也从 3 变成 5。
#
# 所以判定「只有索引 URL 差异」时必须一并抹掉 revision，否则：
#   - 工作树相对暂存区只差 revision → 不会被还原，每次提交都带一个脏改动；
#   - 暂存区相对 HEAD 只差 revision → 不会被拦下，revision = 5 被提交进仓库。
# 后者就是 CNB 镜像侧分叉（origin/main 的 uv.lock revision = 5）的来源。
#
# 只抹掉头部那一处（全文只出现一次），不动其他包的 version 字段。
# 行尾允许可选的 \r：Windows 上工作树按 CRLF 检出时，`$` 之前会多一个 \r，
# 不带 `\r?` 的正则在那里根本匹配不到，revision 漂移会被静默跳过。
# `\r` 放进捕获组，替换时原样带回，CRLF 行尾不会被破坏。
_REVISION_RE = re.compile(rb"(?m)^(revision = \d+)(\r?)$")


def _git(
    *args: str, cwd: Path | None = None, input: bytes | None = None
) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd) if cwd else None,
        input=input,
        capture_output=True,
        check=False,
    )


def _repo_root() -> Path:
    """仓库根目录。

    先问 git（当前工作目录所在的仓库）——这样脚本在临时仓库里也能被测；
    问不到再退回自身所在位置（`scripts/restore_lock.py` 的上一级）。
    """
    proc = _git("rev-parse", "--show-toplevel")
    if proc.returncode == 0:
        return Path(proc.stdout.decode("utf-8", "replace").strip())
    return Path(__file__).resolve().parents[1]


def _normalize(data: bytes) -> bytes:
    """抹掉索引主机，让不同索引源写出的 lock 可比。

    规则与 `scripts/sync-deps.sh` 的 sed 表达式一致（含 `/simple/` 尾斜杠
    归一——两套索引源写出的 registry 一套带尾斜杠一套不带）。两边口径必须
    相同，否则会出现「sync-deps 说没变、这里说有变」。

    头部 `revision` 也一并抹掉（见 `_REVISION_RE` 的说明）：它是本机 uv 版本
    造成的差异，不是依赖变更。两边口径必须同时改，否则 sync-deps 会把
    「只有 revision 差异」误报成「包集合有实质变化」。
    """
    data = data.replace(b"\r\n", b"\n")
    data = _INDEX_HOST_RE.sub(b"<INDEX>", data)
    data = data.replace(b"<INDEX>/simple/", b"<INDEX>/simple")
    return _REVISION_RE.sub(b"revision = <REV>", data)


def _registry_hosts(data: bytes) -> set[str]:
    """lock 里 registry 字段用过的索引主机。"""
    return {m.decode("utf-8", "replace") for m in _REGISTRY_RE.findall(data)}


def _strip_revision(data: bytes, keep: bytes | None) -> bytes:
    """把头部 revision 换成目标值（keep 给了就用它的值）。

    用于「lock 里既有真实依赖变更、又有本机 uv 的 revision 漂移」的情形：
    前者要保留，后者要剥掉——两件事混在同一份 lock 里，不能靠「全有或全无」
    的判定处理。

    CRLF 行尾原样保留（见 `_REVISION_RE` 的捕获组）：替换只改 `revision = N`
    这一段，行尾的 `\\r` 由 group(2) 带回。
    """
    if keep is None:
        target = b"revision = 3"
    else:
        m = _REVISION_RE.search(keep)
        if not m:
            return data
        target = m.group(1)
    return _REVISION_RE.sub(lambda m: target + m.group(2), data)


def _apply_revision(root: Path, data: bytes) -> bool:
    """把工作树的 uv.lock 改成给定内容。失败返回 False。"""
    lock = root / LOCK_NAME
    try:
        lock.write_bytes(data)
    except OSError as exc:
        print(f"[lock] ✗ 写回 uv.lock 失败：{exc}")
        return False
    return True


def _write_blob_and_update_index(root: Path, data: bytes) -> bool:
    """把给定内容写进 git 对象库，并更新暂存区里的 uv.lock。

    暂存区不是工作树文件，得走 `hash-object -w` + `update-index` 才能改。
    模式固定 100644：uv.lock 是普通文本文件，仓库里一直是这个模式。
    """
    proc = _git("hash-object", "-w", "--stdin", cwd=root, input=data)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        print(f"[lock] ✗ 写入还原后的 uv.lock 对象失败：{err}")
        return False
    blob_sha = proc.stdout.decode("ascii", "replace").strip()
    if not blob_sha:
        print("[lock] ✗ 写入还原后的 uv.lock 对象失败：没拿到对象 SHA")
        return False
    return _run_git(
        ["update-index", "--cacheinfo", f"100644,{blob_sha},{LOCK_NAME}"],
        root,
        "更新暂存区的 uv.lock",
    )


def _blob(spec: str, root: Path) -> bytes | None:
    """读某个 git 对象的内容（`HEAD:uv.lock` / `:uv.lock`），不存在时返回 None。

    用 `cat-file` 而不是 `show`：show 会走文本转换，blob 原样更可靠。
    """
    proc = _git("cat-file", "blob", spec, cwd=root)
    if proc.returncode != 0:
        return None
    return proc.stdout


def _run_git(args: list[str], root: Path, what: str) -> bool:
    """跑一条 git 命令；失败就报错退出——静默失败比不做更危险。"""
    proc = _git(*args, cwd=root)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        print(f"[lock] ✗ {what}失败：{err}")
        return False
    return True


def main() -> int:
    # 输出里有中文。Windows 上 stdout 被重定向成管道时默认编码是 cp1252，
    # print 会直接抛 UnicodeEncodeError——脚本被调用方（pre-commit、测试）
    # 当成子进程跑时必踩。统一按 UTF-8 输出，调用方按 UTF-8 解码。
    # 改不动就算了（控制台已经是 Unicode 了），但绝不能因此把门禁搞挂。
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        with contextlib.suppress(OSError, ValueError):
            reconfigure(encoding="utf-8", errors="replace")

    root = _repo_root()
    lock = root / LOCK_NAME
    if not lock.is_file():
        return 0
    if _git("ls-files", "--error-unmatch", LOCK_NAME, cwd=root).returncode != 0:
        return 0  # 没纳入版本控制，不归这里管

    head = _blob(f"HEAD:{LOCK_NAME}", root)
    index = _blob(f":{LOCK_NAME}", root)
    if index is None:
        return 0
    work = lock.read_bytes()

    # 0) 先剥离 revision 漂移，再做其余判定。
    #
    # 顺序很关键：revision 是本机 uv 造成的工具差异（不是依赖变更），
    # 必须先从暂存区和工作树里剥掉，后面的「只有差异吗」判定才不会被它
    # 干扰。反过来做的话，第 1 步会把工作树还原成**还带 revision 漂移的**
    # 暂存形态，剥离就漏掉了工作树这一份。
    #
    # 剥的目标值取 HEAD 的 revision（仓库的规范形态）；HEAD 没有这一行时
    # 用 3（uv.lock 的 revision 起点值）。
    canon_revision = _REVISION_RE.search(head) if head is not None else None
    want = canon_revision.group(1) if canon_revision else b"revision = 3"
    for staged_one in (True, False):
        blob = index if staged_one else work
        m = _REVISION_RE.search(blob)
        if not m or m.group(1) == want:
            continue
        print(
            f"[lock] {'暂存的' if staged_one else '工作树的'} uv.lock 的 revision"
            f"（{m.group(1).decode()}）与仓库约定不符，已还原为 {want.decode()}"
        )
        cleaned = _strip_revision(blob, want)
        if staged_one:
            if not _write_blob_and_update_index(root, cleaned):
                return 1
            index = _blob(f":{LOCK_NAME}", root) or index
        else:
            if not _apply_revision(root, cleaned):
                return 1
            work = lock.read_bytes()

    n_head = _normalize(head) if head is not None else None
    n_index = _normalize(index)
    n_work = _normalize(work)

    # 1) 工作树相对暂存区只有索引 URL 差异 → 从暂存区还原（暂存区不动）。
    if work != index and n_work == n_index:
        if not _run_git(["checkout", "--", LOCK_NAME], root, "还原工作树的 uv.lock"):
            return 1
        print("[lock] uv.lock 只剩索引 URL 差异，已还原成暂存形态")
        work = lock.read_bytes()
        n_work = _normalize(work)

    # 2) 暂存区相对 HEAD 只有索引 URL 差异 → 把暂存区还原成 HEAD 形态。
    #    这种暂存内容本身不含任何依赖变更，留着只会把索引地址提交进仓库。
    if head is not None and index != head and n_index == n_head:
        if not _run_git(
            ["restore", "--staged", "--source=HEAD", "--", LOCK_NAME],
            root,
            "还原暂存区的 uv.lock",
        ):
            return 1
        print("[lock] 暂存的 uv.lock 只剩索引 URL 差异，已从暂存区还原成 HEAD 形态")
        index = _blob(f":{LOCK_NAME}", root) or index
        n_index = _normalize(index)
        # 工作树若还是被污染的那份，一并还原。
        if work != index and n_work == n_index:
            if not _run_git(["checkout", "--", LOCK_NAME], root, "还原工作树的 uv.lock"):
                return 1
            work = lock.read_bytes()
            n_work = _normalize(work)

    # 3) 暂存区的依赖确有变化 → 内容一个字都不动（那是开发者的真实改动）。
    #    但索引源若是本机的私网镜像，就拦下这次提交：它会被提交进仓库，
    #    其他环境按它解析会失败，私网地址也会跟着公开。
    if head is not None and n_index != n_head:
        drift = sorted(_registry_hosts(index) - _registry_hosts(head))
        if drift:
            print(
                "[lock] ✗ 暂存的 uv.lock 依赖确有变化，但索引源不是仓库的规范形态："
                f"{'、'.join(drift)}"
            )
            print(
                "[lock]   请用公网索引重新生成后再提交："
                "`UV_INDEX_URL=https://pypi.org/simple uv lock`"
            )
            return 1
        print("[lock] uv.lock 的依赖确有变化（已保留，未改动）")

    # 工作树里的未暂存改动不进这次提交，只是提醒一下。
    if n_work != n_index:
        print("[lock] 工作树里的 uv.lock 还有未暂存的实质改动，未处理")
    return 0


if __name__ == "__main__":
    sys.exit(main())
