#!/usr/bin/env python3
"""视频组件版本锁自检。

同一个 commit 号在仓库里出现了不止一次：壳里的清单（`managed-registry.ts`）、
分发清单（`video-components-dist/*/manifest.json`）、构建脚本和开发机脚本各
写一份。它们一旦不同步，症状是「装了组件，但装的是旧版本」——本机实测
`data/components/rea-video/` 里躺着 `7a623e9`，而版本锁已经是 `f3665d0`，
旧组件连 `install_extras` 工具都没有，于是「一键安装」必然无效。

这个脚本只做**源码内的比对**，不联网：它把每一处该写版本号的地方解析出来，
互相比较，不一致就非零退出。线上分发清单是否真的发了这个版本，交给
`scripts/verify-dist-release.py`。

用法：

    python3 scripts/check-video-component-locks.py [--json]
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
REGISTRY = REPO_ROOT / "desktop/src/main/external-apps/managed-registry.ts"
DIST = REPO_ROOT / "desktop/src/release/video-components-dist"

# `<NAME>_COMPONENT_MANIFEST` in the registry, keyed by component id.
MANIFEST_NAMES = {
    "rea-video": "REA_VIDEO_COMPONENT_MANIFEST",
    "capsule-cinema": "CAPSULE_CINEMA_COMPONENT_MANIFEST",
}

# Every other place a component commit is written down. Keyed by the constant
# or option name the file uses, so a mismatch names the exact declaration.
LOCK_SOURCES = [
    (
        "scripts/fix-green-capsule-cinema.ps1",
        {
            "rea-video": r"^\$ReaVideoVersion\s*=\s*\"([0-9a-f]{40})\"",
            "capsule-cinema": r"^\$CapsuleVersion\s*=\s*\"([0-9a-f]{40})\"",
        },
    ),
    (
        "scripts/build-exe.ps1",
        {
            "rea-video": (
                r'id\s*=\s*"rea-video"(?:(?!id\s*=\s*")[\s\S]){0,400}?'
                r'version\s*=\s*"([0-9a-f]{40})"'
            ),
            "capsule-cinema": (
                r'id\s*=\s*"capsule-cinema"(?:(?!id\s*=\s*")[\s\S]){0,400}?'
                r'version\s*=\s*"([0-9a-f]{40})"'
            ),
        },
    ),
]


@dataclass
class ComponentReport:
    id: str
    locked: str = ""
    found: dict[str, str] = field(default_factory=dict)
    mismatches: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return bool(self.locked) and not self.mismatches and not self.missing


def read_registry_lock() -> dict[str, str]:
    """The version lock compiled into the shell."""
    text = REGISTRY.read_text(encoding="utf-8")
    locks: dict[str, str] = {}
    for component_id, name in MANIFEST_NAMES.items():
        match = re.search(
            rf"export const {name}: ManagedComponentManifest = \{{[\s\S]*?version:\s*\"([0-9a-f]{{40}})\"",
            text,
        )
        if match:
            locks[component_id] = match.group(1)
    return locks


def read_source_locks() -> dict[str, dict[str, str]]:
    """Every other declaration of a component commit, by component id."""
    found: dict[str, dict[str, str]] = {}
    for relative, patterns in LOCK_SOURCES:
        path = REPO_ROOT / relative
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for component_id, pattern in patterns.items():
            match = re.search(pattern, text, re.MULTILINE)
            if match:
                found.setdefault(component_id, {})[relative] = match.group(1)
    return found


def read_dist_manifests() -> dict[str, dict[str, str]]:
    """The version each staged distribution manifest points at."""
    found: dict[str, dict[str, str]] = {}
    if not DIST.is_dir():
        return found
    for manifest_path in sorted(DIST.glob("*/manifest.json")):
        try:
            catalog = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            continue
        for component in catalog.get("components", []):
            component_id = component.get("id")
            version = component.get("version")
            if isinstance(component_id, str) and isinstance(version, str):
                found.setdefault(component_id, {})[
                    str(manifest_path.relative_to(REPO_ROOT))
                ] = version
    return found


def collect() -> list[ComponentReport]:
    locks = read_registry_lock()
    sources = read_source_locks()
    distributed = read_dist_manifests()
    reports: list[ComponentReport] = []
    for component_id in MANIFEST_NAMES:
        report = ComponentReport(id=component_id, locked=locks.get(component_id, ""))
        if not report.locked:
            report.missing.append(str(REGISTRY.relative_to(REPO_ROOT)))
        for relative, version in sources.get(component_id, {}).items():
            report.found[relative] = version
        for relative, version in distributed.get(component_id, {}).items():
            report.found[relative] = version
        for relative, version in report.found.items():
            if version != report.locked:
                report.mismatches.append(relative)
        reports.append(report)
    return reports


def main(argv: list[str]) -> int:
    reports = collect()
    if "--json" in argv:
        print(
            json.dumps(
                [
                    {
                        "id": report.id,
                        "locked": report.locked,
                        "found": report.found,
                        "mismatches": report.mismatches,
                        "missing": report.missing,
                        "ok": report.ok,
                    }
                    for report in reports
                ],
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0 if all(report.ok for report in reports) else 1

    failed = False
    for report in reports:
        if report.ok:
            print(f"[PASS] {report.id}: {report.locked}")
        else:
            failed = True
            label = report.locked or "(版本锁缺失)"
            print(f"[FAIL] {report.id}: 版本锁 {label}")
            for relative in report.missing:
                print(f"       缺少版本锁：{relative}")
            for relative in report.mismatches:
                print(
                    f"       版本不一致：{relative} = {report.found[relative]}"
                )
        if not report.found:
            print("       （未找到其他声明；分发产物可能还没生成）")
        for relative, version in report.found.items():
            mark = "ok" if version == report.locked else "!!"
            print(f"       {mark} {relative} = {version}")
    if failed:
        print(
            "\n版本锁不同步：装到用户机器上的组件就和壳期待的不是同一份。"
            "先统一 managed-registry.ts、构建脚本与分发清单，再发版。",
            file=sys.stderr,
        )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
