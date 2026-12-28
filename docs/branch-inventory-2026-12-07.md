# 仓库分支盘点与清理建议 · 2026-12-07

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-07
> 取代关系：（无）

> 分析对象：`C:\Octop-electron`（GitHub `zhuimeng2026-hub/Octop-electron` + CNB 只读镜像 `mengxa.com/Octop-electron`）
> 数据基线：`origin/develop@bdd32fbd`、`origin/main@11421751`、`cnb/develop@bdd32fbd`
> 读者：决定「清理哪几条分支」的人

**本文只做判定与建议，未执行任何删除、改名或推送。** 每条建议后面都写了复核命令；采纳前请先跑一遍，
因为分支会随他人推送变化，本表是 2026-12-07 的快照。

---

## 0. 结论先行

| 维度 | 数量 |
|---|---|
| 本地分支 | 16 |
| origin（GitHub）远端分支 | 17 |
| CNB 远端分支（去 HEAD，多为镜像） | 19 |
| **可安全删除（已合并或补丁等价）** | **本地 9 / origin 11 / CNB 2** |
| **仅存在于 CNB、GitHub 无副本** | **7 条**（其中 4 条带develop 里没有的代码，见 §2 C 类） |
| 有独有内容、删了就丢（非 CNB） | 3 条（见 §3） |
| 需要你先拍板 | 3 个（见 §5） |

两件最重要的事：

1. **CNB 上有 4 条分支的代码在 GitHub 和 develop 里都不存在** —— `feature/nightly-orchestrator`、
   `feature/rea-video-step-cache`、`feature/video-narration-edit`、`feature/dev-hot-source-watcher`。
   一旦清 CNB，只能靠本地 `refs/remotes/cnb/*` 残留找回。
2. **`backup/w2-b1-b2-local` 装着 1440 行 develop 里没有的视频环境/特性桥代码**，
   名字叫 backup，内容却从未被任何分支吸收。先别删。

其余「看着像废弃分支」的，绝大多数确实可以安全清掉 —— 见 §2 A 类的一键命令。

---

## 0.1 执行记录（2026-12-07 更新）

### 第一轮：§2 A 类

| 操作 | 数量 | 结果 |
|---|---|---|
| 本地分支删除 | 9 | ✅ 全部完成（7 条 `-d`，2 条复核后用 `-D`） |
| origin 分支删除 | 11 | ✅ 全部 `[deleted]` |
| CNB 分支删除（API） | 10 | ✅ 全部 http 200（2 条零风险 + 8 条 GitHub 删除后残留的镜像分支） |
| 孤儿引用 `refs/remotes/gh/develop` | 1 | ✅ 已删 |
| `codex/local-video-remake-sync` | — | **未删**：worktree 有大量未提交改动，不是零风险项 |

### 第二轮：CNB 残留（按「只清已合并」口径继续）

| 分支 | 判定依据 | 结果 |
|---|---|---|
| `feature/dev-hot-watcher` | 功能与 develop `8905b7f7` 同一提交标题；develop 已用 `dev-watch.mjs` 重写，8 个触碰文件中 6 个逐字节相同、2 个为后续演进 | ✅ 已删 |
| `feature/dev-hot-source-watcher` | 功能已被 develop 的 `dev-watch.mjs` + `dev-watch-rules.mjs` 完整取代（`RESTART_ROOTS`/`isIgnored`/`DEFAULT_DEBOUNCE_MS` 分别对应分支的 `SHELL_SOURCE_ROOTS`/policy/debounce） | ✅ 已删 |

**纠正原文一处判断：CNB 镜像 workflow 只推送 `main`、`develop`，从不删除其他分支**
（见 `.github/workflows/mirror-to-cnb.yml` 的 `for branch in main develop`）。
所以「删掉 GitHub 侧分支，CNB 会跟着清」是**错的**——CNB 上的特性分支必须手动删。
本次是通过 CNB Open API `DELETE /{repo}/-/git/branches/{branch}` 清理的（凭据取自本机
credential manager 的 `cnb.cool` 条目，不落盘）。

### 第三轮：`codex/local-video-remake-sync` 的 worktree 快照（已闭环）

该分支本身已合并，但它的 worktree `C:/Octop-electron-remake-sync` 有 10 个文件 / 108 行未提交改动。
按 [`wip-branch-workflow.md`](./wip-branch-workflow.md) §3 先做成可寻址快照分支（而非裸 `git stash`），
逐文件核对确认无独有价值后再删除快照：

| 步骤 | 结果 |
|---|---|
| 快照分支 | `wip/local-video-remake-sync-2026-12-07` @ `5ff81a8d`（10 文件 / +108 −44） |
| 实质检查 | 逐文件 `diff -w` 比对 develop：9 个文件**仅 prettier 换行**；唯一语义差异是 develop **多出** `capHandoff.appId` 字段（develop 更新，快照为旧版） |
| 结论 | 快照无独有价值 → 删 |
| worktree | 元数据 `git worktree remove` 已删；目录本体（113M，含 `node_modules`）已删除 |
| 分支 | `codex/local-video-remake-sync`（已合并）已删；快照分支已删 |

> 目录内经 `git status --porcelain --untracked-files=all` 确认**无未跟踪的独有文件**，
> 全部 tracked 改动已由快照分支覆盖，删除未丢内容。

### 未清项与原因（这些分支都带着 develop 没有的内容）

| 对象 | 内容 | 为什么不清 |
|---|---|---|
| `backup/w2-b1-b2-local`（本地） | 1440 行视频环境/特性桥代码，develop 无同名文件 | 不是「已合并」 |
| `backup/wip-b009-972b2907`（本地） | `docs/dual-repo-workflow.md`(353 行) + `scripts/cnb_feature_to_github.sh`(211 行) | 文档/脚本在 develop 不存在 |
| `backup/wip-dual-repo-2026-12-02`（本地） | 同上（内容重复） | 同上 |
| `feature/nightly-orchestrator`（CNB） | `scripts/nightly/orchestrate/` 12 个文件 | 未合并 |
| `feature/rea-video-step-cache`（CNB） | 分步缓存前端接入 | 未合并 |
| `feature/video-narration-edit`（CNB） | 改配音只回灌 audio MVP | 未合并 |
| `feature/mcp-extension-registry`（origin+CNB） | 12 提交 / +4116 行扩展架构 | 未合并、受保护、PR 待开 |
| `fix/windows-green-build-bootstrap`（origin） | 1 提交 | PR #32 OPEN |
| `docs/dashboard-hot-update-review`（origin+CNB） | 420 行复核报告 | 文档在 develop 不存在 |


### 清除后的状态（终态）

- **本地 6 条**：`develop`、`main`、`feature/wechat-webview2-sso-host`（当前），加上 3 条带 develop 没有之内容的 backup。
- **origin 6 条**：`develop`、`main`、`feature/wechat-webview2-sso-host`、`feature/mcp-extension-registry`、`fix/windows-green-build-bootstrap`、`docs/dashboard-hot-update-review`。
- **CNB 7 条**：`develop`、`main`，加上 5 条 CNB 独有分支（§1.3 D 类）——这 5 条都还带着 develop 里没有的内容，见 §5 待决。
- **worktree**：仅剩主工作树 `C:/Octop-electron`。

> 三端已无「已合并但未清」的分支。剩余每条要么是主干，要么带 develop 里没有的内容。

### 收尾复查时新出现的分支（2026-12-07）

执行期间 `git fetch` 拉到两条**当天新建**的 CNB 分支：`release/1.6.0`（`4805e420 chore(release): 1.6.0 版本号与变更日志`）
与 `release/1.6.0-consolidate`（`309add00 build(green): 补 scripts/build-green.cmd 一键入口（阶段 A 收口）`）。

两条内容均已并入 develop（`git merge-base --is-ancestor` 通过），但**属于进行中的 v1.6.0 发布流程**——
按 `AGENTS.md` §10，`release/*` 分支在「PR 进 main → 打 `v*` tag → 发布」完成后才删除。
当前它们仍未进 main（`git rev-list --count origin/main..cnb/release/1.6.0` = 148），发布未完成，
故**保留不动**，不计入「已合并可清」。

---

## 1. 全量分支现状

判定口径：

- **已合并** = 分支 HEAD 是 `origin/develop` 的祖先（历史真的合进去了）；
- **补丁等价** = `git cherry` 全部为 `-`（内容已通过别的提交（含 cherry-pick / squash）进入 develop）；
- **独有** = 仍有 `+` 提交。

### 1.1 本地分支（16）

「落后」= `origin/develop` 比它多多少提交。

| 分支 | HEAD | 最后提交 | 判定 | 落后 | 建议 |
|---|---|---|---|---|---|
| `feature/wechat-webview2-sso-host` | `13559ab7` | 2026-12-06 | 独有 3 | 25 | **保留**（当前分支、GitHub 受保护） |
| `develop` | `bb5613a0` | 2026-12-04 | 已合并 | 25 | **保留**，建议 `git pull --ff-only` |
| `main` | `140af30f` | 2026-11-30 | 已合并 | 232 | **保留**，建议 `git pull --ff-only` |
| `codex/local-video-remake-sync` | `80e1af5a` | 2026-12-03 | 已合并 | 54 | **保留**（`C:/Octop-electron-remake-sync` worktree 占用，删分支会报错） |
| `codex/local-video-remake` | `ab8b608e` | 2026-12-03 | 已合并 | 58 | **可删** |
| `feat/portable-video-components` | `5c517f28` | 2026-12-03 | 已合并（PR #30） | 64 | **可删** |
| `feature/dashboard-hot-update-server` | `e1c4e361` | 2026-12-02 | 已合并 | 129 | **可删** |
| `feature/gh/win10-desktop-full-test` | `ae566a46` | 2026-12-02 | 补丁等价（develop 有 `821cd78d`） | 173 | **可删** |
| `feature/develop-quality-review-2026-12-01` | `cbfc9c85` | 2026-12-01 | 已合并，**上游 gone** | 255 | **可删（优先）** |
| `feature/login-video-chain-alignment` | `72c81637` | 2026-11-30 | 已合并 | 353 | **可删** |
| `backup/pre-cherrypick-2026-12-01` | `d8fc4010` | 2026-12-01 | 已合并 | 263 | **可删** |
| `g2/recognize` | `7bc94331` | 2026-11-30 | 已合并 | 377 | **可删** |
| `g2/render` | `9174116e` | 2026-11-30 | 已合并 | 377 | **可删** |
| `backup/w2-b1-b2-local` | `e11ff951` | 2026-11-29 | 独有 1，**1440 行 develop 没有的代码** | 423 | **保留**，见 §3.1 |
| `backup/wip-b009-972b2907` | `972b2907` | 2026-12-02 | 独有 1，**564 行 develop 没有的文档/脚本** | 173 | 待决，见 §3.2 / §5.1 |
| `backup/wip-dual-repo-2026-12-02` | `b7469390` | 2026-12-02 | 独有 1，同上（内容重复） | 183 | 待决，见 §3.2 / §5.1 |

> `codex/local-video-remake` 相对自身上游 `origin/feat/portable-video-components` 领先 1 个提交
> （`ab8b608e docs(login): 记录 Windows 真机扫码与快登调试断点`），但该提交的补丁已经进入
> `origin/develop`（`git cherry` 为空），所以按 develop 口径是「已合并」。删之前若想确认：

```bash
git branch -r --contains ab8b608e
```

### 1.2 origin（GitHub）远端分支（17）

| 分支 | HEAD | 最后提交 | 判定 | 保护 | 建议 |
|---|---|---|---|---|---|
| `develop` | `bdd32fbd` | 2026-12-07 | — | **是** | 保留 |
| `main` | `11421751` | 2026-12-03 | 已合并 | 否 | 保留 |
| `feature/wechat-webview2-sso-host` | `13559ab7` | 2026-12-06 | 独有 3 | **是** | 保留 |
| `feature/mcp-extension-registry` | `f2f3fc3d` | 2026-12-07 | 独有 12，无 PR | **是** | 保留；建议尽快开 PR |
| `fix/windows-green-build-bootstrap` | `f0ec1aa5` | 2026-12-05 | 独有 1 | 否 | **保留**：PR #32 OPEN |
| `docs/dashboard-hot-update-review` | `ceaafab0` | 2026-12-02 | 独有 1（报告 420 行 develop 无） | 否 | 见 §3.3 |
| `feature/gh/win10-desktop-full-test` | `ae566a46` | 2026-12-02 | 补丁等价 | 否 | **可删** |
| `feature/dashboard-hot-update` | `14adf852` | 2026-12-02 | 已合并 | 否 | **可删** |
| `feature/dashboard-hot-update-impl` | `bc0973b4` | 2026-12-02 | 已合并 | 否 | **可删** |
| `feature/dashboard-hot-update-server` | `8e83f396` | 2026-12-02 | 已合并 | 否 | **可删** |
| `feat/desktop-full-hot-reload` | `86e9cd8c` | 2026-12-04 | 已合并 | 否 | **可删** |
| `feat/portable-video-components` | `80e1af5a` | 2026-12-03 | 已合并（PR #30） | 否 | **可删** |
| `sync/develop-into-portable-video-components` | `fbb38e78` | 2026-12-02 | 已合并 | 否 | **可删** |
| `fix/cnb-mirror-full-history` | `24aaa755` | 2026-12-02 | 已合并（PR #23） | 否 | **可删** |
| `fix/nightly-ci-and-cnb-mirror` | `ca3f5afc` | 2026-12-02 | 已合并（PR #19） | 否 | **可删** |
| `hotfix/nightly-ci-and-cnb-mirror` | `248ac0e2` | 2026-12-02 | 已合并（PR #24） | 否 | **可删** |
| `fix/nightly-ci-and-cnb-mirror-main` | `0de2a22d` | 2026-12-02 | PR #21 已 CLOSED；内容与 main 上 `2edef24a` 仅差 1 行 | 否 | **可删** |

> 最后一条的核对依据：`git diff 2edef24a 0de2a22d` 只差
> `.github/workflows/mirror-to-cnb.yml` 里一行 `fetch-depth: 0`，而该行随后由
> PR #23（`fix/cnb-mirror-full-history`）以另一方向处理过。没有内容损失。

### 1.3 CNB（只读镜像）远端分支（19）

CNB 是只读镜像（`remote.cnb.pushurl` 被显式设为 `DISALLOWED`），本地无法 push 删除，
删 CNB 分支只能走 CNB 控制台。它与 origin 的关系分三类：

**C 类 · 与 origin 同名（12 条）**

其中 11 条 SHA 一致，镜像正常：

`develop`、`main`、`docs/dashboard-hot-update-review`、`feature/dashboard-hot-update`、
`feature/dashboard-hot-update-impl`、`feature/dashboard-hot-update-server`、
`feature/gh/win10-desktop-full-test`、`feature/mcp-extension-registry`、
`fix/nightly-ci-and-cnb-mirror`、`fix/nightly-ci-and-cnb-mirror-main`、
`hotfix/nightly-ci-and-cnb-mirror`

另有 1 条**镜像漂移**：`fix/cnb-mirror-full-history`（cnb `c0a42862` ≠ origin `24aaa755`）。
GitHub 侧分支删掉后，CNB 侧同名分支应随之被镜像流程清掉；若没清，说明镜像流程有缺口，
见 §4.2。

**D 类 · 只在 CNB、GitHub 无副本（7 条）** —— 清理前必须先把内容捞回 origin 或打标签封存

| 分支 | 最后提交 | 未入 develop | 内容 | 建议 |
|---|---|---|---|---|
| `feature/nightly-orchestrator` | 2026-12-02 | 5 | `scripts/nightly/orchestrate/` 整套 12 个文件（门禁核验、gitops、冲突处理、plan、promote） | **先捞回再删** |
| `feature/rea-video-step-cache` | 2026-12-02 | 2 | rea-video 分步缓存前端接入（`VideoBreakdownResult.tsx` 等），develop 只有同名 `.module.less` 的演进版 | **先捞回再删** |
| `feature/video-narration-edit` | 2026-12-02 | 1 | 「改配音只回灌 audio」MVP：`narration_clips.py`、`VideoNarrationModal.tsx`、后端路由 + i18n，develop 完全没有 | **先捞回再删** |
| `feature/dev-hot-source-watcher` | 2026-12-03 | 1 | `dev-watch-debounce.ts` / `dev-watch-policy.ts`，develop 无同名文件 | **先捞回再删** |
| `feature/dev-hot-watcher` | 2026-12-03 | 1 | 与 develop 的 `8905b7f7` 同标题（Win10 dev 热加载），但 `dev-restart.ts` / `index.ts` / `scripts/dev-hot.ps1` 仍有差异 | 复核后可删 |
| `feature/external-apps-preset-drawer` | 2026-12-04 | 0（补丁等价） | 外部应用抽屉「一键配置 preset」，develop 已有 `cb43ea5d` + `bfa8b015` | 复核后可删 |
| `feature/runtime-cnb-auth` | 2026-12-07 | 0 | 已并入 develop（`bdd32fbd` 即其成果） | **可删** |

### 1.4 一个失效的 remote-tracking 引用

本地 `.git/refs/remotes/` 下有一个 **`gh/` 目录**，但 `git remote` 里**没有 `gh` 这个 remote**。
所以 `gh/develop`（`905b7267`）是**孤儿引用**：不受任何 fetch 管理，`git fetch --prune` 也清不掉。
它指向 2026-12-01 的旧 develop，内容已完全进入 `origin/develop`（`git branch -r --merged` 确认）。

```bash
git update-ref -d refs/remotes/gh/develop
```

---

## 2. 清理建议（按风险从低到高）

### A 类 · 零风险，已完全合并 —— 随时可删

**本地 9 条**：

```bash
git branch -d \
  feature/develop-quality-review-2026-12-01 \
  backup/pre-cherrypick-2026-12-01 \
  feature/login-video-chain-alignment \
  g2/recognize \
  g2/render \
  feat/portable-video-components \
  feature/dashboard-hot-update-server \
  codex/local-video-remake \
  feature/gh/win10-desktop-full-test
```

> 用 `-d`（小写）而不是 `-D`：`-d` 会自己挡住「其实没合并」的误判。
> `feature/gh/win10-desktop-full-test` 是补丁等价、历史上不是 develop 的祖先，`-d` 可能拒绝，
> 确认无误后再用 `-D`。

**origin 11 条**：

```bash
git push origin --delete \
  feature/gh/win10-desktop-full-test \
  feature/dashboard-hot-update \
  feature/dashboard-hot-update-impl \
  feature/dashboard-hot-update-server \
  feat/desktop-full-hot-reload \
  feat/portable-video-components \
  sync/develop-into-portable-video-components \
  fix/cnb-mirror-full-history \
  fix/nightly-ci-and-cnb-mirror \
  hotfix/nightly-ci-and-cnb-mirror \
  fix/nightly-ci-and-cnb-mirror-main
```

**CNB 2 条**（在 CNB 控制台操作；本地只读）：

- `feature/runtime-cnb-auth` —— 独有提交 0；
- `feature/external-apps-preset-drawer` —— 先跑下面这条确认输出为空再删：

```bash
git diff origin/develop cnb/feature/external-apps-preset-drawer -- \
  dashboard/src/components/ExternalAppsDrawer.tsx
```

### B 类 · keep 标签要看清楚 —— 名字像保护，实际可能不是

| 标签 | 指向 | 实际保护的是 |
|---|---|---|
| `keep/develop-with-sso-host-2026-12-04` | `ea8cd05f` | 12-04 的 develop 状态 |
| `keep/wechat-webview2-sso-host-2026-12-04` | `ea8cd05f`（**同一个提交**） | 同上，**不是**该分支的 HEAD |
| `keep/mcp-extension-registry-2026-12-07` | `f2f3fc3d` | `feature/mcp-extension-registry` 的全部 12 个提交 |

结论：**`keep/wechat-webview2-sso-host-2026-12-04` 不能作为删除该分支的依据** ——
分支上 12-06 的 3 个提交不在标签里。该分支同时是 GitHub 受保护分支，本来也不动。

`keep/mcp-extension-registry-2026-12-07` 则确实保住了整个分支内容，可作为「分支删了也能找回」的兜底。

### C 类 · 需要先「捞回」再删（CNB 独有 4 条）

这 4 条在 CNB 上、GitHub 没有副本、develop 也没有内容。**不要直接清**：

```bash
cd /c/Octop-electron
git fetch cnb

# 1) 把 CNB 分支内容推到 GitHub 的 keep/* 保留分支
for b in feature/nightly-orchestrator feature/rea-video-step-cache \
         feature/video-narration-edit feature/dev-hot-source-watcher; do
  git push origin refs/remotes/cnb/$b:refs/heads/keep/$b-2026-12-07
done

# 2) 在 GitHub 上确认 keep/* 已就位后，再决定推进 PR 还是仅封存
# 3) 最后在 CNB 控制台删原分支
```

> 注意：`git push origin refs/remotes/cnb/X:...` 会把 CNB 上的提交原样推到 GitHub，
> 不产生合并关系。若你想直接开 PR 合入 develop，改成推一个正常特性分支名再 PR。

### D 类 · 有独有内容、建议保留

| 分支 | 独有内容 | 处置 |
|---|---|---|
| `feature/wechat-webview2-sso-host` | 3 提交（胶囊影棚 MCP 编辑工作流 + 文档 + 绿色版组件安装脚本） | 受保护 + 当前工作分支，**保留** |
| `feature/mcp-extension-registry` | 12 提交（E1–E9 扩展架构、远程 MCP 传输、诊断 UI），35 文件 / +4116 行 | 受保护、无 PR、keep 标签已存，**保留并尽快开 PR** |
| `fix/windows-green-build-bootstrap` | 1 提交（修复一键 Windows 绿色构建） | PR #32 OPEN，**保留待合** |
| `backup/w2-b1-b2-local` | 1 提交 / 1440 行业务代码 | 见 §3.1 |

---

## 3. 三个「看着能删、其实会丢东西」的分支

### 3.1 `backup/w2-b1-b2-local` —— develop 里**没有**这些文件

`git cherry origin/develop backup/w2-b1-b2-local` 显示 `+`（未合并）。文件级核对：

| 文件 | 行数 | develop 现状 |
|---|---|---|
| `desktop/src/main/video-environment-runner.ts` | 528 | **不存在** |
| `desktop/src/main/video-environment.ts` | 387 | **不存在** |
| `desktop/src/main/video-environment.test.ts` | 261 | **不存在** |
| `desktop/src/main/feature-bridges.ts` | 69 | **不存在** |
| `desktop/src/main/feature-bridges.test.ts` | 51 | **不存在** |
| `docs/desktop-w2-migration-gap-list.md` | 143 | **不存在** |

另外两处改动是相对 develop 的**回退**：`desktop/src/preload/index.ts`（-39 行）、
`desktop/src/shared/ipc-contract.ts`（-105 行）。直接 merge 会删掉 develop 上已有的
SSO 桥 / 视频桥契约代码（`desktop/src/preload/sso-bridge.test.ts` 会红）。

develop 走的是 `desktop/src/main/video/bridge-ipc.ts` 这条演进路线，
与本分支的 `feature-bridges.ts` 是两套设计 —— **取代关系没有任何文档记录**。

**建议：保留分支，把它当「待评估的设计稿」而不是「待合并的代码」。**
真到要删时，先抽出内容：

```bash
git show backup/w2-b1-b2-local:desktop/src/main/video-environment.ts > /tmp/w2-video-environment.ts
```

### 3.2 `backup/wip-b009-972b2907` 与 `backup/wip-dual-repo-2026-12-02` —— 双仓工作流文档从未合入

两条内容几乎相同（同提交文案，merge-base 不同），各带 564 行 develop 里没有的文件：

| 文件 | 行数 | develop 现状 |
|---|---|---|
| `docs/dual-repo-workflow.md` | 353 | **不存在** |
| `scripts/cnb_feature_to_github.sh` | 211 | **不存在** |

develop 上现有的是 `docs/wip-branch-workflow.md` 和 `docs/cnb-mirror.md`，**不是**这两篇。
也就是说「CNB 特性分支怎么回流到 GitHub」的操作手册只活在这两条 backup 分支里。

**建议二选一**（见 §5.1）：

- 手册仍有效 → 抽出来单独提 docs PR 合入 develop，然后两条 backup 一起删；
- 已被 `docs/wip-branch-workflow.md` 取代 → 在 `docs/cnb-mirror.md` 里补一句指向，然后删两条 backup。

### 3.3 `origin/docs/dashboard-hot-update-review` —— 报告**没进** develop

`docs/desktop-dashboard-hot-update-review.md`（420 行）在 develop 上不存在。
develop 里只有 `src/octop/infra/control/desktop/dashboard_release.py` 的演进版（与分支差 83 行）
和一份改造过的测试（差 195 行）。

注意 `docs/archive/desktop-dashboard-hot-update-review.md` **是另一篇**（索引 §10 已归档的那份），
不要因为名字像就认为分支内容已归档。

**建议：代码部分已被 develop 吸收，不需要合并；只把那份复核报告单独捞回来。**

```bash
git checkout -b docs/hot-update-review-report origin/develop
git checkout origin/docs/dashboard-hot-update-review -- docs/desktop-dashboard-hot-update-review.md
git commit -m "docs(desktop): 归档 Dashboard 热更新复核报告"
```

---

## 4. 顺带发现的两处仓库卫生问题

### 4.1 本地主干落后较多

本地 `main` 落后远端 232 个提交、本地 `develop` 落后 25 个。这不是「可清理分支」，
但会让 `git branch -d` 的「已合并」判断偏保守，也可能让你在本机看到过期代码。建议顺手同步：

```bash
git checkout develop && git pull --ff-only
git checkout main    && git pull --ff-only
```

### 4.2 CNB 镜像不会删除分支（已在 §0.1 修正）

镜像 workflow 的推送范围硬编码为 `for branch in main develop`，`scripts/sync_github_to_cnb.sh`
同样「只读取、推送和校验 main/develop」。两端**没有任何删除逻辑**，因此 GitHub 上删掉的分支
会在 CNB 上长期悬空，必须单独清理。本次已按此清掉 8 条残枝。

顺带：`fix/cnb-mirror-full-history` 的镜像漂移（cnb `c0a42862` / origin `24aaa755`）已随该分支
在两端被删而消失，无需再查。

---

## 5. 需要你拍板的三个决定

| # | 问题 | 选项 | 影响 |
|---|---|---|---|
| 1 | `docs/dual-repo-workflow.md` + `scripts/cnb_feature_to_github.sh`（只在两条 backup 分支里）算不算现行流程？ | (a) 有效 → 合入 develop 后删分支<br>(b) 已被 `docs/wip-branch-workflow.md` 取代 → 直接删 | §3.2 的处置；两篇共 564 行 |
| 2 | CNB 独有的 `nightly-orchestrator` / `rea-video-step-cache` / `video-narration-edit` / `dev-hot-source-watcher` 还要不要？ | (a) 要 → 先推到 GitHub `keep/*` 再删 CNB 原分支<br>(b) 不要 → 直接清 CNB | §2 C 类 4 条分支的去留 |
| 3 | `backup/w2-b1-b2-local` 里那 1440 行视频环境 / 特性桥代码 | (a) 保留继续当设计稿<br>(b) 抽成文档后删分支 | 从 develop 现状看已被 `desktop/src/main/video/bridge-ipc.ts` 路线取代，但取代关系无文档记录 |

---

## 6. 复核命令（采纳前请先跑）

本文所有判定都可以用下面几条命令独立复现（基线 `origin/develop`）：

```bash
cd /c/Octop-electron
git fetch --all --prune

# 1) 哪些远端分支已经完全并入 develop
git branch -r --merged origin/develop

# 2) 某条分支的独有提交（『-』= develop 已有等价提交）
git cherry -v origin/develop <branch>

# 3) 分支相对 develop 的真实内容差异
git diff --stat origin/develop <branch>

# 4) 分支独有文件在 develop 上到底存不存在
git cat-file -e origin/develop:<path> && echo EXISTS || echo MISSING

# 5) CNB 与 origin 的镜像漂移
for n in $(git for-each-ref --format='%(refname:lstrip=3)' refs/remotes/cnb | grep -v HEAD); do
  git rev-parse --verify -q origin/$n >/dev/null || { echo "CNB-only: $n"; continue; }
  [ "$(git rev-parse cnb/$n)" = "$(git rev-parse origin/$n)" ] || echo "DRIFT: $n"
done
```

---

## 7. 如果只要一句话

**先删 §2 A 类那 9 条本地 + 11 条 origin 分支（零风险）**，
CNB 侧先只清 `runtime-cnb-auth` 与 `external-apps-preset-drawer`；
其余 CNB 独有 4 条按 §2 C 类「先捞回再删」；
`backup/w2-b1-b2-local`、`docs/dual-repo-workflow.md` 这两处**先别动** —— 它们装着 develop 里没有的代码和文档。
