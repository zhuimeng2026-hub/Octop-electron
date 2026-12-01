#!/usr/bin/env python3
"""把 uv.lock / requirements 里锁定的构件从外部源同步进本机 PyPI 镜像缓存。

本机镜像是 nginx 惰性反代（/opt/hypit/utils 起的 hypit-pypi-mirror，端口 4874），
上游是清华 TUNA。镜像没有独立的「同步」动作，所谓同步 = 真正 GET 一遍让 nginx
落盘缓存 + 按 lock 里的 hash 做完整性校验。

用法：
    python3 -I sync_pypi.py --lock /opt/Octop-electron/uv.lock
    python3 -I sync_pypi.py --lock a.lock --lock b.lock --index http://127.0.0.1:4874/simple/
    python3 -I sync_pypi.py --lock a.lock --no-verify      # 只下载不校验 hash

退出码：0 = 全部通过；1 = 有失败或 hash 不符。
"""
import argparse
import concurrent.futures as cf
import hashlib
import re
import sys
import threading
import time
import urllib.error
import urllib.request

URL_RE = re.compile(r'url\s*=\s*"(https?://[^"]+)"')
HASH_RE = re.compile(r'hash\s*=\s*"sha256:([0-9a-fA-F]{64})"')
# lock 里常见的几种上游 host，统一取 /packages/ 之后的部分
HOSTS = (
    "https://files.pythonhosted.org/",
    "http://files.pythonhosted.org/",
    "https://mirrors.tencentyun.com/pypi/",
    "https://pypi.org/",
)


def normalize(url: str) -> str | None:
    """返回 URL 里 '/packages/' 之后的部分（不含 packages/ 前缀）；认不出来返回 None。"""
    rest = None
    for h in HOSTS:
        if url.startswith(h):
            rest = url[len(h):]
            break
    if rest is None:
        if "/packages/" in url:
            rest = url.split("/packages/", 1)[1]
        else:
            return None
    if rest.startswith("packages/"):
        rest = rest[len("packages/"):]
    return rest or None


def collect(locks):
    seen = {}
    for path in locks:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                m = URL_RE.search(line)
                if not m:
                    continue
                url = m.group(1)
                h = HASH_RE.search(line)
                rel = normalize(url)
                if not rel:
                    continue
                seen.setdefault(rel, h.group(1).lower() if h else None)
    return list(seen.items())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lock", action="append", required=True, help="uv.lock 路径，可重复")
    ap.add_argument("--index", default="http://127.0.0.1:4874/simple/",
                    help="本机镜像的 simple index 地址（默认 4874）")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--timeout", type=int, default=120)
    ap.add_argument("--no-verify", action="store_true", help="跳过 sha256 校验")
    args = ap.parse_args()

    base = args.index.rstrip("/")
    if base.endswith("/simple"):
        base = base[: -len("/simple")]
    base = base.replace("/simple", "", 1) if "/simple" in base else base
    pkg_base = base + "/packages/"

    items = collect(args.lock)
    if not items:
        print("没从 lock 里解析出任何构件 URL", file=sys.stderr)
        return 1
    print(f"待同步 {len(items)} 个构件 → {pkg_base}", flush=True)

    done = ok = 0
    bad = []
    t0 = time.time()
    lk = threading.Lock()

    def work(it):
        nonlocal done, ok
        rel, exp = it
        try:
            with urllib.request.urlopen(pkg_base + rel, timeout=args.timeout) as r:
                data = r.read()
            if exp and not args.no_verify:
                good = hashlib.sha256(data).hexdigest() == exp
            else:
                good = True
            with lk:
                done += 1
                ok += good
                if not good:
                    bad.append(f"HASH-MISMATCH {rel}")
                if done % 200 == 0:
                    print(f"  {done}/{len(items)} ok={ok} {time.time()-t0:.0f}s", flush=True)
        except Exception as e:  # noqa: BLE001
            with lk:
                done += 1
                bad.append(f"{rel} :: {e}")
        return None

    with cf.ThreadPoolExecutor(args.workers) as ex:
        list(ex.map(work, items))

    print(f"\n完成 {done}/{len(items)}  通过 {ok}  失败/不符 {len(bad)}  用时 {time.time()-t0:.0f}s")
    for b in bad[:20]:
        print("BAD", b)
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
