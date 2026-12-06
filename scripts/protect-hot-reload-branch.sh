#!/usr/bin/env bash
# 为桌面端热加载专属分支配置 GitHub 分支保护（禁止删除 + 禁止 force push）。
# 需用仓库管理员账号 zhuimeng2026-hub 执行：
#   gh auth login --hostname github.com
#   bash .dev-verify/protect-branch.sh
set -euo pipefail

REPO="zhuimeng2026-hub/Octop-electron"
BRANCH="feat/desktop-full-hot-reload"

echo "== 当前身份 =="
gh api user --jq '.login'

echo "== 应用保护规则 =="
gh api -X PUT "repos/${REPO}/branches/${BRANCH}/protection" --input - <<'JSON'
{
  "required_status_checks": null,
  "enforce_admins": true,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_linear_history": false,
  "allow_fork_syncing": true,
  "block_creations": false,
  "required_conversation_resolution": false,
  "lock_branch": false,
  "allow_ignored_changes": false
}
JSON

echo "== 校验 =="
gh api "repos/${REPO}/branches/${BRANCH}/protection" --jq \
  '{allow_deletions: .allow_deletions.enabled, allow_force_pushes: .allow_force_pushes.enabled, enforce_admins: .enforce_admins.enabled}'
echo "完成"
