#!/usr/bin/env bash
# 同步 GitHub (origin) → CNB (cnb)：仅 main 和 develop。
#
# 设计要点：
#   1. 独立运行，不依赖 Claude。同步与校验全部由本脚本完成；
#      检测到异常就落盘，由人工判断，不做任何自动初判。
#   2. 只做快进推送（不带 + / --force）。CNB 端若被直接改动导致分叉，
#      推送会被拒绝 → 记为异常 → 交由人工判断，不自动覆盖。
#   3. 只读取、推送和校验 main/develop。
#
# 记录目录：<repo>/.git-sync/
#   latest-report.md        最新一次运行报告（成功/失败都写）
#   anomalies/<ts>.md       异常详情 + 待人工排查的方向
#   cron.log                cron 的标准输出（由 cron 追加）
#
# 用法：
#   scripts/sync_github_to_cnb.sh              # 正常同步
#   REPO_DIR=/path/to/repo scripts/sync_github_to_cnb.sh
#
# 退出码：0 = 已对齐；1 = 有异常（已记录）；2 = 环境/网络错误

set -uo pipefail

REPO_DIR="${REPO_DIR:-/opt/Octop-electron}"
ORIGIN_REMOTE="${ORIGIN_REMOTE:-origin}"
CNB_REMOTE="${CNB_REMOTE:-cnb}"
STATE_DIR="${STATE_DIR:-$REPO_DIR/.git-sync}"
ANOMALY_DIR="$STATE_DIR/anomalies"
REPORT="$STATE_DIR/latest-report.md"
LOCK_FILE="$STATE_DIR/sync.lock"

mkdir -p "$STATE_DIR" "$ANOMALY_DIR"

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

# 同一时刻只允许一个同步任务
# flock 缺失时 `flock -n 9` 返回 127，会被下面的 `!` 取反当成"已有任务在跑"
# 而 exit 0 —— cron 会记为同步成功，实际什么都没同步。先显式检查。
command -v flock >/dev/null 2>&1 || {
    log "缺少 flock，无法加锁：请安装 util-linux 的 flock 或提供 flock shim"
    exit 2
}
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    log "已有同步任务在运行，本次跳过"
    exit 0
fi

cd "$REPO_DIR" || { log "无法进入仓库目录 $REPO_DIR"; exit 2; }

# ---------- 0. 凭据隔离 ----------
# ~/.git-credentials 是【多项目共享】的文件。git 的 credential-store 在认证成功后
# 会把规范化 URL 写回 store；若这次查找走的是 host 级匹配（useHttpPath=false），
# 同 host 同 username 的 path 级条目会被一起折叠掉
# （restore-git-creds.sh 文件头「坑 1」，2026-11-21 实测 11 条 → 9 条）。
#
# 隔离三件套（与 cnb_branch_analysis.py、check_git_credentials.sh 同一套）：
#   1) 空的 credential.helper=            清空整条 helper 链 —— 全局那个无参数的
#                                          store 指向真实文件，不清链它照样会被写
#   2) credential.helper=store --file=…   只读写这份临时副本
#   3) credential.useHttpPath=true        按 path 级匹配，写回带 path，不牵连兄弟条目
#
# 读的是哪一条凭据不变：仓库级 .git/config 本来就是 useHttpPath=true，
# 变的只是【写回落到哪里】——从真实 store 换成临时副本。
# 第 3 条同时兜住 REPO_DIR 被指向别的仓库的情形（那时仓库级配置不存在）。
#
# 只有 CNB 侧需要凭据（https）；origin 是 SSH，全程不碰凭据。
CRED_STORE="$(mktemp -t gitsyncstore.XXXXXX)"
chmod 600 "$CRED_STORE"
[ -f "${HOME}/.git-credentials" ] && cp "${HOME}/.git-credentials" "$CRED_STORE"
trap 'rm -f "$CRED_STORE"' EXIT

git_cnb() {
    git -c credential.helper= \
        -c "credential.helper=store --file=$CRED_STORE" \
        -c credential.useHttpPath=true \
        "$@"
}

TS="$(date '+%Y%m%d-%H%M%S')"
ANOMALY_FILE="$ANOMALY_DIR/$TS.md"
: >"$ANOMALY_FILE"

ANOMALIES=()
NOTES=()

note() { NOTES+=("$1"); }
anomaly() { ANOMALIES+=("$1"); }

log "开始同步 origin → cnb（仓库 $REPO_DIR）"

# 同时抓取两条权威分支。整轮只使用本次抓取的提交。
ORIGIN_REFS=""
if FETCH_OUT="$(git fetch --no-tags "$ORIGIN_REMOTE" \
    "+refs/heads/main:refs/remotes/$ORIGIN_REMOTE/main" \
    "+refs/heads/develop:refs/remotes/$ORIGIN_REMOTE/develop" 2>&1)"; then

    # 预取 CNB tip，供本机 pre-push 凭据扫描钩子计算新增提交范围。
    if ! git_cnb fetch --no-tags "$CNB_REMOTE" \
        "+refs/heads/main:refs/remotes/$CNB_REMOTE/main" \
        "+refs/heads/develop:refs/remotes/$CNB_REMOTE/develop" >/dev/null 2>&1; then
        note "CNB 现状未知，推送可能被本机 pre-push 钩子拦下"
    fi

    for branch in main develop; do
        ref="refs/heads/$branch"
        if ! sha="$(git rev-parse --verify "refs/remotes/$ORIGIN_REMOTE/$branch^{commit}")"; then
            anomaly "无法解析 $ORIGIN_REMOTE/$branch"
            continue
        fi
        ORIGIN_REFS+="$sha $ref"$'\n'
        if ! OUT="$(git_cnb push "$CNB_REMOTE" "$sha:$ref" 2>&1)"; then
            anomaly "分支 $branch 推送失败：$(tr '\n' ' ' <<<"$OUT" | tail -c 400)"
            continue
        fi
        if ! remote_ref="$(git_cnb ls-remote --exit-code --heads "$CNB_REMOTE" "$ref" 2>/dev/null)" \
            || [ "${remote_ref%%$'\t'*}" != "$sha" ]; then
            anomaly "CNB 的 $branch 未通过提交 SHA 校验（期望 $sha）"
        else
            note "$branch 已对齐到 $sha"
        fi
    done
else
    anomaly "无法从 $ORIGIN_REMOTE 拉取 main/develop：$(tail -n 3 <<<"$FETCH_OUT" | tr '\n' ' ')"
fi

# ---------- 5. 出报告 ----------
{
    echo "# GitHub → CNB 同步报告"
    echo
    echo "- 时间：$(date '+%F %T %Z')"
    echo "- 仓库：$REPO_DIR"
    echo "- 方向：$ORIGIN_REMOTE → $CNB_REMOTE"
    echo "- 状态：$(if [ ${#ANOMALIES[@]} -eq 0 ]; then echo '✅ 已对齐'; else echo "❌ ${#ANOMALIES[@]} 项异常"; fi)"
    echo
    if [ ${#NOTES[@]} -gt 0 ]; then
        echo "## 执行记录"
        echo
        for n in "${NOTES[@]}"; do echo "- $n"; done
        echo
    fi
    if [ ${#ANOMALIES[@]} -gt 0 ]; then
        echo "## 异常"
        echo
        for a in "${ANOMALIES[@]}"; do echo "- $a"; done
        echo
    fi
    echo "## 引用"
    echo
    echo '```'
    echo "$ORIGIN_REFS" | awk '{print $2, $1}' | sort
    echo '```'
} >"$REPORT"

log "报告已写入 $REPORT"

# ---------- 6. 异常落盘，交人工判断 ----------
if [ ${#ANOMALIES[@]} -gt 0 ]; then
    {
        echo
        echo "## 异常详情"
        echo
        for a in "${ANOMALIES[@]}"; do echo "- $a"; done
        echo
        echo "## 待人工判断"
        echo
        echo "本任务不再自动调用大模型初判（LLM 排查在 20 轮内无法收敛，只会产出误导性结论）。"
        echo "排查方向（只读命令，人工执行）："
        echo
        echo '```'
        echo "# 跑 git 前先隔离凭据：认证成功时 git 会把规范化 URL 写回 store，"
        echo "# 不隔离就会动到多项目共享的 ~/.git-credentials（折叠 path 级条目）。"
        echo "git -C $REPO_DIR -c credential.helper= -c 'credential.helper=store --file=/tmp/iso-cred' \\"
        echo "        -c credential.useHttpPath=true ls-remote $CNB_REMOTE   # CNB 端现有引用"
        echo "git -C $REPO_DIR log --oneline $ORIGIN_REMOTE..$CNB_REMOTE  # CNB 端多出来的提交"
        echo "git -C $REPO_DIR log --oneline $CNB_REMOTE..$ORIGIN_REMOTE  # origin 端多出来的提交"
        echo '```'
        echo
        echo "常见根因：CNB 凭据过期 / CNB 端被直接改动导致分叉 / 网络问题 / 本地仓库状态异常。"
        echo "确认无数据风险后，人工决定是否执行 git push --force-with-lease 覆盖。"
    } >>"$ANOMALY_FILE"

    log "检测到 ${#ANOMALIES[@]} 项异常，已记录待人工处理：$ANOMALY_FILE"
    exit 1
fi

log "main 和 develop 已对齐，GitHub → CNB 同步完成"
exit 0
