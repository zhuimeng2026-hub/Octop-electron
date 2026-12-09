# CNB Open API 调用方法（api.cnb.cool）

在 cnb.cool 上做自动化操作（创建 Issue、评论、读取仓库信息等）时使用的 REST API 调用约定。本文记录实际验证过的调用方式与踩过的坑。

## 基本约定

| 项 | 值 |
|---|---|
| API 基地址 | `https://api.cnb.cool` |
| Web 基地址 | `https://cnb.cool`（**不提供 API**，未知 `/api/*` 路径会被前端 SPA 兜底为 200 的 "Page not found" HTML 页，极易误判） |
| 路径前缀 | **无版本前缀**。直接 `/user/...`、`/{repo}/-/{resource}`，不要加 `/v1` 或 `/api/v4`（加上后会 404） |
| Swagger | `https://api.cnb.cool/swagger.json`，交互式文档 `https://api.cnb.cool` |

## 鉴权

使用访问令牌（Access Token），通过请求头传递：

```
Authorization: Bearer <token>
accept: application/json
```

- 令牌申请：cnb.cool 个人设置 → 访问令牌；不同接口要求不同权限（如创建 Issue 需 `repo-issue:rw`）。
- 仓库 https git 凭据（`.git-credentials` 中 `https://<user>:<token>@cnb.cool/...`）里的令牌与 API 令牌是同一体系，可直接用于 API 鉴权。
- 未带鉴权访问受保护接口返回 `401 {"errcode":16,"errmsg":"...not logged in"}`；路径不存在返回 `404 {"errcode":5,"errmsg":"Resource not found."}`。注意：**先 401 后 404** —— 网关未认证时即使路径不存在也返回 401，容易误以为路径正确。

## Issue 接口

仓库标识格式：`组织/仓库名`（不带 `.git` 后缀），如 `mengxa.com/Octop`。

### 列取 Issue

```bash
curl -s \
  -H "accept: application/json" \
  -H "Authorization: Bearer <token>" \
  "https://api.cnb.cool/{repo}/-/issues?page=1&page_size=20"
```

### 创建 Issue

`POST /{repo}/-/issues`，需 `repo-issue:rw` 权限。请求体（JSON）常用字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `title` | 是 | 标题 |
| `body` | 否 | 正文，Markdown |
| `labels` | 否 | 标签数组，最多 10 个 |
| `assignees` | 否 | 处理人数组，最多 8 个 |
| `priority` | 否 | `-2P` / `-1P` / `P0` / `P1` / `P2` / `P3` |
| `start_date` / `end_date` | 否 | `YYYY-MM-DD` |
| `invisible` | 否 | 是否私密 issue |

```bash
curl -s -X POST \
  -H "accept: application/json" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  --data-binary "@issue.json" \
  "https://api.cnb.cool/{repo}/-/issues"
```

成功返回 `201` 与完整 issue 详情（含 `number`）。

完整端点列表见 swagger.json 中的 `/{repo}/-/issues*` 系列（评论、标签、处理人、附件上传等）。

### 评论（读取与写入）

```bash
# 发评论
curl -s -X POST \
  -H "accept: application/json" -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  --data-binary "@comment.json" \
  "https://api.cnb.cool/{repo}/-/issues/{number}/comments"

# 读评论（用于获取结果 / 轮询）
curl -s -H "accept: application/json" -H "Authorization: Bearer <token>" \
  "https://api.cnb.cool/{repo}/-/issues/{number}/comments?page=1&page_size=50"
```

请求体：`{"body": "...", "work_mode": false}`，`body` 必填。

### 活动流（判断 @ 是否生效）

```bash
curl -s -H "accept: application/json" -H "Authorization: Bearer <token>" \
  "https://api.cnb.cool/{repo}/-/issues/{number}/activities?page=1&page_size=50"
```

返回的每条活动带 `type` 字段。**`mentioned` 是判断「@ 是否真的生效」的唯一信号**：

| `type` | 含义 |
|---|---|
| `opened` | Issue 被创建 |
| `commented` | 有人发了评论（**不代表 @ 生效**） |
| `mentioned` | 有人被 @ 了 —— Bot 被触发时会出现 |

> 实测：给 Bot 发的帖子若首行写成 `@人类`，只会产生 `commented`、**没有 `mentioned`**，
> Bot 完全收不到，且没有任何报错。这是最隐蔽的坑。

### 判定「Bot 是否已交付」

光有评论不算交付。三个信号要对上：

1. `comment_count` 变大（Bot 说话了）
2. Bot 回帖里给出**分支名 + 提交号**（`sha`）
3. 远端分支真的到了那个 `sha`（`git ls-remote`）

只有 2 + 3 对上才算有结果。光有 1，Bot 可能只回了一句「收到」。

`scripts/cnb-issue.sh status <number>` 把这三项一次判完，见
[cnb-issue-bot-workflow.md](./cnb-issue-bot-workflow.md) §5 / §8。

### Web 页面路径（不是常规形状）

API 路径与网页路径**不一样**，写文档链接时别用 `cnb.cool/{org}/{repo}/...`：

| 目标 | 正确路径 |
|---|---|
| 仓库首页 | `https://cnb.cool/{org}/-/repos/{repo}` |
| Issue 列表 / 单条 | `https://cnb.cool/{org}/-/repos/{repo}/-/issues[/{number}]` |

例：`https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/23`。
`cnb.cool/mengxa.com/Octop/...` 一律返回 404（不是 SPA 200），容易误判为「仓库不存在」。

### 读取仓库内容（核对镜像是否同步）

```
GET /{repo}/-/git/contents/{file_path}?ref={branch}
```

返回的 `content` 是 **base64**，要解码后再判断内容；不解析 base64 会误以为「文件里没有目标关键字」。

## 踩坑记录

0. **Actions 里的 `CNB_TOKEN` 可能过期，镜像会静默落后**。2026-11-24 实测：fork 的 GitHub Actions「Mirror to CNB」因 secret 里的令牌过期而失败（`remote: 您的访问凭证已经过期。` → HTTP 400），GitHub 上已推的提交**不会**自动到 cnb.cool；分支在 cnb 上停在旧 SHA。
   核查方法（对比两个远端的 ref）：
   ```bash
   git ls-remote --heads fork > /tmp/fork.txt
   git ls-remote --heads cnb  > /tmp/cnb.txt
   git ls-remote --tags fork > /tmp/fork_tags.txt
   git ls-remote --tags cnb  > /tmp/cnb_tags.txt
   diff /tmp/fork.txt /tmp/cnb.txt
   ```
   手工补推（只做快进，不带 `--force`，与工作流策略一致）：
   ```bash
   git push cnb <branch>
   git push cnb <tag-sha>:refs/tags/<tag>
   ```
   推送需要的是仓库**写**权限的令牌；本机 `.git-credentials` 里的凭据若仍有效，可直接用于 API 与 git 两种操作。
   **2026-12-10 复核结论**：fork 的 secret 已更换，镜像连续四次 success，GitHub 与 cnb.cool 的
   `develop` 同为 `08fb25de`；剩余 refs 差异只有 CNB 自有的 `ci/reports` 与镜像不删目标端多余 ref
   的既有设计（`feat/video-agent-ui`），清理需人工确认。
1. **不要加 `/v1` 前缀**。探测时容易从 `/v1/...` 的 401 误推断版本前缀存在；实际网关对未认证请求一律先回 401，与路径是否存在无关。判定「路径是否正确」必须携带有效 token 再看返回码。
2. **不要在 `cnb.cool` 主域上调 API**。主域是 Next.js 前端，所有未知路径（包括 `/api/*`）都返回 HTTP 200 的 SPA 404 页面，会掩盖真实错误。API 必须走 `api.cnb.cool`。
3. **请求体生成避开 PowerShell 5.1 的 `ConvertTo-Json`**：它生成的多行/中文载荷可能被服务端判为 `invalid post form body`（HTTP 400）。建议用 Python 生成：
   ```python
   import json
   payload = {"title": "...", "body": open("body.md", encoding="utf-8").read()}
   open("issue.json", "w", encoding="utf-8").write(json.dumps(payload, ensure_ascii=False))
   ```
   并用 `curl --data-binary "@issue.json"` 发送（UTF-8 无 BOM），不要用 `-d`（部分 curl 版本对 `@file` 会做 CRLF/编码处理）。
4. **`Accept` 头**：文档要求按接口 `produces` 设置（Issue 接口为 `application/vnd.cnb.api+json`，实测 `application/json` 也可）。
5. **令牌按仓库授权，换仓库会 403**。同一把令牌不是全平台通用的：拿 A 仓的令牌读 B 仓会返回
   `403 {"errcode":10024,"errmsg":"The token's resource does not match this request."}`，
   容易被误判成「接口不对」。本机 `envctl creds` 里的 `CNB_TOKEN_OCTOP` 指向的是 `mengxa.com/Octop`，
   读 `mengxa.com/Octop-electron` 要用 credential store 里那条（见 [git-credentials.md](./git-credentials.md)）。
6. **查流水线状态用 `/-/build/*`，别猜路径**。构建历史、构建状态、stage 日志、停止/触发构建的端点见
   [git-history-rewrite.md](./git-history-rewrite.md) §8；
   `.cnb.yml` 注释里「token 只有 git scope 读不到 `/-/build/logs`」的说法已不成立——
   credential store 里的 cnb.cool 令牌同时可用于 API。
