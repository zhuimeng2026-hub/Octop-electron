#!/usr/bin/env bash
#
# run-orchestrator.sh —— 凌晨 00:30 无人值守编排（crond 唯一入口）
#
# 一条流程四段：
#   ① 自动集成    锁定「已批准 + nightly-merge 标签 + base=develop」的 PR 及其
#                 HEAD SHA，按依赖顺序逐个合进本轮 develop
#   ② 冲突修复    撞了就开临时分支调 ACP runner（codebuddy / claude / luna）
#                 解冲突；超时/不可用/要取舍 → 记原因、跳过该 PR 及其依赖项
#   ③ 全量测试    把集成后 develop 的**完整 SHA**显式交给 run-full-test.sh
#                --full --emit-gate，读回 gate-<run_id>.json 四件套
#   ④ 推进 main   只快进到本轮实际通过测试的 SHA；分叉或远端变动即停
#
# 与现有三条夜间作业的关系：本脚本是**额外的一层**，不改 01:15 巡检、02:30
# 镜像预热的任何行为。全量测试不再由 crond 单独 00:30 触发（那样会与集成抢
# 同一个工作树），而是作为本流程的第 3 段调用。
#
# 用法：
#   run-orchestrator.sh                # 正式跑（受 OCTOP_NIGHTLY_PUSH / PROMOTE_MODE 约束）
#   run-orchestrator.sh --dry-run      # 只读：列名单、算依赖、不合并不推送不测试
#   run-orchestrator.sh --prs <json>   # 用落盘的 PR 清单（演练 / 重放）
#   run-orchestrator.sh --simulate     # 隔离仓库演练：不读真实凭据、不碰真实远端
#
# 退出码：
#   0  本轮跑完，且（a）没有需要推进的变更，或（b）main 已推进/已在被测 SHA 上
#   1  跑完了，但推进未完成（门禁不通过 / main 已分叉 / PR 未在窗口内合并）
#   2  运行阻塞（配置不全、拿不到 develop、测试证据缺失）
#   3  跳过（拿不到互斥锁，上一轮还在跑）
#   4  集成段没有合任何 PR（无事可做）——**不是错误**，测试与推进都跳过
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

ORCH_HOME="${OCTOP_NIGHTLY_ORCH_HOME:-/opt/octop-nightly/orchestrate}"
REPO="${OCTOP_NIGHTLY_REPO:-/opt/Octop-electron}"
SOURCE_REMOTE="${OCTOP_NIGHTLY_SOURCE_REMOTE:-origin}"
DEVELOP_BRANCH="${OCTOP_NIGHTLY_DEVELOP_BRANCH:-develop}"
LOCK_FILE="$ORCH_HOME/.orchestrator.lock"
LOG_DIR="$ORCH_HOME/logs"

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="${HOME:-/root}"
export PYTHONPATH="$SCRIPT_DIR${PYTHONPATH:+:$PYTHONPATH}"
export GIT_TERMINAL_PROMPT=0
# cron 的最小环境里没有 git 身份，不显式给的话合并提交会失败。
export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-octop-nightly}"
export GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-octop-nightly@noreply.local}"
export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-octop-nightly}"
export GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-octop-nightly@noreply.local}"

# 本机专用配置（不进仓库）：凭据、开关、runner、端口。与 fulltest.env 分开，
# 因为两者的生效时机不同——这一个在 crond 起脚本时就 source。
ORCH_ENV="${OCTOP_NIGHTLY_ORCH_ENV:-$ORCH_HOME/../orchestrate.env}"

if [ -r "$ORCH_ENV" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$ORCH_ENV"
    set +a
fi

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] orchestrator: $*"; }
die() { log "阻塞：$*"; exit 2; }

DRY_RUN=0
SIMULATE=0
PRS_FILE=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        --simulate) SIMULATE=1 ;;
        --prs) [ "$#" -ge 2 ] || { echo "--prs 需要一个路径" >&2; exit 2; }; PRS_FILE="$2"; shift ;;
        --prs=*) PRS_FILE="${1#--prs=}" ;;
        -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac
    shift
done

PY="$(command -v python3 || true)"
[ -n "$PY" ] || die "找不到 python3"
mkdir -p "$ORCH_HOME" "$LOG_DIR" || die "建目录失败：$ORCH_HOME"

# ── 守卫 1：整条流程互斥 ─────────────────────────────────────────────────────
# 集成段会写集成仓库、测试段会占满内存；两轮重叠必然互相踩。
# 不排队：拿不到锁就跳过，下一轮再说。
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "上一轮编排还在跑，本轮跳过（不排队）"
    exit 3
fi

# 裸库的 .git 是个目录（HEAD/objects/…），普通工作树是个文件。
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || [ -f "$REPO/HEAD" ] || die "$REPO 不是 git 仓库"

# ── 配置自检：缺必填项在开跑前失败，别跑到一半才发现推不上去 ───────────────
if ! "$PY" - <<'PYEOF'
import sys
from config import ConfigError, OrchestratorConfig
try:
    cfg = OrchestratorConfig.from_env()
except ConfigError as exc:
    print(f"配置不合法：{exc}", file=sys.stderr)
    sys.exit(2)
missing = cfg.missing_for_live_run()
if missing:
    print("启用前还需要配置（本轮按只读/演练处理）：")
    for item in missing:
        print(f"  - {item}")
PYEOF
then
    die "配置不合法"
fi

# ── 缺省时的安全姿态 ─────────────────────────────────────────────────────────
# 没有 PR 清单就必须给一个来源；没有凭据就没法读 PR——都算阻塞，不算空跑。
if [ -z "$PRS_FILE" ]; then
    if [ "$SIMULATE" = 0 ] && [ -z "${GITHUB_TOKEN:-${GH_TOKEN:-}}" ]; then
        die "没有 GITHUB_TOKEN / GH_TOKEN，读不到 PR 清单（演练请加 --simulate --prs <json>）"
    fi
fi

log "开始（repo=$REPO source=$SOURCE_REMOTE develop=$DEVELOP_BRANCH home=$ORCH_HOME）"
log "dry-run=$DRY_RUN simulate=$SIMULATE"

# ── 清单 ─────────────────────────────────────────────────────────────────────
if [ -z "$PRS_FILE" ]; then
    command -v gh >/dev/null 2>&1 || die "找不到 gh（读 PR 需要它）；演练请用 --prs"
    PRS_FILE="$ORCH_HOME/prs-latest.json"
    log "拉取 PR 清单 → $PRS_FILE"
    gh pr list --state open --limit 200 --json \
        number,title,author,headRefName,headRefOid,headRepository,baseRefName,isDraft,labels,reviewDecision,body \
        > "$PRS_FILE" || die "gh pr list 失败"
fi
[ -s "$PRS_FILE" ] || die "PR 清单为空：$PRS_FILE"

# ── 跑编排 ───────────────────────────────────────────────────────────────────
ORCH_ARGS=(--prs "$PRS_FILE")
[ "$DRY_RUN" = 1 ] && ORCH_ARGS+=(--dry-run)
[ "$SIMULATE" = 1 ] && ORCH_ARGS+=(--simulate)

set +e
"$PY" -m orchestrator "${ORCH_ARGS[@]}" 2>&1 | tee -a "$LOG_DIR/orchestrator-$(date -u +%Y%m%d).log"
RC="${PIPESTATUS[0]}"
set -e 2>/dev/null || true

log "结束 rc=$RC"
exit "$RC"
