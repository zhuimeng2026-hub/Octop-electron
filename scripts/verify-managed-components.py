#!/usr/bin/env python3
"""本机受管组件自检：装的是不是版本锁要的那一版。

派单里的问题是这样暴露出来的：`data/components/rea-video/` 下躺的是
`7a623e9`，版本锁写的是 `f3665d0`，而**没有任何本地手段能发现这件事** ——
用户只看到「组件版本过旧，请升级后重试」，运维只能靠翻目录名。

这里把「装的 vs 锁的」做成一条可执行检查：

  python3 scripts/verify-managed-components.py                # 本机默认目录
  python3 scripts/verify-managed-components.py --root <dir>   # 指定 appData
  python3 scripts/verify-managed-components.py --expect-fail  # 自测/演练用

判据是**版本号比对**，不是「工具在不在」：组件旧版缺少某个工具只能说明
这一份旧，推不出锁里的那一版也缺（`f3665d0` 就有 `install_extras`，
引入它的 `83011c0` 是 `f3665d0` 的祖先）。

退出码：0 = 每个组件都装到了锁定的版本；1 = 有组件缺失或版本不符；2 = 用法错误。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
COMPONENT_LOCKS = REPO_ROOT / "component-locks.json"


def read_version_locks(locks_file: Path) -> dict[str, str]:
    """从仓库根 `component-locks.json` 读取每个组件的版本锁。

    `component-locks.json` 是唯一版本锁来源；`managed-registry.ts`、打包脚本和
    发布清单都从它派生，所以这里也直接读它，不再解析 TS 源码。
    """
    catalog = json.loads(locks_file.read_text(encoding="utf-8-sig"))
    if catalog.get("schema") != "octop-component-locks/1":
        raise ValueError(f"{locks_file} schema 不是 octop-component-locks/1")
    components = catalog.get("components")
    if not isinstance(components, dict) or not components:
        raise ValueError(f"{locks_file} 缺少 components")
    locks: dict[str, str] = {}
    for component_id, entry in components.items():
        version = entry.get("version") if isinstance(entry, dict) else None
        if (
            not isinstance(version, str)
            or len(version) != 40
            or any(c not in "0123456789abcdef" for c in version)
        ):
            raise ValueError(f"{locks_file} 的 {component_id} version 不是 40 位小写 hex")
        locks[str(component_id)] = version
    return locks


def default_app_data_candidates() -> list[Path]:
    """壳可能使用的 appData 目录，按平台惯例排列。"""
    candidates: list[Path] = []
    env = os.environ.get("OCTOP_APP_DATA_DIR", "").strip()
    if env:
        candidates.append(Path(env))
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA", "").strip()
        if appdata:
            candidates.append(Path(appdata) / "octop-desktop")
    elif sys.platform == "darwin":
        candidates.append(Path.home() / "Library" / "Application Support" / "octop-desktop")
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME", "").strip()
        base = Path(xdg) if xdg else Path.home() / ".config"
        candidates.append(base / "octop-desktop")
    return candidates


def installed_versions(app_data: Path, component_id: str) -> list[str]:
    """`components/<id>/` 下实际存在的版本目录。

    受管组件按版本号平铺在同一个父目录里（见 `managed-components.ts`），
    所以多出来的目录就是升级残留 —— 旧的那份不会被删，也没人告诉你它还在。
    """
    root = app_data / "components" / component_id
    if not root.is_dir():
        return []
    return sorted(
        entry.name for entry in root.iterdir() if entry.is_dir()
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Check that the installed managed components match the version lock.",
    )
    parser.add_argument(
        "--root",
        help="Octop application data directory (default: this platform's appData)",
    )
    parser.add_argument(
        "--locks",
        "--registry",
        dest="locks",
        default=str(COMPONENT_LOCKS),
        help="Path to component-locks.json (default: repo-root component-locks.json)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Print the report as JSON instead of a table",
    )
    parser.add_argument(
        "--expect-fail",
        action="store_true",
        help="Exit 1 when everything matches (self-test of the check itself)",
    )
    args = parser.parse_args(argv)

    locks_file = Path(args.locks)
    if not locks_file.is_file():
        print(f"找不到版本锁文件：{locks_file}", file=sys.stderr)
        return 2

    try:
        locks = read_version_locks(locks_file)
    except (ValueError, json.JSONDecodeError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if not locks:
        print(f"没从 {locks_file} 里读到任何版本锁", file=sys.stderr)
        return 2

    roots = [Path(args.root)] if args.root else default_app_data_candidates()
    app_data = next((path for path in roots if path.is_dir()), roots[0])

    report = []
    ok = True
    for component_id, locked in sorted(locks.items()):
        present = installed_versions(app_data, component_id)
        matched = locked in present
        # 升级残留：版本号平铺，旧目录默认保留，一条命令就要能看见。
        leftovers = [version for version in present if version != locked]
        report.append(
            {
                "id": component_id,
                "locked": locked,
                "installed": present,
                "matched": matched,
                "leftovers": leftovers,
            }
        )
        ok = ok and matched

    if args.json:
        print(json.dumps({"appData": str(app_data), "components": report}, indent=2))
    else:
        print(f"appData: {app_data}")
        for item in report:
            mark = "OK  " if item["matched"] else "FAIL"
            installed = (
                ", ".join(version[:7] for version in item["installed"])
                or "(未安装)"
            )
            print(
                f"  [{mark}] {item['id']}: 已装 {installed} / 锁 {item['locked'][:7]}"
            )
            if item["leftovers"]:
                print(
                    "         遗留目录（升级后可清）："
                    + ", ".join(version[:7] for version in item["leftovers"])
                )

    if args.expect_fail:
        return 0 if not ok else 1
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
