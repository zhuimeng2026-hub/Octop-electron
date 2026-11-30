#!/usr/bin/env bash
# =============================================================================
# nightly_port_upstream.sh — 上游移植批次的 crond 入口层
#
# ⚠ **已不是夜间路径**（2026-12-01 起）。夜间 01:15 改跑「上游增量巡检」：
#   /opt/octop-scan/run-scan.sh → scripts/upstream_increment_scan.py
#   理由与口径见 docs/upstream-scan.md。本脚本**保留为手动工具**：
#   确实要把上游整线合进二开线、跑一遍预演合并 + 差分验收时，人工调用它。
#
# 调度：原先由系统 crond 在每天 01:00 触发（crontab 里那一行已删除）；
#       现在只由人手动调用。
#       为什么不用 Claude 自己的定时器：那些是会话内存态，Claude 退出即消失，
#       7 天自动过期。系统 crond 独立于任何会话，机器离线/崩溃也照常触发。
#
# 定位：**上游跟进巡检 + 预演合并**。
#   每晚在**隔离工作树**里把上游当前 ref 合进二开线，跑完解算、收尾与验收，
#   产出一张结果卡，回答「上游这一批能不能过、还差什么」。
#   **不落地**：不 commit、不 push、不建 PR、不改主干、不部署、不发版。
#   落地到主干是**人**的动作（见 docs/port-upstream-1.0.3b8.md §2 红线 3）。
#
#   ⚠ 这条路与二开「逐个 cherry-pick 上游 PR」的实际接法互相抵消：合出来的候选树
#     相对二开 tip 会删掉二开自己的 utils/ 与测试，验收的「零回归」是假绿
#     （候选树与基线树都不含二开的新工作）。详见 docs/upstream-scan.md §2。
#
# 六段流程（每段都有可机械判定的产出）：
#   0 前置     flock 防重叠 / 读钉住版本 / 模型凭据可达
#   1 预演合并 git -c merge.conflictStyle=diff3 merge --no-commit --no-ff <upstream>
#   2 解冲突   port_upstream_batch.py：模型逐块解（取并集）+ 逐文件校验
#   3 收尾     port_upstream_finalize.py：恢复被静默删的上游文件 / DU 取上游 /
#              AA 取并集 / uv lock 重解
#   4 判断题   claude -p 读 mypy / tsc / pytest 的报错来修（跨文件改名、
#              上游新调用点缺下游字段、写死的版本断言）
#   5 验收     port_upstream_acceptance.py：候选树 vs 基线树取差集
#   6 报告     /opt/octop-port-reports/<run_id>/
#
# 用法：
#   nightly_port_upstream.sh              跑一轮
#   nightly_port_upstream.sh --preflight  只做前置检查
#   nightly_port_upstream.sh --show       打印当前钉住的版本与上游 ref
#   nightly_port_upstream.sh --pin <ref>  把被测版本钉到 <ref>（分支/标签/SHA）
#
# 退出码：
#   0 = 本轮全过（解冲突完成 + 验收零回归）
#   1 = 有回归或静态检查红（现场保留在隔离工作树，详见报告）
#   2 = 不可跳过的异常（模型不可用 / 合并失败）
#   3 = 跳过（拿不到锁 / 版本没钉）
#   4 = 前置检查失败（脚本自身配置问题）
# =============================================================================
set -uo pipefail

# ── 路径与配置（全部绝对路径，不依赖 cwd，不依赖登录 shell）────────────────
REPO="${OCTOP_ELECTRON_REPO:-/opt/Octop-electron}"
WORKTREE="${OCTOP_PORT_WORKTREE:-/opt/octop-port/worktree}"
BASELINE_TREE="${OCTOP_PORT_BASELINE:-/opt/octop-port/baseline}"
PIN_FILE="${OCTOP_PORT_PIN:-/opt/octop-port/pinned-rev}"
STATE_DIR="${OCTOP_PORT_STATE:-/opt/octop-port/state}"
LOCK_FILE="${OCTOP_PORT_LOCK:-/opt/octop-port/.nightly-port.lock}"
REPORT_DIR="${OCTOP_PORT_REPORT:-/opt/octop-port-reports}"
LOG_DIR="$REPO/scripts/logs"
UPSTREAM_REF="${OCTOP_PORT_UPSTREAM:-upstream/main}"
UPSTREAM_REMOTE="${OCTOP_PORT_UPSTREAM_REMOTE:-upstream}"
PROMPT_FILE="${OCTOP_PORT_PROMPT:-$REPO/scripts/port_prompt_b1.md}"
MANUAL_FILE="${OCTOP_PORT_MANUAL:-$REPO/docs/port-upstream-1.0.3b8.md}"

UV=""
for cand in /root/.pyenv/versions/*/bin/uv /root/.local/bin/uv /usr/local/bin/uv /usr/bin/uv; do
    if [ -x "$cand" ]; then UV="$cand"; break; fi
done

# 第 4 段要用 claude CLI，它装在 nvm 的 node 目录下——cron 的 PATH 里没有它，
# 少了这一段就会一直「跳过（claude CLI 或提示词缺失）」，判断题永远没人处理。
NODE_BIN_DIR="${OCTOP_PORT_NODE_BIN:-/root/.nvm/versions/node/v22.22.1/bin}"
if [ -d "$NODE_BIN_DIR" ]; then
    export PATH="$NODE_BIN_DIR:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
else
    export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
fi
export HOME=/root
export LC_ALL=C.UTF-8
export LANG=C.UTF-8
export UV_INDEX_URL="${UV_INDEX_URL:-https://pypi.org/simple}"
export UV_CACHE_DIR="${UV_CACHE_DIR:-/opt/octop-port/.uvcache}"
export LLM_MODEL="${LLM_MODEL:-group/claude}"
export LLM_FALLBACK_MODEL="${LLM_FALLBACK_MODEL:-qiniu/conatus-free}"
export LLM_WORKERS="${LLM_WORKERS:-4}"
export LLM_MIN_INTERVAL="${LLM_MIN_INTERVAL:-2.0}"
export CLAUDE_SETTINGS="${CLAUDE_SETTINGS:-/root/.claude/settings.json}"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] port-nightly: $*"; }
die() { log "前置检查失败：$*"; exit 4; }

usage() { sed -n '2,52p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }
case "${1:-}" in -h|--help) usage ;; esac

mkdir -p "$STATE_DIR" "$REPORT_DIR" "$LOG_DIR" "$UV_CACHE_DIR" "$(dirname "$WORKTREE")" 2>/dev/null || die "建目录失败"

# ── --show ─────────────────────────────────────────────────────────────────
if [ "${1:-}" = "--show" ]; then
    if [ -s "$PIN_FILE" ]; then
        SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
        echo "钉住的版本：$SHA"
        git -C "$REPO" log -1 --format='  %h %ad %s' --date=short "$SHA" 2>/dev/null || echo "  （该 SHA 不在本地对象库里）"
    else
        echo "还没钉版本（$PIN_FILE 为空）"
    fi
    echo "上游 ref：$UPSTREAM_REF"
    git -C "$REPO" rev-parse --verify "$UPSTREAM_REF" 2>/dev/null | sed 's/^/  上游当前：/' || echo "  （取不到上游 ref）"
    exit 0
fi

# ── --pin <ref> ────────────────────────────────────────────────────────────
if [ "${1:-}" = "--pin" ]; then
    REF="${2:-}"
    [ -n "$REF" ] || die "--pin 需要一个 ref（分支 / 标签 / SHA）"
    git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$REPO 不是 git 工作树"
    echo "拉齐远端引用……"
    # 只拉本批次用得到的两个远端：cnb 远端需要交互式凭据（本机无凭据），
    # `git fetch --all` 会在它上面失败并打断后续远端的更新。
    for remote in "$UPSTREAM_REMOTE" origin; do
        git -C "$REPO" fetch "$remote" --prune --no-tags >/dev/null 2>&1 \
            || log "fetch $remote 有告警（不影响钉已有 ref）"
    done
    NEW_SHA="$(git -C "$REPO" rev-parse --verify "$REF^{commit}" 2>/dev/null)" || die "解析不了 ref：$REF"
    OLD_SHA=""
    [ -s "$PIN_FILE" ] && OLD_SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
    echo "$NEW_SHA" > "$PIN_FILE.tmp" && mv "$PIN_FILE.tmp" "$PIN_FILE"
    log "已钉版本：${NEW_SHA}（旧 ${OLD_SHA:-（无）}）"
    exit 0
fi

PREFLIGHT_ONLY=0
[ "${1:-}" = "--preflight" ] && PREFLIGHT_ONLY=1

# ── 守卫 1：防重叠 ─────────────────────────────────────────────────────────
exec 9>"$LOCK_FILE" || die "拿不到锁文件 $LOCK_FILE"
if ! flock -n 9; then
    log "上一轮还在跑，本轮跳过（不排队）"
    exit 3
fi

# ── 守卫 2：版本必须钉死且可解析 ────────────────────────────────────────────
[ -s "$PIN_FILE" ] || { log "还没钉被测版本（$PIN_FILE 为空），本轮跳过"; log "  先执行：$0 --pin <ref>"; exit 3; }
PIN_SHA="$(head -1 "$PIN_FILE" | tr -d '[:space:]')"
git -C "$REPO" cat-file -e "${PIN_SHA}^{commit}" 2>/dev/null \
    || die "钉住的 SHA 不在本地对象库：$PIN_SHA（先 fetch，或重新 --pin）"

[ -n "$UV" ] || die "找不到 uv 二进制（pyenv 版本目录 / /root/.local/bin / /usr/local/bin 都没有）"
for f in scripts/port_upstream_batch.py scripts/port_upstream_finalize.py scripts/port_upstream_acceptance.py; do
    [ -f "$REPO/$f" ] || die "缺少脚本：$REPO/$f"
done
[ -f "$MANUAL_FILE" ] || die "手册不存在：$MANUAL_FILE（夜间批次以它为唯一权威）"
[ -f "$CLAUDE_SETTINGS" ] || die "模型配置不存在：$CLAUDE_SETTINGS"

# ── 取上游 ref ─────────────────────────────────────────────────────────────
git -C "$REPO" fetch "$UPSTREAM_REMOTE" --prune --no-tags >/dev/null 2>&1 || log "fetch 上游有告警（用本地已有的 ref）"
UP_SHA="$(git -C "$REPO" rev-parse --verify "$UPSTREAM_REF" 2>/dev/null)" || die "取不到上游 ref：$UPSTREAM_REF"
MERGE_BASE="$(git -C "$REPO" merge-base "$PIN_SHA" "$UP_SHA" 2>/dev/null)" || MERGE_BASE=""
[ -n "$MERGE_BASE" ] || die "算不出 merge-base：$PIN_SHA × $UP_SHA"

RUN_ID="$(date '+%Y%m%dT%H%M%S')"
RUN_DIR="$REPORT_DIR/$RUN_ID"
mkdir -p "$RUN_DIR" || die "建报告目录失败"

log "run_id=$RUN_ID  被测版本=$PIN_SHA  上游=$UP_SHA  merge-base=$MERGE_BASE"
log "工作树=$WORKTREE  基线树=$BASELINE_TREE  报告=$RUN_DIR"

if [ "$PREFLIGHT_ONLY" = "1" ]; then
    log "--preflight：只做前置检查，不跑合并"
    log "前置检查全部通过"
    exit 0
fi

# ── 准备两个工作树：候选（要合上游的） 与 基线（合并前，做差集用）────────
prep_tree() {
    local dir="$1" sha="$2"
    if [ -e "$dir/.git" ]; then
        git -C "$dir" checkout --detach --force "$sha" >/dev/null 2>&1
        git -C "$dir" reset --hard "$sha" >/dev/null 2>&1
        git -C "$dir" clean -fdq >/dev/null 2>&1
    else
        git -C "$REPO" worktree add --detach "$dir" "$sha" >/dev/null 2>&1 \
            || die "建工作树失败：$dir"
    fi
}
prep_tree "$WORKTREE" "$PIN_SHA"
prep_tree "$BASELINE_TREE" "$PIN_SHA"

# ── 第 1 段：预演合并 ──────────────────────────────────────────────────────
log "第 1 段：预演合并 $UPSTREAM_REF → $PIN_SHA"
( cd "$WORKTREE" && git -c merge.conflictStyle=diff3 merge --no-commit --no-ff "$UP_SHA" ) >"$RUN_DIR/merge.log" 2>&1
MERGE_RC=$?
CONFLICT_FILES="$(cd "$WORKTREE" && git diff --name-only --diff-filter=U | wc -l)"
log "合并完成 rc=$MERGE_RC，冲突文件 $CONFLICT_FILES 个（日志：$RUN_DIR/merge.log）"

# ── 第 2 段：解冲突（模型）────────────────────────────────────────────────
if [ "$CONFLICT_FILES" -gt 0 ]; then
    log "第 2 段：模型解冲突（$CONFLICT_FILES 个文件）"
    "$UV" run --no-sync python -u "$REPO/scripts/port_upstream_batch.py" \
        --repo "$WORKTREE" --report-dir "$RUN_DIR" >"$RUN_DIR/resolve.log" 2>&1
    RESOLVE_RC=$?
    log "解算 rc=$RESOLVE_RC（日志：$RUN_DIR/resolve.log）"
else
    log "上游没有产生冲突——本轮转为纯验收巡检"
    RESOLVE_RC=0
fi

# ── 第 3 段：确定性收尾 ───────────────────────────────────────────────────
log "第 3 段：确定性收尾（恢复上游文件 / DU 取上游 / AA 取并集 / uv lock）"
"$UV" run --no-sync python -u "$REPO/scripts/port_upstream_finalize.py" \
    --repo "$WORKTREE" --base "$MERGE_BASE" --upstream "$UP_SHA" \
    --report "$RUN_DIR/finalize.json" >"$RUN_DIR/finalize.log" 2>&1
FINALIZE_RC=$?
log "收尾 rc=$FINALIZE_RC（日志：$RUN_DIR/finalize.log）"

# ── 第 4 段：判断题（claude -p）──────────────────────────────────────────
# 跨文件改名、上游新调用点缺下游字段、上游写死的版本断言——这些不在冲突块里，
# 只有 mypy / tsc / pytest 的报错能定位。交给 claude -p 按手册处理。
AGENT_RC=0
if command -v claude >/dev/null 2>&1 && [ -f "$PROMPT_FILE" ]; then
    log "第 4 段：claude -p 处理判断题（超时 ${OCTOP_PORT_AGENT_TIMEOUT:-3600}s）"
    # 模型必须显式给，别用 claude CLI 的默认模型（默认那个在本网关上没配额）。
    #
    # ⚠ 关于 [claude-code:unrecognized_model]：claude CLI 会为**任何**它自己目录里
    #   没有的模型名打这一行提示（group/claude、MiniMax-M3.1-Flash 实测都会打），
    #   但请求照样发出去、模型照样回话 —— 它只是 SDK 查不到该 id 的能力元数据，
    #   **不是失败**。判断这一段有没有真跑，要看输出里**有没有正文**。
    ( cd "$WORKTREE" && timeout "${OCTOP_PORT_AGENT_TIMEOUT:-3600}" \
        claude -p --model "${OCTOP_PORT_AGENT_MODEL:-group/claude}" "$(cat "$PROMPT_FILE")" ) \
        >"$RUN_DIR/agent.log" 2>&1
    AGENT_RC=$?
    # 只有提示行、没有正文 = 这一段等于没跑（模型没答，或被网关拒了）。
    AGENT_BODY="$(grep -v '^\[claude-code:' "$RUN_DIR/agent.log" 2>/dev/null | tr -d '[:space:]')"
    if [ "$AGENT_RC" -eq 0 ] && [ -z "$AGENT_BODY" ]; then
        AGENT_RC=1
        log "agent 输出里只有 SDK 提示行、没有正文 —— 第 4 段等于没跑，判为失败"
    fi
    log "agent rc=$AGENT_RC（正文 ${#AGENT_BODY} 字，日志：$RUN_DIR/agent.log）"
else
    log "第 4 段：跳过（claude CLI 或提示词缺失）"
    AGENT_RC=127
fi

# ── 第 5 段：验收（候选 vs 基线取差集）──────────────────────────────────
log "第 5 段：验收（候选树 vs 基线树取差集）"
"$UV" run --no-sync python -u "$REPO/scripts/port_upstream_acceptance.py" \
    --candidate "$WORKTREE" --baseline "$BASELINE_TREE" \
    --report-dir "$RUN_DIR" --run-id "$RUN_ID" >"$RUN_DIR/acceptance.log" 2>&1
ACCEPT_RC=$?
log "验收 rc=$ACCEPT_RC（日志：$RUN_DIR/acceptance.log）"

# ── 第 6 段：结果卡 ───────────────────────────────────────────────────────
log "第 6 段：结果卡 → $RUN_DIR"
{
    echo "run_id=$RUN_ID"
    echo "pinned=$PIN_SHA"
    echo "upstream=$UP_SHA"
    echo "merge_base=$MERGE_BASE"
    echo "merge_rc=$MERGE_RC conflict_files=$CONFLICT_FILES"
    echo "resolve_rc=$RESOLVE_RC finalize_rc=$FINALIZE_RC agent_rc=$AGENT_RC accept_rc=$ACCEPT_RC"
} >"$RUN_DIR/card.txt"

case "$ACCEPT_RC" in
    0) log "本轮全过：解冲突完成 + 验收零回归（改动留在隔离工作树，未提交）" ;;
    1) log "有回归或静态检查红，现场保留在 $WORKTREE，详见 $RUN_DIR" ;;
    *) log "验收脚本异常退出 rc=$ACCEPT_RC，详见 $RUN_DIR/acceptance.log" ;;
esac
exit $ACCEPT_RC
