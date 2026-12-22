#!/usr/bin/env bash
#
# run-scan.sh —— 上游增量巡检 nightly（crond 入口层）
#
# 调度：系统 crond，每天 01:15。
#   为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#   7 天自动过期。系统 crond 独立于任何会话，机器离线/崩溃也照常触发。
#   crontab 里那一行的删除方法见本文件末尾「删除这行」。
#
# 定位：**只检查，不改代码**。
#   回答一个问题：上游有什么是二开还没接的，接进来会撞什么。
#   产物是一份报告（待接清单 + 冲突面 + 建议顺序），供人决定要不要接、怎么接。
#
#   **不落地**：不 merge、不 cherry-pick 进二开、不 commit、不 push、不建 PR，
#   不改二开线任何一个文件。试摘只发生在临时工作树里，量完清掉。
#
# 真正干活的是同目录下的 upstream_increment_scan.py（逻辑 + 判定口径），
# 本脚本只做 crond 环境适配、取版本、前置守卫与产物归档——与 00:30 那条
# 全量测试作业（scripts/nightly/full-test/run-full-test.sh）是同一套分工。
#
# 这个脚本从**启动器工作树**里跑（scripts/nightly/run-from-develop.sh）：
# 启动器把 OCTOP_JOB_REMOTE/OCTOP_JOB_REF（默认 origin/develop）的最新 SHA 铺到
# 一个专用工作树，再 exec 本文件——所以「跑的是哪一版」由那个 ref 决定，
# 不受主工作区当前分支影响。
#
# 为什么不再走「整分支合并 + 验收」那条老路（已删除，2026-12-01）：
#   二开按上游 PR **逐个 cherry-pick** 接（见 docs/upstream-sync.md §3），
#   而夜间批次是把上游**整个分支**合进二开线。两条路互相抵消：合出来的候选树
#   相对二开 tip 是 158 个文件、1797 行新增、15791 行删除——它删掉的正是二开
#   自己的 scripts/ 与测试。验收之所以报「零回归」，是因为候选树和基线树**都**
#   不含二开的新工作，差集自然为空。产物是一棵没人会用的合并树。
#   巡检换成「查缺 + 量冲突」，结论才是能拿去决策的。
#
# 前置守卫（对应 CLAUDE.md 对 crontab 的硬要求）：
#   1. 防重叠：flock 拿不到锁就直接退出，不排队、不把机器打满
#   2. 远端可达：fetch 失败就用本地已有的 ref 继续，并明确记在日志里
#   3. 脚本可寻：巡检逻辑必须跟本脚本同目录 → 缺了就退出码 2（跑不起来）
#   4. 凭据自持：git 凭据走本机 credential store，脚本不依赖登录 shell 的环境变量
#
# 用法：
#   run-scan.sh              跑一轮
#   run-scan.sh --dry-run    只做前置检查，不跑巡检
#
# 退出码：0 = 巡检完成（**有没有待接提交都不算失败**，待接是正常产出）；
#         2 = 跑不起来（环境 / ref / 脚本缺失）；3 = 跳过（拿不到锁）。
# =============================================================================
set -uo pipefail

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
REPO="/opt/Octop-electron"                        # 只用来 fetch / 取对象
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_DIR="/opt/octop-scan/probe"                # 试摘工作树（临时）
REPORT_DIR="/opt/octop-scan-reports"             # 每晚报告的归档目录
LOG_DIR="/opt/octop-scan/logs"
LOCK_FILE="/opt/octop-scan/.scan.lock"
# 二开线基线：跟随启动器解析出的远端与 ref（默认 origin/develop）。
# 远端名就嵌在 ref 里（origin/develop → refs/remotes/origin/develop），
# 所以 fetch 与 rev-parse 必然是同一处，不会出现「拉 A 远端却查 B 远端」。
BASE_REF="${OCTOP_JOB_REF:-origin/develop}"
BASE_REMOTE="${BASE_REF%%/*}"
UPSTREAM_REMOTE="upstream"
UPSTREAM_REF="upstream/develop"                  # 上游线
GATE_REPORT_DIR="${OCTOP_GATE_REPORT_DIR:-/opt/octop-nightly/run-reports}" # 00:30 的结构化运行状态
PYTHON="${OCTOP_SCAN_PYTHON:-/usr/bin/python3}"

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="${HOME:-/root}"
export LC_ALL=C.UTF-8
export LANG=C.UTF-8

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] scan: $*"; }
die() { log "前置检查失败：$*"; exit 2; }

DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1
RUN_DATE="$(TZ=Asia/Shanghai date '+%F')"

mkdir -p "$PROBE_DIR" "$REPORT_DIR" "$LOG_DIR" 2>/dev/null \
    || die "建目录失败"

# ── 守卫 1：防重叠 ───────────────────────────────────────────────────────────
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "上一轮还在跑，本轮跳过（不排队）"
    exit 3
fi

# ── 取版本 ──────────────────────────────────────────────────────────────────
cd "$REPO" || die "cd $REPO 失败"

# 二开线：跟 00:30 那条作业同一口径（同一个远端同一个 ref = 二开 tip）。
# 两者必须同源：00:30 用 origin/develop 测出的 SHA，这里就要用同一个 SHA 去查门禁。
log "拉取 $BASE_REMOTE ${BASE_REF#*/} ……"
if ! git fetch "$BASE_REMOTE" "${BASE_REF#*/}" --quiet; then
    log "WARN：fetch $BASE_REMOTE 失败，用本地已有的 ref 继续"
fi
# 上游线：上游仓库在 GitHub，走 ssh。
log "拉取 $UPSTREAM_REMOTE ${UPSTREAM_REF#*/} ……"
if ! git fetch "$UPSTREAM_REMOTE" "${UPSTREAM_REF#*/}" --quiet; then
    log "WARN：fetch $UPSTREAM_REMOTE 失败，用本地已有的 ref 继续"
fi

BASE_SHA="$(git rev-parse --verify "$BASE_REF^{commit}" 2>/dev/null)" \
    || die "解析不了二开基线 $BASE_REF"
UPSTREAM_SHA="$(git rev-parse --verify "$UPSTREAM_REF^{commit}" 2>/dev/null)" \
    || die "解析不了上游 $UPSTREAM_REF"
log "二开基线=$BASE_SHA（$(git log -1 --format='%h %ad %s' --date=short "$BASE_SHA")）"
log "上游=$UPSTREAM_SHA（$(git log -1 --format='%h %ad %s' --date=short "$UPSTREAM_SHA")）"

# ── 巡检逻辑 ────────────────────────────────────────────────────────────────
# 判定口径必须跟被巡检的代码同版本：巡检逻辑就在本脚本旁边（启动器工作树里
# 已是启动器铺好的那个 SHA），不再另找安装副本——避免同一份脚本存两处。
RUNNER="$SCRIPT_DIR/upstream_increment_scan.py"
[ -f "$RUNNER" ] || die "巡检逻辑不存在：$RUNNER"
[ -x "$PYTHON" ] || die "找不到 python3：$PYTHON"
log "巡检逻辑：$RUNNER"

# 只引用今天、同一 SHA、已结束的全量测试运行；不能借用昨晚或部分报告。
GATE_SUMMARY=""
GATE_NOTE=""
GATE_RESULT="$(PYTHONPATH="$SCRIPT_DIR" "$PYTHON" -c 'import sys; from gate_context import select_gate_state; print("\t".join(select_gate_state(sys.argv[1], sys.argv[2], sys.argv[3])))' "$GATE_REPORT_DIR" "$BASE_SHA" "$RUN_DATE")" || die "读取全量测试状态失败"
GATE_SUMMARY="${GATE_RESULT%%$'\t'*}"
GATE_NOTE="${GATE_RESULT#*$'\t'}"

if [ "$DRY_RUN" = "1" ]; then
    log "--dry-run：只做前置检查，不跑巡检"
    log "前置检查全部通过"
    exit 0
fi

# ── 跑巡检 ──────────────────────────────────────────────────────────────────
RUN_ID="$(date '+%Y%m%dT%H%M%S')"
log "开始巡检（run_id=$RUN_ID）"
# gate-summary 传空串也行：脚本对空路径直接跳过，不影响巡检本身。
"$PYTHON" -u "$RUNNER" \
    --repo "$REPO" \
    --base "$BASE_SHA" \
    --upstream "$UPSTREAM_SHA" \
    --probe-dir "$PROBE_DIR" \
    --report-dir "$REPORT_DIR" \
    --run-id "$RUN_ID" \
    --gate-summary "$GATE_SUMMARY" \
    --gate-note "$GATE_NOTE"
RC=$?

if [ "$RC" -eq 0 ]; then
    log "巡检完成：报告 $REPORT_DIR/$RUN_ID/upstream-scan.md"
else
    log "巡检未完成 rc=$RC，详见 $REPORT_DIR/$RUN_ID/（如有）"
fi
exit "$RC"

# ── 删除这行 ────────────────────────────────────────────────────────────────
# crontab 里对应的一行（启动器负责把本仓库铺到工作树再调本脚本）：
#   15 1 * * * /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
#     scripts/nightly/upstream-scan/run-scan.sh >> /opt/octop-scan/logs/nightly.log 2>&1
# 删法：crontab -l | grep -v 'run-from-develop.sh' | crontab -
