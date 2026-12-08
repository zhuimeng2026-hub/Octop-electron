#!/bin/bash
# 本机依赖安装：走内网镜像，但不让仓库里的 uv.lock 被改写成内网 URL
#
# 背景：
#   uv.lock 记的是「解析时用的那个索引的 URL」。索引一换，uv 就认为 lock 过期，
#   重新解析并把 lock 里每个包的 source.registry 和文件 URL 全部改写。仓库里
#   只应保留一份规范形态的 lock（公网 PyPI），否则各环境互相冲突——本机装个
#   依赖就把工作树弄脏，合并时又变成 lock 的整片改写。
#
#   索引源由 UV_INDEX_URL 决定，各环境各取所需（pyproject.toml 里不再写死）：
#     本地开发   http://192.168.20.173:4874/simple/        （机房内网镜像）
#     生产(CVM)  https://mirrors.tencentyun.com/pypi/simple （腾讯云内网源）
#     CI / 公网  不设该变量，走 uv 默认的 PyPI
#
# 做法：
#   1. 用 UV_INDEX_URL 指向的索引重新解析 + 安装（内网镜像快）
#   2. 比对新旧 lock：只有索引 URL 不同 → 把 lock 还原成规范形态；
#      包集合真的变了 → 保留新 lock，提示提交（那是真正的依赖变更）
#
# 用法：
#   bash scripts/sync-deps.sh                 # 用默认内网镜像
#   UV_INDEX_URL=https://pypi.org/simple bash scripts/sync-deps.sh
#
# 装完之后，日常跑命令用 `uv run --frozen`（或 `--no-sync`），就不会再改写 lock。
set -uo pipefail

export LC_ALL=C.UTF-8
export LANG=C.UTF-8
export HOME="${HOME:-/root}"
export GIT_TERMINAL_PROMPT=0

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR" || exit 2

# 本机默认走机房内网镜像；生产与 CI 由各自环境注入 UV_INDEX_URL。
export UV_INDEX_URL="${UV_INDEX_URL:-http://192.168.20.173:4874/simple/}"

say() { printf '%s\n' "$*"; }
die() { say "✗ $*"; exit 2; }

UV="$(command -v uv || true)"
[ -n "$UV" ] || die "找不到 uv 二进制"

# 规范形态以 git 里那一份为准（HEAD），不是磁盘上的当前文件——后者可能已经被
# 之前某次换源装依赖改写成内网 URL 了，拿它当基准会把污染当成"原始版本"。
CANON="$(mktemp -t uvlock.XXXXXX)"
cleanup() { rm -f "$CANON"; }
trap cleanup EXIT
git show HEAD:uv.lock >"$CANON" 2>/dev/null || die "git 里没有 uv.lock，无法确定规范形态"

say "索引源：$UV_INDEX_URL"

say "重新解析依赖（uv lock）…"
if ! "$UV" lock; then
    say "✗ uv lock 失败，lock 保持原样"
    exit 2
fi

say "安装依赖（uv sync）…"
if ! "$UV" sync; then
    say "✗ uv sync 失败"
    exit 2
fi

# 比对：把索引主机抹掉后两份 lock 应完全一致，否则说明依赖集合真的变了
# （registry 的 simple/ 末尾斜杠两套源写法不同，一并归一）
#
# 头部 revision 一并抹掉：它记录的是写这份 lock 的 uv 的文件格式版本，属于
# 「本机工具造成的差异」而非依赖变更（本机 uv 0.13 写 5，仓库约定是 3）。
# 任何一次 uv lock 都会改写它，与是否改依赖无关。
# 口径必须与 scripts/restore_lock.py 的 _normalize 完全一致。
normalize() {
    sed -E 's#https?://[^/]+#<INDEX>#g; s#<INDEX>/simple/#<INDEX>/simple#g; s#^revision = [0-9]+$#revision = <REV>#' "$1"
}
if diff -q <(normalize "$CANON") <(normalize uv.lock) >/dev/null; then
    git checkout HEAD -- uv.lock
    say "✓ lock 只有索引 URL 差异，已还原成规范形态"
else
    say "⚠️  lock 的包集合有实质变化，未还原——请检查后一并提交："
    git --no-pager diff --stat -- uv.lock
fi

say ""
say "完成。接下来用 'uv run --frozen <命令>' 跑日常任务，避免再改写 lock。"
exit 0
