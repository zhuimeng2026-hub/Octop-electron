#!/usr/bin/env bash
#
# run-full-test.sh —— Octop 全量测试 + LLM 复核 nightly（crond 入口层）
#
# 调度：系统 crond，每天 00:30。
#   为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#   系统 crond 独立于交互会话。
#
# 真正干活的是被测仓库里的 utils/linux_full_test_llm_review.py：环境预检 → ruff /
# ruff format --check / mypy / 全量 pytest -m "not live" → 出报告。
# LLM 只在测试失败后做可选分析，不影响测试退出码。
# 本脚本只做 crond 环境适配、版本钉死、前置守卫与产物归档，不重复实现测试逻辑。
#
# ── 覆盖范围 ───────────────────────────────────────────────────────────────
# 后端：Python runner 执行 ruff / mypy / pytest。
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
# 用法：run-full-test.sh [--full|--backend-only|--js-only|--dry-run] [--emit-gate <路径>]
# 退出码：0 = 所选检查通过或预检完成；1 = 检查失败；2 = 运行阻塞；3 = 已有一轮在跑。
#
# ⚠ 退出码 0 **不**证明「完整模式 + 通过」。--dry-run、--backend-only、--js-only
#   通过时同样是 0，失败/阻塞时 last-tested-rev 也照样会被写。夜间推进 main 的
#   判据不是这个退出码，而是 --emit-gate 写出的 gate-<run_id>.json 四件套
#   （run_id / 被测 SHA / scope=full / conclusion=pass），由
#   utils/nightly/orchestrate/gate.py 核验。
# =============================================================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
FULLTEST_HOME="${OCTOP_FULLTEST_HOME:-/opt/octop-nightly}"
REPO="${OCTOP_REPO:-/opt/Octop-electron}"                 # 只用来 fetch / 取对象，不在这里跑测试
WORKTREE="$FULLTEST_HOME/fulltest-worktree"   # 真正跑测试的 checkout
UPSTREAM_REMOTE="cnb"
UPSTREAM_REF="cnb/develop"
PINNED_SHA="${OCTOP_JOB_SHA:-${PINNED_SHA:-}}" # 启动器传入；独立运行可用 PINNED_SHA
STATE_DIR="$FULLTEST_HOME/state"
LOG_DIR="$FULLTEST_HOME/logs"
REPORT_DIR="$FULLTEST_HOME/reports"     # 每晚报告的归档目录
MODEL_HOME="$FULLTEST_HOME/model-home" # 复核用的空 OCTOP_HOME，不碰真实数据目录
LOCK_FILE="$FULLTEST_HOME/.full-test.lock"
ENV_FILE="${OCTOP_FULLTEST_ENV:-$FULLTEST_HOME/fulltest.env}"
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
UV="${OCTOP_UV:-}"
if [ -z "$UV" ]; then
    for cand in /root/.pyenv/versions/*/bin/uv /root/.local/bin/uv /usr/local/bin/uv /usr/bin/uv; do
        if [ -x "$cand" ]; then UV="$cand"; break; fi
    done
fi

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] full-test: $*"; }
die() { log "前置检查失败：$*"; exit 2; }

DRY_RUN=0
BACKEND_ONLY=0
JS_ONLY=0
FULL=0
EMIT_GATE=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        --backend-only) BACKEND_ONLY=1 ;;
        --js-only) JS_ONLY=1 ;;
        --full) FULL=1 ;;
        --emit-gate)
            [ "$#" -ge 2 ] || { echo "--emit-gate 需要一个路径" >&2; exit 2; }
            EMIT_GATE="$2"; shift ;;
        --emit-gate=*) EMIT_GATE="${1#--emit-gate=}" ;;
        *) echo "未知参数：$1" >&2; exit 2 ;;
    esac
    shift
done
[ "$BACKEND_ONLY" = 0 ] || [ "$JS_ONLY" = 0 ] || { echo "不能同时指定 --backend-only 与 --js-only" >&2; exit 2; }
if [ "$FULL" = 1 ] && { [ "$BACKEND_ONLY" = 1 ] || [ "$JS_ONLY" = 1 ]; }; then
    echo "--full 不能与 --backend-only / --js-only 同用" >&2; exit 2
fi
if [ -n "$EMIT_GATE" ]; then
    case "$EMIT_GATE" in /*) ;; *) EMIT_GATE="$PWD/$EMIT_GATE" ;; esac
fi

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

# ── 守卫 2：发布验证时段 ─────────────────────────────────────────────────────
# 全量测试单轮峰值约 11 GB（pytest -n 6 六个 worker），发布前的双轮验证
# （BASELINE + CANDIDATE）会连跑两轮。这类批量验证必须压在 00:00–05:00 的
# 非工作时段；白天跑会和常驻服务抢内存，2026-12-01 就这样把机器推到了
# 零余量、swap 打满。
# 默认只告警不拦截（临时排查确实可能需要白天跑），要强制拦截设
# OCTOP_NIGHTLY_STRICT_WINDOW=1。
# 时段外想跑，最好用 crond 排到夜里，而不是在交互会话里直接起。
HOUR="$(date +%-H)"
if [ "$HOUR" -ge 5 ]; then
    if [ "${OCTOP_NIGHTLY_STRICT_WINDOW:-0}" = "1" ]; then
        die "发布验证时段守卫：当前 $(date '+%H:%M') 不在 00:00–05:00 内，已拦截（OCTOP_NIGHTLY_STRICT_WINDOW=1）"
    fi
    log "⚠ 时段告警：当前 $(date '+%H:%M') 不在 00:00–05:00 的夜间窗口内。"
    log "⚠ 全量测试单轮峰值约 11 GB，白天跑会与常驻服务抢内存（见 docs/nightly-jobs.md §3.4）。"
    log "⚠ 批量验证请用 crond 排到夜里；确需白天跑，本次放行。"
fi

if [ "$JS_ONLY" != "1" ]; then
    [ -n "$UV" ] || die "找不到 uv 二进制（设置 OCTOP_UV 或安装 uv）"
fi
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || die "$REPO 不是 git 工作树"

# ── 取被测版本 ───────────────────────────────────────────────────────────────
cd "$REPO" || die "cd $REPO 失败"
if [ -z "$PINNED_SHA" ] && [[ "$SCRIPT_DIR" == */launcher-fulltest/utils/nightly/full-test ]]; then
    PINNED_SHA="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || die "无法从 launcher-fulltest 确认 SHA"
fi
if [ -n "$PINNED_SHA" ]; then
    TARGET_SHA="$(git rev-parse --verify "$PINNED_SHA^{commit}" 2>/dev/null)" || die "PINNED_SHA 不是有效 commit：$PINNED_SHA"
    log "按 PINNED_SHA 钉死被测版本：$TARGET_SHA"
else
    # 远端 ref 名不带 remote 前缀：cnb/develop 在远端叫 develop。
    UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
    log "拉取 $UPSTREAM_REMOTE $UPSTREAM_BRANCH ……"
    git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" --quiet || die "fetch $UPSTREAM_REMOTE $UPSTREAM_BRANCH 失败"
    TARGET_SHA="$(git rev-parse --verify "$UPSTREAM_REF^{commit}" 2>/dev/null)" \
        || die "解析不了 $UPSTREAM_REF"
fi
git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null || die "SHA 不在本地对象库：$TARGET_SHA"
log "被测版本=$TARGET_SHA（$(git log -1 --format='%h %ad %s' --date=short "$TARGET_SHA")）"

# ── 把工作树铺到被测版本 ─────────────────────────────────────────────────────
if [ -e "$WORKTREE/.git" ]; then
    git -C "$WORKTREE" checkout --detach --force "$TARGET_SHA" >/dev/null 2>&1 || die "工作树 checkout 失败：$WORKTREE"
    git -C "$WORKTREE" reset --hard "$TARGET_SHA" >/dev/null 2>&1 || die "工作树 reset 失败：$WORKTREE"
    # 只清未跟踪文件；utils/.test-reports/ 与 node_modules/ 在 .gitignore 里，
    # 不会被删掉（历史报告与已装好的依赖要留着复用）
    git -C "$WORKTREE" clean -fdq >/dev/null 2>&1 || die "工作树 clean 失败：$WORKTREE"
else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$REPO" worktree add --detach "$WORKTREE" "$TARGET_SHA" >/dev/null 2>&1 \
        || die "建工作树失败：$WORKTREE"
fi
ACTUAL_SHA="$(git -C "$WORKTREE" rev-parse HEAD 2>/dev/null)" || die "无法确认工作树版本"
[ "$ACTUAL_SHA" = "$TARGET_SHA" ] || die "工作树 SHA 不匹配：期望 $TARGET_SHA，实际 $ACTUAL_SHA"
RUNNER="$WORKTREE/utils/linux_full_test_llm_review.py"
if [ "$JS_ONLY" != "1" ]; then
    [ -f "$RUNNER" ] || die "测试脚本不存在：$RUNNER（被测版本里没有 utils/）"
fi

if [ "$JS_ONLY" != "1" ]; then
    # ── 守卫 2：依赖先行 ─────────────────────────────────────────────────────────
    # 工作树没有 .venv，第一次跑要装一遍。锁文件里的构件走 files.pythonhosted.org
    # 直连（本机实测可达），所以这里不覆盖索引源。
    [ -s "$WORKTREE/uv.lock" ] || die "被测版本缺少 uv.lock"
    LOCK_HASH="$(sha256sum "$WORKTREE/uv.lock" "$WORKTREE/pyproject.toml" | sha256sum | cut -d' ' -f1)" \
        || die "无法读取 Python 依赖清单"
    if [ ! -x "$WORKTREE/.venv/bin/python" ] || [ "$(cat "$STATE_DIR/python-lock.hash" 2>/dev/null)" != "$LOCK_HASH" ]; then
        log "Python 依赖缺失或锁文件变化，执行 uv sync --frozen ……"
        ( cd "$WORKTREE" && "$UV" sync --frozen ) \
            || die "工作树依赖装不上（$WORKTREE）"
        echo "$LOCK_HASH" > "$STATE_DIR/python-lock.hash"
    fi
    # 门禁工具版本钉住，跟 CI 一致（否则工具升级会凭空多出红点）。
    "$UV" pip install --python "$WORKTREE/.venv/bin/python" \
        ruff==0.15.20 mypy==2.1.0 >/dev/null 2>&1 \
        || die "门禁工具版本安装失败"
    PYTHON="$WORKTREE/.venv/bin/python"
    [ -x "$PYTHON" ] || die "解释器不存在：$PYTHON"
    "$PYTHON" -c "import pytest, octop" 2>/dev/null || die "$PYTHON 里没有 pytest/octop"
fi

# LLM failure analysis is optional and runs only after test stages finish.
if [ -z "$TEST_MODEL_API_KEY" ]; then
    log "没有模型凭据；跳过可选失败分析"
fi

# ── Node / pnpm 工具链 ─────────────────────────────────────────────────
# 桌面壳 engines 要求 node >= 22.6、pnpm >= 12；选一个**带 pnpm** 的 nvm 版本。
NODE_BIN_DIR="${OCTOP_NODE_BIN_DIR:-}"
if [ -n "$NODE_BIN_DIR" ]; then
    [ -x "$NODE_BIN_DIR/node" ] && [ -x "$NODE_BIN_DIR/pnpm" ] &&
        [ -x "$NODE_BIN_DIR/npm" ] && [ -x "$NODE_BIN_DIR/npx" ] || NODE_BIN_DIR=""
fi
for d in $(ls -d /root/.nvm/versions/node/v*/bin 2>/dev/null | sort -Vr); do
    [ -z "$NODE_BIN_DIR" ] || break
    [ -x "$d/node" ] && [ -x "$d/pnpm" ] && [ -x "$d/npm" ] && [ -x "$d/npx" ] || continue
    v="$("$d/node" -v 2>/dev/null | tr -d 'v')"
    if printf '%s\n%s\n' "22.6" "$v" | sort -V -C; then NODE_BIN_DIR="$d"; break; fi
done
[ -n "$NODE_BIN_DIR" ] && export PATH="$NODE_BIN_DIR:$PATH"

if [ "$DRY_RUN" = 1 ]; then
    if [ "$BACKEND_ONLY" != 1 ]; then
        [ -n "$NODE_BIN_DIR" ] || die "前端/桌面壳所需的 Node、npm 与 pnpm 不可用"
        [ -f "$WORKTREE/dashboard/package-lock.json" ] || die "被测版本缺少 dashboard/package-lock.json"
        [ -f "$WORKTREE/desktop/src/pnpm-lock.yaml" ] || die "被测版本缺少 desktop/src/pnpm-lock.yaml"
    fi
    log "--dry-run：前置检查通过，不跑测试也不调模型"
    RUN_ID="dryrun-$(date -u +%Y%m%dT%H%M%SZ)"
    RUN_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    # 预检通过也写门禁文件，但 scope=dry-run —— 编排器据此判「没有执行任何检查」，
    # 不会因为退出码 0 就放行。
    emit_gate "skipped"
    exit 0
fi

mkdir -p "$FULLTEST_HOME/run-reports" || die "无法创建报告根目录"
RUN_REPORT_DIR="$(mktemp -d "$FULLTEST_HOME/run-reports/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")" \
    || die "无法创建本轮报告目录"
RUN_ID="${RUN_REPORT_DIR##*/}"

RUN_LOG="$LOG_DIR/full-test-$RUN_ID.log"

# ── 本轮范围 ─────────────────────────────────────────────────────────────────
# scope 是门禁证据的一部分：--full 才算「完整范围」，其余都只是局部或预检。
if [ "$DRY_RUN" = 1 ]; then
    SCOPE="dry-run"
elif [ "$BACKEND_ONLY" = 1 ]; then
    SCOPE="backend"
elif [ "$JS_ONLY" = 1 ]; then
    SCOPE="js"
else
    SCOPE="full"
fi
RUN_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# ── 门禁证据 ─────────────────────────────────────────────────────────────────
# 结论只在**走到终点**时写；中途 die 掉时文件不存在，编排器据此判「证据缺失」
# 并拒绝推进 main，而不是让一个半截状态冒充通过。
# 真正的测试确认脚本，就在仓里：与测试脚本同版本，不存在「第二份口径」。
GATE_MODULE_DIR="${OCTOP_NIGHTLY_GATE_DIR:-$SCRIPT_DIR/../orchestrate}"
GATE_STATE_DIR="$LOG_DIR/gate-state-$RUN_ID"
mkdir -p "$GATE_STATE_DIR" 2>/dev/null || die "无法创建门禁状态目录：$GATE_STATE_DIR"
GATE_STAGE_FILE="$GATE_STATE_DIR/stages.tsv"
: > "$GATE_STAGE_FILE" || die "无法创建门禁阶段文件：$GATE_STAGE_FILE"

# gate_record_stage <id> <退出码> <用时秒> [摘要]
gate_record_stage() {
    local summary="${4:-}"
    summary="$(printf '%s' "$summary" | tr '\t\n' '  ' | cut -c1-300)"
    printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$summary" >> "$GATE_STAGE_FILE" \
        || log "WARN：门禁阶段写入失败（$1）"
}

# emit_gate <结论> —— 由 gate.py 负责序列化，口径只有一处实现
emit_gate() {
    [ -n "$EMIT_GATE" ] || return 0
    PYTHONPATH="$GATE_MODULE_DIR${PYTHONPATH:+:$PYTHONPATH}" \
        "$PYTHON" -m gate emit \
        --out "$EMIT_GATE" --run-id "$RUN_ID" --sha "$TARGET_SHA" --scope "$SCOPE" \
        --conclusion "$1" --target-ref "$UPSTREAM_REF" --started-at "$RUN_STARTED_AT" \
        --summary-path "${SUMMARY_MD:-}" --stages "$GATE_STAGE_FILE" \
        || log "WARN：门禁文件写入失败：$EMIT_GATE"
}

# ── 阶段收集（前端 / 桌面壳）────────────────────────────────────────────────
# 阶段结果写成 TSV：id / 退出码 / 用时 / UTC 开始结束 / 日志 / 摘要
STAGE_TSV="$LOG_DIR/stages-$RUN_ID.tsv"
: > "$STAGE_TSV" || die "无法创建阶段结果文件：$STAGE_TSV"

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
    local logf="$LOG_DIR/$RUN_ID-$id.log"
    local t0=$SECONDS started_at; started_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    log "▶ $id ($name)"
    ( cd "$dir" && "$@" ) >"$logf" 2>&1
    local rc=$?
    local dur=$((SECONDS - t0))
    local summary; summary="$(stage_summary "$id" "$logf")"
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
        "$id" "$rc" "$dur" "$started_at" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$logf" "$summary" >> "$STAGE_TSV" || die "阶段结果写入失败：$STAGE_TSV"
    if [ "$rc" -eq 0 ]; then
        log "✔ $id ok（${dur}s）${summary:+ — $summary}"
    else
        log "✘ $id FAILED rc=$rc（${dur}s）${summary:+ — $summary}"
        tail -n 15 "$logf" | sed 's/^/    | /'
    fi
    return 0
}

# ── 跑 ──────────────────────────────────────────────────────────────────────
BACKEND_CONCLUSION="skipped"
BACKEND_T0=$SECONDS
if [ "$JS_ONLY" != "1" ]; then
    log "开始：后端全量门禁（pytest 并行 $TEST_JOBS 进程，超时 ${TEST_TIMEOUT}s）"
    log "日志：$RUN_LOG"
    ( cd "$WORKTREE" && env -u TEST_MODEL_API_KEY -u MINIMAX_API_KEY -u TEST_MODEL_REF -u TEST_MODEL_BASE_URL -u OPENAI_API_KEY -u ANTHROPIC_API_KEY -u GEMINI_API_KEY OCTOP_TEST_REPORT_DIR="$RUN_REPORT_DIR" "$PYTHON" "$RUNNER" --test-only --no-sync \
        --timeout "$TEST_TIMEOUT" --llm-timeout "$TEST_LLM_TIMEOUT" --jobs "$TEST_JOBS" ) \
        2>&1 | tee -a "$RUN_LOG"
    BACKEND_RC="${PIPESTATUS[0]}"
    case "$BACKEND_RC" in
        0) BACKEND_CONCLUSION="pass" ;;
        1) BACKEND_CONCLUSION="fail" ;;
        *) BACKEND_CONCLUSION="error" ;;
    esac
    gate_record_stage "backend" "$BACKEND_RC" "$((SECONDS - BACKEND_T0))" "$BACKEND_CONCLUSION"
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

    if [ -z "$NODE_BIN_DIR" ] || [ ! -x "$NODE_BIN_DIR/node" ] || [ ! -x "$NODE_BIN_DIR/pnpm" ]; then
        log "前端/桌面壳所需的 Node 与 pnpm 不可用"
        JS_RC=2
    else
        log "node=$("$NODE_BIN_DIR/node" -v) pnpm=$(cd "$DESKTOP_DIR" 2>/dev/null && "$NODE_BIN_DIR/pnpm" -v 2>/dev/null || echo '?')"

        # 依赖按锁文件 hash 决定要不要重装：hash 没变就复用现成的 node_modules。
        prep_deps() {
            local dir="$1" lock="$2" marker="$3"
            shift 3
            local hash; hash="$(sha256sum "$lock" 2>/dev/null | cut -d' ' -f1)"
            [ -n "$hash" ] || { log "无法计算锁文件 hash：$lock"; return 1; }
            if [ -d "$dir/node_modules" ] && [ "$(cat "$marker" 2>/dev/null)" = "$hash" ]; then
                log "依赖未变（$lock hash 一致），复用现成的 node_modules"
                return 0
            fi
            log "依赖有变化，执行 $* ……"
            ( cd "$dir" && "$@" ) >>"$LOG_DIR/$RUN_ID-deps.log" 2>&1 \
                || { log "✘ 依赖安装失败：$dir"; return 1; }
            echo "$hash" > "$marker"
            return 0
        }

        if [ -d "$DASH_DIR" ] && [ -f "$DASH_DIR/package-lock.json" ]; then
            if prep_deps "$DASH_DIR" "$DASH_DIR/package-lock.json" \
                "$STATE_DIR/dashboard-$(basename "$WORKTREE")-deps.hash" "$NODE_BIN_DIR/npm" ci --no-audit --no-fund; then
                run_stage "fe-typecheck" "dashboard tsc -b" "$DASH_DIR" \
                    "$NODE_BIN_DIR/npx" tsc -b
                run_stage "fe-test" "dashboard vitest" "$DASH_DIR" \
                    "$NODE_BIN_DIR/npm" test
            else
                JS_RC=2
            fi
        else
            log "被测版本缺少 dashboard/package-lock.json"
            JS_RC=2
        fi

        if [ -d "$DESKTOP_DIR" ] && [ -f "$DESKTOP_DIR/pnpm-lock.yaml" ]; then
            if prep_deps "$DESKTOP_DIR" "$DESKTOP_DIR/pnpm-lock.yaml" \
                "$STATE_DIR/desktop-$(basename "$WORKTREE")-deps.hash" "$NODE_BIN_DIR/pnpm" install --frozen-lockfile; then
                run_stage "desktop-typecheck" "desktop tsc --noEmit" "$DESKTOP_DIR" \
                    "$NODE_BIN_DIR/pnpm" run typecheck
                run_stage "desktop-test" "desktop node --test" "$DESKTOP_DIR" \
                    "$NODE_BIN_DIR/pnpm" run test
            else
                JS_RC=2
            fi
        else
            log "被测版本缺少 desktop/src/pnpm-lock.yaml"
            JS_RC=2
        fi
    fi
fi

# 阶段结果同步进门禁证据（独立于 TSV：TSV 是给人看的，门禁是给机器判的）
while IFS=$'\t' read -r id rc dur _started _ended _logf summary; do
    [ -z "$id" ] && continue
    gate_record_stage "$id" "$rc" "$dur" "$summary"
done < "$STAGE_TSV"

if [ "$BACKEND_CONCLUSION" = "fail" ] && [ -n "$TEST_MODEL_API_KEY" ]; then
    ANALYSIS_DIR="$RUN_REPORT_DIR/backend-analysis"
    mkdir -p "$ANALYSIS_DIR"
    for logf in "$RUN_REPORT_DIR"/*pytest.log; do
        [ -f "$logf" ] && ln -sf "$logf" "$ANALYSIS_DIR/$(basename "$logf")"
    done
    env OCTOP_TEST_REPORT_DIR="$ANALYSIS_DIR" "$PYTHON" "$RUNNER" --review-only \
        --llm-timeout "$TEST_LLM_TIMEOUT" > "$LOG_DIR/$RUN_ID-backend-review.log" 2>&1 || true
fi

# ── 前端 / 桌面壳阶段的 LLM 复核 ─────────────────────────────────────────────
# 复用上游脚本自己的模型解析与提示词（review_js_stages.py 动态加载它）。
JS_REVIEW_FILE="$LOG_DIR/$RUN_ID-js-review.md"
STAGE_FAILURE=0
while IFS=$'\t' read -r id rc _; do
    [ -n "$id" ] && [ "$rc" != "0" ] && STAGE_FAILURE=1
done < "$STAGE_TSV"
if [ -n "$TEST_MODEL_API_KEY" ] && [ -x "${PYTHON:-/nonexistent}" ] && [ "$BACKEND_ONLY" != "1" ] && [ "$STAGE_FAILURE" = "1" ] && [ -s "$STAGE_TSV" ]; then
    export NIGHTLY_BRANCH="$(git -C "$WORKTREE" rev-parse --abbrev-ref HEAD 2>/dev/null || echo detached)"
    export NIGHTLY_COMMIT="$TARGET_SHA"
    "$PYTHON" "$WORKTREE/utils/nightly/full-test/review_js_stages.py" \
        --worktree "$WORKTREE" --tsv "$STAGE_TSV" --out "$JS_REVIEW_FILE" \
        --llm-timeout "$TEST_LLM_TIMEOUT" 2>&1 | sed 's/^/[full-test] /'
fi

# ── 归档产物 ─────────────────────────────────────────────────────────────────
# 只从本轮目录归档后端报告。
for f in "$RUN_REPORT_DIR"/report-*.md; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$RUN_ID.md" && break
done
for f in "$RUN_REPORT_DIR"/report-*.json; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$RUN_ID.json" && break
done
if [ "$BACKEND_CONCLUSION" = "pass" ] || [ "$BACKEND_CONCLUSION" = "fail" ]; then
    if ! [ -s "$REPORT_DIR/report-$RUN_ID.md" ] || ! "$PYTHON" -c '
import json
import sys

with open(sys.argv[1], encoding="utf-8") as report:
    result = json.load(report)
sys.exit(0 if (result.get("commit"), result.get("final")) == tuple(sys.argv[2:]) else 1)
' "$REPORT_DIR/report-$RUN_ID.json" "$TARGET_SHA" "$BACKEND_CONCLUSION"; then
        log "后端报告缺失，或 SHA、结论与本轮不符"
        BACKEND_CONCLUSION=error
    fi
fi
ln -sfn "$RUN_REPORT_DIR" "$REPORT_DIR/latest" 2>/dev/null || true

# ── 退出码 ───────────────────────────────────────────────────────────────────
FINAL_RC=0
case "$BACKEND_CONCLUSION" in
    pass) ;;
    skipped) ;;
    fail) FINAL_RC=1 ;;
    *) FINAL_RC=2 ;;
esac
[ "$JS_RC" = 2 ] && FINAL_RC=2
# 前端/桌面壳阶段里只要有红点就算失败（跳过的不算）
while IFS=$'\t' read -r id rc dur started ended logf summary; do
    [ -z "$id" ] && continue
    if [ "$rc" != "0" ] && [ "$FINAL_RC" != 2 ]; then
        FINAL_RC=1
    fi
done < "$STAGE_TSV"
if [ "$BACKEND_ONLY" != "1" ]; then
    STAGE_COUNT="$(wc -l < "$STAGE_TSV")"
    if [ "$STAGE_COUNT" -ne 4 ]; then
        log "所选前端/桌面阶段结果不完整：$STAGE_COUNT/4"
        FINAL_RC=2
    fi
fi

case "$FINAL_RC" in
    0) FINAL_STATUS=pass ;;
    1) FINAL_STATUS=fail ;;
    2) FINAL_STATUS=blocked ;;
esac

# ── 合并报告：后端结论 + 前端/桌面壳阶段表 + 复核 ───────────────────────────
SUMMARY_MD="$REPORT_DIR/summary-$RUN_ID.md"
{
    echo "# Octop nightly 汇总（后端 + 前端 + 桌面壳）"
    echo
    echo "- Run ID：$RUN_ID"
    echo "- 时间：$(date '+%Y-%m-%d %H:%M:%S')"
    echo "- 被测版本：$TARGET_SHA"
    echo "- 结论：**$FINAL_STATUS**"
    if [ "${FULL:-0}" = 1 ]; then
        echo "- 范围：Python 后端、Dashboard、Electron 桌面壳（--full，可作为发布门禁）"
    elif [ "$BACKEND_ONLY" = 1 ]; then
        echo "- 范围：Python 后端（--backend-only，**不可**作为发布门禁）"
    elif [ "$JS_ONLY" = 1 ]; then
        echo "- 范围：Dashboard、Electron 桌面壳（--js-only，**不可**作为发布门禁）"
    else
        echo "- 范围：Python 后端、Dashboard、Electron 桌面壳"
    fi
    if [ -n "$EMIT_GATE" ]; then
        echo "- 机器可读门禁：\`$EMIT_GATE\`"
    fi
    if [ "$BACKEND_CONCLUSION" = "skipped" ]; then
        echo "- 后端结论：skipped（本轮未跑后端）"
    else
        echo "- 后端结论：**$BACKEND_CONCLUSION**（报告 report-$RUN_ID.md）"
    fi
    if [ "$BACKEND_ONLY" != "1" ]; then
        echo
        echo "## 前端 / 桌面壳阶段"
        echo
        echo "| 阶段 | 退出码 | 开始时间 UTC | 结束时间 UTC | 用时 | 日志 | 摘要 |"
        echo "|---|---|---|---|---|---|---|"
        while IFS=$'\t' read -r id rc dur started ended logf summary; do
            [ -z "$id" ] && continue
            printf '| %s | %s | %s | %s | %ss | %s | %s |\n' "$id" "$rc" "$started" "$ended" "$dur" "$logf" "${summary:-（无摘要）}"
        done < "$STAGE_TSV"
        if [ -s "$JS_REVIEW_FILE" ]; then
            echo
            echo "## LLM 复核（前端 / 桌面壳）"
            echo
            cat "$JS_REVIEW_FILE"
        fi
    fi
} > "$SUMMARY_MD" || die "汇总报告写入失败：$SUMMARY_MD"
log "汇总报告：$SUMMARY_MD"
# last-tested-rev 只记「完整模式、全部通过」的那一版。
# 原行为是「只要不是阻塞就写」，于是失败的一轮也会把 SHA 写进去，
# 下游拿它当「上一版是绿的」来用——这是个会骗人的指针。
if [ "$SCOPE" = "full" ] && [ "$FINAL_RC" = 0 ]; then
    echo "$TARGET_SHA" > "$STATE_DIR/last-tested-rev"
else
    log "不更新 last-tested-rev（scope=$SCOPE，结论=$FINAL_STATUS）"
fi

# 门禁证据：结论已定，落盘。缺这个文件即「本轮不可信」。
emit_gate "$FINAL_STATUS"

# ── 日志留存 ─────────────────────────────────────────────────────────────────
# 每晚的 pytest 日志可能有几十 MB，留 14 天，够回看就行。
find "$FULLTEST_HOME/run-reports" -mindepth 1 -maxdepth 1 -type d \
    -name '[0-9]*T[0-9]*Z-??????' -mtime +14 -exec rm -rf -- {} + 2>/dev/null || true
find "$LOG_DIR" -maxdepth 1 -type f \
    \( -name 'full-test-*.log' -o -name '[0-9]*T[0-9]*Z-*' -o -name 'stages-[0-9]*T[0-9]*Z-*' \) \
    -mtime +14 -delete 2>/dev/null || true

case "$FINAL_RC" in
    0) log "结论：所选阶段全绿" ;;
    1) log "结论：所选阶段有失败 —— 见 $SUMMARY_MD" ;;
    2) log "结论：运行阻塞（环境、依赖或证据缺失）" ;;
esac
log "结束 $(date '+%Y-%m-%d %H:%M:%S')"
exit "$FINAL_RC"

# 本脚本由启动器 utils/nightly/run-from-develop.sh 从 cnb/develop 的工作树里调起：
#   30 0 * * * /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest \
#     utils/nightly/full-test/run-full-test.sh >> /opt/octop-nightly/logs/cron.log 2>&1
