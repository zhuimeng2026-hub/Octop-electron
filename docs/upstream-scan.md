# 上游增量巡检（nightly）

> **状态**：在用。本文件是这条夜间作业的**唯一权威**——口径、产物、处置方式以这里为准。
> 取代的是原先的「夜间移植批次」（整分支预演合并 + 差分验收，2026-12-01 连脚本带手册一并退役）。
> 三条夜间作业的整体设计见 [nightly-jobs.md](./nightly-jobs.md)。

## 1. 它回答什么问题

一句话：**上游有什么是二开还没接的，接进来会撞什么。**

产物是一份报告（待接清单 + 冲突面 + 建议顺序），供**人**决定要不要接、怎么接、按什么顺序接。

它**不落地**：不 merge、不 cherry-pick 进二开、不 commit、不 push、不建 PR，
二开线一个文件都不动。试摘只发生在临时工作树里，量完清掉。

## 2. 为什么不再走「整分支合并 + 验收」

二开接上游实际有**两种**接法：

- **逐个 cherry-pick 上游 PR**（近期用的就是这种）——二开侧那批对应物都是**单父提交**、
  且按上游顺序首尾串联（`776ff68e` 的父提交就是 `764c03fa`）。
- **整线合一次**（历史基线 `e7d9b003` 那次）——上游提交直接成为二开历史的祖先。

而夜间批次走的是第三条路：把上游**整个分支**合进二开线。三条路互相抵消：

- 2026-12-01 实测：以当时的二开 tip 为基线，候选合并树相对基线是 **158 个文件、
  1797 行新增、15791 行删除**——删掉的正是二开自己的 `utils/` 与测试。
- 验收之所以报「零回归」，是因为候选树与基线树**都**不含二开的新工作，差集自然为空。
  那是**假绿**。
- 产物是一棵没人会用的合并树，报告也没回答「上游那几条还没接」。

所以夜间这一环改成**只查不改**：产物从「一棵没人用的合并树」变成「能拿去决策的输入」。
巡检认「已接」时同时看 patch-id 与标题，所以上面两种接法都能认出来。

## 3. 判定口径

对上游自分叉以来的每个提交，判断二开接了没有。三道证据，从强到弱：

| 依据 | 含义 | 覆盖的场景 |
|---|---|---|
| `patch-id` | 同一个补丁 | 二开逐字 cherry-pick 了上游那个提交 |
| `title` | 标题相同（含上游 PR 号） | 二开 cherry-pick 时解过冲突改了内容，patch-id 不等了，但标题原样带过来 |
| `content` | 该提交涉及的文件，二开侧 blob 全等 | 二开用别的方式做了同一件事 |

三道证据都不成立才算**待接**。宁可多列一条给人看，也不要漏。

> ⚠ **不使用 `git cherry` 判「已接」**：它的等价提交处理随 base 的形状而变——
> 同样的 cherry-pick，有时打 `-` 标成已接，有时整条从输出里消失。判定口径不能
> 建立在一个随形状变化的 git 行为上，所以巡检自己算 patch-id
> （`git log -p | git patch-id --stable`）。

**冲突面**用试摘测出来：在临时工作树里以二开 tip 为基线，按上游时间顺序逐个
cherry-pick，记录每个提交撞到的文件。撞了就跳过继续试下一个，报告里如实呈现。

## 4. 运行

| 项 | 值 |
|---|---|
| crond | `15 1 * * * /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan scripts/nightly/upstream-scan/run-scan.sh >> /opt/octop-scan/logs/nightly.log 2>&1` |
| 启动器 | `/opt/octop-nightly/run-from-develop.sh`（仓库外，仓库里 `scripts/nightly/run-from-develop.sh` 是源；三条作业共用） |
| 入口脚本 | 仓库内 `scripts/nightly/upstream-scan/run-scan.sh`（**唯一出处**） |
| 巡检逻辑 | 仓库内 `scripts/nightly/upstream-scan/upstream_increment_scan.py`（**判定的唯一出处**） |
| 二开基线 | `origin/develop` 的最新 SHA（自动跟随，不钉版本） |
| 上游 ref | `upstream/develop` |
| 报告 | `/opt/octop-scan-reports/<run_id>/upstream-scan.md`（另有 `.json`，机器可读） |
| 最新一份 | `/opt/octop-scan-reports/latest.md` |

入口脚本与巡检逻辑都在仓库里同一个目录，由启动器从 `origin/develop` 的工作树里调起——
判定口径跟被巡检的代码保证同版本，也没有第二份拷贝要同步。
启动器的用法见 [nightly-jobs.md](./nightly-jobs.md) §3.1。

手动跑一轮：

```bash
# 经启动器（会先 fetch origin/develop 并铺工作树）
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
    scripts/nightly/upstream-scan/run-scan.sh --dry-run

# 或在已铺好的工作树里直接跑
/opt/octop-nightly/launcher-scan/utils/nightly/upstream-scan/run-scan.sh --dry-run
```

**退出码**：`0` = 巡检完成（**有没有待接提交都不算失败**，待接是正常产出）；
`2` = 跑不起来（环境 / ref / 脚本缺失）；`3` = 跳过（拿不到锁）。

## 5. 产物怎么看

```
- 二开基线：origin/develop @ 5124c0de
- 上游：upstream/develop @ 26d9e250
## 结论
上游自分叉以来共 4 个提交与二开线有关：已接 4 个，待接 0 个；待接部分的冲突面共 0 处。

## 待接提交（建议按此顺序接）
| # | 上游提交 | 标题 | 试摘 | 冲突文件 |
| 1 | a51579cf | ci: add desktop shell checks (#3221) | 冲突 | `.github/workflows/ci.yml` |
```

「试摘」列：`干净` = 摘得上；`冲突` = 撞了（冲突文件在最后一列）；`无变化` = 补丁二开侧已经有了；
`试摘未跑起来` = 探针本身出问题，**不能**读成「已经有了」。

**待接 ≠ 必须马上接**。报告是输入，不是待办队列；要不要接、按什么顺序接由人决定。

## 6. 与 00:30 全量测试作业的关系

两条作业各管一头，互不重叠：

| | 01:15 上游增量巡检 | 00:30 后端全量测试 + LLM 复核 |
|---|---|---|
| 对象 | **上游**相对二开还差什么 | **二开 tip** 本身绿不绿 |
| 动作 | 只查 | 跑全套门禁 |
| 产物 | 待接清单 + 冲突面 | 测试结论 + 归因报告 |

巡检报告里会带上最近一份 00:30 门禁结论作为上下文（`--gate-summary`），
读不到就跳过，不影响巡检本身。全量测试在 00:30 先跑完，所以巡检引用的是
**当天**那份结论。

## 7. 相关

- [upstream-sync.md](./upstream-sync.md) — 二开接上游的基线与固定流程（接的动作在这里定义）
- [backend-nightly-repair.md](./backend-nightly-repair.md) — 00:30 那条作业的运行手册
- `scripts/nightly/upstream-scan/upstream_increment_scan.py` — 巡检逻辑
- `tests/unit/test_upstream_increment_scan.py` — 判定口径的回归测试
- `scripts/nightly/run-from-develop.sh` — 启动器（把 origin/develop 铺进工作树再调作业脚本）
- [nightly-jobs.md](./nightly-jobs.md) — 三条夜间作业的设计原理（时间安排、入口分层、老路为什么退役）
