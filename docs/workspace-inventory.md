# 工作树与分支台账

> 状态：**活文档**（最近核实 2026-12-27 18:40）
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

## 2. 工作树（2026-12-27 核实：只剩主工作树）

> **路径口径（2026-12-27 统一）**：本仓库在**本机**的唯一主检出为 `C:/workspace/Octop-electron`，
> 本文件所有路径一律以它为准。此前记录的 `D:/GitRepos/Octop-electron` 来自另一台机器 —— 本机没有
> D: 盘，该路径不存在，按它做的清理判断在本机不适用。

| 路径 | 分支 | HEAD | 已并入 develop | 状态 | 处置 |
|---|---|---|---|---|---|
| `C:/workspace/Octop-electron` | `develop` | f0a97fda | — | **干净**（18:40 核实） | 保留（主线）；与 `origin/develop` 同步（0 ahead / 0 behind） |

`git worktree list` 只有上表一条；`.git/worktrees/` 不存在；`.worktrees/`、`.wt-bot/` 目录在本机同样不存在。
删除工作树前必须先摘 junction，流程见 §7。

**本机盘上「看着像工作树但不是」的目录**（不要按工作树清理，也不要动它们）：

| 路径 | 实际是什么 |
|---|---|
| `C:/workspace/Octop-recovery-20261222` | **独立克隆**（自带 `.git` 目录，`origin` 指向本地路径 `C:\workspace\Octop-electron`），并注册了工作树 `Octop-integration-4829ddae`；目录属另一个 Windows 账号（Git 报 dubious ownership），不在本仓库 `git worktree list` 内 |
| `C:/workspace/Octop-integration-4829ddae` | 上述克隆的工作树（`.git` 是指向 `Octop-recovery-20261222/.git/worktrees/...` 的指针文件） |
| `C:/workspace/Octop-dialog-A-4ca25fd7` | 无 `.git` 的残留目录（只有 `desktop/` 与 `base.tar`），不是 git 工作树 |

## 3. 本地分支（2026-12-27）

| 分支 | HEAD | 上游 | 已并入 develop | 处置 |
|---|---|---|---|---|
| `develop` | f0a97fda | `origin/develop`（同一提交） | — | 保留（主线） |

12-10 记录里的 `feat/video-agent-ui` 已不存在；本轮 `feature/capsule-media-env`（媒体中继 env 透传修复）
已由 PR #100 免审合并进 `develop` 后删除，本地与远端分支均已清理。
`origin` 是 GitHub（`git@github.com:zhuimeng2026-hub/Octop-electron.git`）；cnb.cool 侧由 `Mirror to CNB`
流水线同步，本地不直接推 CNB。

## 4. 远端分支（GitHub，2026-12-27）

| 分支 | HEAD | 说明 |
|---|---|---|
| `develop` | f0a97fda | 集成分支（PR #97、#98、#99、#100 已合入） |
| `main` | 90372536 | 发布分支（只接 `v*` tag） |
| `feature/mcp-extension-registry` | f2f3fc3d | 已并入，但按长期分支保留 |
| `feature/wechat-webview2-sso-host` | e0d95f16 | 已并入，内容另有 `keep/...` tag 锚定；受保护分支，按长期分支保留 |
| `backup/selfhosted-nginx-download` | fd9a2508 | 归档：自有 nginx 多节点并行下载兜底方案（源自一个已 stash 的 G3 runtime 分片），非工作树占用 |
| `wip/video-client-20261222` | 28f97c08 | WIP 快照（旧版 Windows 脚本迁移），按 [wip-branch-workflow.md](./wip-branch-workflow.md) 处理，**不整体 merge** |

`develop` 和 `feature/wechat-webview2-sso-host` 受分支保护（禁删除、禁 force push，含管理员），
详见 `AGENTS.md` §10。

cnb.cool 侧的同步由 `Mirror to CNB` 流水线负责（PR 合并后自动同步），本地不直接推 CNB。
GitHub 侧合并后的功能分支会被自动删除；本地残留的 remote-tracking ref 用 `git remote prune origin` 清掉。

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
| 工作树 `hl23-docs` + 本地分支 `docs/capsule-hailuo2.3-gateway-path` | 影棚生视频通路核实文档（HL2.3 经中转站） | PR #67；合并后即删（已删），远端分支由 GitHub 合并时自动删除（`ls-remote` 核对无残留） |

### 6.1 删除工作树前必须先摘 junction

删工作树前必须先摘掉里面的 junction，否则会连坐删掉共享依赖的**目标**目录（历史事故：清空主工作树
`desktop/src/node_modules` 6 万余文件）。**完整安全顺序见 §7**，那里是唯一一份规程，不要重复写。

### 6.2 本轮处置记录（2026-12-27）

> 本节记录的是 `D:/GitRepos/Octop-electron` 检出（另一台机器）的处置，与 §6.3（本机
> `C:/workspace/Octop-electron`）不重叠；路径口径统一见 §2。

| 项 | 内容 | 处置 |
|---|---|---|
| `.wt-bot/` 空壳目录 | 只有 `desktop/src/node_modules` 一条 junction → 主工作树 `desktop/src/node_modules`（pnpm 依赖树）；未被 git 跟踪 | 按 §7 安全顺序清理：先 `fsutil reparsepoint delete` 摘链，核对目标目录条目数仍为 291（非隐藏）/ 295（含隐藏），再移回收站。**本机 `mavis-trash` 不可用**，改用 Windows 回收站 API（`Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory`，`RecycleOption.SendToRecycleBin`） |
| `.worktrees/` | 空目录，`.gitignore` 已忽略 | 保留（可能被后续会话复用），不删 |

**12-10 记录的「未清理、需要人确认的两处」已于 2026-12-27 核实解除**：

1. 主工作树 05:56 时的未提交改动（cnb 发布 / issue bot 线）已落地；此后 develop 前进 3 个提交到
   `b6e3ccc7`，17:27 复核时的 19 个未提交改动（本轮 dev-hot 相对路径化与分镜时长动态约束两条线，
   见 §2）不是 12-10 遗留，已按 PR 免审合并到 `develop`；
2. `.worktrees/octop-video` 已不存在，`.worktrees/` 只剩空目录；`.wt-bot/` 也已按上表清理完毕。

### 6.3 处置记录（2026-12-27 晚：同步修复与残留工作树收口）

> 本节记录本机主检出 `C:/workspace/Octop-electron` 的处置；§6.2 的记录来自另一台机器，两节不重叠。

| 项 | 内容 | 处置 |
|---|---|---|
| 主工作树同步 | `develop` 落后 `origin/develop` 10 个提交（至 `b6e3ccc7`），且工作区压着与 `493a9b22` 重叠的未提交实现（`forwardMedia` 的 `text` → `bytes: Uint8Array`） | fast-forward 到 `origin/develop`；被取代的版本以 `.smoke/local-billing-before-sync-fix-2026-12-27.patch` 留存（备份 stash 已按用户要求删除），重叠部分在 PR #100 重做 |
| 三个残留工作树 | `C:/workspace/Octop-capsule-b`（`feature/capsule-dialog-b`）、`C:/workspace/Octop-t008-B`（`feature/t008-production`）、`C:/workspace/Octop-t1-shot-kind`（`feature/t1-shot-kind`） | `git cherry develop <branch>` 为空 + 工作树干净 + 远端分支已 gone，满足 §5 判据；按 §7 先摘 junction 再删工作树与分支 |
| Junction 摘链 | `Octop-capsule-b\dashboard\node_modules`、`Octop-capsule-b\desktop\src\node_modules`、`Octop-t1-shot-kind\desktop\src\node_modules`（均指向主工作树的共享依赖） | 按 §7 顺序 `fsutil reparsepoint delete` 摘链；目标目录条目数摘链前后一致（`dashboard/node_modules` 769、`desktop/src/node_modules` 295），无内容损失 |
| 本地分支 | 删除 `feature/capsule-dialog-b`、`feature/t008-production`、`feature/t1-shot-kind` | 工作树删除后 `git branch -D` |
| 远端引用 | `origin/feature/{capsule-dialog-b,t008-integration,t1-shot-kind}` 三条 gone 引用 | `git fetch --all --prune` |

## 7. 踩坑：`git worktree remove` 会跟随 junction 删除目标

多个工作树共用一份 `dashboard/node_modules` 时，常用 junction（`New-Item -ItemType Junction`）
指到同一份真实目录。**`git worktree remove --force` 会跟着 junction 进去把目标目录的内容一起删掉**，
实测把共享的 6 万余个依赖文件清空了。

- 代价：共享依赖需要重装（`npm ci`）；被删的若是他人的依赖目录，就是别人的损失。
- 规矩：**每个工作树各自 `npm ci`**，不要用 junction 共享依赖目录；确实要共享时，先把 junction
  本身摘掉，再删工作树。
- **安全顺序（2026-12-10 实测走通）**：
  1. 盘点 junction：`Get-ChildItem <worktree> -Recurse -Depth 4 -Attributes ReparsePoint`
  2. 摘链（只去掉 reparse point，不动目标内容；之后该路径变成普通空目录）：
     `fsutil reparsepoint delete <path>`
  3. 量一次目标目录的条目数，摘链前后必须一致（实测主工作树 `dashboard/node_modules` 769 /
     `desktop/src/node_modules` 295 / `.venv` 8，摘链前后不变）
  4. 删工作树：`git worktree remove --force <worktree>` → `git worktree prune`
  5. 删分支：`git branch -D <branch>`（先确认 `git cherry develop <branch>` 为空、且没有会话占用）
  6. 删目录级残留：用 `mavis-trash <path>` 移到回收站（可恢复）。**不要**用 `Remove-Item -Recurse`
     （本机安全策略禁止），也不要退回 `cmd /c rmdir`（本机要求用 PowerShell 语法）。
     **2026-12-27 核实：本机 `mavis-trash` 已不可用**，替代方式是 Windows 回收站 API——
     `powershell -Command "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('<path>', 'OnlyErrorDialogs', 'SendToRecycleBin')"`，
     仍是移回收站、可恢复，不是硬删除。

---

## 8. 相关

- [wip-branch-workflow.md](./wip-branch-workflow.md)：分支与工作树的规范口径（§3 快照、§6 评审、§7 清理）
- [backlog.md](./backlog.md)：工程待办（含本次两条：B-015 影棚 Agent 全能力、阶段收口）
- [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)：影棚编辑能力的接口口径
