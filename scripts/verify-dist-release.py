#!/usr/bin/env python3
"""端到端校验统一分发 Release。

用**只读分发令牌**（客户端实际拿到的那支）走完整链路：
  后端 settings → 清单 → 分片 Range 下载 → SHA256 比对 → 组件版本锁匹配

分片只下前 1MB 算 SHA256 不现实（sha256 要整包），所以：
  - 校验 Range 206 + Content-Range 正确（客户端并行分块下载的前提）
  - 校验线上清单里的 sha256 与**本地已校验过的产物文件**一致
  - 组件额外校验 manifest.version == 壳里编译进去的版本锁
"""

from __future__ import annotations

import hashlib
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from cnb_npc_token import resolve_named_cnb_token  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent
STAGING = REPO_ROOT / ".dist-staging"
DIST = REPO_ROOT / "desktop" / "src" / "release" / "video-components-dist"
COMPONENT_LOCKS = REPO_ROOT / "component-locks.json"

TAG = "dist-2026-12-09"
BASE = f"https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/{TAG}"

# 只读分发令牌（客户端下发给用户的那支）。值不进源码：按令牌名从凭据文件读。
DEPLOY_TOKEN = resolve_named_cnb_token("octop-deploy-key")

failures: list[str] = []


def check(condition: bool, label: str, detail: str = "") -> None:
    mark = "PASS" if condition else "FAIL"
    print(f"  [{mark}] {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(label)


def fetch(url: str, headers: dict | None = None, timeout: int = 120) -> tuple[int, bytes, dict]:
    request = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read(), dict(response.headers)


def read_component_locks() -> dict[str, str]:
    if not COMPONENT_LOCKS.exists():
        raise SystemExit(f"找不到组件版本锁 {COMPONENT_LOCKS}")
    catalog = json.loads(COMPONENT_LOCKS.read_text(encoding="utf-8-sig"))
    if catalog.get("schema") != "octop-component-locks/1":
        raise SystemExit(f"{COMPONENT_LOCKS.name} schema 不是 octop-component-locks/1")
    components = catalog.get("components")
    if not isinstance(components, dict) or not components:
        raise SystemExit(f"{COMPONENT_LOCKS.name} 缺少 components")
    locks: dict[str, str] = {}
    for component_id, entry in components.items():
        version = entry.get("version") if isinstance(entry, dict) else None
        if (
            not isinstance(version, str)
            or len(version) != 40
            or any(c not in "0123456789abcdef" for c in version)
        ):
            raise SystemExit(f"{COMPONENT_LOCKS.name} 的 {component_id} version 不是 40 位小写 hex")
        locks[str(component_id)] = version
    return locks


def local_sha(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_manifest(
    label: str,
    url: str,
    schema: str,
    local_dir: Path,
    part_id_to_file,
) -> dict:
    print(f"\n=== {label} ===")
    print(f"  URL: {url}")
    status, body, _ = fetch(url, {"Authorization": f"Bearer {DEPLOY_TOKEN}"})
    check(status == 200, f"{label} 清单可下载", f"HTTP {status}")
    catalog = json.loads(body.decode("utf-8-sig"))
    check(catalog.get("schema") == schema, f"{label} schema 正确", str(catalog.get("schema")))

    parts: list[dict] = []
    if "components" in catalog:
        for component in catalog["components"]:
            parts.extend(component.get("parts", []))
    else:
        parts = catalog.get("parts", [])
    check(len(parts) > 0, f"{label} 清单有分片", f"{len(parts)} 个")

    for part in parts:
        part_url = part["urls"][0]
        check(f"/download/{TAG}/" in part_url, f"{part['id']} urls 指向新 tag")
        # Range 探测：客户端并行分块下载的前提。
        status, chunk, headers = fetch(
            part_url,
            {
                "Authorization": f"Bearer {DEPLOY_TOKEN}",
                "Range": "bytes=0-1048575",
            },
        )
        check(status == 206, f"{part['id']} Range 下载返回 206", f"HTTP {status}")
        check(
            headers.get("Accept-Ranges") == "bytes" or status == 206,
            f"{part['id']} 支持 Range",
        )
        # 清单里的 sha256 必须与本地已校验过的产物一致（本地文件此前已逐字节校验过）。
        filename = part_id_to_file(part)
        local = local_dir / filename
        if not local.exists():
            check(False, f"{part['id']} 本地产物存在", str(local))
            continue
        check(
            local_sha(local) == part["sha256"],
            f"{part['id']} 清单 sha256 == 本地产物",
        )
        check(local.stat().st_size == part["size"], f"{part['id']} 清单 size == 本地产物")
    return catalog


def main() -> None:
    print("统一分发 Release 端到端校验")
    print(f"tag  = {TAG}")
    print("token= 只读分发令牌 (octop-deploy-key)")

    # 组件清单：附件名带版本号。
    def component_file(part: dict) -> str:
        return Path(part["urls"][0]).name

    catalog = verify_manifest(
        "视频组件清单",
        f"{BASE}/manifest.json",
        "octop-video-components/1",
        DIST,
        component_file,
    )

    # 版本锁唯一来源是仓库根 component-locks.json（壳的 managed-registry.ts 从它派生），
    # 线上清单 version 必须与它一致（否则组件安装报 PACKAGE_INVALID）。
    locks = read_component_locks()
    print("\n=== 组件版本锁比对 ===")
    for component in catalog.get("components", []):
        locked = locks.get(component["id"])
        check(
            locked == component["version"],
            f"{component['id']} 清单 version == 注册表锁",
            f"清单 {component['version'][:12]} / 锁 {str(locked)[:12]}",
        )

    def part_file(part: dict) -> str:
        return f"{part['id']}.zip" if part.get("format") == "zip" else f"{part['id']}.tar.gz"

    verify_manifest(
        "Remotion 渲染器清单",
        f"{BASE}/manifest-remotion.json",
        "octop-desktop-video-components/1",
        STAGING / "video-components-1.4.4",
        part_file,
    )

    verify_manifest(
        "Python runtime 分片清单",
        f"{BASE}/manifest-runtime.json",
        "octop-desktop-runtime-parts/1",
        STAGING / "runtime-shards",
        part_file,
    )

    print("\n" + "=" * 56)
    if failures:
        print(f"❌ {len(failures)} 项校验失败：")
        for item in failures:
            print(f"   - {item}")
        raise SystemExit(1)
    print("✅ 全部校验通过")


if __name__ == "__main__":
    main()
