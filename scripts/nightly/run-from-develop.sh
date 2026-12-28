#!/usr/bin/env bash
#
# run-from-develop.sh —— 夜间作业的**启动器**（三条作业共用）
#
# 存在的理由只有一个：**让 crond 调的路径不依赖主工作区的当前分支**。
#   主工作区 /opt/Octop-electron 是并发会话的战场，分支随时被切、文件随时被删；
#   而 crond 的入口必须是稳定的绝对路径。所以：
#
#     1. 把 origin/develop 的最新 SHA 铺到一个**专用工作树**（每条作业一个）；
#     2. 从那个工作树里 exec 本仓库 scripts/nightly/ 下的作业脚本。
#
# 于是「今晚跑的是哪一版代码」＝ origin/develop 的最新 SHA，与主工作区分支无关。
#
# 远端与 ref 可以用 OCTOP_JOB_REMOTE / OCTOP_JOB_REF 覆盖，默认是
# origin/develop —— GitHub 是 develop/main 的合并入口，CNB 只是它的镜像，
# 读镜像等于读一份可能滞后的副本（2026-12-02 起改）。
#
# 用法：
#   run-from-develop.sh <工作树目录> <仓库内相对路径> [传给作业脚本的参数…]
#
# 例：
#   run-from-develop.sh /opt/octop-nightly/launcher-scan \
#       scripts/nightly/upstream-scan/run-scan.sh
#
# 退出码：沿用被调脚本的退出码；本脚本自身失败（工作树铺不上 / 脚本不存在）＝ 2。
#
# ⚠ 本文件在仓库里是**源**；运行时安装副本在 /opt/octop-nightly/run-from-develop.sh。
#   改了这里要重装（见 docs/nightly-jobs.md §3）。
# =============================================================================
set -uo pipefail

REPO="${OCTOP_REPO:-/opt/Octop-electron}"
REF="${OCTOP_JOB_REF:-origin/develop}"
REMOTE="${OCTOP_JOB_REMOTE:-origin}"

WT="${1:-}"
REL="${2:-}"
[ -n "$WT" ] && [ -n "$REL" ] || {
    echo "用法：$0 <工作树目录> <仓库内相对路径> [参数…]" >&2
    exit 2
}
shift 2

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] launcher: $*"; }
die() { log "启动失败：$*"; exit 2; }

# Acquire the per-worktree lock before checkout/reset/clean can mutate files, and
# keep fd 9 open across exec so the job retains the lock for its entire run.
LOCK_DIR="${OCTOP_NIGHTLY_LOCK_DIR:-${OCTOP_FULLTEST_HOME:-/opt/octop-nightly}}"
mkdir -p "$LOCK_DIR" 2>/dev/null || die "建锁目录失败：$LOCK_DIR"
LOCK_KEY="$(basename "$WT")"
# 两种前缀都要认：utils/ 是 2026-12-22 迁移前的路径，/opt/octop_blender 尚未迁移，
# 仍以 utils/nightly/ 调用本启动器。只认新前缀会让两条 full-test 作业都退回
# basename（都叫 launcher-fulltest），靠各自的 OCTOP_FULLTEST_HOME 才没撞车——
# 那是副产品，不是保证。
if [[ "$REL" == */nightly/full-test/* ]]; then LOCK_KEY="full-test"; fi
LOCK_FILE="${OCTOP_JOB_LOCK_FILE:-$LOCK_DIR/.${LOCK_KEY}.lock}"
exec 9>"$LOCK_FILE" || die "无法打开锁文件：$LOCK_FILE"
if ! flock -n 9; then
    log "同一夜间作业仍在运行，本轮跳过（不排队）"
    exit 3
fi

cd "$REPO" || die "cd $REPO 失败"

PRIVATE_REF="refs/nightly-jobs/${LOCK_KEY}"
git fetch --no-write-fetch-head "$REMOTE" "+${REF#*/}:$PRIVATE_REF" --quiet \
    || die "fetch $REMOTE $REF 失败"
SHA="$(git rev-parse --verify "$PRIVATE_REF^{commit}" 2>/dev/null)" \
    || die "解析不了本次 fetch 的 $REF"

# 目录被删但注册还在时，worktree add 会直接失败 → 先 prune。
git worktree prune >/dev/null 2>&1
if [ -e "$WT/.git" ]; then
    git -C "$WT" checkout --detach --force "$SHA" >/dev/null 2>&1 \
        || die "工作树 checkout 失败：$WT"
    git -C "$WT" reset --hard "$SHA" >/dev/null 2>&1 || die "工作树 reset 失败：$WT"
    git -C "$WT" clean -fdq >/dev/null 2>&1 || die "工作树 clean 失败：$WT"
else
    mkdir -p "$(dirname "$WT")" 2>/dev/null || die "建目录失败"
    git worktree add --detach "$WT" "$SHA" >/dev/null 2>&1 || die "建工作树失败：$WT"
fi

TARGET="$WT/$REL"
[ -f "$TARGET" ] || die "作业脚本不存在：$TARGET"
log "工作树=$WT @ ${SHA:0:8}  作业=$REL"
export OCTOP_JOB_SHA="$SHA"
# 把**解析后**的远端与 ref 传给作业脚本：作业脚本据此决定「被巡检的代码从哪来」，
# 保证判定逻辑与被巡检代码取自同一远端同一 ref（见 docs/nightly-jobs.md §3.3）。
export OCTOP_JOB_REMOTE="$REMOTE"
export OCTOP_JOB_REF="$REF"
export OCTOP_JOB_LOCK_HELD=1 OCTOP_JOB_LOCK_FILE="$LOCK_FILE"

exec "$TARGET" "$@"
