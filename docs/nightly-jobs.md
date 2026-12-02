# 夜间作业：设计原理

> **状态**：活文档。**最新核实：2026-12-02**（`last-tested-rev` 指针收紧为「完整范围 + 全通过」才写）。
> 本文件是三条夜间定时作业的**设计权威**——为什么这么排、跑什么、
> 产物在哪、坏了怎么看。各作业自己的细节手册另见 §7。
>
> 取代的是 2026-12-01 之前那条「上游移植批次」（`scripts/nightly_port_upstream.sh`
> 等，已删除；手册归档在 [archive/port-upstream-1.0.3b8.md](./archive/port-upstream-1.0.3b8.md)）。

## 1. 三条作业一览

| 时间 | 作业 | 脚本（仓库内） | 做什么 | 产物 |
|---|---|---|---|---|
| **00:30** | Octop-electron 三组件检查 | `utils/nightly/full-test/run-full-test.sh` | 在同一 `develop` 提交上检查 Python 后端、Dashboard 和 Electron 桌面壳，按需附加模型诊断 | `/opt/octop-nightly/reports/` |
| **01:15** | 上游增量巡检 | `utils/nightly/upstream-scan/run-scan.sh` | 上游相对二开**还差什么、接进来撞什么**——只查不改 | `/opt/octop-scan-reports/<run_id>/` |
| **02:30** | PyPI 镜像预热 | `utils/nightly/pypi-mirror-sync/sync-daily.sh` | 把 lock 里锁定的构件 GET 一遍，落进本机镜像缓存并校验 sha256 | nginx `proxy_cache`（`/var/cache/nginx/pypi`） |

三条**互不重叠**：00:30 面向**二开自己**（绿不绿），01:15 面向**上游**（差多少），
02:30 面向**依赖缓存**（装得快不快）。

时间安排的理由：

- 00:30 放在凌晨，此时机器空闲，全量 pytest + 前端 + 桌面壳没有并发干扰；
- 00:30 抢在**日配额重置**之后的第一批，LLM 复核趁额度充裕时跑完（2026-12-01 从 02:00 前移）；
- 00:30 早于 01:15，于是巡检报告引用的是**当天**的门禁结论，而不是前一天那份；
- 01:15 在上午，让「上游有缺口」这件事当天早上就能看到，而不是等测试跑完；
- 02:30 独立预热 PyPI 缓存，供后续依赖同步使用。

## 2. 为什么是系统 crond

CLAUDE.md 的硬要求：**任何需要跨会话存活的定时，必须用系统 crond**。
Claude 自己的定时器（`CronCreate` / `/loop` / `ScheduleWakeup`）是会话内存态，
Claude 退出即消失、7 天自动过期；`run_in_background` + `sleep` 轮询同理——
会话一挂就没了。系统 crond 独立于任何会话，机器离线、Claude 崩溃都照常触发。

所以 crontab 里只有三行（安装方式见 §5）：

```
30 0 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest utils/nightly/full-test/run-full-test.sh  >> /opt/octop-nightly/logs/cron.log 2>&1
15 1 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan    utils/nightly/upstream-scan/run-scan.sh      >> /opt/octop-scan/logs/nightly.log 2>&1
30 2 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-mirror   utils/nightly/pypi-mirror-sync/sync-daily.sh >> /opt/scripts/pypi-mirror-sync/logs/cron.log 2>&1
```

三条**都显式指到 `origin/develop`**：GitHub 是 `develop`/`main` 的合并入口，
CNB 只是它的镜像，读镜像等于读一份可能滞后的副本。启动器的默认值也已改成
`origin/develop`（见 §3.1），crontab 里再写一遍是为了让这条依赖在 crontab 上看得见。

每行都满足 CLAUDE.md 对 crontab 的硬要求：绝对路径、脚本自带凭据、
输出重定向到日志文件、付费/限量动作有前置守卫。

## 3. 三个设计决定

### 3.1 脚本住仓库，入口用启动器

**问题**：主工作区 `/opt/Octop-electron` 是并发会话的战场——分支随时被切、
文件随时被删、工作区随时是脏的。crond 的入口必须是**稳定的绝对路径**，
而「作业逻辑」又必须**跟着代码走**（判定口径、被测代码、提示词要同版本）。
两者直接冲突：把作业脚本放在仓库里，主工作区一切分支它就消失；放在仓库外，
就变成没人维护的影子副本（同一份逻辑存两处，改一处忘另一处）。

**解法**：两层。

| 层 | 位置 | 职责 |
|---|---|---|
| 启动器 | `/opt/octop-nightly/run-from-develop.sh`（**仓库外**，约 40 行） | 只做 git 铺工作树 + `exec`；不含任何作业逻辑 |
| 作业脚本 | 仓库内 `utils/nightly/<作业>/` | 全部业务逻辑，唯一出处 |

启动器按每条作业配置的远端与 ref，把目标分支最新 SHA 铺到一个**专用工作树**，再从那里 `exec` 作业脚本。默认远端与 ref 是 `origin/develop`（GitHub 是合并入口，CNB 只是它的镜像），三条作业都显式指到 `origin/develop`；启动器还会把**解析后**的远端与 ref 导出给作业脚本（`OCTOP_JOB_REMOTE` / `OCTOP_JOB_REF`），作业脚本据此决定「被巡检的代码从哪来」。

```
run-from-develop.sh <工作树目录> <仓库内相对路径> [参数…]
```

于是：

- crond 调的路径固定存在，不受主工作区分支影响；
- 启动器获取 `origin/develop` 并将完整 SHA 交给 00:30 测试入口。本轮脚本和测试代码使用同一提交；
- 启动器在工作树检出、重置和清理前先取得该作业工作树锁，并持锁直到作业退出；目标提交取本次 fetch 更新的专用 ref；
- 作业逻辑只有一份（在仓库里），改一处就够，没有影子副本。

启动器的**源**也在仓库里（`utils/nightly/run-from-develop.sh`）；
运行时安装副本在 `/opt/octop-nightly/run-from-develop.sh`。它极少改动
（只做 git 铺工作树），改了要按 §5 重装。

> ⚠ 为什么当初把作业脚本放在仓库外、现在又搬回来：见 §4——不是"搬回去"，
> 是**搬进仓库但用启动器解耦**，两条约束同时满足。

### 3.2 只查不改

01:15 那条尤其重要：它**只**产出「上游还差什么、接进来撞什么」的报告，
不 merge、不 cherry-pick、不 commit、不 push、不建 PR，二开线一个文件都不动。
试摘（cherry-pick 探针）只发生在临时工作树里，量完清掉。

理由是它替代的那条老路就栽在「自动落地」上：老路把上游**整个分支**合进二开线，
产出的候选树相对二开 tip 是 158 文件 / 1797 增 / 15791 删——删掉的正是二开自己的
`utils/` 与测试；验收报「零回归」是因为候选树与基线树**都**不含二开的新工作，
差集自然为空。那是**假绿**，而且没人会去用那棵合并树。
巡检的产物是**能拿去决策的输入**，落地与否由人决定。

### 3.3 判定口径要跟被巡检的代码同版本

「已接 / 待接」这个结论建立在 patch-id、标题、文件内容三道证据上。
如果判定逻辑是旧的、代码是新的，结论就没有意义。
所以 01:15 的判定逻辑（`utils/nightly/upstream-scan/upstream_increment_scan.py`）
与被巡检代码取自**同一个 SHA**——同一个远端、同一个 ref（`origin/develop`）。

这一点是**硬耦合**，不只是版本洁癖：01:15 要用基线 SHA 去 `select_gate_state` 里查
当天 00:30 的门禁状态，两边 SHA 对不上，巡检报告就只能写「SHA 不匹配」。
所以 00:30 和 01:15 必须读同一个 ref——这也是 2026-12-02 把 01:15 从 `cnb/develop`
一起切到 `origin/develop` 的原因（只切 00:30 会让两者读两个不同的源，
反而更容易对不上）。

### 3.4 批量验证必须压在 00:00–05:00

**规则**：发布前的双轮验证（BASELINE 轮 + CANDIDATE 轮）、以及任何需要连跑
两轮以上全量测试的批量验证，**必须**安排在 **00:00–05:00** 的非工作时段。
单轮临时排查可以白天跑，但那不是批量验证。

**为什么**：全量测试单轮峰值约 **11 GB**（`pytest -n 6` 六个 worker，实测
2026-12-01 13:15 那轮总 RSS 12.9 GB）。双轮 = 连跑两次，期间还有常驻服务
（docker 25 个容器、ES、whisperx、voicebox、若干 Claude 会话）在占内存。
2026-12-01 白天就是这样把机器推到 `available` 只剩 11 GB、swap 1.9 GB 打满，
另一路 LLM 据此误判「内存不够用」。

**怎么执行**：

- 脚本内置守卫（`run-full-test.sh` 守卫 2）：时段外启动会打印告警但放行，
  供临时排查用。窗口判断显式使用 `Asia/Shanghai`。要强制拦截，设 `OCTOP_NIGHTLY_STRICT_WINDOW=1`。
- 批量验证的正道是**排进 crond**，而不是在交互会话里敲命令。现有窗口占用：

  | 时间 | 作业 |
  |---|---|
  | **00:30** | **全量测试（约 20 min，峰值 11 GB）** |
  | 01:00 | disk-analysis（短） |
  | 01:15 | 上游增量巡检（短） |
  | 01:30 | cnb 分支分析（短） |
  | 02:30 | PyPI 镜像预热 |
  | 03:10 | git 凭据体检（短） |
  | 04:30 | fleet-disk-check（短） |

  00:30 这条已经占掉单轮位置。双轮验证可以跟在它后面的 **00:50 起**
  （单轮约 20 分钟，00:50–01:10 一轮、01:10–01:30 一轮），或另排 03:30。
  排之前先确认与 01:00 的 disk-analysis、01:15 的巡检不撞——前一条约几分钟，
  影响有限；后一条与巡检共用 `/opt/octop-nightly/fulltest-worktree`，
  重叠时巡检的 `--gate-summary` 会读到上一轮的汇总。

**不要**在白天工作时段起双轮验证。真要白天跑，先算一下当前 `available`
是否够两轮峰值（≥ 22 GB 才有余量）。

## 4. 被取代的老路（以及为什么）

2026-12-01 之前，01:15 跑的是「上游移植批次」：
`scripts/nightly_port_upstream.sh` → 在隔离工作树里把上游整分支合进二开线 →
模型解冲突 → 确定性收尾 → 跑差分验收 → 出结果卡。

它的问题不是「跑不通」，是**跑出来的结论没有意义**：

| 现象 | 真相 |
|---|---|
| 「零回归」 | 候选树与基线树**都**不含二开的新工作，差集必然为空——假绿 |
| 158 文件 / 15791 行删除 | 删掉的正是二开自己的 `utils/` 与测试 |
| 产物是一棵合并树 | 没人会拿它去提 PR，落地仍是人工重来一遍 |
| 回答不了「上游差哪几个」 | 它给的是一棵树的 diff，不是一份「待接清单」 |

二开接上游的实际接法是**逐个 cherry-pick 上游 PR**（二开侧那批对应物都是单父提交、
按上游顺序首尾串联），不是整线 merge——老路的产物跟实际接法也对不上。

于是改成只查不改：产物从「一棵没人用的合并树」变成「能拿去决策的输入」。
老路连同它的三段机械动作、提示词、手册与回归用例一并删除（手册归档到
[archive/](./archive/port-upstream-1.0.3b8.md)，保留当时口径作证据）。

## 5. 安装与运维

### 5.1 首次安装（换机器 / 重装时）

```bash
# 1. 启动器：仓库里的源装到仓库外
#    ⚠ 主工作区当前分支未必含 utils/nightly/（本机常年停在 hotfix 分支），
#    所以直接从 origin/develop 取，别依赖主工作区的工作树。
git -C /opt/Octop-electron show origin/develop:utils/nightly/run-from-develop.sh \
    > /opt/octop-nightly/run-from-develop.sh
chmod 755 /opt/octop-nightly/run-from-develop.sh

# 2. crontab 三行（先备份：cp /var/spool/cron/crontabs/root /root/crontab.bak.$(date +%Y%m%d-%H%M%S)）
#    见 §2 的三行原文

# 3. 本机专用覆盖（不进仓库）：模型凭据等
#    /opt/octop-nightly/fulltest.env   —— 00:30 那条读
#    共享层 /opt/envctl/shared.d/minimax.conf —— 00:30 那条也会 source
```

### 5.2 改动作业脚本之后

只改仓库里的 `utils/nightly/<作业>/`（那一份就是唯一出处），**不需要**重装任何东西——
下一轮 crond 触发时，启动器会把新代码铺进工作树。
只有改了 `utils/nightly/run-from-develop.sh` 本身（启动器）才要按 §5.1 重装：
2026-12-02 把它的默认远端/ref 从 `cnb/develop` 改成 `origin/develop`，
并新增导出 `OCTOP_JOB_REMOTE` / `OCTOP_JOB_REF`，**那次改了就得重装**。

### 5.3 手动跑一轮

00:30 作业默认检查三组。`--backend-only` 只检查后端，`--js-only` 检查 Dashboard 和 Electron。
`--dry-run` 用于预检。原 `run-full-test-parallel.sh` 路径继续可用，转到同一个入口按三组顺序执行。
调度调用会固定 pytest 为 `tests -m "not live"`，并忽略 `TEST_PYTEST_ARGS` 与 `PYTEST_ADDOPTS`；
直接运行 Python 工具仍可传目标路径作局部排查。单独从仓库运行测试入口时可以用 `PINNED_SHA` 指定已有提交。

```bash
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
    utils/nightly/upstream-scan/run-scan.sh [--dry-run]

/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest \
    utils/nightly/full-test/run-full-test.sh [--dry-run|--backend-only|--js-only]

/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-mirror \
    utils/nightly/pypi-mirror-sync/sync-daily.sh
```

也可以直接在已铺好的工作树里跑（跳过 fetch）：

```bash
/opt/octop-nightly/launcher-scan/utils/nightly/upstream-scan/run-scan.sh --dry-run
```

### 5.4 产物与日志

| 作业 | 日志 | 报告 |
|---|---|---|
| 01:15 | `/opt/octop-scan/logs/nightly.log` | `/opt/octop-scan-reports/<run_id>/upstream-scan.md`（另有 `.json`） |
| 00:30 | `/opt/octop-nightly/logs/cron.log` 和按 `run_id` 命名的阶段日志 | `/opt/octop-nightly/reports/summary-<run_id>.md`、`/opt/octop-nightly/run-reports/<run_id>/run-state.json`，以及本轮后端 Markdown/JSON 报告 |
| 02:30 | `/opt/scripts/pypi-mirror-sync/logs/cron.log` | 月度归档 `logs/sync-YYYYMM.log` |

全量报告只汇总本轮所选检查。JSON 状态以临时文件写入后原子替换，记录 Asia/Shanghai 日期、
完整 SHA、完整范围、聚合结论和阻塞原因；预检失败也会留下 `blocked` 状态。Dashboard / Electron 阶段与依赖安装有超时，发送 TERM 后最多等待 30 秒再强制结束；超时作为阻塞，不能当成检查失败或通过。LLM 复核提供归因建议，
后端报告会先于复核写出，模型凭据缺失或服务不可用时仍能执行测试且不改变测试结论。
01:15 只读取当日、完整三组件范围、SHA 与巡检基线相同且已经结束的运行状态；若找不到，
巡检报告会说明缺失、SHA 不匹配、范围不完整或仍在运行，不借用旧报告。

### 5.5 退出码约定

| 码 | 含义 |
|---|---|
| `0` | 本轮正常完成。00:30 所选检查均通过，01:15 正常产出巡检报告 |
| `1` | 00:30 有实际检查失败 |
| `2` | 运行阻塞，例如环境、ref、工具链、依赖或所选检查结果缺失 |
| `3` | 跳过（拿不到锁，说明上一轮还在跑） |

## 6. 坑

- **`git worktree add` 会因残留注册失败**：目录被删但注册还在时会报错。
  启动器会先清理残留工作树注册。
- **`git push` / `ls-remote` 会改写 `~/.git-credentials`**：path 级条目会被折叠。
  动凭据前先备份、动完 `diff` 比对。
- **`uv run` 会改写 `uv.lock`**：索引源一换，lock 里几千行跟着变。
  跑命令用 `uv run --no-sync`；索引源由 `UV_INDEX_URL` 给，不进仓库。
- **锁文件的索引 URL**：镜像预热读的是 lock 里的绝对 URL，
  改 lock 的索引源会连带影响预热清单。
- **镜像预热读的是「作业所在工作树」的 lock，不是主工作区的**：
  `sync-daily.sh` 原先把锁文件路径写死成 `/opt/Octop-electron/uv.lock`，
  那是**主工作区当前分支**的 lock。主工作区是并发会话的战场，分支随时被切——
  切到一个功能分支上，预热的就是那个分支的构件清单，与夜间作业真正要装的
  依赖对不上：缓存里多出一堆用不到的构件，真正要用的反而可能没预热到。
  现在改读 `SELF_WORKTREE`（脚本自己所在的工作树，即启动器铺好的
  `origin/develop` 最新 SHA），与被预热对象同源且确定。
  第二份 `/opt/octop-nightly/fulltest-worktree/uv.lock` 保持不变：
  00:30 全量测试真正 `uv sync --frozen` 的就是那个工作树。
  回归测试见 `tests/unit/test_nightly_pypi_lock_source.py`。
- **前端构建不在本机做**：本机是后端环境，`npm run build` 会 OOM。
  00:30 那条只做 `npx tsc -b` 与前端测试，不产出 `src/octop/dashboard/` 制品
  （见 [deployment-boundary.md](./deployment-boundary.md)）。
- **拆两路并行跑时，必须给每路不同的 `OCTOP_FULLTEST_HOME`**：工作树
  `WORKTREE="$FULLTEST_HOME/fulltest-worktree"` 与锁文件都是从 `FULLTEST_HOME`
  派生的，两路共用会互相 checkout/reset 同一个工作树。
  用 `OCTOP_FULLTEST_HOME=/opt/octop-staged-js` + `--js-only` 跑前端那路，
  后端那路仍用 `/opt/octop-nightly` + `--backend-only`，8 个阶段各跑一次不重复。
- **换工作树后别急着重装依赖**：lock 文件没变时，把旧工作树的 `node_modules`
  软链过去，再把 `state/dashboard-fulltest-worktree-deps.hash`（文件名里的
  `$(basename $WORKTREE)` 在两个 home 下相同）复制到新 `state/`，`prep_deps`
  见到「node_modules 存在 + hash 一致」就会跳过安装。
- **`last-tested-rev` 只记「完整范围 + 全部通过」的那一版**：写入条件是
  `BACKEND_ONLY != 1 && JS_ONLY != 1 && FINAL_RC = 0`，所以 `--backend-only`
  跑一半、甚至**失败**的一轮都不会更新它——下游拿它当「上一版是绿的」才靠谱。
  改动前写入条件只是 `FINAL_RC != 2`，这两种情况都会把指针写坏。
  回归测试见 `tests/unit/test_nightly_last_tested_rev.py`。
- **钉死被测版本用 `PINNED_SHA=<sha>`**：不要用 `OCTOP_JOB_SHA`，它会被
  `UPSTREAM_REF` 覆盖（脚本第 182–190 行）。
- **后端门禁结果不在 `stages-*.tsv` 里**：那个 TSV 只记前端/桌面壳 4 阶段
  （由 `run_stage` 写）。后端 4 门禁走独立路径，结果在
  `run-reports/<run_id>/report-*.md` 的「门禁结果」表，并归档一份到
  `reports/report-<run_id>.md`。所以 `--backend-only` 轮次的 `stages-*.tsv`
  **是空的**——这是设计，不是丢数据。

## 7. 相关

| 文档 | 讲什么 |
|---|---|
| [upstream-scan.md](./upstream-scan.md) | 01:15 巡检的判定口径（三道证据）、产物怎么读、与 `git cherry` 的坑 |
| [nightly-full-test-review.md](./nightly-full-test-review.md) | 00:30 三组件测试为何分组、历史误报和验收口径 |
| [backend-nightly-repair.md](./backend-nightly-repair.md) | 旧 Octop 仓库的 02:10 后端候选修复流程及接入记录 |
| [upstream-sync.md](./upstream-sync.md) | **人**去接上游的固定流程（接的动作在这里定义） |
| [archive/port-upstream-1.0.3b8.md](./archive/port-upstream-1.0.3b8.md) | 已退役的老批次手册（历史证据，不是实现依据） |
| `utils/nightly/` | 三条作业的脚本（唯一出处） |
