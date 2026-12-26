#!/bin/bash
# 每日把锁定的构件从外部源同步进本机 PyPI 镜像缓存（hypit-pypi-mirror:4874）。
#
# 由系统 crontab 调用，每天 02:30 跑一次（经启动器从 origin/develop 的工作树调起）：
#   30 2 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop \
#     /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-mirror \
#     scripts/nightly/pypi-mirror-sync/sync-daily.sh >> /opt/scripts/pypi-mirror-sync/logs/cron.log 2>&1
#
# 本脚本自带一切依赖：绝对路径、日志、磁盘守卫、镜像可用性守卫。
# 不依赖登录 shell 的环境变量，也不读任何凭据文件。
#
# BASE_DIR 只是**运行时日志目录**（脚本本身已随仓库住进 scripts/nightly/）。
#
# 撤销：crontab -e 删掉上面那行（备份在 /root/crontab.bak.*）

set -u

BASE_DIR=/opt/scripts/pypi-mirror-sync
LOG_DIR="$BASE_DIR/logs"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"   # sync_pypi.py 在本脚本旁边
PY=/usr/bin/python3
MIRROR_INDEX=http://127.0.0.1:4874/simple/
# 锁文件：本机真正会 uv sync 的两份——二开线本体 + 00:30 全量测试作业的工作树
# （路径去重后几乎不增加开销）。
# ⚠ 2026-12-01 起不再指向 /opt/octop-port/*：那个「夜间移植批次」已退役，
#   它的工作树连同在测/基线两份 lock 一起被删掉了。
#
# ⚠ 2026-12-02 起不再指向 /opt/Octop-electron/uv.lock：那是**主工作区当前分支**的
#   锁文件。主工作区是并发会话的战场，分支随时被切——切到一个功能分支上，
#   预热的就是那个分支的构件清单，与夜间作业真正要装的依赖对不上，
#   缓存里会多出一堆用不到的构件，真正要用的反而可能没预热到。
#   改用**本脚本自己所在的工作树**：启动器刚把它铺成 origin/develop 的最新 SHA
#   （见 docs/nightly-jobs.md §3.1），这份是确定性的，且与被预热的对象同源。
SELF_WORKTREE="$(cd "$SCRIPT_DIR/../../.." && pwd)"
LOCKS=(
  "$SELF_WORKTREE/uv.lock"
  /opt/octop-nightly/fulltest-worktree/uv.lock
)

# 日志轮转：单个日志超过 8MB 就切一份 .1
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/sync-$(date +%Y%m).log"
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 8388608 ]; then
  mv -f "$LOG" "$LOG.1"
fi

log() { local m="[$(date '+%F %T')] $*"; echo "$m"; echo "$m" >> "$LOG"; }

log "=== 每日 PyPI 镜像同步开始 ==="

# ---- 守卫 1：磁盘空间 ----
# nginx proxy_cache 上限 200G，缓存满了会按 LRU 淘汰；这里防的是根分区被别的
# 东西吃满，导致缓存写不进去。低于 20G 直接跳过，不硬跑。
AVAIL_KB=$(df -k / | awk 'NR==2{print $4}')
if [ "${AVAIL_KB:-0}" -lt 20971520 ]; then
  log "跳过：根分区可用空间仅 $((AVAIL_KB / 1024 / 1024)) MiB，低于 20G 阈值"
  exit 0
fi
log "根分区可用 $((AVAIL_KB / 1024 / 1024)) MiB"

# ---- 守卫 2：镜像服务在不在 ----
if ! docker inspect -f '{{.State.Running}}' hypit-pypi-mirror 2>/dev/null | grep -q true; then
  log "跳过：容器 hypit-pypi-mirror 未运行（不自动拉起，避免在无人值守时改动服务状态）"
  exit 0
fi
if ! curl -fsS --max-time 15 "$MIRROR_INDEX" -o /dev/null; then
  log "跳过：镜像 $MIRROR_INDEX 无响应"
  exit 0
fi
log "镜像 $MIRROR_INDEX 可用"

# ---- 实际同步 ----
EXISTING=()
for l in "${LOCKS[@]}"; do
  if [ -f "$l" ]; then
    EXISTING+=(--lock "$l")
    # 把「这份锁来自哪个提交」记下来：锁的内容变了就意味着预热的构件清单变了，
    # 回头查缓存对不对时得知道当时对的是哪一版。只在是 git 工作树时才查。
    lroot="$(cd "$(dirname "$l")" && pwd)"
    lsha="$(git -C "$lroot" rev-parse --short HEAD 2>/dev/null || echo '-')"
    log "锁文件 $l  (来源提交 ${lsha})"
  else
    log "锁文件不存在，跳过：$l"
  fi
done
if [ ${#EXISTING[@]} -eq 0 ]; then
  log "跳过：没有可用的 uv.lock"
  exit 0
fi

"$PY" -I "$SCRIPT_DIR/sync_pypi.py" "${EXISTING[@]}" --index "$MIRROR_INDEX" --timeout 120 2>&1 | tee -a "$LOG"
RC=${PIPESTATUS[0]}

if [ $RC -ne 0 ]; then
  log "同步未完全成功（rc=$RC），详见上文 BAD 明细"
else
  log "同步成功"
fi

# ---- 收尾：缓存体积与文件数 ----
if CACHE=$(docker exec hypit-pypi-mirror sh -c 'du -sh /var/cache/nginx/pypi 2>/dev/null' 2>/dev/null); then
  COUNT=$(docker exec hypit-pypi-mirror sh -c 'find /var/cache/nginx/pypi -type f 2>/dev/null | wc -l' 2>/dev/null)
  log "镜像缓存：${CACHE} / ${COUNT} 个文件"
fi

log "=== 结束 rc=$RC ==="
exit $RC
