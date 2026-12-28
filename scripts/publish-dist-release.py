#!/usr/bin/env python3
"""把全部分发产品汇总到一个 CNB Release（单一 tag，多份清单）。

背景
----
分发仓 `mengxa.com/octop-electron-deploy` 过去用三个 Release 承载三类产品：

| 产品 | 旧 tag | 清单附件名 |
|---|---|---|
| rea-video + capsule-cinema 组件 | `components-v2` | `manifest.json` |
| Remotion 渲染器（core/browser） | `video-components-1.4.4` | `manifest.json` |
| Python runtime 分片 | `runtime-shards-1.4.0` | `manifest.json` |

三份清单**同名**，分散在三个 Release 里。本脚本把它们合并到一个 Release，
并给三份清单起不同附件名（客户端按「后端下发的完整 URL」取清单，附件名可自由取）：

| 产品 | 新附件名 |
|---|---|
| 组件 | `manifest.json` |
| Remotion 渲染器 | `manifest-remotion.json` |
| Python runtime 分片 | `manifest-runtime.json` |

关键动作
--------
1. **改写清单里的 urls** —— 三份清单原本指向 `dw.mengxa.com`（已冻结）或旧 tag，
   必须全部改成新 Release 的直链，否则客户端仍会去拉旧地址。
2. **逐个上传并确认** —— CNB 的三步上传：取预签名地址 → PUT → 确认。
   大文件用 `curl.exe -T`（Invoke-WebRequest 中途易断连），每次重试都重新取槽位。

用法
----
    # 只生成清单（改写 urls + 重算 sha256），不上传
    python scripts/publish-dist-release.py --prepare-only

    # 生成清单并发布到 CNB
    python scripts/publish-dist-release.py --publish

    # 只发布已准备好的清单
    python scripts/publish-dist-release.py --publish-only

凭据
----
`~/.cnb_token`（格式 `cnb:<token>`，冒号后那段用作 Bearer token）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DIST = REPO_ROOT / "desktop" / "src" / "release" / "video-components-dist"
STAGING = REPO_ROOT / ".dist-staging"
COMPONENT_LOCKS = REPO_ROOT / "component-locks.json"

SLUG = "mengxa.com/octop-electron-deploy"
API = f"https://api.cnb.cool/{SLUG}"

# 产物分组：(子目录, 清单附件名, 清单结构键)
#   "components" -> 组件清单，结构是 {"components": [...]}，每个 component 自带 parts
#   "parts"      -> 分片清单，结构是 {"parts": [...]}
GROUPS = [
    ("components", "manifest.json", "components"),
    ("video-components-1.4.4", "manifest-remotion.json", "parts"),
    ("runtime-shards", "manifest-runtime.json", "parts"),
]


def info(msg: str) -> None:
    print(f"[dist] {msg}", flush=True)


def good(msg: str) -> None:
    print(f"[dist] {msg}", flush=True)


def fail(msg: str) -> "NoReturn":  # type: ignore[valid-type]
    print(f"[dist] ERROR: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_component_locks() -> dict[str, str]:
    """Read the single source of truth for managed-component commits."""
    if not COMPONENT_LOCKS.exists():
        fail(f"找不到组件版本锁 {COMPONENT_LOCKS}")
    catalog = json.loads(COMPONENT_LOCKS.read_text(encoding="utf-8-sig"))
    if catalog.get("schema") != "octop-component-locks/1":
        fail(f"{COMPONENT_LOCKS.name} schema 不是 octop-component-locks/1")
    components = catalog.get("components")
    if not isinstance(components, dict) or not components:
        fail(f"{COMPONENT_LOCKS.name} 缺少 components")
    locks: dict[str, str] = {}
    for component_id, entry in components.items():
        version = entry.get("version") if isinstance(entry, dict) else None
        if (
            not isinstance(version, str)
            or len(version) != 40
            or any(c not in "0123456789abcdef" for c in version)
        ):
            fail(f"{COMPONENT_LOCKS.name} 的 {component_id} version 不是 40 位小写 hex")
        locks[str(component_id)] = version
    return locks


def read_token() -> str:
    token_file = Path.home() / ".cnb_token"
    if not token_file.exists():
        fail(f"找不到 {token_file}（里面应存 cnb:<token> 形式）")
    raw = token_file.read_text(encoding="utf-8-sig").strip()
    if not raw:
        fail(f"{token_file} 是空的")
    return raw.split(":", 1)[1].strip() if ":" in raw else raw


def api_request(
    method: str,
    url: str,
    token: str,
    body: dict | None = None,
    timeout: int = 60,
) -> dict:
    """调 CNB OpenAPI。

    必须同时带 `accept: application/json` 和 `Content-Type: application/json`，
    否则返回 406。body 一律编码成 UTF-8 字节，避免中文被 ASCII 替换成 '?'。
    """
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
        "Content-Type": "application/json; charset=utf-8",
    }
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = response.read().decode("utf-8-sig")
    return json.loads(payload) if payload.strip() else {}


def curl_path() -> str:
    candidate = Path(r"C:\Windows\system32\curl.exe")
    return str(candidate) if candidate.exists() else "curl.exe"


def download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            curl_path(), "-sS", "-L", "--retry", "3", "--max-time", "900",
            "-o", str(dest), url,
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 or not dest.exists():
        fail(f"下载失败 {url}: {result.stderr.strip()}")


def repo_head(token: str) -> str:
    """取分发仓 HEAD（Release 的 target_commitish 必填）。"""
    url = f"https://cnb:{token}@cnb.cool/{SLUG}.git"
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    result = subprocess.run(
        ["git", "-c", "credential.helper=", "ls-remote", url, "HEAD"],
        capture_output=True, text=True, env=env,
    )
    head = (result.stdout or "").split("\t")[0].strip()
    if len(head) != 40 or any(c not in "0123456789abcdef" for c in head):
        fail(f"取不到仓库 HEAD：{result.stderr.strip() or result.stdout.strip()}")
    return head


def part_filename(part_id: str, fmt: str) -> str:
    return f"{part_id}.zip" if fmt == "zip" else f"{part_id}.tar.gz"


def build_plan(tag: str) -> tuple[list[Path], dict[str, Path]]:
    """准备三份清单（改写 urls）并算出要上传的附件列表。

    返回 (附件路径列表, 清单附件名 -> 清单文件路径)。
    """
    prepared: dict[str, Path] = {}
    assets: list[Path] = []
    seen: set[str] = set()

    for subdir, manifest_name, shape in GROUPS:
        source_dir = STAGING / subdir
        if subdir == "components":
            source_dir = DIST
        source_manifest = source_dir / "manifest.json"
        if not source_manifest.exists():
            fail(f"找不到源清单 {source_manifest}")

        raw = source_manifest.read_text(encoding="utf-8-sig")
        catalog = json.loads(raw)

        if shape == "components":
            # 发布清单的组件版本必须等于 component-locks.json（唯一版本锁），
            # 否则客户端按壳里编译进去的锁校验会报 PACKAGE_INVALID。
            locks = read_component_locks()
            for component in catalog.get("components", []):
                component_id = component.get("id")
                version = component.get("version")
                locked = locks.get(str(component_id))
                if not locked:
                    fail(f"组件清单包含未知组件 {component_id}（component-locks.json 里没有）")
                if version != locked:
                    fail(
                        f"组件 {component_id} 清单版本 {version} 与 "
                        f"component-locks.json 版本锁 {locked} 不一致"
                    )

        # 改写 urls：全部指向新 Release 的直链。
        # 组件清单的每个 component 自带 parts；分片清单的 parts 在顶层。
        part_lists: list[list[dict]] = []
        if shape == "components":
            for component in catalog.get("components", []):
                part_lists.append(component.get("parts", []))
        else:
            part_lists.append(catalog.get("parts", []))

        for parts in part_lists:
            for part in parts:
                # 附件名规则按产品族不同：
                #   - 组件清单：part id 是 "rea-video-bundle" 这类逻辑名，
                #     真正的附件名是 "<组件 id>-<版本>.zip"，得从原 urls 末段取。
                #   - 分片清单：附件名就是 "<part id>.zip" / "<part id>.tar.gz"。
                if shape == "components":
                    original = (part.get("urls") or [""])[0]
                    filename = os.path.basename(original)
                    if not filename:
                        fail(f"组件分片 {part.get('id')} 没有原 urls，无法确定附件名")
                else:
                    filename = part_filename(part["id"], part.get("format", "zip"))
                part["urls"] = [f"{API}/-/releases/download/{tag}/{filename}"]

                # 重新核一遍本地文件的 sha256/size，manifest 里的值必须与文件一致。
                if subdir == "components":
                    local = DIST / filename
                else:
                    local = STAGING / subdir / filename
                if not local.exists():
                    fail(f"清单引用了不存在的产物：{local}")
                actual_sha = sha256_of(local)
                actual_size = local.stat().st_size
                if part.get("sha256") and part["sha256"] != actual_sha:
                    fail(f"{filename} 的 sha256 与清单不符（{actual_sha} != {part.get('sha256')}）")
                if part.get("size") and int(part["size"]) != actual_size:
                    fail(f"{filename} 的 size 与清单不符（{actual_size} != {part.get('size')}）")
                part["sha256"] = actual_sha
                part["size"] = actual_size

                if filename not in seen:
                    seen.add(filename)
                    assets.append(local)

        out_manifest = STAGING / manifest_name
        out_manifest.parent.mkdir(parents=True, exist_ok=True)
        # UTF-8 无 BOM：BOM 会让部分 JSON 解析器直接失败。
        out_manifest.write_text(
            json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        prepared[manifest_name] = out_manifest
        assets.append(out_manifest)
        info(f"清单已就绪：{manifest_name}（schema={catalog.get('schema')}）")

    return assets, prepared


def upload_asset(token: str, release_id: str, path: Path) -> None:
    name = path.name
    size = path.stat().st_size
    body = {"asset_name": name, "size": size, "overwrite": True}

    last_error = ""
    for attempt in range(1, 4):
        if attempt > 1:
            info(f"  重试上传 {name}（第 {attempt}/3 次）")
        slot = api_request(
            "POST", f"{API}/-/releases/{release_id}/asset-upload-url", token, body
        )
        upload_url = slot["upload_url"]
        verify_url = slot["verify_url"]

        result = subprocess.run(
            [
                curl_path(), "-sS", "-L", "-X", "PUT", "-T", str(path),
                "--max-time", "900", "--retry", "2", "-o", "NUL",
                "-w", "%{http_code}", upload_url,
            ],
            capture_output=True, text=True,
        )
        status_text = (result.stdout or "").strip()
        last_error = f"PUT {status_text} {result.stderr.strip()}".strip()
        try:
            status = int(status_text)
        except ValueError:
            status = 0
        if 200 <= status < 300:
            # 确认要带鉴权头。
            request = urllib.request.Request(
                verify_url, data=b"", method="POST",
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            )
            with urllib.request.urlopen(request, timeout=120) as response:
                if 200 <= response.status < 300:
                    good(f"已上传 {name}（{size / 1024 / 1024:.1f} MB）")
                    return
                last_error = f"verify HTTP {response.status}"
            return
    fail(f"上传 {name} 失败：{last_error}")


def publish(tag: str, assets: list[Path]) -> str:
    token = read_token()
    head = repo_head(token)
    info(f"repo = {SLUG}")
    info(f"head = {head}")

    release = None
    try:
        release = api_request("GET", f"{API}/-/releases/tags/{tag}", token)
    except urllib.error.HTTPError:
        release = None

    if release:
        good(f"复用已存在的 Release（id={release['id']}），只更新附件")
        release_id = str(release["id"])
    else:
        created = api_request(
            "POST", f"{API}/-/releases", token,
            {
                "tag_name": tag,
                "target_commitish": head,
                "name": tag,
                "body": "全部分发产品汇总：视频组件 + Remotion 渲染器 + Python runtime 分片",
            },
        )
        release_id = str(created["id"])
        good(f"Release 已创建：id={release_id} tag={tag}")

    for path in assets:
        upload_asset(token, release_id, path)

    return release_id


def verify(tag: str, prepared: dict[str, Path]) -> None:
    """回读线上清单，确认 urls 已指向新 tag 且分片可下载。"""
    token = read_token()
    print("", flush=True)
    info("============ 回读校验 ============")
    for name, _ in prepared.items():
        url = f"{API}/-/releases/download/{tag}/{name}"
        request = urllib.request.Request(
            url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json"}
        )
        with urllib.request.urlopen(request, timeout=60) as response:
            catalog = json.loads(response.read().decode("utf-8-sig"))
        parts: list[dict] = []
        if "components" in catalog:
            for component in catalog["components"]:
                parts.extend(component.get("parts", []))
        else:
            parts = catalog.get("parts", [])
        print(f"  {name}: schema={catalog.get('schema')} parts={len(parts)}", flush=True)
        for part in parts:
            part_url = part["urls"][0]
            if f"/download/{tag}/" not in part_url:
                fail(f"{name} 的分片 {part['id']} urls 没指向新 tag：{part_url}")
            # Range 探测：客户端的并行分块下载依赖它。
            probe = urllib.request.Request(
                part_url,
                headers={
                    "Authorization": f"Bearer {token}",
                    "Range": "bytes=0-1023",
                },
            )
            with urllib.request.urlopen(probe, timeout=120) as response:
                status = response.status
                length = response.headers.get("Content-Length")
            if status != 206:
                fail(f"{name} 的分片 {part['id']} Range 下载返回 {status}（期望 206）")
            print(f"    {part['id']:16} Range 206  content-length={length}", flush=True)
    good("三份清单 urls 均指向新 tag，分片 Range 下载正常")


def main() -> None:
    parser = argparse.ArgumentParser(description="汇总分发产品到一个 CNB Release")
    parser.add_argument("--tag", default="dist-2026-12-09", help="Release tag")
    parser.add_argument("--prepare-only", action="store_true", help="只生成清单，不上传")
    parser.add_argument("--publish", action="store_true", help="生成清单并发布")
    parser.add_argument("--publish-only", action="store_true", help="只发布，不重新生成清单")
    parser.add_argument("--verify", action="store_true", help="发布后回读校验")
    args = parser.parse_args()

    if not (args.prepare_only or args.publish or args.publish_only):
        parser.error("至少指定一个动作：--prepare-only / --publish / --publish-only")

    prepared: dict[str, Path] = {}
    assets: list[Path] = []

    if args.publish_only:
        # 只发布：清单必须是上一轮准备好的。
        for _, manifest_name, _ in GROUPS:
            path = STAGING / manifest_name
            if not path.exists():
                fail(f"找不到已准备的清单 {path}，先跑 --prepare-only")
            prepared[manifest_name] = path
            assets.append(path)
        for _, manifest_name, shape in GROUPS:
            catalog = json.loads((STAGING / manifest_name).read_text(encoding="utf-8-sig"))
            part_lists = (
                [c.get("parts", []) for c in catalog.get("components", [])]
                if shape == "components"
                else [catalog.get("parts", [])]
            )
            for parts in part_lists:
                for part in parts:
                    if shape == "components":
                        filename = os.path.basename((part.get("urls") or [""])[0])
                        local = DIST / filename
                    else:
                        filename = part_filename(part["id"], part.get("format", "zip"))
                        local = STAGING / GROUPS[[g[1] for g in GROUPS].index(manifest_name)][0] / filename
                    if not filename or not local.exists():
                        fail(f"找不到产物 {local}")
                    assets.append(local)
        assets = list(dict.fromkeys(assets))
    else:
        assets, prepared = build_plan(args.tag)
        for path in assets:
            print(f"  待上传 {path.name}  {path.stat().st_size / 1024 / 1024:.1f} MB", flush=True)

    if args.publish or args.publish_only:
        publish(args.tag, assets)

    if args.verify or args.publish or args.publish_only:
        verify(args.tag, prepared)


if __name__ == "__main__":
    main()
