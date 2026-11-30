#!/usr/bin/env bash
# =============================================================================
# nightly_backend_test.sh — Octop 后端全量测试 nightly（crond 入口层）
#
# 调度：系统 crond，每天 02:50。
#       为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#       7 天自动过期。系统 crond 独立于任何会话，机器离线/崩溃也照常触发。
#       crontab 里那一行的删除方法见本文件末尾「删除这行」。
#
# 真正干活的是 scripts/run_backend_full_test.py（本仓库自带，二开沿用），
# 本脚本只做 crond 环境适配、版本固定与前置守卫，不重复实现测试逻辑。
#
# ── 为什么要固定被测版本 ───────────────────────────────────────────────────
# 上游 TencentCloud/Octop 和二开都在持续更新。如果 nightly 每晚测「当前
# HEAD」，那两晚之间的失败数根本没法比——代码变了，信号就废了。
# 所以这里把「测哪个版本」显式钉死：
#   * 被测版本 = PIN_FILE 里的一行 commit SHA；
#   * 每一晚在**独立工作树**里 checkout 到这个 SHA 再跑，主工作树
#     （端口移植期间长期是冲突脏状态）不参与，nightly 不会被拖下水；
#   * 上游出新版**不会**自动改变被测版本。要换版本必须显式执行
#     `scripts/nightly_backend_test.sh --pin <ref>`，这是一次有记录、
#     可复现的动作，日志里能看到从哪个 SHA 换到哪个 SHA。
#
# 前置守卫（对应 CLAUDE.md 对 crontab 的硬要求）：
#   1. 防重叠：flock 拿不到锁就直接退出，不排队、不把机器打满
#   2. 版本钉死：PIN_FILE 缺失或 SHA 不在对象库里就退出，不猜
#   3. 实例探活：线上 Octop 实例不在时**降级**成 --no-analysis，只跑 pytest
#      不做子代理分析，结论照样有效——不整轮跳过（跳过就等于每晚没信号）
#   4. 分析降级：免费模型连续 3 轮撞 429 就关掉子代理分析，只跑 pytest
#      出日志，不烧付费额度（额度用完时兜底，不是靠撞错误码才发现）
#
# 用法：
#   nightly_backend_test.sh              跑一轮（测钉住的版本）
#   nightly_backend_test.sh --preflight  只做前置检查，不跑全量套件
#   nightly_backend_test.sh --show       打印当前钉住的版本
#   nightly_backend_test.sh --pin <ref>  把被测版本钉到 <ref>（分支/标签/SHA）
#
# 退出码：
#   0 = 全过
#   1 = 有失败用例（沿用 run_backend_full_test.py 的口径）
#   2 = 不可跳过的异常（跑了但跑不起来，重试耗尽）
#   3 = 跳过（拿不到锁 / 版本没钉）
#   4 = 前置检查失败（脚本自身配置问题）
# =============================================================================
set -uo pipefail

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
REPO="/opt/Octop-electron"
WORKTREE="/opt/octop-nightly/worktree"
PIN_FILE="/opt/octop-nightly/pinned-rev"
STATE_DIR="/opt/octop-nightly/state"
LOCK_FILE="/opt/octop-nightly/.nightly-backend-test.lock"
RATE_LIMIT_COUNTER="$STATE_DIR/analysis-429-count"
LOG_DIR="$REPO/scripts/logs"
REPORT_DIR="/opt/octop-test-reports"

# 线上 Octop 实例：裸进程在 8188。8088 是 docker 里的 nginx（默认欢迎页），
# 不是 Octop —— run_backend_full_test.py 里 OCTOP_BASE_URL 的默认值
# 8088/videogen 在这台机器上会拿到 SPA 的 HTML 而不是 JSON，必须覆盖。
export OCTOP_BASE_URL="http://127.0.0.1:8188"
# 线上数据目录（只用来本地签发 admin token + 读服务端日志，不写）
export OCTOP_HOME="/root/.octop"
# 测试必须跑在独立沙箱里：全量套件里有 `octop clean --all` / `octop init --force`
# 这类会删数据的用例，跑在生产 OCTOP_HOME 上会把线上 DB、配置、agent 工作区
# 连同正在写的 pytest 日志一起删掉。
export TEST_ISOLATED_HOME="/opt/octop-data-test-home"
export TEST_REPORT_DIR="$REPORT_DIR"
export TEST_SCHEDULED_AT="$(date '+%Y-%m-%dT%H:%M:%S%z')"

# crond 的环境比交互 shell 干净得多：git / curl / timeout / flock 都在这里。
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="/root"
# 依赖索引源由环境变量给，各环境各取所需（pyproject.toml 里不再写死，见那里的
# 注释）。这台机器走机房内网镜像；cron 的环境比交互 shell 干净得多，不能指望
# ~/.config/uv/uv.toml，所以脚本自带。
export UV_INDEX_URL="${UV_INDEX_URL:-http://192.168.20.173:4874/simple/}"

# uv 必须用绝对路径：交互 shell 里它来自 pyenv 的 shim（/root/.pyenv/shims），
# 而 shim 目录不在 crond 的 PATH 里。只认真二进制，不要 shim。
UV=""
for cand in /root/.pyenv/versions/*/bin/uv /root/.local/bin/uv /usr/local/bin/uv /usr/bin/uv; do
    if [ -x "$cand" ]; then UV="$cand"; break; fi
done

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] nightly: $*"; }
die() { log "前置检查失败：$*"; exit 4; }

[ -n "$UV" ] || die "找不到 uv 二进制（pyenv 版本目录 / /root/.local/bin / /usr/local/bin 都没有）"

usage() {
    sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
}

case "${1:-}" in
    -h|--help) usage ;;
esac

mkdir -p "$STATE_DIR" "$REPORT_DIR" "$LOG_DIR" 2>/dev/null || die "建目录失败"

# ── --show：打印当前钉住的版本 ──────────────────────────────────────────────
if [ "${1:-}" = "--show" ]; then
    if [ -s "$PIN_FILE" ]; then
        SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
        echo "钉住的版本：$SHA"
        git -C "$REPO" log -1 --format='  %h %ad %s' --date=short "$SHA" 2>/dev/null || echo "  （该 SHA 不在本地对象库里）"
    else
        echo "还没钉版本（$PIN_FILE 为空）"
    fi
    exit 0
fi

# ── --pin <ref>：把被测版本钉到某个 ref ────────────────────────────────────
if [ "${1:-}" = "--pin" ]; then
    REF="${2:-}"
    [ -n "$REF" ] || die "--pin 需要一个 ref（分支 / 标签 / SHA）"
    git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$REPO 不是 git 工作树"
    echo "拉齐远端引用……"
    git -C "$REPO" fetch --all --prune >/dev/null 2>&1 || log "fetch 有告警（不影响钉已有 ref）"
    NEW_SHA="$(git -C "$REPO" rev-parse --verify "$REF^{commit}" 2>/dev/null)" \
        || die "解析不了 ref：$REF"
    OLD_SHA=""
    [ -s "$PIN_FILE" ] && OLD_SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
    echo "$NEW_SHA" > "$PIN_FILE.tmp" && mv "$PIN_FILE.tmp" "$PIN_FILE"
    log "已钉版本：${NEW_SHA}"
    git -C "$REPO" log -1 --format='  %h %ad %s' --date=short "$NEW_SHA"
    if [ -n "$OLD_SHA" ] && [ "$OLD_SHA" != "$NEW_SHA" ]; then
        log "旧版本 ${OLD_SHA} → 新版本 ${NEW_SHA}"
        git -C "$REPO" diff --shortstat "$OLD_SHA" "$NEW_SHA" | sed 's/^/    /'
        log "注意：换版本后 nightty 的失败数与旧版本不可直接比较。"
    fi
    exit 0
fi

PREFLIGHT_ONLY=0
[ "${1:-}" = "--preflight" ] && PREFLIGHT_ONLY=1

# ── 守卫 1：防重叠 ───────────────────────────────────────────────────────────
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "上一轮 nightly 还在跑，本轮跳过（不排队）"
    exit 3
fi

# ── 守卫 2：版本必须钉死且可解析 ─────────────────────────────────────────────
[ -s "$PIN_FILE" ] || { log "还没钉被测版本（$PIN_FILE 为空），本轮跳过"; log "  先执行：$0 --pin <ref>"; exit 3; }
PIN_SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
git -C "$REPO" cat-file -e "${PIN_SHA}^{commit}" 2>/dev/null \
    || die "钉住的 SHA 不在本地对象库：$PIN_SHA（先 fetch，或重新 --pin）"

# ── 守卫 3：线上实例探活 ─────────────────────────────────────────────────────
# 实例在   → 正常跑：签 token、登记模型、建 agent/cron job，再让子代理分析失败用例
# 实例不在 → 退化为 --no-analysis：只跑 pytest，不做子代理分析，结论照样有效
#
# 为什么不再直接跳过：换过壳的仓库（如 Octop-electron）线上实例可能没起，守卫
# 一跳过就等于每晚都没信号。run_backend_full_test.py 的 --no-analysis 正是为
# 这个场景加的——线上实例与子代理准备是**分析阶段**的前置条件，不是跑 pytest
# 的前置条件。跳过记 3，跑出真实结论记 0/1/2。
NO_ANALYSIS=0
HEALTH="$(curl -fsS -m 10 "${OCTOP_BASE_URL}/api/health" 2>/dev/null)"
if ! printf '%s' "$HEALTH" | grep -q '"ok":true'; then
    log "线上 Octop 实例不可用（${OCTOP_BASE_URL}/api/health）：${HEALTH:-无响应}"
    log "  退化为 --no-analysis：只跑 pytest，不签 token、不建 agent/cron job"
    NO_ANALYSIS=1
fi

# ── 准备工作树：把被测版本铺出来 ────────────────────────────────────────────
if [ -e "$WORKTREE/.git" ]; then
    git -C "$WORKTREE" checkout --detach --force "$PIN_SHA" >/dev/null 2>&1
    git -C "$WORKTREE" reset --hard "$PIN_SHA" >/dev/null 2>&1
    git -C "$WORKTREE" clean -fdq >/dev/null 2>&1
else
    mkdir -p "$(dirname "$WORKTREE")"
    git -C "$REPO" worktree add --detach "$WORKTREE" "$PIN_SHA" >/dev/null 2>&1 \
        || die "建工作树失败：$WORKTREE"
fi

# runner **本体**用线上 Octop 的 venv：run_backend_full_test.py 的 mint_admin_token
# 从线上实例的实际 DB（/root/.octop）里读 jwt secret 签发 token，
# 这段要用与线上同版本的解释器。
PYTHON="/opt/Octop/.venv/bin/python"
RUNNER="$WORKTREE/scripts/run_backend_full_test.py"

# 工作树里的依赖：允许重解析（工作树是 scratch，nightly 不读它的 git 状态，
# 重写只发生在**工作树这份** uv.lock 上，仓库里的那份原封不动）。
# 索引源见上面 UV_INDEX_URL 的注释。
( cd "$WORKTREE" && "$UV" sync --python 3.14 ) >/dev/null 2>&1 \
    || die "工作树依赖装不上（$WORKTREE）"

export OCTOP_REPO="$WORKTREE"

# 跑测试（pytest 与 L4 评测）的解释器必须是**工作树自己的** venv，不能用线上那个：
# 线上 venv 里装的是 octop 的 editable 安装（指向 /opt/Octop/src），拿它跑工作树的
# 测试，import 到的是**线上那份代码**——两边一有差集就变成一片 ImportError
# （2026-11-30 实测：67 个收集错误，「有失败用例」的结论是假的，测的根本不是被测版本）。
# 工作树的 venv 由上面那句 uv sync 生成，editable 指向 $WORKTREE/src，测的才是被测版本。
export TEST_PYTHON="$WORKTREE/.venv/bin/python"

# ── 前置检查 ────────────────────────────────────────────────────────────────
[ -x "$PYTHON" ] || die "解释器不存在或不可执行：$PYTHON"
[ -x "$TEST_PYTHON" ] || die "工作树解释器不存在或不可执行：$TEST_PYTHON"
[ -f "$RUNNER" ] || die "测试脚本不存在：$RUNNER"
"$TEST_PYTHON" -c "import pytest" 2>/dev/null || die "$TEST_PYTHON 里没有 pytest"
# 解释器必须 import 得到**工作树这份** octop：import 到别处就等于没测被测版本。
"$TEST_PYTHON" -c "import octop, sys; sys.exit(0 if octop.__file__.startswith('$WORKTREE/') else 1)" 2>/dev/null \
    || die "$TEST_PYTHON import 到的不是工作树里的 octop（$WORKTREE）——测的就不是被测版本"

PIN_SUBJECT="$(git -C "$REPO" log -1 --format='%h %ad %s' --date=short "$PIN_SHA")"
log "被测版本=$PIN_SHA（$PIN_SUBJECT）"
log "工作树=$WORKTREE 沙箱=$TEST_ISOLATED_HOME 报告=$REPORT_DIR"
echo "$PIN_SHA" > "$REPORT_DIR/pinned-rev-$(date +%Y%m%d)"

if [ "$PREFLIGHT_ONLY" = "1" ]; then
    log "--preflight：只做前置检查，不跑全量套件"
    # 注意：run_backend_full_test.py 的 --setup-only 会尝试调用
    # /api/admin/providers 等端点来登记模型和建 agent/cron job。线上旧服务
    #（schema 29，Octop 二开主干版本）没有这些端点，所以这里只跑到预检为止，
    # 不跑 setup。核心是：pytest 能跑起来 + 沙箱隔离 OK。
    log "跳过 runner 的 --setup-only（旧服务没有 /api/admin/providers）"
    log "前置检查全部通过"
    exit 0
fi

# ── 守卫 4：额度降级（免费模型连续撞 429 就别再烧付费额度）──────────────────
EXTRA_ARGS=()
CNT=0
[ -f "$RATE_LIMIT_COUNTER" ] && CNT="$(cat "$RATE_LIMIT_COUNTER" 2>/dev/null || echo 0)"
case "$CNT" in
    ''|*[!0-9]*) CNT=0 ;;
esac
if [ "$CNT" -ge 3 ]; then
    log "免费模型已连续 $CNT 轮撞 429，本轮关掉子代理分析（只跑 pytest，不烧付费额度）"
    EXTRA_ARGS+=(--no-analysis)
fi
if [ "$NO_ANALYSIS" -eq 1 ]; then
    EXTRA_ARGS+=(--no-analysis)
fi

# ── 跑 ──────────────────────────────────────────────────────────────────────
log "开始：全量套件（约 58 分钟）"
RUN_LOG="$(mktemp "$LOG_DIR/.nightly-run-XXXXXX.log")"
"$PYTHON" "$RUNNER" "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" 2>&1 | tee "$RUN_LOG"
RC="${PIPESTATUS[0]}"

# ── 更新 429 计数 ───────────────────────────────────────────────────────────
if grep -q '命中 429' "$RUN_LOG" 2>/dev/null; then
    CNT=$((CNT + 1))
    log "本轮分析撞了 429 限流，累计 $CNT 轮（满 3 轮后自动关掉分析）"
else
    CNT=0
fi
echo "$CNT" > "$RATE_LIMIT_COUNTER"
rm -f "$RUN_LOG"

case "$RC" in
    0) log "结论：全过（报告见 $REPORT_DIR）" ;;
    1) log "结论：有失败用例（报告见 $REPORT_DIR）" ;;
    2) log "结论：不可跳过的异常，重试耗尽（报告见 $REPORT_DIR）" ;;
    *) log "结论：runner 返回了预期外的退出码 $RC" ;;
esac
exit "$RC"

# 删除这行（crontab）：
#   crontab -l | grep -v 'nightly_backend_test.sh' | crontab -
