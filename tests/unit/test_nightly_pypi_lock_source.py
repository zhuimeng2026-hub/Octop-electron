"""02:30 的 PyPI 镜像预热必须读**作业所在工作树**的 lock，不能读主工作区的。

背景
----
`sync-daily.sh` 原来把锁文件路径写死成 ``/opt/Octop-electron/uv.lock``。
那是**主工作区当前分支**的 lock。主工作区是并发会话的战场，分支随时被切——
切到一个功能分支上，预热的就是那个分支的构件清单，与夜间作业真正要装的依赖
对不上：缓存里多出一堆用不到的构件，真正要用的反而可能没被预热到。

而 02:30 这条作业是**经启动器**跑的：启动器把 ``origin/develop`` 的最新 SHA
铺到 ``/opt/octop-nightly/launcher-mirror`` 工作树，再从那里 exec 作业脚本。
所以作业脚本「自己所在的工作树」就是被预热对象的同源副本——读它才是确定性的。

第二份 lock（``/opt/octop-nightly/fulltest-worktree/uv.lock``）保持不变：
00:30 全量测试真正 ``uv sync --frozen`` 的就是那个工作树
（``run-full-test.sh:225``），它的 lock 才是**真会被安装**的那一份。

这个测试不跑整个作业脚本（那会去 GET 两千多个构件），而是从**真实脚本源码**
里抽出解析锁列表的那几行，放进隔离的 bash 里跑，检查解析结果。
测的是脚本真身，不是脚本的复制品。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SYNC_SCRIPT = REPO_ROOT / "scripts" / "nightly" / "pypi-mirror-sync" / "sync-daily.sh"
FULLTEST_LOCK = "/opt/octop-nightly/fulltest-worktree/uv.lock"

needs_bash = pytest.mark.skipif(
    shutil.which("bash") is None, reason="the nightly entry points are bash scripts"
)


def _extract_lock_resolution(script_text: str) -> str:
    """抽出「算出 SELF_WORKTREE 与 LOCKS 数组」的那几行，保持原样。

    这两行之间必须一起抽：``SELF_WORKTREE`` 是 ``LOCKS`` 的第一项的前提，
    拆开跑没有意义。
    """
    lines = script_text.splitlines()

    start = None
    for i, line in enumerate(lines):
        if re.match(r"^SELF_WORKTREE=.*$", line.strip()):
            start = i
            break
    assert start is not None, "脚本里没有 SELF_WORKTREE 的定义行"

    # LOCKS=( ... ) 的定义块
    arr_start = None
    for i in range(start, len(lines)):
        if re.match(r"^LOCKS=\($", lines[i].strip()):
            arr_start = i
            break
    assert arr_start is not None, "脚本里没有 LOCKS 数组"

    arr_end = None
    for i in range(arr_start + 1, len(lines)):
        if lines[i].strip() == ")":
            arr_end = i
            break
    assert arr_end is not None, "LOCKS 数组没有闭合"

    return "\n".join(lines[start : arr_end + 1])


def _resolve_locks(script_text: str, script_dir: Path) -> list[str]:
    """在隔离环境里跑锁列表的解析逻辑，返回解析出的路径。"""
    program = (
        f'SCRIPT_DIR="{script_dir}"\n'
        f"{_extract_lock_resolution(script_text)}\n"
        "printf '%s\\n' \"${LOCKS[@]}\""
    )
    proc = subprocess.run(
        ["bash", "-c", program],
        capture_output=True,
        text=True,
        check=False,
        env={**os.environ, "PATH": os.environ.get("PATH", "")},
    )
    assert proc.returncode == 0, f"执行失败：\n{proc.stderr}"
    return [line for line in proc.stdout.splitlines() if line.strip()]


@needs_bash
def test_sync_script_never_reads_main_worktree_lock() -> None:
    """脚本源码里不得再出现主工作区的 lock 路径。

    这条是最直接的回归防线：只要有人把 ``/opt/Octop-electron/uv.lock`` 写回去，
    隐患就回来了——主工作区分支一切，02:30 预热的构件清单就跟着变。
    """
    text = SYNC_SCRIPT.read_text(encoding="utf-8")

    # 只看真正生效的行：注释里提到这个路径是为了说明「为什么不再用它」，
    # 那不是读取行为。
    effective = [line for line in text.splitlines() if not line.lstrip().startswith("#")]
    assert not any("/opt/Octop-electron/uv.lock" in line for line in effective), (
        "sync-daily.sh 又开始读主工作区的 uv.lock 了——"
        "主工作区分支随时被切，预热对象会与夜间作业实际安装的依赖脱节"
    )


@needs_bash
def test_lock_source_follows_the_script_own_worktree(tmp_path: Path) -> None:
    """锁文件的位置跟着「脚本自己所在的工作树」走。

    模拟启动器工作树里的布局：``<wt>/utils/nightly/pypi-mirror-sync/sync-daily.sh``
    旁边往上三层就是 ``<wt>/uv.lock``。解析出的第一份锁必须是它。
    """
    script_dir = tmp_path / "scripts" / "nightly" / "pypi-mirror-sync"
    script_dir.mkdir(parents=True)
    (tmp_path / "uv.lock").write_text("# fake lock\n", encoding="utf-8")

    locks = _resolve_locks(SYNC_SCRIPT.read_text(encoding="utf-8"), script_dir)

    assert locks, "锁列表解析出来是空的"
    assert str(tmp_path / "uv.lock") in locks, f"锁列表没有包含脚本所在工作树的 uv.lock：{locks}"


@needs_bash
def test_lock_source_is_not_the_main_worktree(tmp_path: Path) -> None:
    """脚本所在工作树不是主工作区时，解析结果也不该指向主工作区。"""
    script_dir = tmp_path / "scripts" / "nightly" / "pypi-mirror-sync"
    script_dir.mkdir(parents=True)
    (tmp_path / "uv.lock").write_text("# fake lock\n", encoding="utf-8")

    locks = _resolve_locks(SYNC_SCRIPT.read_text(encoding="utf-8"), script_dir)

    assert "/opt/Octop-electron/uv.lock" not in locks, f"锁列表里仍然有主工作区的 lock：{locks}"


@needs_bash
def test_fulltest_worktree_lock_is_still_preheated(tmp_path: Path) -> None:
    """00:30 全量测试真正 ``uv sync --frozen`` 的那份 lock 必须留在列表里。

    ``run-full-test.sh:225`` 是在 ``/opt/octop-nightly/fulltest-worktree`` 里
    装的依赖——那份 lock 才是**真会被安装**的构件清单。把它拿掉，
    等于预热了没人装的构件、却漏了真要装的。
    """
    script_dir = tmp_path / "scripts" / "nightly" / "pypi-mirror-sync"
    script_dir.mkdir(parents=True)
    (tmp_path / "uv.lock").write_text("# fake lock\n", encoding="utf-8")

    locks = _resolve_locks(SYNC_SCRIPT.read_text(encoding="utf-8"), script_dir)

    assert FULLTEST_LOCK in locks, f"全量测试工作树的 lock 不在预热列表里：{locks}"
