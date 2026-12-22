"""假 ACP runner：按剧本改文件 / 超时 / 索要决策。

写成可执行的 python 脚本而不是 mock 对象——编排器是通过**子进程**调它的，
mock 掉进程就等于把「超时杀进程组」这段真实逻辑一起 mock 掉了。
"""

from __future__ import annotations

import sys
import time
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    mode = argv[0] if argv else "fix"
    resolution = Path(argv[1]) if len(argv) > 1 else None
    calls = Path(argv[2]) if len(argv) > 2 else None

    sys.stdin.read()
    if calls is not None:
        calls.write_text(
            (calls.read_text(encoding="utf-8") if calls.exists() else "") + "call\n",
            encoding="utf-8",
        )

    if mode == "timeout":
        time.sleep(300)
        return 0
    if mode == "decision":
        print("NEED_DECISION: 两边都要改同一个行为，需要产品决定")
        return 0
    if mode == "silent":
        print("DONE")
        return 0

    extra = resolution.read_text(encoding="utf-8").splitlines() if resolution else ["resolved"]
    for name in ("app.txt", "shared.txt"):
        path = Path(name)
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8")
        if "<<<<<<<" not in text:
            continue
        out: list[str] = []
        state = "normal"
        for line in text.splitlines():
            if line.startswith("<<<<<<< "):
                state = "ours"
                continue
            if line.startswith("=======") and state == "ours":
                out.extend(extra)
                state = "theirs"
                continue
            if line.startswith(">>>>>>> ") and state == "theirs":
                state = "normal"
                continue
            if state == "normal":
                out.append(line)
        path.write_text("\n".join(out) + "\n", encoding="utf-8")
    print("DONE")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
