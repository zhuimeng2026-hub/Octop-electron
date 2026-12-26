# 分支复核与清理执行记录 · 2026-12-22

> 类型：参考
> 状态：活文档（一次性快照 + 执行记录，保留作判定与执行证据）
> 最新核实：2026-12-22
> 取代关系：接续 [branch-status-2026-12-08.md](./branch-status-2026-12-08.md)（该文只做判定未执行；本文**已完成清理**并记录执行明细与踩坑）

> 分析对象：`/opt/Octop-electron`（GitHub `zhuimeng2026-hub/Octop-electron`）
> 数据基线：复核时 `HEAD@034a907e`，执行时 `origin/develop@4829ddae`
> 读者：需要清理分支、或想知道「上次为什么这么删」的人

- **处理时间**：2026-12-22 10:55:29 +0800
- **仓库**：`/opt/Octop-electron`（Octop 二开）
- **当前分支**：`develop`
- **复核时 HEAD**：`034a907e`（Merge branch 'fix/precommit-frontend-restage-order' into develop）
- **执行方式**：复核阶段只读；清理阶段（16:00–16:07）执行了删除，明细见「零、清理结果」
- **后续状态**：✅ **已于 2026-12-22 16:00–16:07 执行清理** —— 见下方「零、清理结果」。原始复核内容保留不改，仅追加执行记录。
- **判定方法**：`git merge-base --is-ancestor <branch> <target>` 判断提交可达性（**不要**用 `git diff --stat <target> <branch>` 判断是否已合并——它比较的是两个 tip 的快照差异，会把分支领先基线之外的全部历史差异算进去，结论会严重误导）

> ⚠️ **本次复核期间仓库处于活跃合并状态。** 另一个并发会话正在逐个把本地分支合入 `develop`：采集过程中 HEAD 依次从 `d81cb653` → `96ec95a4` → `034a907e` 变化，且其间出现过 `fix/precommit-frontend-restage-order` 与 `feature/nightly-orchestrator-port` 的冲突（`UU`）。因此下面的分支可达性结论是**该时刻的快照**；清理前必须重新确认局面（见文末「清理前置守卫」）。

---

## 零、清理结果（2026-12-22 16:07 执行完毕）

> 本节是**执行后追加**的。下文第一～五节是 10:55 的原始复核快照，数字与结论均以当时为准，**不要拿它当当前状态读**。

### 0.1 结果一览

| 项 | 清理前 | 清理后 |
|---|---|---|
| 本地分支 | 21 | **3** |
| 工作树 | 8 | **7** |
| 剩余分支 | — | `develop`、`main`、`release/1.6.1` |
| 剩余工作树 | — | 主工作区 + 6 个夜间作业 detached 工作树 |

**功能验证**：清理后重跑巡检 `--dry-run` → `rc=0`，日志确认 `作业=scripts/nightly/upstream-scan/run-scan.sh`。

### 0.2 实际执行明细（21 → 3）

`git branch -d`（git 自行判定已合并，共 **14** 个）：

```
chore/ci-platform-freeze                     chore/dashboard-prettier-normalize
docs/nightly-check-all-flag                  feat/nightly-feishu-sender
feature/docs-backlog-b009                    feature/nightly-check-skill
fix/docs-guard-hidden-dirs                   fix/knowledge-sqlite-fd-leak
fix/nightly-all-three                        fix/nightly-feishu-notify
fix/nightly-red-tests                        fix/precommit-frontend-restage-order
feature/nightly-orchestrator-port            feature/video-narration-edit-port
```

`git branch -D`（git 判未合并，**逐条核实内容确实已在 `origin/develop` 后**才强删，共 **5** 个）：

| 分支 | tip | 核实依据 |
|---|---|---|
| `refactor/move-utils-to-scripts` | `82786336` | 已由 PR [#87](https://github.com/zhuimeng2026-hub/Octop-electron/pull/87) 合入，`origin/develop` 含 merge commit `ed826ddc` |
| `docs/backlog-b009-windows-redpoint-20261202` | `322041e9` | 关键取证（`46776702339`、`5db6ac86`、`renderLocal…`、「取证要点」）均已在 `origin/develop:docs/backlog.md` |
| `fix/nightly-docs` | `7d4eeaf7` | `$CC/scripts/remake_reference.py` 修正已在 `origin/develop` 同文档 :124 |
| `fix/nightly-fe` | `d1e3b392` | `exportStoryboard` 的 `undefined` 第三参断言已在 `origin/develop` |
| `fix/nightly-ldap` | `36058901` | `"runtime_model"` 已在 `origin/develop:tests/integration/test_auth_ldap.py:532` 同一断言列表内 |

**保留 `release/1.6.1`（`2bda95f8`）**：内容虽在 `develop`，但 `origin/main` **不含**它（`git merge-base --is-ancestor 2bda95f8 origin/main` 为假）。按 AGENTS.md「`release/*` ship 后再删」，发布完成前不删。

**移除工作树**：`.worktrees/move-utils-to-scripts`（移除前已确认 `git status` 干净、`git clean -nd` 无未跟踪产物）。6 个夜间作业工作树（`launcher-scan`/`launcher-mirror`/`launcher-fulltest`/`fulltest-worktree`/`orchestrate/worktree`/`probe`）全部完好，`git worktree prune` 无残留注册。

### 0.3 本次执行踩到的两个判断陷阱（重要）

**陷阱一：`git branch -d` 的「已合并」以本地 HEAD 为基准，会误报。**
它拦下了 5 个分支，但其中 4 个其实**早已合入远端**——因为当前 checkout 的 `develop` 停在 `f3515dbe`，而合并是在 `origin/develop`（`ed826ddc`）上完成的。**必须先 `git fetch`，再用 `git merge-base --is-ancestor <branch> origin/develop` 重新判定**，否则会把已合并分支误当成有未合并内容。

**陷阱二：「独占提交数 > 0」不等于「内容没进 develop」。**
`docs/backlog-b009-windows-redpoint-20261202` 相对 merge-base 有 15 增 5 减，看着像独有内容；但直接和 `origin/develop` 比是 **11 增 397 减**——它是 develop 的旧快照，缺了 develop 后来加的一大堆内容，自己那点取证早已被其他提交吸收。
**判据**：`git rev-list --count origin/develop..<branch>` 只能说明「分支有独有提交」，不能说明「内容不在 develop」。要按**具体段落/断言**在 `origin/develop` 里 grep 核对。

### 0.4 可恢复性

5 个被 `-D` 删除的分支 tip 对象仍可解析（`git cat-file -e` 全部通过）：

```
322041e9  7d4eeaf7  d1e3b392  36058901  82786336
```

需要找回时直接 `git branch <名字> <sha>`。

### 0.5 遗留提醒

- **`utils/nightly/` 已在 `develop` 上消失**（迁至 `scripts/nightly/`）。主工作区仍有并发会话的未提交改动 `M utils/nightly/orchestrate/run-orchestrator.sh` —— 它针对的路径已被移动，值得提醒该会话。
- 本地 `develop`（`f3515dbe`）与 `origin/develop`（`4829ddae`）不同步，且本地追踪的是 `cnb/develop`。**本地 develop 落后远端 21 个提交、无独有提交**，不要直接 `git push develop` 覆盖。

---

## 一、结论摘要

> 📌 **以下为 10:55 的复核快照，已被「零」节的清理结果取代。** 保留原文是为了记录当时的判断依据。

| 问题 | 结论 |
|---|---|
| 当前分支能否清理 | **不能。** 当前在 `develop`（集成主干），不是待合并的 feature 分支，不进入清理范围。 |
| 工作区是否干净 | 采集开始时有一次**已完成但残留 MERGE_HEAD 的合并**，随后并发会话继续创建新合并。复核收尾时 `git status` 又出现新的冲突合并（`feature/nightly-orchestrator-port`）。**不要把它当作稳定干净状态。** |
| 哪些分支可以清理 | 21 个本地分支中，**13 个**内容已并入本地 `develop`（独占提交数 = 0），可以删除；**6 个**仍有独占提交，**不可删除**；`develop`/`main` 不清理。 |
| 清理前必须先做什么 | ① 等并发会话结束、确认无 `MERGE_HEAD`；② 先把本地 `develop` 推送（领先 `cnb/develop` 12 个提交，全部未推送）。 |

---

## 二、本地 develop 相对远端的漂移

| 对比对象 | 领先 | 落后 | 说明 |
|---|---|---|---|
| `cnb/develop` | **12** | 0 | 12 个合并/提交**尚未推送到 CNB** |
| `origin/develop` | **11** | 0 | 11 个未推送到 GitHub |

> 本地 `develop` 已把这些分支合进来了（`fix/knowledge-sqlite-fd-leak`、`chore/dashboard-prettier-normalize`、`chore/ci-platform-freeze`、`fix/precommit-frontend-restage-order` 等），但**都还没推送**。清理本地分支不会丢内容（内容在本地 develop 里），但若本地 develop 一直不推，这些成果只存在于本机。

---

## 三、本地分支全量清单

共 21 个本地分支。`unique` = 相对**本地 develop HEAD** 的独占提交数；`unique=0` 表示内容已在本地 develop（或远端），删除不丢东西。

### A. 核心分支（不清理）

| 分支 | tip | 说明 |
|---|---|---|
| `develop` | `034a907e` | 集成主干，当前所在分支 |
| `main` | `f7aca67d` | 生产主干；本地落后 `origin/main` 140 个提交，如需对齐可 `git fetch && git reset --hard origin/main`（谨慎） |

### B. 内容已并入本地 develop —— 可清理（unique = 0）

| 分支 | tip | 独占提交 | 备注 |
|---|---|---|---|
| `chore/ci-platform-freeze` | `9e8bf1d0` | 0 | 已合入 develop |
| `chore/dashboard-prettier-normalize` | `f1d2543a` | 0 | 已合入 develop；上游 origin 分支已 `gone` |
| `docs/nightly-check-all-flag` | `adb4a8ea` | 0 | 已合入（origin 侧分支可一并清理） |
| `feat/nightly-feishu-sender` | `f5ee13a6` | 0 | 已合入；上游 `gone` |
| `feature/docs-backlog-b009` | `8a07687b` | 0 | 已合入；上游 `gone` |
| `feature/nightly-check-skill` | `e68b9549` | 0 | 已合入；上游 `gone` |
| `fix/docs-guard-hidden-dirs` | `a252ac97` | 0 | 已合入 |
| `fix/knowledge-sqlite-fd-leak` | `4348e7d0` | 0 | 已合入（本会话起始分支的改动） |
| `fix/nightly-all-three` | `d778318b` | 0 | 已合入；上游 `gone` |
| `fix/nightly-feishu-notify` | `be32a18c` | 0 | 已合入；上游 `gone` |
| `fix/nightly-red-tests` | `521f90b1` | 0 | 已合入；上游 `gone` |
| `fix/precommit-frontend-restage-order` | `3f60f1d7` | 0 | 已被并发会话合入 develop（`034a907e`） |
| `release/1.6.1` | `2bda95f8` | 0 | 内容已在 develop；但 `origin/main` **不含**它 → 若 1.6.1 尚未发布到 main，建议保留至发布完成再删 |

### C. 仍有独占提交 —— 不可删除（unique > 0）

| 分支 | tip | 独占提交 | 独占提交主题（删了会丢） |
|---|---|---|---|
| `docs/backlog-b009-windows-redpoint-20261202` | `322041e9` | 1 | docs(backlog): B-009 追加 Windows 红点证据 |
| `feature/nightly-orchestrator-port` | `776afbaa` | 2 | nightly 无人值守编排移植 + last-tested-rev 修复（**复核时正在被合并，合并完成后 unique 会归零**） |
| `feature/video-narration-edit-port` | `47434ec5` | 1 | 视频「改配音 → 只回灌 audio」MVP 移植 |
| `fix/nightly-docs` | `7d4eeaf7` | 1 | docs(capsule): 修正 remake_reference.py 调用路径 |
| `fix/nightly-fe` | `d1e3b392` | 1 | test(dashboard): capHandoff 补 exportStoryboard 第三参断言 |
| `fix/nightly-ldap` | `36058901` | 1 | test(ldap): 角色模板断言补 runtime_model |

---

## 四、清理操作建议（供下次执行，本次未执行）

> ✅ **本节已于 2026-12-22 16:00–16:07 执行，结果见「零」节。** 原建议保留作为方法记录。
> 执行时偏离了本节两处：① 实际用了 5 次 `-D`（因为 `-d` 按本地 HEAD 判定会误报，见 §0.3 陷阱一）；
> ② 前置守卫第 3 条（等并发会话结束）**没有满足**——执行时主工作区仍有并发会话的未提交改动。
> 实际是在 `/opt/Octop-electron` 下直接跑 `worktree remove` / `branch -d|-D` 的（这些操作只动
> refs，不改工作区文件），未观察到干扰；但这是**事后验证安全**，不是事前满足守卫。

**前置守卫（必须全部满足）：**

1. `cat .git/MERGE_HEAD` 返回空 → 无进行中的合并；
2. `git status --short` 为空 → 无冲突/未提交改动；
3. 确认**没有并发会话**正在此仓库操作（本仓库确实存在并发会话，动手前先 `git log -1 --format=%H` 连续观察数十秒 HEAD 是否稳定）；
4. 先把 `develop` 推送到 `cnb`/`origin`，避免「分支删了、成果只在本地」：
   ```bash
   git push cnb develop && git push origin develop
   ```

**批量删除（用 `-d` 而非 `-D`）：**

`git branch -d` 只会删除**已完全合并**的分支，遇到未合并会自动拒绝——这是一道天然安全网。**不要用 `-D` 强删**，否则 C 类分支的独占提交会直接丢失。

```bash
# 仅删除 B 类（unique=0）分支
git branch -d \
  chore/ci-platform-freeze \
  chore/dashboard-prettier-normalize \
  docs/nightly-check-all-flag \
  feat/nightly-feishu-sender \
  feature/docs-backlog-b009 \
  feature/nightly-check-skill \
  fix/docs-guard-hidden-dirs \
  fix/knowledge-sqlite-fd-leak \
  fix/nightly-all-three \
  fix/nightly-feishu-notify \
  fix/nightly-red-tests \
  fix/precommit-frontend-restage-order
# release/1.6.1 待确认发布状态后再决定是否并入上面列表
```

> 注意：`-d` 的「已合并」判定以当前 HEAD（develop）为基准；若届时 HEAD 已变，可能需要用 `git branch -d --merged develop <branch>` 显式指定基准。

**保留不动的：** `develop`、`main`，以及 C 类 6 个分支。

---

## 四之二、复核收尾时刻（10:56:31）的实时状态

写报告后再次快照，并发会话**仍在合并**：

- HEAD 仍为 `034a907e`；
- `.git/MERGE_HEAD` = `776afbaa`（即 `feature/nightly-orchestrator-port`），**合并进行中**；
- 工作区出现冲突：`docs/nightly-jobs.md`、`utils/nightly/README.md`、`utils/nightly/full-test/run-full-test.sh` 为 `UU`，`utils/nightly/orchestrate/*.py` 为 `AA`，另有 `tests/unit/test_nightly_orchestrator.py` 等已暂存。

→ 这与上文「C 类中 `feature/nightly-orchestrator-port` 正在被合并」一致。**该合并完成并提交后，此分支的 unique 会归零，届时可转入 B 类清理。** 在此之前不要对该分支执行删除，也不要在此仓库做任何会干扰索引的操作。

---

## 五、下次处理时的检查清单

> ✅ 已执行（2026-12-22 16:07）。下次清理（如 `release/1.6.1` 发布后）可复用本清单。

- [x] `git rev-parse --abbrev-ref HEAD`、`git rev-parse --short HEAD` —— 确认当前分支与 HEAD（`develop` / `f3515dbe`）
- [x] `ls .git/MERGE_HEAD` —— 确认无进行中的合并
- [ ] `git status --short` —— **未满足**：主工作区有并发会话的改动（`M utils/nightly/orchestrate/run-orchestrator.sh`、`M uv.lock`）
- [x] `git fetch --all --prune` —— 刷新远端引用后再重算可达性（**关键**，否则 `-d` 误报，见 §0.3）
- [x] 对每个待删分支跑 `git merge-base --is-ancestor <branch> origin/develop`
- [x] 删除（本地 develop 落后远端，未推送；删除依据是远端可达性而非本地）

---

## 附：判定命令对照（便于复核复现）

```bash
# ⚠ 先 fetch，否则下面的判定全是在读过期引用
git fetch --all --prune

# 单分支是否已并入【远端】develop（0 退出码 = 已合并）
# 注意基准用 origin/develop，不要用本地 develop：本地可能落后于远端，
# 会把它判成「未合并」（2026-12-22 实测踩到，见 §0.3 陷阱一）
git merge-base --is-ancestor <branch> origin/develop && echo "已合并" || echo "未合并"

# 分支相对远端 develop 的独有提交数（>0 只说明「有独有提交」，
# 不说明「内容不在 develop」——必须再按具体内容核对，见 §0.3 陷阱二）
git rev-list --count origin/develop..<branch>

# 本地 develop 相对远端的漂移
git rev-list --count cnb/develop..develop
git rev-list --count origin/develop..develop

# 内容级核对（判断「独有提交」是否其实已被别的提交吸收）
git show origin/develop:<path> | grep -n '<关键片段>'

# 删除后确认对象仍可恢复
git cat-file -e <sha> && echo "可恢复"
```
