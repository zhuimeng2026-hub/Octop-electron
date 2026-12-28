#!/usr/bin/env bash
#
# run-full-test.sh —— Octop 全量测试 + LLM 复核 nightly（crond 入口层）
#
# 调度：系统 crond，每天 00:30。
#   为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#   系统 crond 独立于交互会话。
#
# 真正干活的是被测仓库里的 scripts/linux_full_test_llm_review.py：环境预检 → ruff /
# ruff format --check / mypy / 全量 pytest -m "not live" → 出报告。
# LLM 只在测试失败后做可选诊断，不影响测试退出码。失败结果可交给受信任的修复处理器，处理器结论也不改写测试状态。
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
# 每一晚在**独立工作树**里 checkout 到 origin/develop 的最新 SHA 再跑，主工作树
# （/opt/Octop-electron，有并发会话在改代码）不参与，nightly 不会被拖下水。
# GitHub 是 develop 的合并入口；CNB 仅镜像 main/develop。想钉死某个版本就在 PINNED_SHA 写 SHA。
#
# 用法：run-full-test.sh [--full|--backend-only|--js-only|--dry-run] [--emit-gate <路径>]
# 退出码：0 = 所选检查通过或预检完成；1 = 检查失败；2 = 运行阻塞；3 = 已有一轮在跑。
#
# ⚠ 退出码 0 **不**证明「完整模式 + 通过」。--dry-run、--backend-only、--js-only
#   通过时同样是 0，失败/阻塞时 last-tested-rev 也照样会被写。夜间推进 main 的
#   判据不是这个退出码，而是 --emit-gate 写出的 gate-<run_id>.json 四件套
#   （run_id / 被测 SHA / scope=full / conclusion=pass），由
#   scripts/nightly/orchestrate/gate.py 核验。
# =============================================================================
set -uo pipefail

# cron 给子进程的 soft nofile 是 1024（systemd 默认），6 个 pytest worker 各开
# 大量文件时会在阈值边缘偶发 [Errno 24] Too many open files——2026-12-16
# octop_blender 那轮因此冒出 1049 个 setup 错误，全是同一原因，掩盖了真实结果。
# systemd drop-in 改不到这里：cron 会自己把子进程的 soft limit 重置回 1024
# （实测 `LimitNOFILE=65536:524288` 只作用于 cron 主进程）。所以由脚本自己抬。
# 先试 65536，拿不到就退到 hard limit；都失败也不致命——只是回到原来的风险。
if ulimit -n 65536 2>/dev/null; then
    :
else
    _hard="$(ulimit -Hn 2>/dev/null || echo '')"
    if [ -n "$_hard" ] && [ "$_hard" != "unlimited" ] && ulimit -n "$_hard" 2>/dev/null; then
        :
    fi
fi
unset _hard

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
FULLTEST_HOME="${OCTOP_FULLTEST_HOME:-/opt/octop-nightly}"
REPO="${OCTOP_REPO:-/opt/Octop-electron}"                 # 只用来 fetch / 取对象，不在这里跑测试
WORKTREE="$FULLTEST_HOME/fulltest-worktree"   # 真正跑测试的 checkout
UPSTREAM_REMOTE="${OCTOP_JOB_REMOTE:-origin}"
UPSTREAM_REF="${OCTOP_JOB_REF:-origin/develop}"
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
REMEDIATION_TIMEOUT="${OCTOP_NIGHTLY_REMEDIATION_TIMEOUT:-1800}" # 受信任的修复处理器最长运行时间
JS_TIMEOUT="${JS_TIMEOUT:-3600}"             # JS 类型检查 / 测试阶段超时（秒）
DEPS_TIMEOUT="${DEPS_TIMEOUT:-3600}"         # 前端依赖安装超时（秒）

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

log() { echo "[$(TZ=Asia/Shanghai date '+%Y-%m-%d %H:%M:%S %Z')] full-test: $*"; }

# 把通知正文推出去。飞书是主通道（应用消息要 Bearer token + JSON，纯文本
# webhook 发不进去）；OCTOP_NIGHTLY_WEBHOOK 若配了就顺带发一份。
# 发送器不在仓库里（与本机 fulltest.env 同处），缺它就只记日志，不阻断作业。
send_notice() {
    local file="$1"
    # 优先用仓库内随作业脚本分发的那份（reset 后自动存在），其次才是
    # FULLTEST_HOME 下的运行副本。两者都没有就只记日志，不阻断作业。
    local sender="${OCTOP_NIGHTLY_FEISHU_SENDER:-}"
    if [ -z "$sender" ]; then
        if [ -x "$SCRIPT_DIR/notify-feishu.py" ]; then
            sender="$SCRIPT_DIR/notify-feishu.py"
        elif [ -x "$FULLTEST_HOME/notify-feishu.py" ]; then
            sender="$FULLTEST_HOME/notify-feishu.py"
        fi
    fi
    local ok=0
    if [ -n "$sender" ] && [ -x "$sender" ] && command -v python3 >/dev/null 2>&1; then
        python3 -I "$sender" "$file" || log "飞书通知发送失败；正文保存在 $file"
        ok=1
    else
        log "找不到飞书发送器（$FULLTEST_HOME/notify-feishu.py），未推送"
    fi
    if [ -n "${OCTOP_NIGHTLY_WEBHOOK:-}" ] && command -v curl >/dev/null 2>&1; then
        curl -fsS --max-time 20 -X POST -H 'Content-Type: text/plain' \
            --data-binary "@$file" "$OCTOP_NIGHTLY_WEBHOOK" >/dev/null 2>&1 \
            || log "webhook 通知发送失败；正文保存在 $file"
    elif [ "$ok" = 0 ]; then
        log "未配置任何通知通道；正文保存在 $file"
    fi
}

RUN_ID="$(TZ=Asia/Shanghai date '+%Y%m%dT%H%M%S%z')-$RANDOM"
RUN_DATE="$(TZ=Asia/Shanghai date '+%F')"
TARGET_SHA="${OCTOP_JOB_SHA:-${PINNED_SHA:-}}"
# 本轮报告目录。默认在 $FULLTEST_HOME/run-reports/<run_id> 下；编排器会把它指到
# 自己的运行目录（OCTOP_RUN_REPORT_DIR），好让「这一轮的 run-state.json」有个
# 确定的位置——它读回的还是同一份 run-state.json，格式没有第二套。
RUN_REPORT_DIR="${OCTOP_RUN_REPORT_DIR:-$FULLTEST_HOME/run-reports/$RUN_ID}"
RUN_STATE="$RUN_REPORT_DIR/run-state.json"
write_run_state() {
    # dry-run 没有执行任何检查：不写运行记录。否则会留下一条 dryrun-* 的终态
    # 记录，参与当日门禁挑选（`gate_context.select_gate_state` 按 run_id 取
    # 最大者，且 `dryrun-` 的字典序排在真实时间戳之后），把真实那一轮盖住。
    [ "${DRY_RUN:-0}" = 1 ] && return 0
    local status="$1" sha="${2:-${TARGET_SHA:-}}" reason="${3:-}" tmp="$RUN_STATE.tmp" scope="Python backend, Dashboard, Electron desktop"
    [ "$BACKEND_ONLY" = 1 ] && scope="Python backend"
    [ "$JS_ONLY" = 1 ] && scope="Dashboard, Electron desktop"
    reason="${reason//\\/\\\\}"
    reason="${reason//\"/\\\"}"
    mkdir -p "$RUN_REPORT_DIR" 2>/dev/null || return 0
    printf '{"run_id":"%s","scheduled_date":"%s","timezone":"Asia/Shanghai","commit":"%s","scope":"%s","status":"%s","reason":"%s"}\n' \
        "$RUN_ID" "$RUN_DATE" "$sha" "$scope" "$status" "$reason" > "$tmp" && mv -f "$tmp" "$RUN_STATE"
}
RUN_COMPLETE=0
trap '[ "$RUN_COMPLETE" = 1 ] || [ ! -f "$RUN_STATE" ] || write_run_state blocked "${TARGET_SHA:-}" "脚本异常退出，结果证据不完整"' EXIT
BACKEND_ONLY=0
JS_ONLY=0
die() {
    local reason="$*" notice="$FULLTEST_HOME/run-reports/$RUN_ID/preflight-notification.txt"
    log "前置检查失败：$reason"
    write_run_state blocked "${TARGET_SHA:-}" "$reason"
    if [ "${DRY_RUN:-0}" != 1 ]; then
        mkdir -p "$(dirname "$notice")" 2>/dev/null || true
        {
            echo "Octop nightly test blocked"
            echo "run_id: $RUN_ID"
            echo "tested_commit: ${TARGET_SHA:-unknown}"
            echo "reason: $reason"
            echo "report: $RUN_STATE"
        } > "$notice"
        send_notice "$notice"
    fi
    RUN_COMPLETE=1
    exit 2
}

DRY_RUN=0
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

# ── 守卫 1：防重叠；launcher 持锁时沿用继承的 fd 9 ──────────────────────────
if [ "${OCTOP_JOB_LOCK_HELD:-0}" != 1 ]; then
    exec 9>"${OCTOP_JOB_LOCK_FILE:-$LOCK_FILE}" || die "拿不到锁文件 $LOCK_FILE"
    if ! flock -n 9; then
        log "上一轮 nightly 还在跑，本轮跳过（不排队）"
        exit 3
    fi
fi
[ "$DRY_RUN" = 1 ] || mkdir -p "$RUN_REPORT_DIR" || die "无法创建本轮状态目录"
[ "$DRY_RUN" = 1 ] || write_run_state running
command -v timeout >/dev/null 2>&1 || die "找不到 timeout 命令（JS 阶段和依赖安装需要它）"

# ── 守卫 2：发布验证时段 ─────────────────────────────────────────────────────
# 全量测试单轮峰值约 11 GB（pytest -n 6 六个 worker），发布前的双轮验证
# （BASELINE + CANDIDATE）会连跑两轮。这类批量验证必须压在 00:00–05:00 的
# 非工作时段；白天跑会和常驻服务抢内存，2026-12-01 就这样把机器推到了
# 零余量、swap 打满。
# 默认只告警不拦截（临时排查确实可能需要白天跑），要强制拦截设
# OCTOP_NIGHTLY_STRICT_WINDOW=1。
# 时段外想跑，最好用 crond 排到夜里，而不是在交互会话里直接起。
HOUR="$(TZ=Asia/Shanghai date +%-H)"
if [ "$HOUR" -ge 5 ]; then
    if [ "${OCTOP_NIGHTLY_STRICT_WINDOW:-0}" = "1" ]; then
        die "发布验证时段守卫：当前 $(TZ=Asia/Shanghai date '+%H:%M') 不在 00:00–05:00 内，已拦截（OCTOP_NIGHTLY_STRICT_WINDOW=1）"
    fi
    log "⚠ 时段告警：当前 $(TZ=Asia/Shanghai date '+%H:%M') 不在 00:00–05:00 的夜间窗口内。"
    log "⚠ 全量测试单轮峰值约 11 GB，白天跑会与常驻服务抢内存（见 docs/nightly-jobs.md §3.4）。"
    log "⚠ 批量验证请用 crond 排到夜里；确需白天跑，本次放行。"
fi

if [ "$JS_ONLY" != "1" ]; then
    [ -n "$UV" ] || die "找不到 uv 二进制（设置 OCTOP_UV 或安装 uv）"
fi
[ -d "$REPO/.git" ] || [ -f "$REPO/.git" ] || die "$REPO 不是 git 工作树"

# ── 取被测版本 ───────────────────────────────────────────────────────────────
cd "$REPO" || die "cd $REPO 失败"
if [ -z "$PINNED_SHA" ] && [[ "$SCRIPT_DIR" == */launcher-fulltest/scripts/nightly/full-test ]]; then
    PINNED_SHA="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || die "无法从 launcher-fulltest 确认 SHA"
fi
if [ -n "$PINNED_SHA" ]; then
    TARGET_SHA="$(git rev-parse --verify "$PINNED_SHA^{commit}" 2>/dev/null)" || die "PINNED_SHA 不是有效 commit：$PINNED_SHA"
    log "按 PINNED_SHA 钉死被测版本：$TARGET_SHA"
else
    # 远端 ref 名不带 remote 前缀：origin/develop 在远端叫 develop。
    UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
    log "拉取 $UPSTREAM_REMOTE $UPSTREAM_BRANCH ……"
    git fetch "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" --quiet || die "fetch $UPSTREAM_REMOTE $UPSTREAM_BRANCH 失败"
    TARGET_SHA="$(git rev-parse --verify "$UPSTREAM_REF^{commit}" 2>/dev/null)" \
        || die "解析不了 $UPSTREAM_REF"
fi
write_run_state running "$TARGET_SHA"
git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null || die "SHA 不在本地对象库：$TARGET_SHA"
log "被测版本=$TARGET_SHA（$(git log -1 --format='%h %ad %s' --date=short "$TARGET_SHA")）"

# ── 把工作树铺到被测版本 ─────────────────────────────────────────────────────
if [ -e "$WORKTREE/.git" ]; then
    git -C "$WORKTREE" checkout --detach --force "$TARGET_SHA" >/dev/null 2>&1 || die "工作树 checkout 失败：$WORKTREE"
    git -C "$WORKTREE" reset --hard "$TARGET_SHA" >/dev/null 2>&1 || die "工作树 reset 失败：$WORKTREE"
    # 只清未跟踪文件；scripts/.test-reports/ 与 node_modules/ 在 .gitignore 里，
    # 不会被删掉（历史报告与已装好的依赖要留着复用）
    git -C "$WORKTREE" clean -fdq >/dev/null 2>&1 || die "工作树 clean 失败：$WORKTREE"
else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$REPO" worktree add --detach "$WORKTREE" "$TARGET_SHA" >/dev/null 2>&1 \
        || die "建工作树失败：$WORKTREE"
fi
ACTUAL_SHA="$(git -C "$WORKTREE" rev-parse HEAD 2>/dev/null)" || die "无法确认工作树版本"
[ "$ACTUAL_SHA" = "$TARGET_SHA" ] || die "工作树 SHA 不匹配：期望 $TARGET_SHA，实际 $ACTUAL_SHA"
RUNNER="$WORKTREE/scripts/linux_full_test_llm_review.py"
if [ "$JS_ONLY" != "1" ]; then
    [ -f "$RUNNER" ] || die "测试脚本不存在：$RUNNER（被测版本里没有 scripts/）"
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

# ── 本轮范围 ─────────────────────────────────────────────────────────────────
# scope 是门禁证据的一部分：--full 才算「完整范围」，其余都只是局部或预检。
# dry-run 的 RUN_ID 也在这里改写：门禁文件的 run_id 要带 dryrun- 前缀，而
# 门禁状态目录按 RUN_ID 命名，两者必须一起定下来（顺序在门禁设置之前）。
if [ "$DRY_RUN" = 1 ]; then
    SCOPE="dry-run"
    RUN_ID="dryrun-$(date -u +%Y%m%dT%H%M%SZ)"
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
# gate.py 只用标准库；`--js-only` 模式不装后端依赖、PYTHON 没有赋值，给一个
# 系统解释器兜底（`${PYTHON:-…}` 在 set -u 下也不会因未定义变量中止脚本）。
emit_gate() {
    [ -n "$EMIT_GATE" ] || return 0
    PYTHONPATH="$GATE_MODULE_DIR${PYTHONPATH:+:$PYTHONPATH}" \
        "${PYTHON:-python3}" -m gate emit \
        --out "$EMIT_GATE" --run-id "$RUN_ID" --sha "$TARGET_SHA" --scope "$SCOPE" \
        --conclusion "$1" --target-ref "$UPSTREAM_REF" --started-at "$RUN_STARTED_AT" \
        --summary-path "${SUMMARY_MD:-}" --stages "$GATE_STAGE_FILE" \
        || log "WARN：门禁文件写入失败：$EMIT_GATE"
}

if [ "$DRY_RUN" = 1 ]; then
    if [ "$BACKEND_ONLY" != 1 ]; then
        [ -n "$NODE_BIN_DIR" ] || die "前端/桌面壳所需的 Node、npm 与 pnpm 不可用"
        [ -f "$WORKTREE/dashboard/package-lock.json" ] || die "被测版本缺少 dashboard/package-lock.json"
        [ -f "$WORKTREE/desktop/src/pnpm-lock.yaml" ] || die "被测版本缺少 desktop/src/pnpm-lock.yaml"
    fi
    log "--dry-run：前置检查通过，不跑测试也不调模型"
    # 预检通过也写门禁文件，但 scope=dry-run —— 编排器据此判「没有执行任何检查」，
    # 不会因为退出码 0 就放行。
    emit_gate "skipped"
    RUN_COMPLETE=1   # 预检是「跑完了」，别让 EXIT trap 记成 blocked
    exit 0
fi

mkdir -p "$FULLTEST_HOME/run-reports" || die "无法创建报告根目录"

RUN_LOG="$LOG_DIR/full-test-$RUN_ID.log"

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
    ( cd "$dir" && timeout --signal=TERM --kill-after=30 "$JS_TIMEOUT" "$@" ) >"$logf" 2>&1
    local rc=$?
    local dur=$((SECONDS - t0))
    local summary; summary="$(stage_summary "$id" "$logf")"
    if [ "$rc" = 124 ] || [ "$rc" = 137 ]; then summary="超过 ${JS_TIMEOUT}s 被终止${summary:+；$summary}"; fi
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
    ( cd "$WORKTREE" && env -u TEST_MODEL_API_KEY -u MINIMAX_API_KEY -u TEST_MODEL_REF -u TEST_MODEL_BASE_URL -u OPENAI_API_KEY -u ANTHROPIC_API_KEY -u GEMINI_API_KEY -u PYTEST_ADDOPTS -u TEST_PYTEST_ARGS OCTOP_TEST_REPORT_DIR="$RUN_REPORT_DIR" "$PYTHON" "$RUNNER" --test-only --scheduled --no-sync \
        --timeout "$TEST_TIMEOUT" --llm-timeout "$TEST_LLM_TIMEOUT" --jobs "$TEST_JOBS" ) \
        2>&1 | tee -a "$RUN_LOG"
    PIPE_RESULTS=("${PIPESTATUS[@]}")
    BACKEND_RC="${PIPE_RESULTS[0]}"
    if [ "${PIPE_RESULTS[1]:-0}" != 0 ]; then
        log "后端输出 tee 写入失败 rc=${PIPE_RESULTS[1]}，结果证据不完整"
        BACKEND_RC=2
    fi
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
            ( cd "$dir" && timeout --signal=TERM --kill-after=30 "$DEPS_TIMEOUT" "$@" ) >>"$LOG_DIR/$RUN_ID-deps.log" 2>&1 \
                || { log "✘ 依赖安装失败或超时（${DEPS_TIMEOUT}s）：$dir"; return 1; }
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

JS_REVIEW_FILE="$LOG_DIR/$RUN_ID-js-review.md"
# ── 归档产物 ─────────────────────────────────────────────────────────────────
# 只从本轮目录归档后端报告。
for f in "$RUN_REPORT_DIR"/report-*.md; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$RUN_ID.md" && break
done
for f in "$RUN_REPORT_DIR"/report-*.json; do
    [ -e "$f" ] && cp -f "$f" "$REPORT_DIR/report-$RUN_ID.json" && break
done
if [ "$BACKEND_CONCLUSION" != "skipped" ]; then
    case "$BACKEND_CONCLUSION" in
        pass) BACKEND_REPORT_FINAL=pass ;;
        fail) BACKEND_REPORT_FINAL=fail ;;
        *) BACKEND_REPORT_FINAL=blocked ;;
    esac
    if ! [ -s "$REPORT_DIR/report-$RUN_ID.md" ] || ! "$PYTHON" -c '
import json
import sys

with open(sys.argv[1], encoding="utf-8") as report:
    result = json.load(report)
sys.exit(0 if (result.get("commit"), result.get("final")) == tuple(sys.argv[2:]) else 1)
' "$REPORT_DIR/report-$RUN_ID.json" "$TARGET_SHA" "$BACKEND_REPORT_FINAL"; then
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
    if [ "$rc" = "124" ] || [ "$rc" = "137" ]; then
        FINAL_RC=2
    elif [ "$rc" != "0" ] && [ "$FINAL_RC" != 2 ]; then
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
        echo
        echo "可选 LLM 复核日志（独立文件，运行状态已先发布）：$JS_REVIEW_FILE"
    fi
} > "$SUMMARY_MD" || die "汇总报告写入失败：$SUMMARY_MD"
log "汇总报告：$SUMMARY_MD"
case "$FINAL_STATUS" in
    pass) RUN_REASON="所选阶段通过" ;;
    fail) RUN_REASON="一个或多个实际检查失败" ;;
    blocked) RUN_REASON="运行环境或结果证据不完整" ;;
esac
write_run_state "$FINAL_STATUS" "$TARGET_SHA" "$RUN_REASON"
RUN_COMPLETE=1

# Optional LLM calls run only after atomic terminal status and deterministic
# summary publication. Their failure cannot change the test result.
if [ "$BACKEND_CONCLUSION" = "fail" ] && [ -n "$TEST_MODEL_API_KEY" ]; then
    ANALYSIS_DIR="$RUN_REPORT_DIR/backend-analysis"
    mkdir -p "$ANALYSIS_DIR"
    for logf in "$RUN_REPORT_DIR"/*pytest.log; do
        [ -f "$logf" ] && ln -sf "$logf" "$ANALYSIS_DIR/$(basename "$logf")"
    done
    timeout --signal=TERM --kill-after=30 "$TEST_LLM_TIMEOUT" \
        env OCTOP_TEST_REPORT_DIR="$ANALYSIS_DIR" "$PYTHON" "$RUNNER" --review-only \
        --llm-timeout "$TEST_LLM_TIMEOUT" > "$LOG_DIR/$RUN_ID-backend-review.log" 2>&1 || true
fi

# Frontend / desktop review output is a separate diagnostic file.
STAGE_FAILURE=0
while IFS=$'\t' read -r id rc _; do
    [ -n "$id" ] && [ "$rc" != "0" ] && STAGE_FAILURE=1
done < "$STAGE_TSV"
if [ -n "$TEST_MODEL_API_KEY" ] && [ -x "${PYTHON:-/nonexistent}" ] && [ "$BACKEND_ONLY" != "1" ] && [ "$STAGE_FAILURE" = "1" ] && [ -s "$STAGE_TSV" ]; then
    export NIGHTLY_BRANCH="$(git -C "$WORKTREE" rev-parse --abbrev-ref HEAD 2>/dev/null || echo detached)"
    export NIGHTLY_COMMIT="$TARGET_SHA"
    timeout --signal=TERM --kill-after=30 "$TEST_LLM_TIMEOUT" \
        "$PYTHON" "$WORKTREE/scripts/nightly/full-test/review_js_stages.py" \
        --worktree "$WORKTREE" --tsv "$STAGE_TSV" --out "$JS_REVIEW_FILE" \
        --llm-timeout "$TEST_LLM_TIMEOUT" 2>&1 | sed 's/^/[full-test] /' || true
fi

# A trusted operator handler may take the immutable failure report and perform
# bounded remediation on its own branch. Its free-form output is never executed.
REMEDIATION_STATUS="not_needed"
if [ "$FINAL_RC" != 0 ]; then
    REMEDIATION_STATUS="needs_human"
    REMEDIATION_REASON="未配置受信任的夜间修复处理器"
    HANDLER="${OCTOP_NIGHTLY_REMEDIATION_HANDLER:-}"
    HANDLER_RESULT="$RUN_REPORT_DIR/remediation-handler-result.json"
    DISPATCH_RESULT="$RUN_REPORT_DIR/remediation-result.json"
    HANDLER_LOG="$LOG_DIR/$RUN_ID-remediation.log"
    REMEDIATION_HOME="$FULLTEST_HOME/remediation-home"

    if [ -z "$HANDLER" ]; then
        :
    elif [[ "$HANDLER" != /* ]] || [ ! -x "$HANDLER" ]; then
        REMEDIATION_REASON="修复处理器必须是可执行的绝对路径"
    else
        rm -f "$HANDLER_RESULT"
        mkdir -p "$REMEDIATION_HOME" "$FULLTEST_HOME/remediation-runs/$RUN_ID" \
            || die "无法创建隔离的修复工作目录"
        log "把失败报告交给受信任处理器：$HANDLER"
        if 9>&- timeout --signal=TERM --kill-after=30 "$REMEDIATION_TIMEOUT" \
            env -i PATH="$PATH" HOME="$REMEDIATION_HOME" \
                OCTOP_NIGHTLY_RUN_ID="$RUN_ID" \
                OCTOP_NIGHTLY_TARGET_SHA="$TARGET_SHA" \
                OCTOP_NIGHTLY_REPORT_DIR="$RUN_REPORT_DIR" \
                OCTOP_NIGHTLY_SUMMARY="$SUMMARY_MD" \
                OCTOP_NIGHTLY_HANDLER_RESULT="$HANDLER_RESULT" \
                OCTOP_NIGHTLY_REMEDIATION_FULLTEST_HOME="$FULLTEST_HOME/remediation-runs/$RUN_ID" \
                "$HANDLER" --repo "$REPO" --target-sha "$TARGET_SHA" \
                --report-dir "$RUN_REPORT_DIR" --result-file "$HANDLER_RESULT" \
            > "$HANDLER_LOG" 2>&1; then
            if [ -s "$HANDLER_RESULT" ] && command -v python3 >/dev/null 2>&1; then
                REMEDIATION_STATUS="$(python3 - "$HANDLER_RESULT" "$FULLTEST_HOME/remediation-runs/$RUN_ID" <<'PY'
import json
import os
import re
import sys
from pathlib import Path

with open(sys.argv[1], encoding="utf-8") as result_file:
    result = json.load(result_file)
status = result.get("status")
if status == "repair_candidate_ready":
    test_home = Path(sys.argv[2]).resolve(strict=True)
    report_path = Path(result.get("full_test_report", "")).resolve(strict=True)
    with report_path.open(encoding="utf-8") as report_file:
        test_state = json.load(report_file)
    valid = (
        isinstance(result.get("branch"), str)
        and re.fullmatch(r"codex/nightly-[A-Za-z0-9._/-]+", result["branch"]) is not None
        and type(result.get("pr_number")) is int
        and result["pr_number"] > 0
        and isinstance(result.get("commit"), str)
        and re.fullmatch(r"[0-9a-f]{40}", result["commit"]) is not None
        and isinstance(result.get("base_sha"), str)
        and re.fullmatch(r"[0-9a-f]{40}", result["base_sha"]) is not None
        and isinstance(result.get("pr_head_sha"), str)
        and re.fullmatch(r"[0-9a-f]{40}", result["pr_head_sha"]) is not None
        and result.get("full_test_status") == "pass"
        and report_path.is_file()
        and os.path.commonpath((str(test_home), str(report_path))) == str(test_home)
        and report_path.name == "run-state.json"
        and test_state.get("commit") == result.get("commit")
        and test_state.get("scope") == "Python backend, Dashboard, Electron desktop"
        and test_state.get("status") == "pass"
    )
    if not valid:
        raise SystemExit(1)
elif status not in {"needs_human", "blocked"}:
    raise SystemExit(1)
print(status)
PY
                )" || REMEDIATION_STATUS="needs_human"
                case "$REMEDIATION_STATUS" in
                    repair_candidate_ready) REMEDIATION_REASON="处理器已生成通过全量验证的修复候选" ;;
                    needs_human) REMEDIATION_REASON="处理器结果缺失、无效或要求人工判断" ;;
                    blocked) REMEDIATION_REASON="处理器报告阻塞，需人工检查" ;;
                esac
                if [ "$REMEDIATION_STATUS" = "repair_candidate_ready" ]; then
                    IFS=$'\t' read -r HANDLER_PR HANDLER_COMMIT HANDLER_BASE HANDLER_HEAD HANDLER_BRANCH \
                        <<< "$(python3 - "$HANDLER_RESULT" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as result_file:
    result = json.load(result_file)
print(
    result["pr_number"],
    result["commit"],
    result["base_sha"],
    result["pr_head_sha"],
    result["branch"],
    sep="\t",
)
PY
                        )"
                    CANDIDATE_REF="refs/octop-nightly/$RUN_ID"
                    if git -C "$REPO" fetch --quiet origin \
                        "+refs/heads/develop:$CANDIDATE_REF/develop" \
                        "+refs/pull/$HANDLER_PR/head:$CANDIDATE_REF/pr-head" \
                        "+refs/pull/$HANDLER_PR/merge:$CANDIDATE_REF/pr-merge" \
                        && [ "$(git -C "$REPO" rev-parse "$CANDIDATE_REF/develop^{commit}" 2>/dev/null)" = "$HANDLER_BASE" ] \
                        && [ "$(git -C "$REPO" rev-parse "$CANDIDATE_REF/pr-head^{commit}" 2>/dev/null)" = "$HANDLER_HEAD" ] \
                        && [ "$(git -C "$REPO" rev-parse "$CANDIDATE_REF/pr-merge^{commit}" 2>/dev/null)" = "$HANDLER_COMMIT" ] \
                        && [ "$(git -C "$REPO" rev-parse "$HANDLER_COMMIT^1" 2>/dev/null)" = "$HANDLER_BASE" ] \
                        && [ "$(git -C "$REPO" rev-parse "$HANDLER_COMMIT^2" 2>/dev/null)" = "$HANDLER_HEAD" ]; then
                        REMEDIATION_REASON="处理器已生成并全量验证修复 PR #$HANDLER_PR（$HANDLER_BRANCH）"
                    else
                        REMEDIATION_STATUS="needs_human"
                        REMEDIATION_REASON="修复候选的 PR、develop 基线或合并提交已变化，或无法验证其证据"
                    fi
                fi
            else
                REMEDIATION_REASON="处理器未产生可验证的机器结果"
            fi
        else
            REMEDIATION_REASON="修复处理器失败或超时"
        fi
    fi

    if command -v python3 >/dev/null 2>&1; then
        python3 - "$DISPATCH_RESULT" "$RUN_ID" "$TARGET_SHA" "$REMEDIATION_STATUS" "$REMEDIATION_REASON" <<'PY'
import json
import sys

path, run_id, target_sha, status, reason = sys.argv[1:]
with open(path, "w", encoding="utf-8") as result_file:
    json.dump(
        {
            "run_id": run_id,
            "tested_commit": target_sha,
            "status": status,
            "reason": reason,
        },
        result_file,
        ensure_ascii=False,
        indent=2,
    )
    result_file.write("\n")
PY
        printf '\n## 修复交接\n\n- 状态：`%s`\n- 说明：%s\n- 机器结果：`%s`\n' \
            "$REMEDIATION_STATUS" "$REMEDIATION_REASON" "$DISPATCH_RESULT" >> "$SUMMARY_MD"
    else
        REMEDIATION_REASON="找不到 python3，无法写入修复交接状态"
    fi

    NOTIFY_FILE="$RUN_REPORT_DIR/remediation-notification.txt"
    {
        echo "Octop nightly test $FINAL_STATUS"
        echo "run_id: $RUN_ID"
        echo "tested_commit: $TARGET_SHA"
        echo "remediation_status: $REMEDIATION_STATUS"
        echo "reason: ${REMEDIATION_REASON:-由处理器生成修复候选并通过全量验证}"
        echo "report: $SUMMARY_MD"
    } > "$NOTIFY_FILE"
    if [ "$REMEDIATION_STATUS" != "repair_candidate_ready" ]; then
        send_notice "$NOTIFY_FILE"
    fi
fi

# last-tested-rev 只记「完整范围、全部通过」的那一版。
#
# 原行为是「只要不是阻塞就写」，于是两种情况会把这个指针写坏：
#   1. `--backend-only` / `--js-only` 跑一半——指针声称「这一版测过」，
#      实际另一半根本没跑；
#   2. 失败的一轮（FINAL_RC=1 ≠ 2）——下游拿它当「上一版是绿的」就会踩空。
# 两种情况下指针都会骗人，所以收紧成「完整范围 + 全部通过」才写。
if [ "$BACKEND_ONLY" != 1 ] && [ "$JS_ONLY" != 1 ] && [ "$FINAL_RC" = 0 ]; then
    echo "$TARGET_SHA" > "$STATE_DIR/last-tested-rev"
else
    log "不更新 last-tested-rev（backend_only=$BACKEND_ONLY js_only=$JS_ONLY 结论=$FINAL_STATUS）"
fi

# 门禁证据：结论已定，落盘。缺这个文件即「本轮不可信」。
emit_gate "$FINAL_STATUS"

# ── 日志留存 ─────────────────────────────────────────────────────────────────
# 每晚的 pytest 日志可能有几十 MB，留 14 天，够回看就行。
find "$FULLTEST_HOME/run-reports" -mindepth 1 -maxdepth 1 -type d \
    -name '????????T??????+0800-*' -mtime +14 -exec rm -rf -- {} + 2>/dev/null || true
find "$LOG_DIR" -maxdepth 1 -type f \
    \( -name 'full-test-*.log' -o -name '????????T??????+0800-*' -o -name 'stages-????????T??????+0800-*' \) \
    -mtime +14 -delete 2>/dev/null || true

case "$FINAL_RC" in
    0) log "结论：所选阶段全绿" ;;
    1) log "结论：所选阶段有失败 —— 见 $SUMMARY_MD" ;;
    2) log "结论：运行阻塞（环境、依赖或证据缺失）" ;;
esac
log "结束 $(date '+%Y-%m-%d %H:%M:%S')"
exit "$FINAL_RC"

# 本脚本的默认目标为 GitHub origin/develop。全量测试 cron 应显式将启动器指向该 ref：
#   30 0 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop \
#     /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest \
#     scripts/nightly/full-test/run-full-test.sh >> /opt/octop-nightly/logs/cron.log 2>&1
