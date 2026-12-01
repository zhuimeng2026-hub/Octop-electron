#!/usr/bin/env bash
#
# run-from-develop.sh —— 夜间作业的**启动器**（三条作业共用）
#
# 存在的理由只有一个：**让 crond 调的路径不依赖主工作区的当前分支**。
#   主工作区 /opt/Octop-electron 是并发会话的战场，分支随时被切、文件随时被删；
#   而 crond 的入口必须是稳定的绝对路径。所以：
#
#     1. 把 cnb/develop 的最新 SHA 铺到一个**专用工作树**（每条作业一个）；
#     2. 从那个工作树里 exec 本仓库 utils/nightly/ 下的作业脚本。
#
# 于是「今晚跑的是哪一版代码」＝ cnb/develop 的最新 SHA，与主工作区分支无关。
#
# 用法：
#   run-from-develop.sh <工作树目录> <仓库内相对路径> [传给作业脚本的参数…]
#
# 例：
#   run-from-develop.sh /opt/octop-nightly/launcher-scan \
#       utils/nightly/upstream-scan/run-scan.sh
#
# 退出码：沿用被调脚本的退出码；本脚本自身失败（工作树铺不上 / 脚本不存在）＝ 2。
#
# ⚠ 本文件在仓库里是**源**；运行时安装副本在 /opt/octop-nightly/run-from-develop.sh。
#   改了这里要重装（见 docs/nightly-jobs.md §3）。
# =============================================================================
set -uo pipefail

REPO="${OCTOP_REPO:-/opt/Octop-electron}"
REF="${OCTOP_JOB_REF:-cnb/develop}"
REMOTE="${OCTOP_JOB_REMOTE:-cnb}"

WT="${1:-}"
REL="${2:-}"
[ -n "$WT" ] && [ -n "$REL" ] || {
    echo "用法：$0 <工作树目录> <仓库内相对路径> [参数…]" >&2
    exit 2
}
shift 2

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] launcher: $*"; }
die() { log "启动失败：$*"; exit 2; }

cd "$REPO" || die "cd $REPO 失败"

if ! git fetch "$REMOTE" "${REF#*/}" --quiet; then
    log "WARN：fetch $REMOTE $REF 失败，用本地已有的 ref 继续"
fi
SHA="$(git rev-parse --verify "$REF^{commit}" 2>/dev/null)" || die "解析不了 $REF"

# 目录被删但注册还在时，worktree add 会直接失败 → 先 prune。
git worktree prune >/dev/null 2>&1
if [ -e "$WT/.git" ]; then
    git -C "$WT" checkout --detach --force "$SHA" >/dev/null 2>&1 \
        || die "工作树 checkout 失败：$WT"
    git -C "$WT" reset --hard "$SHA" >/dev/null 2>&1 || die "工作树 reset 失败：$WT"
    git -C "$WT" clean -fdq >/dev/null 2>&1
else
    mkdir -p "$(dirname "$WT")" 2>/dev/null || die "建目录失败"
    git worktree add --detach "$WT" "$SHA" >/dev/null 2>&1 || die "建工作树失败：$WT"
fi

TARGET="$WT/$REL"
[ -f "$TARGET" ] || die "作业脚本不存在：$TARGET"
log "工作树=$WT @ ${SHA:0:8}  作业=$REL"

exec "$TARGET" "$@"
