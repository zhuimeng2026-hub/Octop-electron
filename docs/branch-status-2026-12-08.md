# 分支合并现状盘点与清理建议 · 2026-12-08

> 类型：参考
> 状态：活文档（一次性快照，保留作判定证据）
> 最新核实：2026-12-08
> 取代关系：接续 [branch-inventory-2026-12-07.md](./branch-inventory-2026-12-07.md)（该文是三端全量盘点；本文只回答「哪些分支已并入 develop、能否清理」）

> 分析对象：`D:\Octop-electron` 工作树，`develop` 本地分支
> 数据基线：`origin/develop@14dc8c98`、`origin/main@27fcb20e`、`github/develop@14dc8c98`、`github/main@27fcb20e`
> 远端口径：**`origin` = cnb.cool**（`mengxa.com/Octop-electron`，开发侧），**`github` = GitHub**（`zhuimeng2026-hub/Octop-electron`，对外镜像）。两端以 `develop` 互相镜像。

**本文只做判定与建议，未执行任何删除、改名或推送。** 采纳前请先跑 §6 的复核命令，因为分支会随他人推送变化，本表是 2026-12-08 18:10 的快照。

---

## 0. 结论先行

| 维度 | 结论 |
|---|---|
| 可直接清理（已合入 develop） | **本地 2 条 + CNB 10 条**（其中 2 条在 GitHub 侧受保护，只删 CNB 侧）—— 详见 §2 |
| 需要保留（未合入 / 有 develop 没有的内容） | minimax 网关簇、windows 绿色构建、dashboard 热更复核报告、rea-video 分步缓存、capsule-agent-ui 交接文档、ci/reports |
| 可顺手清理的孤儿引用 | `cnb/`（2 条）、`cnbcheck/`（11 条）——**已不是配置的 remote**，只是 `.git` 里的陈旧 tracking ref |
| 已完成发布、可清理的 release 分支 | `release/1.6.0`、`release/1.6.0-consolidate`（`v1.6.0` tag 已进 `main`） |
| 需要你先拍板 | 3 个（见 §5） |

> **GitHub 侧没有可无脑删的分支**：9 条里 `main`/`develop` 是主干、`feature/mcp-extension-registry` 与 `feature/wechat-webview2-sso-host` 受保护，其余 4 条都属「未合入」（§3）。

三件最重要的事：

1. **今天（12-08）这批「fix/minimax-*」「fix/studio-*」「fix/verify-*」「fix/cnb-poll-*」是同一轮 task 的多次试错快照**，彼此大量重叠，但**都还没合进 develop**。其中 `fix/studio-gateway-handoff`（GitHub）是内容最全的一个；`fix/minimax-gateway-vlm`（两端同名）则是最新的收口形态（回退了 G-15 的网关 provider patch，改为桌面端注入凭据）。**它们不是「可清理」，而是「待挑选合入」**。
2. **v1.6.0 已发布**（`v1.6.0` tag 在 `main` 上），`release/1.6.0` 与 `release/1.6.0-consolidate` 两条已并入 develop 且已进 main，**按发布流程可以删**。
3. **`cnb/` 与 `cnbcheck/` 下的 13 个 ref 是历史 remote 的残骸**（`git remote` 里已没有 `cnb`/`cnbcheck`），它们指向 12-07 的旧基线，`git fetch --prune` 清不掉，可手动 `git update-ref -d`。

---

## 1. 判定口径

| 判定 | 含义 | 命令 |
|---|---|---|
| **已合并** | 分支 HEAD 是 `origin/develop` 的祖先 | `git merge-base --is-ancestor <branch> origin/develop` |
| **补丁等价** | `git cherry` 全为 `-`（内容已通过 cherry-pick / squash 进入 develop） | `git cherry origin/develop <branch>` |
| **未合入** | 仍有 `+` 提交，需逐项核对是否 develop 已有等价实现 | `git diff --stat origin/develop...<branch>`（三分点） |
| **独有文件** | `git diff --diff-filter=A --name-only origin/develop <branch>` | 分支新增、develop 无同名路径 |

> 注意：「`git cherry` 有 `+`」不等于「内容丢失」。重放时常伴随重命名、迁移（例如根目录脚本迁到 `utils/`、`scripts/gitee/` 迁到 `scripts/cnb-release/`），patch-id 对不上，必须落到文件层面核对。**本文对每个「未合入」分支都做了文件级核对。**

---

## 2. 可安全清理的分支（已合入 / 补丁等价）

### 2.1 本地分支

| 分支 | TIP | 最后提交 | 判定 | 说明 |
|---|---|---|---|---|
| `feature/rea-video-capsule-handoff` | `c33b370d` | 2026-12-08 | **已合并** | 已通过 PR 合入 develop；GitHub 远端同名分支已于 12-08 删除，本地仍留着 |
| `fix/rea-video-dev-source-override` | `e1bee39e` | 2026-12-08 | **补丁等价** | 唯一提交 `e1bee39e` 的产品代码（`entry-resolution.ts` 等）在 develop 上 blob 完全一致；该分支无 develop 之外的新文件。**但需先移除其 worktree**（见 §4） |

```bash
# 先移除 worktree，再删分支
git worktree remove D:/Octop-electron-wt/rea-video-fix
git branch -d fix/rea-video-dev-source-override

# 直接删
git branch -d feature/rea-video-capsule-handoff
```

> `feature/rea-video-capsule-handoff` 另有 worktree `D:/Octop-electron-wt/rea-capsule-handoff`，也要先 `git worktree remove`。

### 2.2 CNB（origin.cool）远端分支 —— 已合入 develop

| 分支 | TIP | 判定 | 备注 |
|---|---|---|---|
| `feature/capsule-agent-ui` | `202f67d6` | 已合并 | 产物 `CapsuleAgentPanel.tsx` 等已在 develop |
| `feature/utils-script-consolidation-main` | `fc68c79b` | 已合并 | — |
| `feature/mcp-extension-registry` | `f2f3fc3d` | 已合并 | ⚠️ **GitHub 上是受保护分支**，不要删 GitHub 侧；CNB 侧同名可删（有 `keep/mcp-extension-registry-2026-12-07` 兜底） |
| `feature/nightly-orchestrator` | `c0f2f146` | 已合并 | 产物 `scripts/nightly/orchestrate/` 已在 develop |
| `feature/rea-video-capsule-handoff` | `c33b370d` | 已合并 | 有 `keep/rea-video-capsule-handoff-2026-12-08` tag 兜底 |
| `feature/video-narration-edit` | `4b52d0c6` | 已合并 | 产物 `narration_clips.py` / `VideoNarrationModal.tsx` 已在 develop |
| `feature/wechat-webview2-sso-host` | `13559ab7` | 已合并 | ⚠️ **GitHub 上是受保护分支**，不要删 GitHub 侧 |
| `fix/dev-lock-busy-recovery` | `8ba040e5` | 已合并 | — |
| `release/1.6.0` | `4805e420` | 已合并 | **v1.6.0 已发**（tag 进 main），可删 |
| `release/1.6.0-consolidate` | `309add00` | 已合并 | 同上 |

```bash
# CNB 侧（origin = cnb.cool）
git push origin --delete \
  feature/capsule-agent-ui \
  feature/utils-script-consolidation-main \
  feature/nightly-orchestrator \
  feature/rea-video-capsule-handoff \
  feature/video-narration-edit \
  fix/dev-lock-busy-recovery \
  release/1.6.0 \
  release/1.6.0-consolidate
# feature/mcp-extension-registry、feature/wechat-webview2-sso-host 视发布流程决定是否删 CNB 侧（GitHub 侧受保护，不动）
```

### 2.3 GitHub 远端分支 —— 已合入 develop

| 分支 | TIP | 判定 | 备注 |
|---|---|---|---|
| `main` | `27fcb20e` | 已合并 | **主干，保留** |
| `feature/mcp-extension-registry` | `f2f3fc3d` | 已合并 | **受保护，保留** |
| `feature/wechat-webview2-sso-host` | `e0d95f16` | 已合并 | **受保护，保留** |

> GitHub 侧当前只有 9 条分支（其余已被仓库的 `delete_branch_on_merge=true` 自动清理）。除主干与两条受保护分支外，剩下的都是「未合入」类（§3），**没有可无脑删的 GitHub 分支**。

---

## 3. 需保留 / 待挑选合入的分支（未合入 develop）

### 3.1 minimax 网关簇（同一轮工作的多个快照）

这批分支都来自 2026-12-08 的「MiniMax 中转站 / new-api 网关接入」任务，彼此重叠、层层包含。**develop 上完全没有 `gateway_media_provider.py`（195 行）**，所以是真独有内容。

| Ref | TIP | 相对 develop 独有提交 | 关键内容 | 判定 |
|---|---|---|---|---|
| `fix/minimax-gateway-vlm`（本地 `63c262ad` / 两端 `7f54dbc9`） | `7f54dbc9` | 6 | **最终收口形态**：`runtime-model.ts` +104、`presets.py` +59、`media_generation.py`、`voice/adapters.py`、`handoff-*.md` 两份；**已回退** G-15 的 `gateway_media_provider.py`，改为桌面端注入 `NEW_API_*` 凭据 | **最新，优先合入** |
| `fix/studio-gateway-handoff`（GitHub `d4f84223` / 本地同名） | `d4f84223` | 6 | 含**未回退**的 `gateway_media_provider.py`（195 行）+ 轮询脚本 `--repo` 支持 | **旧形态，被上一条取代** |
| `fix/verify-bot-result`（本地 `31eeb4da`） | `31eeb4da` | 4 | 含 `gateway_media_provider.py` + 更正「tests/ 不进版本控制」的文档 | **旧形态**；其「tests/ 表述」更正已在 develop（`3bb6cc43`） |
| `fix/cnb-poll-multi-sn`（本地 + GitHub `e0dc3d75`） | `e0dc3d75` | 1 | `poll_cnb_npc.py` 支持一次监控多个 sn（`nargs="+"`） | 独立小改进，可单独挑 |

**建议**：先把 `fix/minimax-gateway-vlm` 开 PR 合入 develop（它是最新、最干净的一份）；合入后其余三条同类分支即可删。`fix/cnb-poll-multi-sn` 的 `nargs="+"` 如果你还需要，单独挑出来合；不需要就删。

> 核对依据：`git diff --stat origin/develop...origin/fix/minimax-gateway-vlm` 显示 14 文件 / +1332 −24，产品代码集中在 `runtime-model.ts`、`presets.py`、`media_generation.py`、`voice/adapters.py`；`gateway_media_provider.py` **不在**这条分支里（已回退）。而 `origin/fix/studio-gateway-handoff` 的三分点 diff 仍含 `gateway_media_provider.py | 195 ++++`。

### 3.2 其他未合入、需保留的分支

| Ref | TIP | 最后提交 | 独有内容 | 处置 |
|---|---|---|---|---|
| `fix/windows-green-build-bootstrap`（CNB + GitHub，PR #32 OPEN） | `f0ec1aa5` | 2026-12-05 | `build-green.ps1` 的 `-Bootstrap` 一键准备依赖（develop 已改为「先跑 `setup-local-deps.ps1`」的路线，无 `-Bootstrap`） | **保留**，等 PR #32 决定合还是关（当前 `CONFLICTING`） |
| `docs/dashboard-hot-update-review`（CNB + GitHub） | `ceaafab0` | 2026-12-02 | 420 行复核报告 `docs/desktop-dashboard-hot-update-review.md`（develop 只在 `archive/` 里有加工版；代码部分已被 develop 吸收） | 可只把报告捞回 develop 后删（见 §5 决策 2） |
| `feature/rea-video-step-cache`（CNB） | `701087bf` | 2026-12-02 | 三分点 diff 见 `docs/rea-video-feature-tasks.md` 的 §0.1 落地状态表 + 前端接入。**核对发现 develop 是它的严格超集**（`reaVideo.ts` 分支独有导出数 = 0，develop 独有 = 4；`VideoBreakdownResult.tsx` develop 453 行 > 分支 420 行）。分支独有文件全是**未迁移前的旧路径**（`build-exe.ps1`→`utils/`、`scripts/gitee/`→`scripts/cnb-release/`、`dev-hot.*`→`utils/`） | **可删**（内容已被 develop 超越，见 §5 决策 1） |
| `feature/capsule-agent-ui-handoff`（CNB） | `5ef6e343` | 2026-12-07 | 两篇文档 `capsule-cinema-agent-ui-design.md`、`cnb-handoff-capsule-agent-ui.md` **已在 develop**（仅 2 行措辞差异：develop 是更新版「managed capsule-cinema 运行环境」）；唯一独有文件是**已废弃的 `scripts/gitee/*` 发布脚本**（develop 已迁到 `scripts/cnb-release/`，见 [gitee-release.md](./gitee-release.md)「已废弃」） | **可删**（develop 版本更新，旧发布通道不再使用） |
| `ci/reports`（CNB） | `5a728a3d` | 2026-12-08 | 仅 `.ci-pytest-report.txt`（bot 自动推送的 CI 报告） | **可删**（一次性报告，非代码） |

---

## 4. 工作树与孤儿引用

### 4.1 工作树（3 个）

| 路径 | 分支 | 未提交改动 | 处置 |
|---|---|---|---|
| `D:/Octop-electron` | `develop` | 无 | 主工作树，保留 |
| `D:/Octop-electron-wt/rea-capsule-handoff` | `feature/rea-video-capsule-handoff` | 无 | 分支可删 → 先 `git worktree remove` |
| `D:/Octop-electron-wt/rea-video-fix` | `fix/rea-video-dev-source-override` | 无 | 分支可删 → 先 `git worktree remove` |

### 4.2 孤儿 remote-tracking 引用（可清，不影响远端）

`git remote` 只有 `origin`、`github` 两个。但 `refs/remotes/` 下残留 **`cnb/`（2 条）** 与 **`cnbcheck/`（11 条）**——这两个 remote 已不存在，`git fetch --prune` 清不掉，指向 12-07 的旧基线。

```bash
# 确认没有配置 remote
git remote            # 只有 origin / github

# 逐个删除孤儿 ref
git for-each-ref --format='%(refname)' refs/remotes/cnb refs/remotes/cnbcheck \
  | xargs -n1 git update-ref -d
```

> `cnbcheck/*` 的内容均与 `origin/*` 同名分支一致（镜像残骸），删除不丢内容；`cnb/main`、`cnb/develop` 仅是 12-07 的旧镜像。

---

## 5. 需要你拍板的三个决定

| # | 问题 | 选项 | 影响 |
|---|---|---|---|
| 1 | `feature/rea-video-step-cache`（CNB）还要不要？ | (a) 不要 → 直接删 CNB 分支（develop 已是其超集）<br>(b) 要留证据 → 先 `git push origin refs/remotes/origin/feature/rea-video-step-cache:refs/heads/keep/...` 打 tag 再删 | §3.2；核对结论是「develop 更新」 |
| 2 | `docs/dashboard-hot-update-review` 的 420 行报告要不要进 develop？ | (a) 要 → 抽 `docs/desktop-dashboard-hot-update-review.md` 到 develop 的 `archive/`（已有加工版，只需补差）<br>(b) 不要 → 直接删两端分支 | §3.2 |
| 3 | minimax 簇怎么收口？ | (a) 合 `fix/minimax-gateway-vlm`（最新）→ 删其余三条<br>(b) 合 `fix/studio-gateway-handoff`（含 `gateway_media_provider.py`，未回退 G-15）<br>(c) 都不合 → 全删 | §3.1；这是今天唯一「有产品代码未进主干」的簇 |

---

## 6. 复核命令（采纳前请先跑）

```bash
cd /d/Octop-electron
git fetch --all --prune

# 1) 各远程实际分支（origin=cnb.cool, github=GitHub）
git ls-remote --heads origin | awk '{print $2}' | sed 's#refs/heads/##' | sort
git ls-remote --heads github | awk '{print $2}' | sed 's#refs/heads/##' | sort

# 2) 某分支是否已合入 develop
git merge-base --is-ancestor <branch> origin/develop && echo MERGED || echo not-merged

# 3) 补丁等价（'-' = 已等价；'+' = 需人工核对）
git cherry origin/develop <branch>

# 4) 分支真实贡献（三分点）
git diff --stat origin/develop...<branch>

# 5) 分支独有文件（develop 无同名路径）
git diff --diff-filter=A --name-only origin/develop <branch>

# 6) 孤儿引用
git for-each-ref --format='%(refname)' refs/remotes/cnb refs/remotes/cnbcheck
```

---

## 7. 如果只要一句话

**先删 §2 的「已合并」分支（本地 2 条 + CNB 8~10 条 + 2 条 release），顺手清掉 `cnb/`、`cnbcheck/` 孤儿引用；**
minimax 簇（§3.1）是**今天唯一还没进主干的产品代码**，把最全的 `fix/minimax-gateway-vlm` 合进去，其余三条随之可删；
`fix/windows-green-build-bootstrap`（PR #32）与 dashboard 热更复核报告是「带独有内容但暂不合并」的两项，按 §5 的决策处理。
