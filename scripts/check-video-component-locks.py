#!/usr/bin/env python3
"""视频组件版本锁自检（唯一来源：仓库根 component-locks.json）。

规则（2026-12-27 收敛）
----------------------
- 仓库根 `component-locks.json`（schema `octop-component-locks/1`）是受管组件
  commit 锁的唯一来源。壳的 `desktop/src/main/external-apps/managed-registry.ts`
  在编译期直接 import 它并派生 version/repository/source；打包、安装、发布、校验
  脚本都从同一文件读取，**不得再在任何源码里硬编码 40 位 commit 锁**。
- 本脚本检查：
  1. component-locks.json 格式正确，包含 rea-video / capsule-cinema，version 为
     40 位小写 hex，repository 非空；
  2. 所有消费者脚本都引用 component-locks.json，且不出现当前版本锁的字面量；
  3. 若本地存在组件源码检出（<repo>/<id> 是 git 仓库），其 HEAD 与锁不一致时给出
     WARN（`--require-checkouts` 时升级为失败，用于打包前自检）；
  4. 已存在的分发清单（desktop/src/release/video-components-dist/*/manifest.json）
     中的 component.version 必须等于锁。

用法：

    python3 scripts/check-video-component-locks.py [--json] [--require-checkouts]
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
LOCKS_FILE = REPO_ROOT / "component-locks.json"
DIST = REPO_ROOT / "desktop" / "src" / "release" / "video-components-dist"

SCHEMA = "octop-component-locks/1"
REQUIRED_COMPONENTS = ("rea-video", "capsule-cinema")

# 所有必须从 component-locks.json 读取版本锁的脚本（相对仓库根）。
LOCK_CONSUMERS = (
    "desktop/src/main/external-apps/managed-registry.ts",
    "scripts/build-exe.ps1",
    "scripts/fix-green-capsule-cinema.ps1",
    "scripts/stage-capsule-runtime.ps1",
    "scripts/zip-video-components.ps1",
    "scripts/publish-video-components.ps1",
    "scripts/publish-dist-release.py",
    "scripts/verify-dist-release.py",
    "scripts/verify-managed-components.py",
    "scripts/publish-green-release.ps1",
    "scripts/install-rea-video-extras.ps1",
)

SHA_RE = re.compile(r"^[0-9a-f]{40}$")


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.locks: dict[str, dict[str, str]] = {}
        self.consumers: list[dict[str, object]] = []
        self.checkouts: list[dict[str, object]] = []
        self.dist_manifests: list[dict[str, object]] = []

    @property
    def ok(self) -> bool:
        return not self.errors


def load_locks(report: Report) -> bool:
    if not LOCKS_FILE.is_file():
        report.errors.append(f"找不到组件版本锁：{LOCKS_FILE.relative_to(REPO_ROOT)}")
        return False
    try:
        catalog = json.loads(LOCKS_FILE.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        report.errors.append(f"component-locks.json 无法解析：{exc}")
        return False
    if catalog.get("schema") != SCHEMA:
        report.errors.append(
            f"component-locks.json schema 不符：{catalog.get('schema')!r}（应为 {SCHEMA!r}）"
        )
    components = catalog.get("components")
    if not isinstance(components, dict):
        report.errors.append("component-locks.json 缺少 components 对象")
        return False
    for component_id, entry in components.items():
        if not isinstance(entry, dict):
            report.errors.append(f"component-locks.json 的 {component_id} 条目不是对象")
            continue
        version = entry.get("version")
        repository = entry.get("repository")
        if not isinstance(version, str) or not SHA_RE.match(version):
            report.errors.append(
                f"component-locks.json 的 {component_id}.version 必须是 40 位小写 hex"
            )
            continue
        if not isinstance(repository, str) or not repository.strip():
            report.errors.append(
                f"component-locks.json 的 {component_id}.repository 不能为空"
            )
        report.locks[str(component_id)] = {
            "version": version,
            "repository": str(repository or ""),
        }
    for component_id in REQUIRED_COMPONENTS:
        if component_id not in report.locks:
            report.errors.append(
                f"component-locks.json 缺少必需组件：{component_id}"
            )
    return True


def check_consumers(report: Report) -> None:
    versions = {entry["version"] for entry in report.locks.values()}
    for relative in LOCK_CONSUMERS:
        path = REPO_ROOT / relative
        item: dict[str, object] = {"file": relative, "references_locks": False, "hardcoded": []}
        if not path.is_file():
            report.errors.append(f"缺少版本锁消费者脚本：{relative}")
            item["hardcoded"] = ["(文件不存在)"]
            report.consumers.append(item)
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        item["references_locks"] = "component-locks.json" in text
        hardcoded = sorted(version for version in versions if version in text)
        item["hardcoded"] = hardcoded
        if not item["references_locks"]:
            report.errors.append(f"{relative} 没有引用 component-locks.json")
        if hardcoded:
            report.errors.append(
                f"{relative} 仍硬编码当前组件版本锁（{', '.join(v[:12] + '…' for v in hardcoded)}）；"
                "请改为读取 component-locks.json"
            )
        report.consumers.append(item)


def check_checkouts(report: Report, require_checkouts: bool) -> None:
    for component_id in sorted(report.locks):
        locked = report.locks[component_id]["version"]
        checkout = REPO_ROOT / component_id
        item: dict[str, object] = {
            "id": component_id,
            "path": component_id,
            "locked": locked,
            "head": None,
            "matches": None,
        }
        if not checkout.is_dir() or not (checkout / ".git").exists():
            report.checkouts.append(item)
            continue
        result = subprocess.run(
            ["git", "-C", str(checkout), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
        )
        head = (result.stdout or "").strip().lower()
        if result.returncode != 0 or not SHA_RE.match(head):
            item["matches"] = None
            report.warnings.append(
                f"{component_id} 源码检出无法读取 git HEAD：{(result.stderr or result.stdout or '').strip()}"
            )
            report.checkouts.append(item)
            continue
        item["head"] = head
        item["matches"] = head == locked
        if not item["matches"]:
            message = (
                f"{component_id} 源码检出 HEAD={head[:12]} 与版本锁 {locked[:12]} 不一致；"
                "打包前请 checkout 锁定提交，或把 component-locks.json 更新为要发布的提交"
            )
            if require_checkouts:
                report.errors.append(message)
        report.checkouts.append(item)


def check_dist_manifests(report: Report) -> None:
    if not DIST.is_dir():
        return
    for manifest_path in sorted(DIST.glob("*/manifest.json")):
        item: dict[str, object] = {
            "file": str(manifest_path.relative_to(REPO_ROOT)),
            "components": {},
            "mismatches": [],
        }
        try:
            catalog = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError):
            report.dist_manifests.append(item)
            continue
        for component in catalog.get("components", []):
            component_id = component.get("id")
            version = component.get("version")
            if not isinstance(component_id, str) or not isinstance(version, str):
                continue
            item["components"][component_id] = version  # type: ignore[index]
            locked = report.locks.get(component_id, {}).get("version")
            if locked and version != locked:
                item["mismatches"].append(component_id)  # type: ignore[union-attr]
                report.errors.append(
                    f"分发清单 {item['file']} 中 {component_id}={version[:12]} 与 "
                    f"component-locks.json 锁 {locked[:12]} 不一致"
                )
        report.dist_manifests.append(item)


def main(argv: list[str]) -> int:
    report = Report()
    require_checkouts = "--require-checkouts" in argv
    if load_locks(report):
        check_consumers(report)
        check_checkouts(report, require_checkouts)
        check_dist_manifests(report)

    if "--json" in argv:
        print(
            json.dumps(
                {
                    "ok": report.ok,
                    "locks_file": str(LOCKS_FILE.relative_to(REPO_ROOT)),
                    "locks": report.locks,
                    "consumers": report.consumers,
                    "checkouts": report.checkouts,
                    "dist_manifests": report.dist_manifests,
                    "warnings": report.warnings,
                    "errors": report.errors,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0 if report.ok else 1

    for component_id, entry in sorted(report.locks.items()):
        print(f"[LOCK] {component_id}: {entry['version']}  ({entry['repository']})")
    if report.locks:
        print(
            f"[PASS] component-locks.json 格式正确（{len(report.locks)} 个组件）"
            if report.ok
            else "[INFO] component-locks.json 已读取，详见下方错误"
        )
    references_ok = all(
        item.get("references_locks") and not item.get("hardcoded")
        for item in report.consumers
    )
    if references_ok and report.consumers:
        print(
            f"[PASS] {len(report.consumers)} 个消费者均读取 component-locks.json 且无硬编码锁定提交"
        )
    for item in report.consumers:
        if not item.get("references_locks") or item.get("hardcoded"):
            print(
                f"[FAIL] {item['file']}: references_locks={item['references_locks']} "
                f"hardcoded={item['hardcoded']}"
            )
    for item in report.checkouts:
        if item.get("head") is None:
            if item.get("matches") is None and item.get("locked"):
                print(f"[SKIP] {item['id']} 源码检出（未找到或无法读取 HEAD）")
            continue
        mark = "PASS" if item["matches"] else ("FAIL" if require_checkouts else "WARN")
        print(
            f"[{mark}] {item['id']} 源码检出 HEAD={str(item['head'])[:12]} "
            f"/ 版本锁 {str(item['locked'])[:12]}"
        )
    if report.dist_manifests:
        if not any(item["mismatches"] for item in report.dist_manifests):
            print(f"[PASS] {len(report.dist_manifests)} 份分发清单版本与锁一致")
    for warning in report.warnings:
        print(f"[WARN] {warning}")
    for error in report.errors:
        print(f"[ERROR] {error}")
    if report.ok:
        print("\n版本锁一致。修改组件锁只改 component-locks.json，然后跑本脚本自检。")
        return 0
    print(
        "\n版本锁不一致：请只修改 component-locks.json，并确认壳、打包与发布脚本都从它读取。",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
