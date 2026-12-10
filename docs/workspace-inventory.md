# 工作树与分支台账

> 状态：**活文档**（最近核实 2026-12-10）
> 用途：记录本仓库当前的工作树与分支状态，以及「什么可以删、什么要留」的判据。
> 背景：多会话并行开发时，工作树与分支容易堆积；本文件是整理与清理时的唯一落点。
>
> 删 ref 属于要单独评审的动作（[wip-branch-workflow.md §6](./wip-branch-workflow.md)）。
> 本文件只给现状与判据，**不代替**删除动作本身的评审。

---

## 1. 怎么读这份台账

- 「已并入」指**内容**已进 develop：合并提交本身不一定是 develop 的祖先（同一份内容可能经两条
  合并线进入），所以判据是 `git cherry develop <branch>` 为空，而不是
  `merge-base --is-ancestor`。
- 「干净」指 `git status --porcelain` 为空。
- 一个工作树被删除前，它的分支才能删；分支被某个会话占用时，工作树不能删。

## 2. 工作树（2026-12-10 收口：只剩主工作树）

| 路径 | 分支 | HEAD | 已并入 develop | 状态 | 处置 |
|---|---|---|---|---|---|
| `D:/Octop-electron` | `develop` | b328ec18 | — | **有未提交改动**（他人：cnb 发布 / issue bot 线） | 保留：改动不是本会话的；本地落后远端（记录时 12 个提交），因存在他人未提交改动无法 fast-forward；实时差距用 `git rev-list --count develop..github/develop` 查 |

`.worktrees/` **已清空**（本轮收口，见 §6 / §6.1）。删除工作树前必须先摘 junction，流程见 §6.1。

## 3. 本地分支（2026-12-10）

| 分支 | HEAD | 上游 | 已并入 develop | 处置 |
|---|---|---|---|---|
| `develop` | b328ec18 | `github/develop`（记录时远端 `dd276419`） | — | 保留（主线）；本地落后若干提交，待主工作树的他人改动落地后再同步 |
| `feat/video-agent-ui` | df04e034 | `github/feat/video-agent-ui`（**gone**） | 是（PR #55） | 可删（长期分支，需先确认无人再推） |

## 4. 远端分支（GitHub，2026-12-10）

| 分支 | HEAD | 说明 |
|---|---|---|
| `develop` | dd276419 | 集成分支（PR #67–#70 已合入） |
| `main` | 90372536 | 发布分支（只接 `v*` tag） |
| `feature/mcp-extension-registry` | f2f3fc3d | 已并入，但按长期分支保留 |
| `feature/wechat-webview2-sso-host` | e0d95f16 | 已并入，内容另有 `keep/...` tag 锚定；按长期分支保留 |

cnb.cool 侧的同步由 `Mirror to CNB` 流水线负责（PR 合并后自动同步），本地不直接推 `origin`。
GitHub 侧合并后的功能分支会被自动删除（`git ls-remote --heads github` 只剩上面 4 条），
本地残留的 remote-tracking ref 用 `git remote prune github` 清掉。

## 5. 清理判据

一个工作树可以删，当且仅当：

1. 它的分支内容已并入 develop（`git cherry develop <branch>` 为空）；
2. 工作树干净（没有未提交或未跟踪的改动）；
3. 没有正在运行的会话以它为工作目录。

一个分支可以删，当且仅当：内容已并入 develop，且它不被任何工作树占用。
远端分支删除前先确认它不是长期分支（`feature/*`、受保护分支、有 `keep/` tag 锚定的）。

## 6. 本轮处置记录（2026-12-10）

本轮为「胶囊影棚改动卡 + Agent 全能力」这条线开出过的工作树与分支，全部已并入 develop，已清理：

| 已删除 | 内容 | 并入方式 |
|---|---|---|
| 工作树 `octop-video-fix` / `octop-video-fix2` / `octop-video-fix3` / `octop-video-fix4` / `verify-develop` | 见 §2 | — |
| 工作树 `octop-video-fix5` | 影棚 Agent 入口 + 满屏预览与改/渲染/预览闭环 | PR #64 |
| 本地分支 `fix/capsule-change-card-adopt` | 改动卡采纳与影棚契约对齐 | PR #57 |
| 本地分支 `fix/capsule-edit-video-mode` | Agent 提案与影棚能力对齐 | PR #58 |
| 本地分支 `fix/capsule-breakdown-remake-handoff` | 拆解交接改递可执行的复刻项目 | PR #59 |
| 本地分支 `feat/capsule-agent-capability-align` | Agent 全能力阶段 A–F | PR #60 / #61 |
| 远端同名分支（GitHub） | 同上 | GitHub 合并后自动删除，已核对无残留 |
| 工作树 `octop-video` / `capsule-cards` | 改动卡选片范围、Agent 全能力等（均已进 develop） | `git cherry` 为空 + 没有会话占用（`claude agents --json` 复核）→ 已删；对应本地分支 `feat/capsule-change-cards` / `fix/capsule-change-card-selection` 一并删除 |
| 遗留空壳目录 `octop-video-fix2` / `octop-video-fix3` / `octop-video-fix5` / `verify-develop` / `video-relay-agent` | 只剩依赖副本的残留目录（git 已不认） | 摘掉 junction 后用 `mavis-trash` 移到回收站（可恢复） |
| 本轮 docs 的临时工作树 `hl23-docs` / `ledger-refresh` / `hl23-fix` / `green-docs` / `ledger-final` | 影棚生视频通路核实、绿色目录口径、台账刷新 | 合并后即删（PR #67–#70） |

### 6.1 删除工作树前必须先摘 junction

`git worktree remove --force` 会**跟随**目录里的 junction 删除**目标**目录的内容——历史事故：
它清空了主工作树 `desktop/src/node_modules` 的 6 万余文件。工作树里的
`dashboard/node_modules`、`desktop/src/node_modules`、`.venv` 常常被做成指向主工作树或共享目录的
junction（省磁盘），删除前必须先摘链。

安全顺序（2026-12-10 实测走通）：

1. 盘点 junction：`Get-ChildItem <worktree> -Recurse -Depth 4 -Attributes ReparsePoint`
2. 摘链（只去掉 reparse point，不动目标内容；之后该路径变成普通空目录）：
   `fsutil reparsepoint delete <path>`
3. 校验目标仍完整：对比主工作树 `dashboard/node_modules` / `desktop/src/node_modules` / `.venv` 的条目数，
   摘链前后必须一致（本轮 769 / 295 / 8 前后不变）。
4. 删工作树：`git worktree remove --force <worktree>` → `git worktree prune`
5. 删分支：`git branch -D <branch>`（先确认 `git cherry develop <branch>` 为空、且没有会话占用）。
6. 删目录级残留：用 `mavis-trash <path>` 移到回收站（可恢复）；**不要**用 `Remove-Item -Recurse`（本机安全策略禁止）。
| 工作树 `hl23-docs` + 本地分支 `docs/capsule-hailuo2.3-gateway-path` | 影棚生视频通路核实文档（HL2.3 经中转站） | PR #67；合并后即删（已删），远端分支由 GitHub 合并时自动删除（`ls-remote` 核对无残留） |

**未清理、需要人确认的两处**：

1. 主工作树 `D:/Octop-electron` 上有**不属于本会话**的未提交改动（`docs/cnb-*.md`、
   `scripts/cnb_npc_token.py`、`utils/publish-green-release.ps1` 等，含 `.review-PR56.md`、
   `issue_body*.md`、`utils/cleanup-stale-video-components.ps1` 等新文件）。这些改动属于另一条
   工作线（cnb 发布与 issue bot），**不要**在未确认归属前提交或丢弃。
2. `.worktrees/octop-video` 是另一个 Claude 会话（`octop-video-12`）的工作目录。该会话的
   功能分支已合入 develop（PR #56），但会话进程仍在，等它关闭后再删工作树与本地分支。

## 7. 踩坑：`git worktree remove` 会跟随 junction 删除目标

多个工作树共用一份 `dashboard/node_modules` 时，常用 junction（`New-Item -ItemType Junction`）
指到同一份真实目录。**`git worktree remove --force` 会跟着 junction 进去把目标目录的内容一起删掉**，
实测把共享的 6 万余个依赖文件清空了。

- 代价：共享依赖需要重装（`npm ci`）；被删的若是他人的依赖目录，就是别人的损失。
- 规矩：**每个工作树各自 `npm ci`**，不要用 junction 共享依赖目录；确实要共享时，先把 junction
  本身摘掉（`cmd /c rmdir <junction>` 只删链接不删目标），再删工作树。
- 删除前先量一次目标目录的文件数，删完再量一次，确认没有连坐。

---

## 8. 相关

- [wip-branch-workflow.md](./wip-branch-workflow.md)：分支与工作树的规范口径（§3 快照、§6 评审、§7 清理）
- [backlog.md](./backlog.md)：工程待办（含本次两条：B-015 影棚 Agent 全能力、阶段收口）
- [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)：影棚编辑能力的接口口径
