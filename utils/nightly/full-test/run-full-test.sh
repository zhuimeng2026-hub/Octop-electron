#!/usr/bin/env bash
#
# run-full-test.sh —— Octop 全量测试 + LLM 复核 nightly（crond 入口层）
#
# 调度：系统 crond，每天 02:00。
#   为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#   7 天自动过期。系统 crond 独立于任何会话，机器离线/崩溃也照常触发。
#   crontab 里那一行的删除方法见本文件末尾「删除这行」。
#
# 真正干活的是被测仓库里的 utils/linux_full_test_llm_review.py
# （二开新增，见 utils/README.md）：环境预检 → ruff / ruff format --check /
# mypy / 全量 pytest -m "not live" → 拿默认模型复核测试结果 → 出报告。
# 本脚本只做 crond 环境适配、版本钉死、前置守卫与产物归档，不重复实现测试逻辑。
#
# ── 覆盖范围 ───────────────────────────────────────────────────────────────
# 后端：上游脚本负责（ruff / mypy / pytest / LLM 复核）。
# 前端 dashboard/ 与 Electron 桌面壳 desktop/src/：本脚本追加，用的是 **CI 里
# 同一批命令**（.github/workflows/ci.yml 的 dashboard job、octop-desktop.yml 的
# pnpm typecheck/test），它们在 ubuntu runner 上已验证可跑；本机是 Linux，
# 同样能跑。**不含 vite build**——那是产出 src/octop/dashboard/ 产物的动作，
# 按 docs/deployment-boundary.md 归前端环境，本机只做只读校验。
# 桌面壳 Go 侧：**不再测**。desktop/src 已从 Wails v3(Go) 换成 Electron(TS)，
# 那批 .go 文件是旧壳遗留、正在清理，测它没有信号价值。
#
# ── 为什么要固定被测版本 ───────────────────────────────────────────────────
# 每一晚在**独立工作树**里 checkout 到 cnb/develop 的最新 SHA 再跑，主工作树
# （/opt/Octop-electron，有并发会话在改代码）不参与，nightly 不会被拖下水。
# 上游出新版会**自动**跟随 cnb/develop；想钉死某个版本就在 PINNED_SHA 写死 SHA。
#
# 前置守卫（对应 CLAUDE.md 对 crontab 的硬要求）：
#   1. 防重叠：flock 拿不到锁就直接退出，不排队、不把机器打满
#   2. 依赖先行：工作树里 uv sync --frozen 失败就不跑（跑一半再炸更浪费）
#   3. 模型可用：复核模型解析不出来就不跑（否则出一份没有结论的报告）
#   4. 凭据自持：密钥从共享层 /opt/envctl/shared.d/minimax.conf 取，
#      脚本自己 source，不依赖登录 shell 的环境变量
#
# 用法：
#   run-full-test.sh              跑一轮
#   run-full-test.sh --dry-run    只做前置检查（不跑 pytest / 不调模型）
#   run-full-test.sh --backend-only   只跑后端（跳过前端与桌面壳阶段）
#   run-full-test.sh --js-only        只跑前端与桌面壳（跳过后端 pytest）
#
# 退出码：0 = 全绿且复核未点出真回归；1 = 有失败或复核判定有真回归；
#         2 = 跑不起来（环境 / 依赖 / 模型不可用）；3 = 跳过（拿不到锁）。
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
REPO="/opt/Octop-electron"                 # 只用来 fetch / 取对象，不在这里跑测试
WORKTREE="/opt/octop-nightly/fulltest-worktree"   # 真正跑测试的 checkout
UPSTREAM_REMOTE="cnb"
UPSTREAM_REF="cnb/develop"
PINNED_SHA="${PINNED_SHA:-}"               # 非空 = 测这个 SHA，不跟随上游
STATE_DIR="/opt/octop-nightly/state"
LOG_DIR="/opt/octop-nightly/logs"
REPORT_DIR="/opt/octop-nightly/reports"     # 每晚报告的归档目录
MODEL_HOME="/opt/octop-nightly/model-home" # 复核用的空 OCTOP_HOME，不碰真实数据目录
LOCK_FILE="/opt/octop-nightly/.full-test.lock"
ENV_FILE="${OCTOP_FULLTEST_ENV:-/opt/octop-nightly/fulltest.env}"
SHARED_MINIMAX="/opt/envctl/shared.d/minimax.conf"

# 复核模型：MiniMax M3.1 Flash，走 OpenAI 兼容端点。
# ⚠ 本机 /root/.octop 里的 active_model 是 minimax-anthropic/MiniMax-M2.7，
#   base_url 是 Anthropic 风格的 .../anthropic —— 本脚本走 OpenAI 兼容的
#   /chat/completions，直接用它会 404。所以必须显式覆盖成 /v1 端点。
MODEL_PROVIDER="${TEST_MODEL_PROVIDER:-minimax}"
MODEL_ID="${TEST_MODEL_ID:-MiniMax-M3.1-Flash-Preview}"
MODEL_BASE_URL="${TEST_MODEL_BASE_URL:-https://api.minimaxi.com/v1}"

# pytest 并行进程数：12 核机器，留一半给别的任务。
TEST_JOBS="${TEST_JOBS:-6}"
TEST_TIMEOUT="${TEST_TIMEOUT:-7200}"        # pytest 超时（秒）
TEST_LLM_TIMEOUT="${TEST_LLM_TIMEOUT:-600}" # 复核调用超时（秒）

# crond 的环境比交互 shell 干净得多：git / curl / timeout / flock 都在这里。
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="/root"
export UV_CACHE_DIR="${UV_CACHE_DIR:-/root/.cache/uv}"
# uv 是 pyenv shim 时在 cron 下解析不到，只认真二进制。
UV=""
for cand in /root/.pyenv/versions/*/bin/uv /root/.local/bin/uv /usr/local/bin/uv /usr/bin/uv; do
    if [ -x "$cand" ]; then UV="$cand"; break; fi
done

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] full-test: $*"; }
die() { log "前置检查失败：$*"; exit 2; }

DRY_RUN=0
BACKEND_ONLY=0
JS_ONLY=0
case "${1:-}" in
    --dry-run) DRY_RUN=1 ;;
    --backend-only) BACKEND_ONLY=1 ;;
    --js-only) JS_ONLY=1 ;;
esac

# ── 凭据：共享层是唯一真源，脚本自己 source ─────────────────────────────────
# 共享层里是 MINIMAX_API_KEY；本脚本要的是 TEST_MODEL_API_KEY。
# 轮换时只改 /opt/envctl/shared.d/minimax.conf，这里自动跟上。
if [ -r "$SHARED_MINIMAX" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$SHARED_MINIMAX"
    set +a
    log "已加载共享层凭据：$SHARED_MINIMAX"
else
    log "WARN：读不到 $SHARED_MINIMAX，模型凭据只能来自 $ENV_FILE"
fi
# 本机专用覆盖（可覆盖模型 / 凭据 / 参数），内容不进仓库。
if [ -r "$ENV_FILE" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
    log "已加载覆盖文件：$ENV_FILE"
fi

export TEST_MODEL_REF="${TEST_MODEL_REF:-${TEST_MODEL_PROVIDER:-$MODEL_PROVIDER}/${TEST_MODEL_ID:-$MODEL_ID}}"
# env 文件里的同名变量优先（上面 MODEL_* 只是默认值）
export TEST_MODEL_BASE_URL="${TEST_MODEL_BASE_URL:-$MODEL_BASE_URL}"
export TEST_MODEL_API_KEY="${TEST_MODEL_API_KEY:-${MINIMAX_API_KEY:-}}"
export TEST_JOBS TEST_TIMEOUT TEST_LLM_TIMEOUT
# 复核用的 Octop 数据目录：给一个空的，绝不让脚本去开真实数据目录的库
# （open_cli_services 可能触发迁移）。有覆盖就走覆盖分支，不碰库。
export OCTOP_HOME="$MODEL_HOME"

mkdir -p "$STATE_DIR" "$LOG_DIR" "$REPORT_DIR" "$MODEL_HOME" 2>/dev/null || die "建目录失败"

# ── 守卫 1：防重叠 ───────────────────────────────────────────────────────────
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "上一轮 nightly 还在跑，本轮跳过（不排队）"
    exit 3
fi

[ -n "$UV" ] || die "找不到 uv 二进制（pyenv 版本目录 / /root/.local/bin / /usr/local/bin 都没有）"
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || die "$REPO 不是 git 工作树"

# ── 取被测版本 ───────────────────────────────────────────────────────────────
cd "$REPO" || die "cd $REPO 失败"
if [ -n "$PINNED_SHA" ]; then
    TARGET_SHA="$PINNED_SHA"
    log "按 PINNED_SHA 钉死被测版本：$TARGET_SHA"
else
    # 远端 ref 名不带 remote 前缀：cnb/develop 在远端叫 develop。
    UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
    log "拉取 $UPSTREAM_REMOTE $UPSTREAM_BRANCH ……"
    if ! git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" --quiet; then
        log "WARN：fetch $UPSTREAM_REMOTE $UPSTREAM_BRANCH 失败，用本地已有的 ref 继续"
    fi
    TARGET_SHA="$(git rev-parse --verify "$UPSTREAM_REF^{commit}" 2>/dev/null)" \
        || die "解析不了 $UPSTREAM_REF"
fi
git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null || die "SHA 不在本地对象库：$TARGET_SHA"
log "被测版本=$TARGET_SHA（$(git log -1 --format='%h %ad %s' --date=short "$TARGET_SHA")）"

# ── 把工作树铺到被测版本 ─────────────────────────────────────────────────────
if [ -e "$WORKTREE/.git" ]; then
    git -C "$WORKTREE" checkout --detach --force "$TARGET_SHA" >/dev/null 2>&1
    git -C "$WORKTREE" reset --hard "$TARGET_SHA" >/dev/null 2>&1
    # 只清未跟踪文件；utils/.test-reports/ 与 node_modules/ 在 .gitignore 里，
    # 不会被删掉（历史报告与已装好的依赖要留着复用）
    git -C "$WORKTREE" clean -fdq >/dev/null 2>&1
else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$REPO" worktree add --detach "$WORKTREE" "$TARGET_SHA" >/dev/null 2>&1 \
        || die "建工作树失败：$WORKTREE"
fi
RUNNER="$WORKTREE/utils/linux_full_test_llm_review.py"
[ -f "$RUNNER" ] || die "测试脚本不存在：$RUNNER（被测版本里没有 utils/）"

# ── 守卫 2：依赖先行 ─────────────────────────────────────────────────────────
# 工作树没有 .venv，第一次跑要装一遍。锁文件里的构件走 files.pythonhosted.org
# 直连（本机实测可达），所以这里不覆盖索引源。
if [ ! -x "$WORKTREE/.venv/bin/python" ]; then
    log "工作树没有 .venv，执行 uv sync --frozen ……"
    ( cd "$WORKTREE" && "$UV" sync --frozen ) \
        || die "工作树依赖装不上（$WORKTREE）"
fi
# 门禁工具版本钉住，跟 CI 一致（否则工具升级会凭空多出红点）。
"$UV" pip install --python "$WORKTREE/.venv/bin/python" \
    ruff==0.15.20 mypy==2.1.0 >/dev/null 2>&1 \
    || log "WARN：钉版本的门禁工具没装上，继续用 .venv 里现有的版本"
PYTHON="$WORKTREE/.venv/bin/python"
[ -x "$PYTHON" ] || die "解释器不存在：$PYTHON"
"$PYTHON" -c "import pytest, octop" 2>/dev/null || die "$PYTHON 里没有 pytest/octop"

# ── 守卫 3：模型必须可用（否则出来的是一份没有结论的报告）────────────────────
if [ -z "$TEST_MODEL_API_KEY" ]; then
    die "没有模型凭据（TEST_MODEL_API_KEY / MINIMAX_API_KEY 都是空）"
fi
log "复核模型：$TEST_MODEL_REF（$TEST_MODEL_BASE_URL）"

# 额度/可用性预检：撞过 2056（Token Plan 用量上限）才知道，每次白等 30s +
# 退避重试。预检 30s 一次请求，打不通就把 LLM 复核整段标记为跳过，
# 不让它影响退出码 —— 测试门禁是硬结论，复核只是附加意见。
if [ "${SKIP_LLM_PRECHECK:-}" != "1" ]; then
    PRECHECK_BODY=$(mktemp)
    if curl -sS --max-time 30 -o "$PRECHECK_BODY" \
        -X POST "${TEST_MODEL_BASE_URL%/}/chat/completions" \
        -H "Authorization: Bearer $TEST_MODEL_API_KEY" \
        -H "Content-Type: application/json" \
        -d "{\"model\": \"${TEST_MODEL_ID:-${TEST_MODEL_REF#*/}}\", \"messages\": [{\"role\": \"user\", \"content\": \"ping\"}], \"max_tokens\": 1}"; then
        if grep -qE 'rate_limit_error|"error"' "$PRECHECK_BODY" 2>/dev/null; then
            LLM_PRECHECK=down
            log "WARN：复核模型预检失败（$(head -c 200 "$PRECHECK_BODY")）—— 本轮跳过 LLM 复核"
        else
            LLM_PRECHECK=ok
            log "复核模型预检通过"
        fi
    else
        LLM_PRECHECK=down
        log "WARN：复核模型连不上，本轮跳过 LLM 复核"
    fi
    # 只有「不可用」才降级成 --test-only（跳过复核）；可用时必须真的去复核。
    if [ "$LLM_PRECHECK" = "down" ]; then
        LLM_REVIEW_ARGS="--test-only"
    else
        LLM_REVIEW_ARGS=""
    fi
    rm -f "$PRECHECK_BODY"
fi

if [ "$DRY_RUN" = "1" ]; then
    log "--dry-run：前置检查通过，不跑测试也不调模型"
    exit 0
fi

STAMP="$(date +%Y%m%d-%H%M%S)"

# 沙箱每晚清空：脚本自己只 mkdir 不清，带着上一晚的 HOME/OCTOP_HOME 跑，
# 同一段代码今晚可能因为残留状态红一次、昨晚绿 —— 那种红点没有信号价值。
rm -rf "$WORKTREE/utils/.test-reports/sandbox" 2>/dev/null || true

RUN_LOG="$LOG_DIR/full-test-$STAMP.log"

# ── 阶段收集（前端 / 桌面壳）────────────────────────────────────────────────
# 阶段结果写成 TSV：id / 退出码 / 用时 / 日志 / 摘要 / 跳过说明
STAGE_TSV="$LOG_DIR/stages-$STAMP.tsv"
: > "$STAGE_TSV"

stage_summary() {
    # 不同工具的结论行格式不一样，各自挑一行能代表结论的。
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
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$id" "$rc" "$dur" "$logf" "$summary" "" >> "$STAGE_TSV"
    if [ "$rc" -eq 0 ]; then
        log "✔ $id ok（${dur}s）${summary:+ — $summary}"
    else
        log "✘ $id FAILED rc=$rc（${dur}s）${summary:+ — $summary}"
        tail -n 15 "$logf" | sed 's/^/    | /'
    fi
    return 0
}

# ── Node / pnpm / Go 工具链 ─────────────────────────────────────────────────
# 桌面壳 engines 要求 node >= 22.6、pnpm >= 12；选一个**带 pnpm** 的 nvm 版本。
NODE_BIN_DIR=""
for d in $(ls -d /root/.nvm/versions/node/v*/bin 2>/dev/null | sort -Vr); do
    [ -x "$d/node" ] && [ -x "$d/pnpm" ] || continue
    v="$("$d/node" -v 2>/dev/null | tr -d 'v')"
    if printf '%s\n%s\n' "22.6" "$v" | sort -V -C; then NODE_BIN_DIR="$d"; break; fi
done
[ -n "$NODE_BIN_DIR" ] && export PATH="$NODE_BIN_DIR:$PATH"

# ── 跑 ──────────────────────────────────────────────────────────────────────
BACKEND_CONCLUSION="skipped"
if [ "$JS_ONLY" != "1" ]; then
    log "开始：后端全量门禁 + LLM 复核（pytest 并行 $TEST_JOBS 进程，超时 ${TEST_TIMEOUT}s）"
    log "日志：$RUN_LOG"
    ( cd "$WORKTREE" && "$PYTHON" "$RUNNER" --no-sync \
        --timeout "$TEST_TIMEOUT" --llm-timeout "$TEST_LLM_TIMEOUT" --jobs "$TEST_JOBS" \
        $LLM_REVIEW_ARGS ) \
        2>&1 | tee -a "$RUN_LOG"
    BACKEND_RC="${PIPESTATUS[0]}"
    case "$BACKEND_RC" in
        0) BACKEND_CONCLUSION="pass" ;;
        1) BACKEND_CONCLUSION="fail" ;;
        *) BACKEND_CONCLUSION="error" ;;
    esac
    log "后端结论：$BACKEND_CONCLUSION"
else
    log "--js-only：跳过后端门禁，只跑前端与桌面壳"
fi

# ── 前端 dashboard/ 与 Electron 桌面壳 desktop/src/ ─────────────────────────
# 与 CI 同一批命令（ci.yml 的 dashboard job / octop-desktop.yml 的 pnpm 段）。
# **不跑 vite build**：那是产出 src/octop/dashboard/ 产物的动作，按
# docs/deployment-boundary.md 归前端环境，本机只做只读校验。
JS_RC=0
if [ "$BACKEND_ONLY" != "1" ]; then
    DASH_DIR="$WORKTREE/dashboard"
    DESKTOP_DIR="$WORKTREE/desktop/src"

    if [ -z "$NODE_BIN_DIR" ]; then
        log "WARN：找不到带 pnpm 且 node>=22.6 的 nvm 版本，跳过前端与桌面壳阶段"
    else
        log "node=$("$NODE_BIN_DIR/node" -v) pnpm=$(cd "$DESKTOP_DIR" 2>/dev/null && "$NODE_BIN_DIR/pnpm" -v 2>/dev/null || echo '?')"

        # 依赖按锁文件 hash 决定要不要重装：hash 没变就复用现成的 node_modules。
        prep_deps() {
            local dir="$1" lock="$2" marker="$3" cmd="$4"
            local hash; hash="$(sha256sum "$lock" 2>/dev/null | cut -d' ' -f1)"
            if [ -d "$dir/node_modules" ] && [ "$(cat "$marker" 2>/dev/null)" = "$hash" ]; then
                log "依赖未变（$lock hash 一致），复用现成的 node_modules"
                return 0
            fi
            log "依赖有变化，执行 $cmd ……"
            ( cd "$dir" && eval "$cmd" ) >>"$LOG_DIR/$STAMP-deps.log" 2>&1 \
                || { log "✘ 依赖安装失败：$dir"; return 1; }
            echo "$hash" > "$marker"
            return 0
        }

        if [ -f "$DASH_DIR/package-lock.json" ]; then
            if prep_deps "$DASH_DIR" "$DASH_DIR/package-lock.json" \
                "$STATE_DIR/dashboard-deps.hash" "npm ci --no-audit --no-fund"; then
                run_stage "fe-typecheck" "dashboard tsc -b" "$DASH_DIR" \
                    "$NODE_BIN_DIR/npx" tsc -b
                run_stage "fe-test" "dashboard vitest" "$DASH_DIR" \
                    "$NODE_BIN_DIR/npm" test
            else
                JS_RC=1
            fi
        else
            log "被测版本里没有 dashboard/package-lock.json，跳过前端阶段"
        fi

        if [ -f "$DESKTOP_DIR/pnpm-lock.yaml" ]; then
            if prep_deps "$DESKTOP_DIR" "$DESKTOP_DIR/pnpm-lock.yaml" \
                "$STATE_DIR/desktop-deps.hash" "pnpm install --frozen-lockfile"; then
                run_stage "desktop-typecheck" "desktop tsc --noEmit" "$DESKTOP_DIR" \
                    "$NODE_BIN_DIR/pnpm" run typecheck
                run_stage "desktop-test" "desktop node --test" "$DESKTOP_DIR" \
                    "$NODE_BIN_DIR/pnpm" run test
            else
                JS_RC=1
            fi
        else
            log "被测版本里没有 desktop/src/pnpm-lock.yaml，跳过桌面壳阶段"
        fi
    fi
fi

# ── 前端 / 桌面壳阶段的 LLM 复核 ─────────────────────────────────────────────
# 复用上游脚本自己的模型解析与提示词（review_js_stages.py 动态加载它）。
JS_REVIEW_FILE="$LOG_DIR/$STAMP-js-review.md"
if [ "${LLM_PRECHECK:-ok}" != "down" ] && [ "$BACKEND_ONLY" != "1" ] && [ -s "$STAGE_TSV" ]; then
    export NIGHTLY_BRANCH="$(git -C "$WORKTREE" rev-parse --abbrev-ref HEAD 2>/dev/null || echo detached)"
    export NIGHTLY_COMMIT="$TARGET_SHA"
    "$PYTHON" "$SCRIPT_DIR/review_js_stages.py" \
        --worktree "$WORKTREE" --tsv "$STAGE_TSV" --out "$JS_REVIEW_FILE" \
        --llm-timeout "$TEST_LLM_TIMEOUT" 2>&1 | sed 's/^/[full-test] /'
fi

# ── 归档产物 ─────────────────────────────────────────────────────────────────
# 报告落在工作树里（utils/.test-reports/），复制一份到归档目录，方便按日期找。
for f in "$WORKTREE"/utils/.test-reports/report-*.md; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$STAMP.md"
done
for f in "$WORKTREE"/utils/.test-reports/report-*.json; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$STAMP.json"
done
ln -sfn "$WORKTREE/utils/.test-reports" "$REPORT_DIR/latest" 2>/dev/null || true
echo "$TARGET_SHA" > "$STATE_DIR/last-tested-rev"

# ── 合并报告：后端结论 + 前端/桌面壳阶段表 + 复核 ───────────────────────────
SUMMARY_MD="$REPORT_DIR/summary-$STAMP.md"
{
    echo "# Octop nightly 汇总（后端 + 前端 + 桌面壳）"
    echo
    echo "- 时间：$(date '+%Y-%m-%d %H:%M:%S')"
    echo "- 被测版本：$TARGET_SHA"
    if [ "$BACKEND_CONCLUSION" = "skipped" ]; then
        echo "- 后端结论：skipped（本轮未跑后端）"
    else
        echo "- 后端结论：**$BACKEND_CONCLUSION**（报告 report-$STAMP.md）"
    fi
    if [ "$BACKEND_ONLY" != "1" ]; then
        echo
        echo "## 前端 / 桌面壳阶段"
        echo
        echo "| 阶段 | 退出码 | 用时 | 摘要 |"
        echo "|---|---|---|---|"
        while IFS=$'\t' read -r id rc dur logf summary skipnote; do
            [ -z "$id" ] && continue
            printf '| %s | %s | %ss | %s %s |\n' "$id" "$rc" "$dur" \
                "${summary:-（无摘要）}" "${skipnote:+（$skipnote）}"
        done < "$STAGE_TSV"
        if [ -s "$JS_REVIEW_FILE" ]; then
            echo
            echo "## LLM 复核（前端 / 桌面壳）"
            echo
            cat "$JS_REVIEW_FILE"
        fi
    fi
} > "$SUMMARY_MD"
log "汇总报告：$SUMMARY_MD"

# ── 日志留存 ─────────────────────────────────────────────────────────────────
# 每晚的 pytest 日志可能有几十 MB，留 14 天，够回看就行。
find "$WORKTREE/utils/.test-reports" -maxdepth 1 -type f -mtime +14 -delete 2>/dev/null || true
find "$LOG_DIR" -maxdepth 1 -type f -name 'full-test-*.log' -mtime +14 -delete 2>/dev/null || true

# ── 退出码 ───────────────────────────────────────────────────────────────────
FINAL_RC=0
case "$BACKEND_CONCLUSION" in
    pass) ;;
    skipped) ;;
    fail) FINAL_RC=1 ;;
    *) FINAL_RC=2 ;;
esac
if [ "$JS_RC" != "0" ]; then
    FINAL_RC=1
fi
# 前端/桌面壳阶段里只要有红点就算失败（跳过的不算）
while IFS=$'\t' read -r id rc dur logf summary skipnote; do
    [ -z "$id" ] && continue
    if [ "$rc" != "0" ] && [ -z "$skipnote" ]; then
        FINAL_RC=1
    fi
done < "$STAGE_TSV"

case "$FINAL_RC" in
    0) log "结论：全绿（后端 + 前端 + 桌面壳），复核未点出真回归" ;;
    1) log "结论：有红点 —— 见 $SUMMARY_MD" ;;
    2) log "结论：跑不起来（环境 / 依赖 / 模型不可用）" ;;
esac
log "结束 $(date '+%Y-%m-%d %H:%M:%S')"
exit "$FINAL_RC"

# 删除这行（crontab）：
#   crontab -l | grep -v 'run-from-develop.sh' | crontab -
# 本脚本由启动器 utils/nightly/run-from-develop.sh 从 cnb/develop 的工作树里调起：
#   0 2 * * * /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest \
#     utils/nightly/full-test/run-full-test.sh >> /opt/octop-nightly/logs/cron.log 2>&1
