#!/usr/bin/env bash
# =============================================================================
# run-full-test-parallel.sh —— Octop 全量测试（多进程并行版）
#
# 与 run-full-test.sh 的关系：**同一个被测版本、同一批命令、同一套判据**，
# 差别只有调度方式——run-full-test.sh 是「后端 → 前端 → 桌面壳」串行，
# 本脚本把三组阶段**同时**拉起来：
#
#   组 A（后端）  : utils/linux_full_test_llm_review.py  → ruff / mypy / pytest -n 5 / LLM 复核
#   组 B（前端）  : dashboard  tsc -b + vitest run
#   组 C（桌面壳）: desktop/src  tsc --noEmit + node --test
#
# 为什么值得并行：这三组**互不共享状态**（后端在独立沙箱 HOME 里跑，前端与
# 桌面壳各在自己的 node_modules 里），串行时要等最慢的一组结束才轮到下一组，
# 一轮 ≈ 后端 58min + 前端 4min + 桌面 1min。并行后一轮 ≈ max(58, 4, 1)。
#
# 核分配（12 核机器）：pytest -n 5 + vitest --maxWorkers 2 + node --test（短）
# 留一半核给机器上的其它任务（轮询作业、其它会话）。
#
# ⚠ 与 02:00 nightly 的关系：共用同一个 flock 文件（.full-test.lock），
#   两者**不会**同时跑——nightly 拿不到锁就跳过（退出码 3），不排队、不抢工作树。
#   两者共用同一个工作树，所以并发保护是必须的，不是可选的。
#
# 用法：
#   run-full-test-parallel.sh              跑一轮（被测版本 = cnb/develop 最新 SHA）
#   run-full-test-parallel.sh --dry-run    只做前置检查
#   run-full-test-parallel.sh --js-only    只跑前端 + 桌面壳
#   run-full-test-parallel.sh --backend-only 只跑后端
#
# 退出码：0 全绿 / 1 有红点 / 2 跑不起来 / 3 跳过（拿不到锁）
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
REPO="/opt/Octop-electron"
WORKTREE="/opt/octop-nightly/fulltest-worktree"
UPSTREAM_REMOTE="cnb"
UPSTREAM_REF="cnb/develop"
PINNED_SHA="${PINNED_SHA:-}"
STATE_DIR="/opt/octop-nightly/state"
LOG_DIR="/opt/octop-nightly/logs"
REPORT_DIR="/opt/octop-nightly/reports"
MODEL_HOME="/opt/octop-nightly/model-home"
LOCK_FILE="/opt/octop-nightly/.full-test.lock"
ENV_FILE="${OCTOP_FULLTEST_ENV:-/opt/octop-nightly/fulltest.env}"
SHARED_MINIMAX="/opt/envctl/shared.d/minimax.conf"

MODEL_PROVIDER="${TEST_MODEL_PROVIDER:-minimax}"
MODEL_ID="${TEST_MODEL_ID:-MiniMax-M3.1-Flash-Preview}"
MODEL_BASE_URL="${TEST_MODEL_BASE_URL:-https://api.minimaxi.com/v1}"

TEST_JOBS="${TEST_JOBS:-5}"                # pytest 的 xdist 进程数
VITEST_WORKERS="${VITEST_WORKERS:-2}"      # vitest 的 worker 数
TEST_TIMEOUT="${TEST_TIMEOUT:-7200}"
TEST_LLM_TIMEOUT="${TEST_LLM_TIMEOUT:-600}"

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="/root"
export UV_CACHE_DIR="${UV_CACHE_DIR:-/root/.cache/uv}"
UV=""
for cand in /root/.pyenv/versions/*/bin/uv /root/.local/bin/uv /usr/local/bin/uv /usr/bin/uv; do
    if [ -x "$cand" ]; then UV="$cand"; break; fi
done

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] parallel-full-test: $*"; }
die() { log "前置检查失败：$*"; exit 2; }

DRY_RUN=0
BACKEND_ONLY=0
JS_ONLY=0
case "${1:-}" in
    --dry-run) DRY_RUN=1 ;;
    --backend-only) BACKEND_ONLY=1 ;;
    --js-only) JS_ONLY=1 ;;
esac

# ── 凭据：共享层是唯一真源 ─────────────────────────────────────────────────
if [ -r "$SHARED_MINIMAX" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$SHARED_MINIMAX"
    set +a
    log "已加载共享层凭据：$SHARED_MINIMAX"
else
    log "WARN：读不到 $SHARED_MINIMAX，模型凭据只能来自 $ENV_FILE"
fi
if [ -r "$ENV_FILE" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
    log "已加载覆盖文件：$ENV_FILE"
fi
export TEST_MODEL_REF="${TEST_MODEL_REF:-${TEST_MODEL_PROVIDER:-$MODEL_PROVIDER}/${TEST_MODEL_ID:-$MODEL_ID}}"
export TEST_MODEL_BASE_URL="${TEST_MODEL_BASE_URL:-$MODEL_BASE_URL}"
export TEST_MODEL_API_KEY="${TEST_MODEL_API_KEY:-${MINIMAX_API_KEY:-}}"
export TEST_JOBS TEST_TIMEOUT TEST_LLM_TIMEOUT
export OCTOP_HOME="$MODEL_HOME"

mkdir -p "$STATE_DIR" "$LOG_DIR" "$REPORT_DIR" "$MODEL_HOME" 2>/dev/null || die "建目录失败"

# ── 守卫 1：防重叠（与 02:00 nightly 共用这把锁）────────────────────────────
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "另一轮全量测试正在跑（nightly 或手工轮次），本轮跳过（不排队）"
    exit 3
fi

[ -n "$UV" ] || die "找不到 uv 二进制"
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || die "$REPO 不是 git 工作树"

# ── 取被测版本 ───────────────────────────────────────────────────────────────
cd "$REPO" || die "cd $REPO 失败"
if [ -n "$PINNED_SHA" ]; then
    TARGET_SHA="$PINNED_SHA"
    log "按 PINNED_SHA 钉死被测版本：$TARGET_SHA"
else
    UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
    log "拉取 $UPSTREAM_REMOTE $UPSTREAM_BRANCH ……"
    git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" --quiet || log "WARN：fetch 失败，用本地 ref 继续"
    TARGET_SHA="$(git rev-parse --verify "$UPSTREAM_REF^{commit}" 2>/dev/null)" || die "解析不了 $UPSTREAM_REF"
fi
git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null || die "SHA 不在本地对象库：$TARGET_SHA"
log "被测版本=$TARGET_SHA（$(git log -1 --format='%h %ad %s' --date=short "$TARGET_SHA")）"

# ── 铺工作树 ────────────────────────────────────────────────────────────────
if [ -e "$WORKTREE/.git" ]; then
    git -C "$WORKTREE" checkout --detach --force "$TARGET_SHA" >/dev/null 2>&1
    git -C "$WORKTREE" reset --hard "$TARGET_SHA" >/dev/null 2>&1
    git -C "$WORKTREE" clean -fdq >/dev/null 2>&1
else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$REPO" worktree add --detach "$WORKTREE" "$TARGET_SHA" >/dev/null 2>&1 || die "建工作树失败"
fi
RUNNER="$WORKTREE/utils/linux_full_test_llm_review.py"
[ -f "$RUNNER" ] || die "测试脚本不存在：$RUNNER（被测版本里没有 utils/）"

# ── 依赖 ────────────────────────────────────────────────────────────────────
if [ ! -x "$WORKTREE/.venv/bin/python" ]; then
    log "工作树没有 .venv，执行 uv sync --frozen ……"
    ( cd "$WORKTREE" && "$UV" sync --frozen ) || die "工作树依赖装不上"
fi
"$UV" pip install --python "$WORKTREE/.venv/bin/python" ruff==0.15.20 mypy==2.1.0 >/dev/null 2>&1 \
    || log "WARN：钉版本的门禁工具没装上，继续用 .venv 里现有的版本"
PYTHON="$WORKTREE/.venv/bin/python"
[ -x "$PYTHON" ] || die "解释器不存在：$PYTHON"
"$PYTHON" -c "import pytest, octop" 2>/dev/null || die "$PYTHON 里没有 pytest/octop"

# ── 工具链 ──────────────────────────────────────────────────────────────────
NODE_BIN_DIR=""
for d in $(ls -d /root/.nvm/versions/node/v*/bin 2>/dev/null | sort -Vr); do
    [ -x "$d/node" ] && [ -x "$d/pnpm" ] || continue
    v="$("$d/node" -v 2>/dev/null | tr -d 'v')"
    if printf '%s\n%s\n' "22.6" "$v" | sort -V -C; then NODE_BIN_DIR="$d"; break; fi
done

# ── 模型预检（不可用就只跑测试，不烧额度）──────────────────────────────────
LLM_PRECHECK="ok"
if [ -z "$TEST_MODEL_API_KEY" ]; then
    log "WARN：没有模型凭据（TEST_MODEL_API_KEY / MINIMAX_API_KEY 都空）——本轮不做 LLM 复核"
    LLM_PRECHECK="down"
elif [ "${SKIP_LLM_PRECHECK:-}" != "1" ]; then
    PRECHECK_BODY="$(mktemp)"
    if curl -sS --max-time 30 -o "$PRECHECK_BODY" \
        -X POST "${TEST_MODEL_BASE_URL%/}/chat/completions" \
        -H "Authorization: Bearer $TEST_MODEL_API_KEY" \
        -H "Content-Type: application/json" \
        -d "{\"model\": \"${TEST_MODEL_ID:-${TEST_MODEL_REF#*/}}\", \"messages\": [{\"role\": \"user\", \"content\": \"ping\"}], \"max_tokens\": 1}"; then
        if grep -qE 'rate_limit_error|"error"' "$PRECHECK_BODY" 2>/dev/null; then
            LLM_PRECHECK="down"
            log "WARN：复核模型预检失败（$(head -c 200 "$PRECHECK_BODY")）——本轮跳过 LLM 复核"
        else
            log "复核模型预检通过"
        fi
    else
        LLM_PRECHECK="down"
        log "WARN：复核模型连不上，本轮跳过 LLM 复核"
    fi
    rm -f "$PRECHECK_BODY"
fi
LLM_REVIEW_ARGS=""
[ "$LLM_PRECHECK" = "down" ] && LLM_REVIEW_ARGS="--test-only"

if [ "$DRY_RUN" = "1" ]; then
    log "--dry-run：前置检查通过"
    log "  被测版本=$TARGET_SHA node=${NODE_BIN_DIR:-无} pytest -n $TEST_JOBS vitest --maxWorkers $VITEST_WORKERS"
    exit 0
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
rm -rf "$WORKTREE/utils/.test-reports/sandbox" 2>/dev/null || true
STAGE_TSV="$LOG_DIR/stages-$STAMP.tsv"
: > "$STAGE_TSV"
RUN_LOG="$LOG_DIR/parallel-full-test-$STAMP.log"

# ── 阶段函数（并发跑的三个组共用）───────────────────────────────────────────
stage_summary() {
    case "$1" in
        fe-test) grep -E "Test Files|Tests  " "$2" | tail -2 | tr '\n' ' ' ;;
        desktop-test) grep -E "^# (tests|pass|fail) " "$2" | tail -3 | tr '\n' ' ' ;;
        *) tail -n 3 "$2" | tr '\n' ' ' ;;
    esac | cut -c1-300
}

run_stage() {
    # run_stage <id> <显示名> <工作目录> <命令...>
    local id="$1" name="$2" dir="$3"; shift 3
    local logf="$LOG_DIR/$STAMP-$id.log"
    local t0=$SECONDS
    log "▶ $id ($name)"
    ( cd "$dir" && "$@" ) >"$logf" 2>&1
    local rc=$?
    local dur=$((SECONDS - t0))
    local summary; summary="$(stage_summary "$id" "$logf")"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$rc" "$dur" "$logf" "$summary" "" >> "$STAGE_TSV"
    if [ "$rc" -eq 0 ]; then
        log "✔ $id ok（${dur}s）${summary:+ — $summary}"
    else
        log "✘ $id FAILED rc=$rc（${dur}s）${summary:+ — $summary}"
        tail -n 15 "$logf" | sed 's/^/    | /'
    fi
}

# 依赖按锁文件 hash 决定要不要重装（hash 没变就复用现成的 node_modules）
prep_deps() {
    local dir="$1" lock="$2" marker="$3" cmd="$4"
    local hash; hash="$(sha256sum "$lock" 2>/dev/null | cut -d' ' -f1)"
    if [ -d "$dir/node_modules" ] && [ "$(cat "$marker" 2>/dev/null)" = "$hash" ]; then
        log "依赖未变（$(basename "$lock") hash 一致），复用现成的 node_modules"
        return 0
    fi
    log "依赖有变化，执行 $cmd ……"
    ( cd "$dir" && eval "$cmd" ) >>"$LOG_DIR/$STAMP-deps.log" 2>&1 || { log "✘ 依赖安装失败：$dir"; return 1; }
    echo "$hash" > "$marker"
    return 0
}

# ══ 组 A：后端（pytest 已经在自己内部用 -n 并行）════════════════════════════
BACKEND_PID=""
if [ "$JS_ONLY" != "1" ]; then
    log "组 A（后端）：pytest -n $TEST_JOBS + 门禁 + LLM 复核 —— 拉起"
    (
        cd "$WORKTREE" && "$PYTHON" "$RUNNER" --no-sync \
            --timeout "$TEST_TIMEOUT" --llm-timeout "$TEST_LLM_TIMEOUT" --jobs "$TEST_JOBS" \
            $LLM_REVIEW_ARGS
    ) >"$LOG_DIR/$STAMP-backend.log" 2>&1 &
    BACKEND_PID=$!
fi

# ══ 组 B：前端 dashboard ════════════════════════════════════════════════════
FE_PID=""
if [ "$BACKEND_ONLY" != "1" ]; then
    DASH_DIR="$WORKTREE/dashboard"
    if [ -z "$NODE_BIN_DIR" ] || [ ! -f "$DASH_DIR/package-lock.json" ]; then
        log "组 B（前端）跳过：没有可用的 node/pnpm 或没有 package-lock.json"
    else
        (
            set +e
            export PATH="$NODE_BIN_DIR:$PATH"
            cd "$DASH_DIR" || exit 1
            if [ -d node_modules ] && [ "$(cat "$STATE_DIR/dashboard-deps.hash" 2>/dev/null)" \
                 = "$(sha256sum package-lock.json | cut -d' ' -f1)" ]; then
                echo "依赖未变，复用 node_modules"
            else
                npm ci --no-audit --no-fund || exit 1
                sha256sum package-lock.json | cut -d' ' -f1 > "$STATE_DIR/dashboard-deps.hash"
            fi
            npx tsc -b > "$LOG_DIR/$STAMP-fe-typecheck.log" 2>&1
            echo "typecheck rc=$?"
            npm test -- --maxWorkers="$VITEST_WORKERS" > "$LOG_DIR/$STAMP-fe-test.log" 2>&1
            echo "vitest rc=$?"
            exit 0
        ) >"$LOG_DIR/$STAMP-group-b.log" 2>&1 &
        FE_PID=$!
    fi
fi

# ══ 组 C：桌面壳 desktop/src ════════════════════════════════════════════════
DESK_PID=""
if [ "$BACKEND_ONLY" != "1" ]; then
    DESK_DIR="$WORKTREE/desktop/src"
    if [ -z "$NODE_BIN_DIR" ] || [ ! -f "$DESK_DIR/pnpm-lock.yaml" ]; then
        log "组 C（桌面壳）跳过：没有可用的 node/pnpm 或没有 pnpm-lock.yaml"
    else
        (
            set +e
            export PATH="$NODE_BIN_DIR:$PATH"
            cd "$DESK_DIR" || exit 1
            if [ -d node_modules ] && [ "$(cat "$STATE_DIR/desktop-deps.hash" 2>/dev/null)" \
                 = "$(sha256sum pnpm-lock.yaml | cut -d' ' -f1)" ]; then
                echo "依赖未变，复用 node_modules"
            else
                pnpm install --frozen-lockfile || exit 1
                sha256sum pnpm-lock.yaml | cut -d' ' -f1 > "$STATE_DIR/desktop-deps.hash"
            fi
            pnpm run typecheck > "$LOG_DIR/$STAMP-desktop-typecheck.log" 2>&1
            echo "typecheck rc=$?"
            pnpm run test > "$LOG_DIR/$STAMP-desktop-test.log" 2>&1
            echo "test rc=$?"
            exit 0
        ) >"$LOG_DIR/$STAMP-group-c.log" 2>&1 &
        DESK_PID=$!
    fi
fi

log "三组已拉起：backend=${BACKEND_PID:-跳过} fe=${FE_PID:-跳过} desktop=${DESK_PID:-跳过}"

# ── 等三组都结束 ────────────────────────────────────────────────────────────
[ -n "$BACKEND_PID" ] && wait "$BACKEND_PID"
[ -n "$FE_PID" ] && wait "$FE_PID"
[ -n "$DESK_PID" ] && wait "$DESK_PID"
log "三组全部结束"

# ── 收集阶段结果 ────────────────────────────────────────────────────────────
# collect_stage <id> <组日志> <阶段日志>
#   退出码从组日志里取（组脚本自己打印 "typecheck rc=N" / "vitest rc=N" …），
#   摘要从阶段日志里取。两处分开是因为组日志里才有退出码。
collect_stage() {
    local id="$1" grp="$2" logf="$3"
    [ -f "$logf" ] || { log "阶段 $id 没有日志，跳过"; return 0; }
    local rc; rc="$(grep -aoE '(typecheck|vitest|test) rc=[0-9]+' "$grp" 2>/dev/null \
        | tail -1 | grep -oE '[0-9]+$')"
    [ -z "$rc" ] && rc=1
    local dur; dur="$(wc -c <"$logf" | tr -d ' ')"
    local summary; summary="$(stage_summary "$id" "$logf")"
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$rc" "$dur" "$logf" "$summary" "" >> "$STAGE_TSV"
    log "阶段 $id → rc=$rc ${summary:+— $summary}"
}
if [ "$JS_ONLY" != "1" ]; then
    collect_stage "fe-typecheck" "$LOG_DIR/$STAMP-group-b.log" "$LOG_DIR/$STAMP-fe-typecheck.log"
    collect_stage "fe-test" "$LOG_DIR/$STAMP-group-b.log" "$LOG_DIR/$STAMP-fe-test.log"
    collect_stage "desktop-typecheck" "$LOG_DIR/$STAMP-group-c.log" "$LOG_DIR/$STAMP-desktop-typecheck.log"
    collect_stage "desktop-test" "$LOG_DIR/$STAMP-group-c.log" "$LOG_DIR/$STAMP-desktop-test.log"
fi

# 后端结论：取后端脚本写的最新一份报告 json（字段 "final"）
BACKEND_CONCLUSION="skipped"
BACKEND_RC=0
if [ "$JS_ONLY" != "1" ]; then
    LATEST_REPORT="$(ls -t "$WORKTREE"/utils/.test-reports/report-*.json 2>/dev/null | head -1)"
    if [ -n "$LATEST_REPORT" ]; then
        BACKEND_FINAL="$(python3 -c "
import json,sys
d=json.load(open(sys.argv[1]))
print(d.get('final','error'))
" "$LATEST_REPORT" 2>/dev/null || echo error)"
        case "$BACKEND_FINAL" in
            pass) BACKEND_CONCLUSION="pass"; BACKEND_RC=0 ;;
            fail) BACKEND_CONCLUSION="fail"; BACKEND_RC=1 ;;
            *) BACKEND_CONCLUSION="error"; BACKEND_RC=2 ;;
        esac
    else
        BACKEND_CONCLUSION="error"
        BACKEND_RC=2
    fi
    log "后端结论：$BACKEND_CONCLUSION（报告 $LATEST_REPORT）"
fi

# ── 前端 / 桌面壳阶段的 LLM 复核 ────────────────────────────────────────────
JS_REVIEW_FILE="$LOG_DIR/$STAMP-js-review.md"
if [ "$LLM_PRECHECK" = "ok" ] && [ "$BACKEND_ONLY" != "1" ] && [ -s "$STAGE_TSV" ]; then
    export NIGHTLY_BRANCH="detached"
    export NIGHTLY_COMMIT="$TARGET_SHA"
    "$PYTHON" "$SCRIPT_DIR/review_js_stages.py" \
        --worktree "$WORKTREE" --tsv "$STAGE_TSV" --out "$JS_REVIEW_FILE" \
        --llm-timeout "$TEST_LLM_TIMEOUT" 2>&1 | sed 's/^/[full-test] /'
fi

# ── 归档产物 ────────────────────────────────────────────────────────────────
for f in "$WORKTREE"/utils/.test-reports/report-*.md; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$STAMP.md"
done
for f in "$WORKTREE"/utils/.test-reports/report-*.json; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$STAMP.json"
done
echo "$TARGET_SHA" > "$STATE_DIR/last-tested-rev"

SUMMARY_MD="$REPORT_DIR/summary-$STAMP.md"
{
    echo "# Octop 并行全量测试汇总（后端 + 前端 + 桌面壳）"
    echo
    echo "- 时间：$(date '+%Y-%m-%d %H:%M:%S')"
    echo "- 被测版本：$TARGET_SHA"
    echo "- 调度：后端 / 前端 / 桌面壳 三组并发"
    echo "- 后端结论：**$BACKEND_CONCLUSION**（报告 report-$STAMP.md）"
    echo
    echo "## 前端 / 桌面壳阶段"
    echo
    echo "| 阶段 | 退出码 | 摘要 |"
    echo "|---|---|---|"
    while IFS=$'\t' read -r id rc dur logf summary skipnote; do
        [ -z "$id" ] && continue
        printf '| %s | %s | %s %s |\n' "$id" "$rc" "${summary:-（无摘要）}" "${skipnote:+（$skipnote）}"
    done < "$STAGE_TSV"
    if [ -s "$JS_REVIEW_FILE" ]; then
        echo
        echo "## LLM 复核（前端 / 桌面壳）"
        echo
        cat "$JS_REVIEW_FILE"
    fi
} > "$SUMMARY_MD"
log "汇总报告：$SUMMARY_MD"

# ── 退出码 ──────────────────────────────────────────────────────────────────
FINAL_RC=0
case "$BACKEND_CONCLUSION" in
    pass) ;;
    skipped) ;;
    fail) FINAL_RC=1 ;;
    *) FINAL_RC=2 ;;
esac
while IFS=$'\t' read -r id rc dur logf summary skipnote; do
    [ -z "$id" ] && continue
    if [ "$rc" != "0" ] && [ -z "$skipnote" ]; then FINAL_RC=1; fi
done < "$STAGE_TSV"

case "$FINAL_RC" in
    0) log "结论：全绿（后端 + 前端 + 桌面壳）" ;;
    1) log "结论：有红点 —— 见 $SUMMARY_MD" ;;
    2) log "结论：跑不起来" ;;
esac
log "结束 $(date '+%Y-%m-%d %H:%M:%S')"
exit "$FINAL_RC"
