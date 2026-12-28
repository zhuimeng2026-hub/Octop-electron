"""夜间作业读哪个远端、哪个 ref：启动器与巡检脚本必须同源。

背景
----
GitHub 是 ``develop``/``main`` 的合并入口，CNB 只是它的镜像。读镜像等于读一份
可能滞后的副本——2026-12-02 起，三条夜间作业全部改读 ``origin/develop``。

这次改动踩着一个坑：``run-scan.sh`` 原来把 ``BASE_REMOTE`` 和 ``BASE_REF`` 写成
两个独立的硬编码值。启动器切到 ``origin/develop`` 之后，如果只改启动器不改巡检
脚本，就会出现「拉 A 远端、却查 B 远端」的缝——``git fetch cnb develop`` 拉的是
CNB 的 develop，``git rev-parse origin/develop`` 查的却是 GitHub 的。基线 SHA
于是来自两条线，``select_gate_state`` 查门禁时必然对不上。

修法是让远端名**从 ref 里推导**（``origin/develop`` → ``refs/remotes/origin/develop``），
这样 fetch 与 rev-parse 必然是同一处。

这个测试不跑整个作业脚本（那要拉工作树、装依赖、跑 pytest，太重），
而是从**真实脚本源码**里抽出相关片段，放进隔离的 bash 里跑，
然后检查解析结果。这样测的是脚本真身，而不是脚本的复制品。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
LAUNCHER = REPO_ROOT / "scripts" / "nightly" / "run-from-develop.sh"
SCAN = REPO_ROOT / "scripts" / "nightly" / "upstream-scan" / "run-scan.sh"

needs_bash = pytest.mark.skipif(
    shutil.which("bash") is None, reason="the nightly entry points are bash scripts"
)


def _extract_config(script_text: str, names: tuple[str, ...]) -> str:
    """从脚本源码里抽出形如 ``NAME="..."`` 的配置行，保持原样。"""
    lines = script_text.splitlines()
    picked: list[str] = []
    for name in names:
        matched = [
            line
            for line in lines
            if re.match(rf"^{name}=.*$", line.strip()) and not line.strip().startswith("#")
        ]
        assert matched, f"{name} 的配置行不在脚本里"
        picked.append(matched[0].strip())
    return "\n".join(picked)


def _run_bash(program: str, env: dict[str, str]) -> dict[str, str]:
    """在隔离环境里跑一段 bash，把 ``KEY=value`` 形式的输出解析成字典。"""
    proc = subprocess.run(
        ["bash", "-c", program],
        capture_output=True,
        text=True,
        check=False,
        env={
            **os.environ,
            "PATH": os.environ.get("PATH", ""),
            # 夜间启动器会导出这两个变量（OCTOP_JOB_REF=origin/develop）。
            # 不清掉就会漏进子进程，让「未设置时的默认值」用例实际测到被覆盖后的值——
            # 这正是 2026-12-03 夜间全量测试唯一红点的成因。
            # 空串下 ${VAR:-default} 仍会回落到默认值，所以清空即等价于「未设置」。
            "OCTOP_JOB_REF": "",
            "OCTOP_JOB_REMOTE": "",
            **env,
        },
    )
    assert proc.returncode == 0, f"执行失败：\n{proc.stderr}"
    out: dict[str, str] = {}
    for line in proc.stdout.splitlines():
        if "=" in line:
            key, _, value = line.partition("=")
            out[key] = value
    return out


@needs_bash
def test_launcher_defaults_to_origin_develop() -> None:
    """启动器默认远端与 ref 必须是 GitHub 的 origin/develop。"""
    config = _extract_config(LAUNCHER.read_text(encoding="utf-8"), ("REF", "REMOTE"))

    result = _run_bash(
        f'{config}\nprintf \'REF=%s\\nREMOTE=%s\\n\' "$REF" "$REMOTE"',
        env={"OCTOP_JOB_REF": "", "OCTOP_JOB_REMOTE": ""},
    )

    assert result["REMOTE"] == "origin", "默认远端必须是 origin，不是镜像"
    assert result["REF"] == "origin/develop", "默认 ref 必须是 origin/develop"


@needs_bash
def test_launcher_honours_explicit_remote_and_ref() -> None:
    """显式给的环境变量要盖过默认值。"""
    config = _extract_config(LAUNCHER.read_text(encoding="utf-8"), ("REF", "REMOTE"))

    result = _run_bash(
        f'{config}\nprintf \'REF=%s\\nREMOTE=%s\\n\' "$REF" "$REMOTE"',
        env={"OCTOP_JOB_REF": "cnb/develop", "OCTOP_JOB_REMOTE": "cnb"},
    )

    assert result["REMOTE"] == "cnb"
    assert result["REF"] == "cnb/develop"


@needs_bash
def test_launcher_exports_resolved_remote_and_ref() -> None:
    """启动器必须把**解析后**的远端与 ref 导出给作业脚本。

    作业脚本据此决定「被巡检的代码从哪来」；不导出的话，作业脚本只能看到
    crontab 里有没有写这两个变量，两边解析口径可能不一致。
    """
    text = LAUNCHER.read_text(encoding="utf-8")

    assert 'export OCTOP_JOB_REMOTE="$REMOTE"' in text, "启动器没导出解析后的远端"
    assert 'export OCTOP_JOB_REF="$REF"' in text, "启动器没导出解析后的 ref"


@needs_bash
@pytest.mark.parametrize(
    ("env", "expected_remote", "expected_ref"),
    [
        ({}, "origin", "origin/develop"),
        ({"OCTOP_JOB_REF": "origin/develop"}, "origin", "origin/develop"),
        ({"OCTOP_JOB_REF": "origin/main"}, "origin", "origin/main"),
    ],
)
def test_scan_base_remote_is_derived_from_base_ref(
    env: dict[str, str], expected_remote: str, expected_ref: str
) -> None:
    """巡检脚本的二开基线：远端名从 ref 里推导，fetch 与 rev-parse 必然同源。"""
    config = _extract_config(SCAN.read_text(encoding="utf-8"), ("BASE_REF", "BASE_REMOTE"))

    result = _run_bash(
        f'{config}\nprintf \'BASE_REF=%s\\nBASE_REMOTE=%s\\n\' "$BASE_REF" "$BASE_REMOTE"',
        env=env,
    )

    assert result["BASE_REF"] == expected_ref
    assert result["BASE_REMOTE"] == expected_remote


@needs_bash
def test_scan_base_remote_never_disagrees_with_base_ref() -> None:
    """不变量：拉取的远端永远等于解析 ref 用的远端。

    这是这次改动要守住的那条缝——「拉 A 远端却查 B 远端」会让基线 SHA
    来自两条线，01:15 查 00:30 的门禁状态时必然 SHA 不匹配。
    """
    config = _extract_config(SCAN.read_text(encoding="utf-8"), ("BASE_REF", "BASE_REMOTE"))

    for ref in ("cnb/develop", "origin/develop", "origin/main", "upstream/develop"):
        result = _run_bash(
            f'{config}\nprintf \'BASE_REF=%s\\nBASE_REMOTE=%s\\n\' "$BASE_REF" "$BASE_REMOTE"',
            env={"OCTOP_JOB_REF": ref},
        )
        assert result["BASE_REMOTE"] == result["BASE_REF"].split("/", 1)[0], (
            f"ref={ref} 时远端与 ref 不一致：{result['BASE_REMOTE']} vs {result['BASE_REF']}"
        )
