#!/usr/bin/env bash
# CNB Issue 操作脚本 —— 取令牌、生成 JSON、提交、回帖。
#
# 把 docs/cnb-issue-bot-workflow.md 里那几个坑固化在这里：
#   - 令牌取自 ~/.cnb_token（不是 ~/.git-credentials 的那条，后者调 API 稳定 401）
#   - 文件里的 "cnb:" 前缀要剥掉
#   - 请求体用 Python 生成（不用 ConvertTo-Json，服务端会判 invalid post form body）
#   - 用 curl --data-binary "@file"（不用 -d，部分版本会做 CRLF/编码处理）
#   - JSON 落盘为 UTF-8 无 BOM
#
# 用法：
#   scripts/cnb-issue.sh create  "标题" body.md [labels] [priority]
#   scripts/cnb-issue.sh comment <issue_number> comment.md
#   scripts/cnb-issue.sh show    <issue_number>
#   scripts/cnb-issue.sh list    [page_size]
#
# 环境变量：
#   CNB_REPO   仓库标识，默认 mengxa.com/Octop-electron
#   CNB_TOKEN  直接给令牌（不给则从 ~/.cnb_token 读）

set -euo pipefail

API="https://api.cnb.cool"
REPO="${CNB_REPO:-mengxa.com/Octop-electron}"

die() { echo "[cnb-issue] ERROR: $*" >&2; exit 1; }
info() { echo "[cnb-issue] $*"; }

# ---------------------------------------------------------------- 令牌
resolve_token() {
  if [ -n "${CNB_TOKEN:-}" ]; then
    printf '%s' "$CNB_TOKEN"
    return
  fi
  local file="$HOME/.cnb_token"
  [ -r "$file" ] || die "找不到 $file，且未设置 CNB_TOKEN。令牌申请见 cnb.cool 个人设置 → 访问令牌。"
  # 文件内容形如 "cnb:<token>"，剥掉前缀。
  tr -d '\r\n' < "$file" | sed -e 's/^cnb://' -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'
}

TOKEN="$(resolve_token)"
[ -n "$TOKEN" ] || die "令牌为空"

# ---------------------------------------------------------------- 临时文件
# 跨 bash / python 走 Windows 绝对路径 —— Git Bash 的 /tmp 与 Python 的
# /tmp 不是同一个落点（bash 的 /tmp 实际是 %TEMP%）。
WORKDIR="${TMPDIR:-${TEMP:-${TMP:-/tmp}}}"
WORKDIR="$(cd "$WORKDIR" && pwd)"
PAYLOAD="$WORKDIR/cnb-issue-payload.json"

cleanup() { rm -f "$PAYLOAD"; }
trap cleanup EXIT

# ---------------------------------------------------------------- 请求
api_get() {
  curl -s -H "accept: application/json" \
       -H "Authorization: Bearer $TOKEN" \
       "$API/$REPO/-/$1"
}

api_post() {
  # $1 = 路径后缀，$2 = JSON 文件
  curl -s -X POST \
       -H "accept: application/json" \
       -H "Content-Type: application/json" \
       -H "Authorization: Bearer $TOKEN" \
       --data-binary "@$2" \
       "$API/$REPO/-/$1"
}

# ---------------------------------------------------------------- 子命令
cmd_create() {
  local title="${1:-}" body_file="${2:-}" labels="${3:-}" priority="${4:-}"
  [ -n "$title" ] || die "用法: cnb-issue.sh create <标题> <正文文件> [labels] [priority]"
  [ -r "$body_file" ] || die "正文文件不存在: $body_file"

  python - "$title" "$body_file" "$labels" "$priority" "$PAYLOAD" <<'PY'
import json, sys
title, body_file, labels, priority, out = sys.argv[1:6]
payload = {"title": title, "body": open(body_file, encoding="utf-8").read()}
if labels:
    payload["labels"] = [x.strip() for x in labels.split(",") if x.strip()]
if priority:
    payload["priority"] = priority
with open(out, "w", encoding="utf-8", newline="") as fh:
    fh.write(json.dumps(payload, ensure_ascii=False))
PY

  info "创建 issue: $title"
  local resp
  resp="$(api_post "issues" "$PAYLOAD")"
  echo "$resp"
  # 成功时返回体里带 number
  if command -v python >/dev/null 2>&1; then
    python - "$resp" <<'PY' || true
import json, sys
try:
    d = json.loads(sys.argv[1])
except Exception:
    sys.exit(0)
if isinstance(d, dict) and d.get("number"):
    print(f"[cnb-issue] 已创建 issue #{d['number']}", file=sys.stderr)
PY
  fi
}

cmd_comment() {
  local number="${1:-}" body_file="${2:-}"
  [ -n "$number" ] || die "用法: cnb-issue.sh comment <issue_number> <评论文件>"
  [ -r "$body_file" ] || die "评论文件不存在: $body_file"

  python - "$body_file" "$PAYLOAD" <<'PY'
import json, sys
body_file, out = sys.argv[1:3]
payload = {"body": open(body_file, encoding="utf-8").read()}
with open(out, "w", encoding="utf-8", newline="") as fh:
    fh.write(json.dumps(payload, ensure_ascii=False))
PY

  info "评论 issue #$number"
  api_post "issues/$number/comments" "$PAYLOAD"
  echo
}

cmd_show() {
  local number="${1:-}"
  [ -n "$number" ] || die "用法: cnb-issue.sh show <issue_number>"
  echo "=== issue #$number ==="
  api_get "issues/$number"
  echo
  echo "=== comments ==="
  api_get "issues/$number/comments?page=1&page_size=50"
  echo
}

# 判定「Bot 到底干完没有」—— 三类信号一起看：
#   ① 评论数变化  ② Bot 回帖里有没有 sha  ③ activities 有没有被 mentioned
# 只看 ① 会误判：Bot 可能只回一句「收到」，那不算有结果。
cmd_status() {
  local number="${1:-}"
  [ -n "$number" ] || die "用法: cnb-issue.sh status <issue_number>"

  # JSON 走文件而不是命令行参数：Issue 正文动辄几万字符，
  # 当 argv 传会 "Argument list too long"。
  local d="$WORKDIR/cnb-status-$number"
  mkdir -p "$d"
  api_get "issues/$number"                          > "$d/issue.json"
  api_get "issues/$number/comments?page=1&page_size=50"   > "$d/comments.json"
  api_get "issues/$number/activities?page=1&page_size=50" > "$d/activities.json"

  python - "$number" "$d" <<'PY'
import json, os, re, sys

number, d = sys.argv[1:3]

def load(name):
    try:
        with open(os.path.join(d, name), encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:
        return None

issue = load("issue.json") or {}
comments = load("comments.json") or []
acts = load("activities.json") or []
if isinstance(comments, dict):
    comments = comments.get("comments", comments.get("data", []))
if isinstance(acts, dict):
    acts = acts.get("activities", acts.get("data", []))

bot = "deepseek-v4.1-flash"
bot_comments = [c for c in comments if bot in str((c.get("author") or {}).get("nickname", ""))]
mentioned = [a for a in acts if a.get("type") == "mentioned"]

print(f"issue #{number}  state={issue.get('state')}  comments={issue.get('comment_count')}")
print(f"  activities      : {len(acts)}  其中 mentioned={len(mentioned)}")
print(f"  bot 回帖        : {len(bot_comments)}")

# ② Bot 回帖里给出的提交号
shas = []
for c in bot_comments:
    for m in re.findall(r"`([0-9a-f]{7,40})`", c.get("body") or ""):
        if m not in shas:
            shas.append(m)
print(f"  回帖提到的 sha  : {', '.join(shas[:6]) if shas else '（无）'}")

print()
if not mentioned:
    print("⚠️  activities 里没有 mentioned —— 很可能没 @ 到 Bot。")
    print("    首行须为 @npc/CodeBuddy(deepseek-v4.1-flash)，不能写 @人类。")
elif not bot_comments:
    print("⏳ 已触发，但 Bot 还没回帖。继续轮询（通常 40 秒 ~ 20 分钟）。")
elif not shas:
    print("⚠️  Bot 回了帖，但没给提交号 —— 只算「收到」，不算「已交付」。")
    print("    可追问：请给出分支名与提交号。")
else:
    last = bot_comments[-1]
    print(f"✅ Bot 已回帖并给出提交号（最近一条 {last.get('created_at')}）。")
    print("   下一步：git fetch origin <branch> && git log --oneline origin/<branch> -5")
    print("   核对 sha 在不在、diff 改了什么 —— 别只信回帖。")

if issue.get("state") != "open":
    print(f"\n注意：issue 状态为 {issue.get('state')}，已不在 open。")
PY
  rm -rf "$d"
}

cmd_list() {
  local size="${1:-20}"
  api_get "issues?page=1&page_size=$size"
  echo
}

case "${1:-}" in
  create)  shift; cmd_create "$@" ;;
  comment) shift; cmd_comment "$@" ;;
  show)    shift; cmd_show "$@" ;;
  status)  shift; cmd_status "$@" ;;
  list)    shift; cmd_list "$@" ;;
  *)
    cat >&2 <<'USAGE'
用法:
  scripts/cnb-issue.sh create  "标题" body.md [labels] [priority]
  scripts/cnb-issue.sh comment <issue_number> comment.md
  scripts/cnb-issue.sh show    <issue_number>
  scripts/cnb-issue.sh status  <issue_number>    # 判定 Bot 是否已交付
  scripts/cnb-issue.sh list    [page_size]

环境变量: CNB_REPO (默认 mengxa.com/Octop-electron) / CNB_TOKEN
USAGE
    exit 1
    ;;
esac
