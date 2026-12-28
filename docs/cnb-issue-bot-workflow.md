# 向 CNB 提需求、让 Bot 承接开发的完整流程

本文记录「本机做验证与复核 → 在 cnb.cool 上提 Issue → 由 `@npc/CodeBuddy`
承接开发 → **获取结果** → 复核回帖」的完整操作办法。已在 `mengxa.com/Octop-electron`
上实跑验证（Issue #19 / #21 / #23 / PR #22 一轮完整闭环）。

**分工是固定的**：本机只做连通性验证、代码复核与文档沉淀；**实际代码开发由
Bot 在 CNB 侧完成**。本地不重复实现已在 Issue 里交付的功能。

## 全流程一图

```
① 取令牌 (§0)
      ↓
② 读已有 Issue 摸现状 (§1)  ← 必读评论，里面常藏着上一轮的结论修正
      ↓
③ 写正文：首行 @npc/CodeBuddy (§2)  ← 唯一的触发方式
      ↓
④ 提交 Issue（Python 生成 JSON + curl --data-binary）(§3)
      ↓
⑤ 写「请开好权限」段 (§4)  ← Bot 推不上去的头号原因
      ↓
⑥ 获取结果：轮询评论 + 验 sha + 查 activities (§5)  ← 最容易漏的一环
      ↓
⑦ 独立复核（worktree + junction）(§6)
      ↓
⑧ 回帖复核结论（首行仍须 @npc/CodeBuddy）(§6)
      ↓
⑨ Bot 确认收尾 → 等人工合并 PR
```

**三个最容易卡住的地方**（都实测踩过）：

| 卡点 | 表现 | 在哪 |
|---|---|---|
| 令牌取错来源 | 调 API 稳定 401 `errcode:16` | §0 / §7 坑 1 |
| 回帖没 @ 到 Bot | 48 分钟毫无动静，且**无任何报错** | §2 / §5.4 |
| 权限没开 | Bot 回了「推不上去」 | §4 |

---

## 0. 前置条件

| 项 | 值 |
|---|---|
| API 基地址 | `https://api.cnb.cool`（**不是** `cnb.cool`，见 §7 坑 2） |
| 仓库标识 | `组织/仓库名`，不带 `.git`，如 `mengxa.com/Octop-electron` |
| 令牌来源 | `~/.ssh/.cnb_token`（旧路径 `~/.cnb_token` 也接受），或用 `CNB_TOKEN_FILE` 指向别的凭据文件，见下 |
| 令牌权限 | 创建/评论 Issue 需 `repo-issue:rw`；派单需 `repo-cnb-history:r` 等 |
| 触发 Bot | 正文首行写 `@npc/CodeBuddy(deepseek-v4.1-flash)` |

### 取令牌

> [!IMPORTANT] 令牌不得写进源码
> 本仓库是**公开**仓库。任何把 token 硬编码进 `.py` / `.sh` 的写法都会随
> `git push` 永久留在历史里，等于公开泄露——删除文件也抹不掉。
>
> **统一入口**：`scripts/cnb_npc_token.py` 的 `resolve_cnb_token()`。
> 优先级：`CNB_TOKEN` 环境变量 → 凭据文件（`CNB_TOKEN_FILE` 可覆盖路径，
> 默认 `~/.ssh/.cnb_token`，回退 `~/.cnb_token`）。

凭据文件是 **CNB 网页复制出来的文本块**，不是单个值：

```
名称: <token 名>
创建时间: <时间>
令牌: <27 位字母数字>
```

`resolve_cnb_token()` 认得下面几种写法，命中任一即可：

| 形式 | 例子（占位值） | 出处 |
|---|---|---|
| `cnb:` 前缀（git 凭据） | `cnb:<27位令牌>` | `~/.cnb_token`（与 `readCnbToken()` 一致，取冒号后的密码段） |
| `令牌:` / `Token:` 标签 | `Token: <27位令牌>` | CNB 网页复制出的文本块 |
| 裸值 | `<27位令牌>` | 单值文件 |
| `CNB_TOKEN=` | `CNB_TOKEN=<27位令牌>` | KEY=VALUE 文件 |

> [!NOTE]
> 一个文件里有多段令牌（如 `octop-electron-three-git-repo-npc-start` 与
> `octop-deploy-key` 并列）时，`resolve_cnb_token()` **取第一个**；要取指定那一段用
> `resolve_named_cnb_token("<令牌名>")`。本机（2026-12-09 起）多令牌布局在
> `~/.ssh/.cnb_token`，第一段就是 `octop-electron-three-git-repo-npc-start`，默认解析即命中，
> 无需再设 `CNB_TOKEN_FILE`；仅当凭据在别处时才用它指路：
>
> ```bash
> export CNB_TOKEN_FILE="$HOME/.ssh/.cnb_token"
> ```

所以取令牌必须**按标签取值**，不能 `cat` 整个文件：

```bash
# 推荐：走统一模块（自动处理标签、中英文、多个 token 取首个）
export CNB_TOKEN="$(python -c 'import sys; sys.path.insert(0,"scripts"); from cnb_npc_token import resolve_cnb_token; print(resolve_cnb_token())')"

# 或直接用环境变量（CI 里推荐）
export CNB_TOKEN=...
```

> ⚠️ **不要用 `~/.git-credentials` 里的那条**。那里的 cnb 凭据与 API 令牌不同源，
> 实测带 `Authorization: Bearer` 调用 API 返回 401
> `{"errcode":16,"errmsg":"The task will not run because the user is not logged in."}`。
> 详见 [git-credentials.md](./git-credentials.md)。

> ⚠️ **令牌一旦进过公开仓库，必须视为已泄露**：立刻去 CNB 后台吊销并重新签发。
> 改代码只是止住后续泄露，历史里的旧值仍在（吊销后即失效，但代码扫描会持续告警）。

### 派单脚本

两个脚本封装了「派单 → 等构建结束」，替代手工 `curl`：

```bash
# 派单并阻塞等待（--wait），返回 0=success 1=失败 2=超时 3=缺令牌
python scripts/dispatch_cnb_npc.py <repo> <branch> <body.md> [--title T] [--wait]

# 只轮询某个 sn 的结果
python scripts/poll_cnb_npc.py <repo> <sn> [--interval 30] [--timeout 3600]
```

两者都不接受 token 参数——统一从 `resolve_cnb_token()` 取。缺令牌时以退出码 3
结束并给出可操作提示，**不会**带着空凭据调用 API。

---

## 1. 先摸清现状：读已有 Issue 与评论

提新需求前先看同类 Issue 怎么写的，避免重复造轮子、也避免踩别人已修的坑。

```bash
# 列出 Issue（按 number 倒序看最新的）
curl -s \
  -H "accept: application/json" \
  -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/mengxa.com/Octop-electron/-/issues?page=1&page_size=10"
```

单条 Issue 正文与评论：

```bash
curl -s -H "accept: application/json" -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/mengxa.com/Octop-electron/-/issues/21" -o issue21.json

curl -s -H "accept: application/json" -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/mengxa.com/Octop-electron/-/issues/21/comments?page=1&page_size=20" -o c21.json
```

**必须读评论**。Bot 的回帖里往往藏着上一轮的结论修正（例如 Issue #21 里
base 守卫的判据方向被推翻过一次），这些结论直接决定新需求该怎么写。

### 接口规格（来自 `https://api.cnb.cool/swagger.json`）

| 动作 | 方法与路径 | 请求体关键字段 |
|---|---|---|
| 列出 Issue | `GET /{repo}/-/issues` | — |
| 读 Issue | `GET /{repo}/-/issues/{number}` | — |
| 创建 Issue | `POST /{repo}/-/issues` | `title`(必), `body`, `labels`, `assignees`, `priority`, `start_date`, `end_date`, `invisible` |
| 评论 | `POST /{repo}/-/issues/{number}/comments` | `body`(必), `work_mode` |
| 读评论 | `GET /{repo}/-/issues/{number}/comments` | — |
| 改 Issue | `PATCH /{repo}/-/issues/{number}` | 同创建 Issue 的可选字段 |

`priority` 取值：`-2P` / `-1P` / `P0` / `P1` / `P2` / `P3`。

---

## 2. 写 Issue 正文：固定骨架

这是实跑验证有效的骨架，**照这个结构写**：

````markdown
@npc/CodeBuddy(deepseek-v4.1-flash)

## 背景

（前置 issue 编号 + 合并提交号 + 本机复核结论的指向）

### 实测证据

（真实命令 + 真实返回，不要写"疑似""可能"。没有证据的结论 Bot 不会信）

## 任务范围

### A. 后端代码（必做）

| # | 内容 | 落点 |
|---|---|---|
| A1 | ... | `src/...` |

### B. 客户端修复（必做）

（同样用表格，带落点文件）

### C. 发布流程（必做）

1. ...

## 协议（规格已定，照做不要自创）

（请求/响应格式，明确标注"强制校验点"）

## ⚠️ 请开好权限

（见 §4）

## 可直接采纳的参考实现

（复核时已实现并验证通过的实现，给出分支与提交号，让 Bot 可以直接采纳）

## 验收

| # | 用例 | 判定 |
|---|---|---|

**本地只做冒烟**：`tsc`、相关单文件用例。全量测试交 `.cnb.yml`，不要在本地跑全量。
````

### 各段的作用

| 段 | 为什么必须写 |
|---|---|
| 首行 `@npc/CodeBuddy(deepseek-v4.1-flash)` | **触发 Bot 的唯一方式**。必须放正文第一行，不能放代码块里，也不能靠 assignees |
| 实测证据 | Bot 会自己复核；没有可复现的证据，它要么不做，要么按错误前提做 |
| 任务范围表格 | 带**落点文件**的表格让 Bot 直接定位，不用猜 |
| 协议段 | 标注"已定，照做不要自创"，防止 Bot 自创一套不兼容的协议 |
| 请开好权限 | 见 §4 |
| 参考实现 | 已验证过的代码给 Bot 兜底，能显著降低来回返工 |
| 验收表 | 用例 + 判定两列，Bot 自测和你复核用同一张表 |

### 落点要写到行

```
❌ 清单端点没实现
✅ `GET /api/desktop/dashboard-manifest` 路由 → `src/octop/api/routers/desktop/dashboard_update.py`
✅ 壳把 401 当 "manifest unavailable" 静默跳过 → `desktop/src/main/dashboard-update/manager.ts:145`
```

行号会漂，但**给出文件与函数名仍然有效**，行号只是定位加速器。

### ★ 回帖也必须 @ Bot —— 这是最容易踩的坑

**首行 `@npc/CodeBuddy(deepseek-v4.1-flash)` 不只是建 Issue 时要写，**
**回帖（复核结论、追问、确认）时同样必须写**。

2026-12-02 实测踩中：Issue #21 里每条评论首行都写了 `@npc/CodeBuddy(...)`，
Bot 每次都回。轮到 Issue #23 的复核帖，我把首行写成了
`@cnb.dQ1kL4C0gHA(爱美食)`（**@ 人类自己**），结果 **48 分钟 Bot 一动不动**。

排查方法是看活动流：

```bash
curl -s -H "accept: application/json" -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/{repo}/-/issues/{number}/activities?page=1&page_size=20"
```

```jsonc
// 正确 @ 了 Bot —— 有 mentioned 活动，Bot 会被触发
{"created_at": "...", "type": "mentioned"}
// 只 @ 了人类 —— 只有 commented，没有 mentioned，Bot 压根没收到
{"created_at": "...", "type": "commented"}
```

**判据：发完帖看 activities 里有没有 `mentioned`。没有就是没 @ 对。**
补发一条正确 @ 的帖子后，Bot 38 秒内就回了。

### ★ 新建 Issue 也可能不触发 —— 别只看正文写了 @

2026-12-03 实测（Issue #24）：正文首行严格按格式写了
`@npc/CodeBuddy(deepseek-v4.1-flash)`，创建后活动流却**只有 `opened`、`mentioned=0`**，
Bot 一动不动。补发一条首行同样正确 @ 的评论后，activities 才出现 `mentioned`，
Bot 随后正常交付（分支 + 提交号齐全）。

结论：**唯一判据是 activities，不是「正文里写了 @」**。建完 Issue 立刻查一次
activities；若只有 `opened` 没有 `mentioned`，直接补发一条正确 @ 的评论触发，
不要原地等。评论触发比新建 Issue 更可靠，见 §3 边界。

> Bot 回复时首行写的是 `@cnb.dQ1kL4C0gHA(爱美食)`（@ 回你）—— 那是 Bot 在跟你说话，
> 不是你在 @ Bot。**两个方向别搞混**：你 → Bot 用 `@npc/CodeBuddy(...)`。

---

## 3. 正文生成与提交

**请求体必须用 Python 生成**，不要用 PowerShell 5.1 的 `ConvertTo-Json`
（它生成的多行/中文载荷会被服务端判为 `invalid post form body`，HTTP 400）。

```python
import json
payload = {
    "title": "[F11] 桌面端登录全链路日志：收敛到 desktop.log",
    "body": open("issue_body.md", encoding="utf-8").read(),
    "labels": ["feature", "desktop"],
    "priority": "P2",
}
open("issue.json", "w", encoding="utf-8").write(json.dumps(payload, ensure_ascii=False))
```

发送（用 `--data-binary "@issue.json"`，**不要用 `-d`** —— 部分 curl 版本对
`@file` 会做 CRLF/编码处理）：

```bash
curl -s -X POST \
  -H "accept: application/json" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOK" \
  --data-binary "@issue.json" \
  "https://api.cnb.cool/mengxa.com/Octop-electron/-/issues"
```

成功返回 **201** 与完整 issue 详情（含 `number`）。

回帖（复核结论、追问、确认）：

```bash
curl -s -X POST \
  -H "accept: application/json" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $TOK" \
  --data-binary "@comment.json" \
  "https://api.cnb.cool/mengxa.com/Octop-electron/-/issues/21/comments"
```

### 边界

- `labels` / `assignees` / `priority` 需要 **Reporter 及以上**角色；保密仓库要 Master。
- 评论里的 `@npc/CodeBuddy(deepseek-v4.1-flash)` 同样能触发 Bot —— 用它来追问，
  比新建 issue 更省事。
- 网页路径与 API 路径**不一样**（见 §7 坑 3），发给人看的链接用后者。

---

## 4. 提醒 Bot 开好权限（必写段）

这一段是**必写的**。Bot 拿到了任务但推不上去，最常见的失败就是权限。

````markdown
## ⚠️ 请开好权限

**需要 bot 具备向 `<目标分支>` 推送代码的权限。**

请确认以下状态：

- 你的工作分支 `<目标分支>` 已合入 develop（合并提交 `<sha>`），**新工作请从这个分支起**，
  并先执行 `git fetch origin && git merge origin/develop`
- 若推新分支，确保具备该分支写权限；**不要直接推 `develop`**
- 推送后在本 issue 下回帖说明**分支名与提交号**，便于复核
````

**要点**：

| 写法 | 原因 |
|---|---|
| 给出**目标分支名**和它是否已合入 develop | Bot 不知道该从哪起、也不该自己开新分支 |
| 明确 `git fetch origin && git merge origin/develop` | develop 一直在前进，不 merge 就是基于旧代码改，PR 会冲突 |
| **禁止直推 develop** | 保护主干；Bot 默认会开分支，但写明更稳 |
| 要求**回帖说明分支名与提交号** | 否则你不知道去哪儿复核 |

### 复核时留意 Bot 的推送失败

Issue #21 里 Bot 的第一轮回帖就报了：

> 推到远端时被拒 —— **这个分支已经有人推过了**，我没有覆盖，而是接在它上面收敛

CNB 上多个 NPC 可能**并行做同一件事**。Bot 自己会发现并合并，这不算失败；
但你要在回帖里**确认它接的是哪一份**，别让两份实现悄悄分叉。

---

## 5. 获取结果：Bot 到底干完没有

提交完不等于交付完。Bot 是**异步**的，必须主动轮询。三类信号，**缺一不可**：

| 信号 | 看什么 | 含义 |
|---|---|---|
| ① 评论数变化 | `comment_count` 变大 | Bot 说话了（但可能只是"收到"） |
| ② **提交号** | Bot 回帖里给出的 `sha` | Bot **真的写了代码** |
| ③ 远端分支 | `git ls-remote` 的新 SHA | 代码**真的推上去了** |

只有 ②③ 对上，才算「有结果」。**光有 ① 不算** —— Bot 可能只回一句「收到」。

### 5.1 轮询评论（最常用）

```bash
# 只看计数，适合循环轮询
curl -s -H "accept: application/json" -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/{repo}/-/issues/{number}" \
  | python -c "import json,sys; d=json.load(sys.stdin); print(d['comment_count'], d['updated_at'])"
```

轮询脚本（每 15 秒查一次，超过 N 条就停）：

```bash
base=$(comment_count_now)
for i in $(seq 1 20); do
  sleep 15
  c=$(comment_count_now)
  [ "$c" -gt "$base" ] && { echo "有新评论"; break; }
done
```

**实测响应时间**：Bot 通常 **40 秒 ~ 20 分钟**回帖。超过 1 小时没动静，
八成是**没 @ 到它**（见 §5.4），不是它慢。

### 5.2 判定「Bot 真的动手了」

Bot 的回帖会带**分支名 + 提交号**，例如：

```
推在 **`feature/dashboard-hot-update-server`**，提交 **`ff796108`**
```

拿到 `sha` 后**必须自己验一遍**，不能只信回帖：

```bash
git fetch origin <branch>
git log --oneline origin/<branch> -5      # sha 在不在
git diff <上一个sha>..<新sha> --stat       # 改了什么
git ls-remote --heads origin <branch>     # 远端真的到这儿了吗
```

> 三种「假完成」都实测见过：
> - 回帖说有 `sha`，但**分支上没这个提交**（推失败了没提）
> - 分支有提交，但**没推**到 origin
> - 推了，但**推到另一个分支**（多分支并存时容易发生）

### 5.3 查活动流：判断 Bot 是否被触发

```bash
curl -s -H "accept: application/json" -H "Authorization: Bearer $TOK" \
  "https://api.cnb.cool/{repo}/-/issues/{number}/activities?page=1&page_size=20"
```

关键看 `type`：

| `type` | 含义 |
|---|---|
| `opened` | Issue 创建 |
| `commented` | 有人发评论 |
| `mentioned` | **有人被 @ 了** —— Bot 被触发时会出现 |

```jsonc
{"created_at":"...","type":"commented"}   // 只是发了条普通评论
{"created_at":"...","type":"mentioned"}   // @ 生效了，Bot 会收到
```

### 5.4 Bot 不响应时的排查顺序

按这个顺序查，**别跳步**：

| # | 检查 | 判据 | 处置 |
|---|---|---|---|
| 1 | activities 有没有 `mentioned` | 没有 → **没 @ 到 Bot** | 补发一条首行 `@npc/CodeBuddy(...)` 的评论 |
| 2 | 首行是不是 `@人类` | 是 → 错 | 同上 |
| 3 | 是否在代码块/引用块里 @ | 是 → 不生效 | 移到正文第一行 |
| 4 | 令牌是否有效 | 401 | 见 §0 |
| 5 | Bot 是否已回「收到」但没给 sha | 是 → 只是确认，没干活 | 追问：明确要求给出分支名与提交号 |

> **实测案例**：Issue #23 的复核帖首行误写成 `@cnb.xxx(爱美食)`（@ 我自己），
> activities 里只有 `commented`、**没有 `mentioned`**，Bot 48 分钟没动静。
> 补发一条正确 @ 的帖子后，**38 秒**就回了。

### 5.5 结果的完整判据（验收表）

一个 Issue 从提出到收尾，这些都要对上才算完：

| 阶段 | 判据 | 谁验 |
|---|---|---|
| 已受理 | Bot 回帖（带或不带 sha） | 看 activities |
| 已交付 | 回帖给出**分支名 + 提交号**，且远端真的有 | `git ls-remote` |
| 已自测 | Bot 给出**冒烟数据**（tsc / 单测数字），并声明**没跑全量** | 读回帖 |
| 已复核 | 你独立跑过（worktree + junction），结论回帖 | §6 |
| 已收尾 | Bot 明确「无遗留动作」，你确认 | 回帖 |

> Bot 的自我报告**要交叉验证**。它说「29 passed」是真的，但你换个环境跑可能
> 数字不同（依赖版本、产物）。**别把它的数字当成你的结论**。

---

## 6. 复核与回帖

Bot 回帖后（且 §5 的三类信号都对上了），本机做**验证与复核**，然后在 issue 下回帖。

### 复核方式

```bash
# 用 worktree 独立复核 Bot 的分支，不污染当前工作区
git fetch origin
git worktree add ../octop-review origin/feature/xxx
cd ../octop-review
```

worktree 里**缺 `node_modules`**，直接跑测试会 `ERR_MODULE_NOT_FOUND`。
用 junction 链到主工作区即可：

```bash
# Windows：目录联接，不需要管理员
cmd //c mklink /J "D:\Octop-electron\desktop\src\node_modules" "D:\Octop-electron-review\desktop\src\node_modules"
```

### 复核结论要分级

照 Issue #21 里已验证有效的三段式回帖：

1. **✅ 已验证通过** —— 逐条列，带真实命令与真实数字
2. **❌ 有结论要改** —— 说清「哪一条、为什么错、正确的是什么」，并给出可复现的证据
3. **要求 Bot 落地** —— 落到具体提交号或具体改法

> 复核的判据要**与壳的实际行为一致**，不是与文档一致。
> Issue #21 里 base 守卫的判据方向被推翻过两次，根因就是「按文档推理」而不是
> 「按代码实际行为复跑」。改判据时，先问「壳真正是怎么做的」，再问「文档怎么说」。

### 复核分工（本地只做冒烟）

| 项 | 做法 |
|---|---|
| 类型检查 | `tsc --noEmit` / `tsc -b` |
| 相关单测 | 只跑**改动相关**的单文件 |
| 全量测试 | **交给 `.cnb.yml`**，本地不跑 |
| 产物级验证 | 用真实构建产物跑（如白名单 vs 真实扩展名集合） |

### 回帖首行必须 @ Bot

```markdown
@npc/CodeBuddy(deepseek-v4.1-flash)

## 复核通过 —— `<sha>` 确认收

（逐条确认 Bot 的加固点 + 最终验证数据）
```

> ⚠️ **不要写 `@cnb.xxx(爱美食)`** —— 那是 @ 人类自己，Bot 收不到，且没有任何报错。
> 这是实测踩过的坑，详见 §2「回帖也必须 @ Bot」。

---

## 7. 踩坑记录

1. **令牌要用 `~/.cnb_token`，不是 `~/.git-credentials` 的那条**。后者调 API 稳定 401
   `errcode:16`。文件内容带 `cnb:` 前缀，要剥掉。
2. **不要在 `cnb.cool` 主域上调 API**。主域是 Next.js 前端，所有未知路径（含 `/api/*`）
   都返回 HTTP 200 的 SPA 404 页面，会掩盖真实错误。API 必须走 `api.cnb.cool`。
3. **网页路径与 API 路径不一样**，给人发链接用后者：
   - Issue 列表 / 单条：`https://cnb.cool/{org}/-/repos/{repo}/-/issues[/{number}]`
   - `https://cnb.cool/{org}/{repo}/...` 一律 404（不是 SPA 200），容易误判为「仓库不存在」
4. **不要加 `/v1` 前缀**。网关对未认证请求一律先回 401，与路径是否存在无关。
   判定「路径是否正确」必须携带有效 token 再看返回码。
5. **请求体用 Python 生成 + `curl --data-binary "@file"`**。别用 `ConvertTo-Json`，别用 `-d`。
6. **`Accept` 头**：文档要求 `application/vnd.cnb.api+json`，实测 `application/json` 也可。
7. **令牌按仓库授权，换仓库会 403**：`403 {"errcode":10024,"errmsg":"The token's resource does not match this request."}`，
   容易被误判成「接口不对」。
8. **CNB 的 issue 正文不是 Markdown 渲染的富文本**，但**代码块、表格、标题都按 Markdown 解析**——
   Issue #21 里 Bot 的回帖用了完整表格与代码块，渲染正常。
9. **Actions 里的 `CNB_TOKEN` 可能过期，镜像会静默落后**：分支在 cnb 上停在旧 SHA，
   而 GitHub 上已推的提交**不会**自动到 cnb.cool。核查方法见
   [cnb-mirror.md](./cnb-mirror.md)。
10. **回帖忘了 @ Bot → Bot 不响应，且没有任何报错**。首行写 `@npc/CodeBuddy(...)`
    才会触发；写 `@人类` 只会发一条普通评论。查 activities 有没有 `mentioned` 可自证。
    详见 §2「回帖也必须 @ Bot」。
11. **新建 Issue 正文写了 @ 也可能不触发**（2026-12-03，Issue #24）。创建后 activities
    只有 `opened`、`mentioned=0`，Bot 不动；补发一条正确 @ 的评论才触发。
    **建完立刻查 activities，没有 `mentioned` 就补发评论，不要等。** 详见 §2 末节。

---

## 8. 一键脚本

仓库内 `scripts/cnb-issue.sh` 封装了「取令牌 → 生成 JSON → 提交 → 回帖 → **判结果**」：

```bash
# 提 issue（正文来自文件）
scripts/cnb-issue.sh create "标题" body.md

# 回帖
scripts/cnb-issue.sh comment 21 comment.md

# 读 issue + 评论
scripts/cnb-issue.sh show 21

# ★ 判定 Bot 是否已交付（§5 的三类信号一次看全）
scripts/cnb-issue.sh status 23
```

`status` 的输出与判据：

```
issue #23  state=open  comments=5
  activities      : 8  其中 mentioned=2      ← ② 被 @ 过，Bot 会收到
  bot 回帖        : 2
  回帖提到的 sha  : ff796108, 901098af, ...  ← ② Bot 真的给了提交号

✅ Bot 已回帖并给出提交号（最近一条 ...）。
   下一步：git fetch origin <branch> && ...
```

它会替你判三种情况：

| 输出 | 含义 | 下一步 |
|---|---|---|
| `⚠️ 没有 mentioned` | 没 @ 到 Bot | 补发 `@npc/CodeBuddy(...)`，见 §5.4 |
| `⏳ 已触发但没回帖` | 正常等待中 | 继续轮询 |
| `⚠️ 回了帖但没给 sha` | 只是「收到」 | 追问要分支名 + 提交号 |
| `✅ 已给出提交号` | 有交付 | 去 `git fetch` 复核 |

脚本内已包含令牌读取、Python 生成 JSON、`--data-binary` 发送、
UTF-8 无 BOM 落盘、以及 **JSON 走文件而非 argv**（issue 正文太长，
当命令行参数会 `Argument list too long`）这几个坑的处理。

---

## 9. 关联文档

- [cnb-openapi.md](./cnb-openapi.md) —— CNB Open API 的通用调用约定与踩坑
- [git-credentials.md](./git-credentials.md) —— 凭据管理与体检脚本
- [cnb-mirror.md](./cnb-mirror.md) —— GitHub → CNB 镜像同步与排查
- [desktop-dashboard-hot-update.md](./desktop-dashboard-hot-update.md) —— 热更新协议与发布流程
