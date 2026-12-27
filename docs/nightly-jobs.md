# 夜间作业：设计原理

> **状态**：活文档。**最新核实：2026-12-22**（`last-tested-rev` 指针收紧为「完整范围 + 全通过」才写；
> 00:30 无人值守编排的**代码已在仓库、尚未启用**——见 §3.5、§5.6。全量测试目前仍由
> 独立的 00:40 crontab 那条跑，不是编排的第 3 段）。
> 本文件是夜间定时作业的**设计权威**——为什么这么排、跑什么、
> 产物在哪、坏了怎么看。各作业自己的细节手册另见 §7。
>
> 取代的是 2026-12-01 之前那条「上游移植批次」（`scripts/nightly_port_upstream.sh`
> 等，已删除；手册归档在 [archive/port-upstream-1.0.3b8.md](./archive/port-upstream-1.0.3b8.md)）。

## 1. 作业一览

| 时间 | 作业 | 脚本（仓库内） | 做什么 | 产物 |
|---|---|---|---|---|
| **00:30**（待启用） | 无人值守编排 | `scripts/nightly/orchestrate/run-orchestrator.sh` | 集成已批准 PR → 解冲突 → 全量测试 → 通过后推进 `main`（见 §3.5） | `<ORCH_HOME>/runs/<run_id>/` |
| **01:15** | 上游增量巡检 | `scripts/nightly/upstream-scan/run-scan.sh` | 上游相对二开**还差什么、接进来撞什么**——只查不改 | `/opt/octop-scan-reports/<run_id>/` |
| — | Octop-electron 三组件检查 | `scripts/nightly/full-test/run-full-test.sh` | 在同一 `develop` 提交上检查 Python 后端、Dashboard 和 Electron 桌面壳，按需附加模型诊断 | `/opt/octop-nightly/reports/` |
| **02:30** | PyPI 镜像预热 | `scripts/nightly/pypi-mirror-sync/sync-daily.sh` | 把 lock 里锁定的构件 GET 一遍，落进本机镜像缓存并校验 sha256 | nginx `proxy_cache`（`/var/cache/nginx/pypi`） |

现行 crond 作业**互不重叠**：01:15 面向**上游**（差多少），02:30 面向**依赖缓存**
（装得快不快），三组件检查面向**二开自己绿不绿**。

**编排尚未启用。** 代码在 `scripts/nightly/orchestrate/`，默认配置是「只演练、不写
远端」，crontab 一行未动——启用前现行全量测试仍按自己的 crontab 各跑一条。启用后
三组件检查会成为编排的第 3 段、不再单独排 crond：两者都要写
`/opt/octop-nightly/fulltest-worktree`，各排一条必然撞车；而且「测哪个 SHA」只能
由集成段决定，不能让 cron 各自去猜。启用步骤见 §5.6。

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

所以 crontab 里只有三行（安装方式见 §5）。下面是**编排启用后**的目标形态；当前
主机上 00:30 那行还没换成编排，全量测试仍按自己的一条单独跑（见 §5.6）：

```
30 0 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-orch     scripts/nightly/orchestrate/run-orchestrator.sh >> /opt/octop-nightly/logs/orchestrator.log 2>&1
15 1 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan    scripts/nightly/upstream-scan/run-scan.sh      >> /opt/octop-scan/logs/nightly.log 2>&1
30 2 * * * OCTOP_JOB_REMOTE=origin OCTOP_JOB_REF=origin/develop /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-mirror   scripts/nightly/pypi-mirror-sync/sync-daily.sh >> /opt/scripts/pypi-mirror-sync/logs/cron.log 2>&1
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
| 作业脚本 | 仓库内 `scripts/nightly/<作业>/` | 全部业务逻辑，唯一出处 |

启动器按每条作业配置的远端与 ref，把目标分支最新 SHA 铺到一个**专用工作树**，再从那里 `exec` 作业脚本。默认远端与 ref 是 `origin/develop`（GitHub 是合并入口，CNB 只是它的镜像），三条作业都显式指到 `origin/develop`；启动器还会把**解析后**的远端与 ref 导出给作业脚本（`OCTOP_JOB_REMOTE` / `OCTOP_JOB_REF`），作业脚本据此决定「被巡检的代码从哪来」。

```
run-from-develop.sh <工作树目录> <仓库内相对路径> [参数…]
```

于是：

- crond 调的路径固定存在，不受主工作区分支影响；
- 启动器获取 `origin/develop` 并将完整 SHA 交给 00:30 测试入口。本轮脚本和测试代码使用同一提交；
- 启动器在工作树检出、重置和清理前先取得该作业工作树锁，并持锁直到作业退出；目标提交取本次 fetch 更新的专用 ref；
- 作业逻辑只有一份（在仓库里），改一处就够，没有影子副本。

启动器的**源**也在仓库里（`scripts/nightly/run-from-develop.sh`）；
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
所以 01:15 的判定逻辑（`scripts/nightly/upstream-scan/upstream_increment_scan.py`）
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

### 3.5 无人值守编排（**代码已在仓库，尚未启用**）

> **状态**：已实现并用隔离仓库验证（39 个用例，见 §5.4）；**生产启用待维护者
> 按 §5.6 配置**。启用之前，现行 crontab 一行未动。

这条作业把「合 PR → 解冲突 → 全量测试 → 推 `main`」串成一条流程。四段之间
靠**文件**交接，中途崩了也能从报告看出走到了哪一段：

```
prs.json ──①集成──▶ integration.json      本轮 develop 的集成提交（锁定 SHA）
                          │
                          ├─②冲突──▶ per_pr 记录（逐个 PR 的结局与原因）
                          │
                          └─③门禁──▶ run-state.json（**develop 那份**，见下）
                                          │
                                          └─④推进──▶ promote.json
```

#### ① 自动集成

- **准入**：`base=develop`、已批准（`reviewDecision=APPROVED`）、带 `nightly-merge`
  标签、非草稿、非 fork、作者在允许列表内。标签是**显式允许**——不靠「没被拒就等于
  同意」。
- **锁 SHA**：清单确定后，每个 PR 记下 HEAD SHA（`refs/pull/<n>/head` 是不可变快照）。
  入队后 PR 又有新提交的，本轮**不用第二个版本**，留到下一轮（结局 `deferred`）。
- **依赖顺序**：PR 正文里的 `depends on #12` / `blocked by #7` / `after #9` 当作依赖边，
  拓扑排序后逐个处理。依赖成环时整组不处理——猜一个顺序去合等于赌能不能解冲突。
- **互斥**：整条流程一把 `flock`（`<ORCH_HOME>/.orchestrator.lock`）。拿不到锁就
  跳过本轮（退出码 3），不排队。

#### ② 自动处理冲突

撞了不开 `--force`，也不扔回给人，而是在**临时工作树**上解：

1. 在集成工作树里把 PR 合进来，留下真的处于冲突状态的树；
2. 调 ACP runner（见下）并喂三样东西——**PR 目标**（标题 + 正文）、**共同基线**
   （`merge-base` + 本轮 develop tip）、**冲突双方的改动**（冲突文件清单）；
3. 提示词硬约束：只改冲突块，不重构、不改格式、不动依赖；要做需求取舍就停下来输出
   `NEED_DECISION: <谁要决定什么>`；
4. 模型说「做完」不算，以 git 状态为准——先 `git add -A` 清掉索引里的 unmerged 记录，
   再查 `diff --diff-filter=U` 与残留冲突标记；
5. 跑**相关检查**（默认 `git diff --check` + 冲突标记扫描，可用
   `OCTOP_NIGHTLY_CONFLICT_CHECKS` 覆盖），不过就不通过；
6. 提交前**重新校验**：原 PR 的 HEAD、PR 分支当前 SHA 都没变；变了就是 `base-moved`，
   本轮不合；
7. 成功则记一条合并提交（`merge(#<n>): 夜间合并 <标题>`），**不动 PR 分支**。

复核回调刻意做成**工厂函数**（`orchestrator.make_revalidator`）而不是在循环里就地
定义闭包：就地定义会捕获循环变量 `pr`，后续迭代里回调读到的是**最后一个** PR 的
值——校验的是别的 PR，冲突就会被当成「已复核」合进去。回归用例
`test_revalidator_binds_each_pr_separately` 把这条钉住。

超时与重试都有上限（`OCTOP_NIGHTLY_CONFLICT_TIMEOUT` / `_RETRIES`），超时**杀进程组**
——模型跑起来会带子进程，只杀父进程会留下改文件的孤儿。

以下结局都**不是**错误，都是「这个 PR 今晚不做」，记原因后继续处理别的 PR：

| 结局 | 含义 | 连带影响 |
|---|---|---|
| `need-decision` | 模型要求人或产品决定 | 跳过该 PR **及其依赖项** |
| `model-unavailable` | 没有可用 runner，或 runner 反复非零退出 | 同上 |
| `timeout` | 单次调用超时 | 同上 |
| `verify-failed` | 解完仍有冲突 / 检查不过 / 提交失败 | 同上 |
| `base-moved` | 期间 PR 或 develop 变了 | 同上 |

**runner 是可插拔的**：`OCTOP_NIGHTLY_CONFLICT_RUNNER=codebuddy|claude|luna`，
空则按 `codebuddy → claude → luna` 取第一个在 `PATH` 上的。三者走同一套 ACP 协议
（`--acp`），所以换一个不改代码。把某一个写死会让整条链在那台机器没装时变成死代码。

#### ③ 复用全量测试——**门禁只有一套**

集成完成后，把**集成后 develop 的完整 SHA** 显式交给现有脚本：

```bash
PINNED_SHA=<完整SHA> scripts/nightly/full-test/run-full-test.sh
```

**编排器不另立门禁格式。** 判据就是 `run-full-test.sh` 自己写的那份
`run-state.json`（字段：`run_id` / `scheduled_date` / `timezone` / `commit` /
`scope` / `status` / `reason`）——那是仓库里**唯一**的门禁状态格式，巡检、汇总
报告都按它读（`scripts/nightly/upstream-scan/gate_context.py`）。编排器做的是
**只读它**，并在核验时逐项检查：

1. `commit` 恰好等于本轮要推进的**完整 40 位 SHA**（不靠 `last-tested-rev` 之类的
   共享指针推断）；
2. `scope` 是**完整范围**（`Python backend, Dashboard, Electron desktop`）；
   `--backend-only` / `--js-only` 一律不算；
3. `status == "pass"`（`fail` / `blocked` / `running` 都不算）；
4. 完整范围下的四个前端/桌面壳阶段（`fe-typecheck` / `fe-test` /
   `desktop-typecheck` / `desktop-test`）都有 `rc=0` 的实测记录——只贴「完整范围」
   但少阶段同样被拒。

**为什么不能用退出码代替**——`run-full-test.sh` 的退出码表达不了它的全部结论：

| 情形 | 退出码 |
|---|---|
| 完整模式全通过 | `0` |
| `--dry-run` 预检通过（什么都没测，**不写** `run-state.json`） | `0` |
| `--backend-only` 通过（只测后端） | `0` |
| `--js-only` 通过（没测后端） | `0` |
| 完整模式有失败 | `1` |

所以「没有 `run-state.json`」本身就是**证据缺失**，编排器据此**不推进**，
而不是拿退出码 `0` 顶替。

编排器用 `OCTOP_RUN_REPORT_DIR` 把本轮的状态文件指到**自己的**报告目录
（`<ORCH_HOME>/runs/<run_id>/fulltest/`），那个目录每次开跑前清空重建——所以
「这份证据属于本轮」靠**路径**说话，不靠相信 `run_id`。脚本因此多支持了一个
环境变量，**格式没有第二套**。

核验口径只在 `scripts/nightly/orchestrate/gate.py` 一处实现，编排器与
`python -m gate verify` 命令行共用。

`last-tested-rev` 指针的收紧（完整范围 + 全通过才写）是 develop 上已有的修正，
编排器**没有**另写一份——见 §6 的对应条目。

#### ④ 通过后推进 `main`

- **只快进到本轮实际通过测试的 SHA**。测试期间 `develop` 又前进了不算失败——本轮
  仍按被测 SHA 推进；但「没有被测过的提交」绝不搭车上去（核验会拒）。
- `main` 已分叉（不是被测 SHA 的祖先）→ 停止推进并报告（`diverged`），不强推。
- 推送前**重新问一次**远端 `main` 现在指哪儿；和刚才读的不一样就是 `remote-moved`，
  本轮停手。
- `OCTOP_NIGHTLY_PROMOTE_MODE`：
  - `never`（默认）：只测不推，用来演练；
  - `direct`：直接快进推送；
  - `auto`：仓库规则要求走 PR 时，先测**最终候选提交**，再开 `release/nightly-<sha>`
    分支的 PR 并等合并结果。仓库的 `restrict-pr-authors.yml` 只接受本仓
    `release/*` / `hotfix/*` 开向 `main` 的 PR，所以前缀固定是 `release/`。
- **GitHub 的推进结果与 CNB 的同步状态分开记**：CNB 是 GitHub → CNB 的单向镜像
  （[cnb-mirror.md](./cnb-mirror.md)），编排放不动它，只能读回来标 `synced` /
  `behind` / `unknown`。镜像落后**不**回滚 `main`。

#### 退出码

| 码 | 含义 |
|---|---|
| `0` | 跑完，且（a）无事可做，或（b）`main` 已推进 / 已在被测 SHA 上 / 只演练未推 |
| `1` | 跑完但推进未完成（门禁不通过 / `main` 已分叉 / PR 未在窗口内合并） |
| `2` | 运行阻塞（配置不全、拿不到 develop、测试证据缺失） |
| `3` | 跳过（拿不到互斥锁） |
| `4` | 集成段没有合任何 PR——不是错误，测试与推进都跳过 |

#### 演练与真跑的边界

- `--dry-run`：只读。列名单、算依赖，不合并不测试不推送。
- `--simulate`：用隔离仓库 + 替身跑通四段（不读真实凭据、不碰真实远端）。
- 真跑还受两个开关约束：`OCTOP_NIGHTLY_PUSH=1` 才写远端；`PROMOTE_MODE` 决定推不推
  `main`。两个都关着时，跑完只会留下报告。

### 3.6 编排用到的 git 动作都过一层门面

`scripts/nightly/orchestrate/gitops.py` 把编排用到的每个 git 动作集中一处：

- 推送只用 `git push <remote> <sha>:refs/heads/<branch>`，**不用** `git push origin`
  ——本仓 `origin` 挂两个 pushurl，多 pushurl 会污染远程追踪引用（见
  [cnb-mirror.md](./cnb-mirror.md) §5）；
- 合并提交一律带 `-c commit.gpgsign=false`：宿主的 `user.signingkey` 会传进 cron 的
  子进程，而夜间作业没有解锁的 GPG agent，签名失败会让整个合并空转而报错又对不上；
- cron 的最小环境没有 `user.name` / `user.email`，身份由
  `GIT_AUTHOR_*` / `GIT_COMMITTER_*` 环境变量给。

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
#    ⚠ 主工作区当前分支未必含 scripts/nightly/（本机常年停在 hotfix 分支），
#    所以直接从 origin/develop 取，别依赖主工作区的工作树。
git -C /opt/Octop-electron show origin/develop:scripts/nightly/run-from-develop.sh \
    > /opt/octop-nightly/run-from-develop.sh
chmod 755 /opt/octop-nightly/run-from-develop.sh

# 2. crontab 三行（先备份：cp /var/spool/cron/crontabs/root /root/crontab.bak.$(date +%Y%m%d-%H%M%S)）
#    见 §2 的三行原文

# 3. 本机专用覆盖（不进仓库）：模型凭据等
#    /opt/octop-nightly/fulltest.env          —— 编排第 3 段（全量测试）间接 source
#    /opt/octop-nightly/orchestrate.env       —— 00:30 编排自己读（见 §5.6）
#    共享层 /opt/envctl/shared.d/minimax.conf —— 全量测试的 LLM 复核会 source
```

> **`utils/` → `scripts/` 迁移（2026-12-22）**：作业脚本目录从 `utils/nightly/` 并入
> `scripts/nightly/`。仓库内的引用已随迁移提交改完，但**crontab 与运行时启动器在仓库外**，
> 必须按 [nightly-utils-to-scripts-cutover.md](./nightly-utils-to-scripts-cutover.md) 单独切换。
> 要点：先合入远端再改 crontab；`/opt/octop_blender` 尚未迁移，它那条 crontab 行不能动。

### 5.2 改动作业脚本之后

只改仓库里的 `scripts/nightly/<作业>/`（那一份就是唯一出处），**不需要**重装任何东西——
下一轮 crond 触发时，启动器会把新代码铺进工作树。
只有改了 `scripts/nightly/run-from-develop.sh` 本身（启动器）才要按 §5.1 重装：
2026-12-02 把它的默认远端/ref 从 `cnb/develop` 改成 `origin/develop`，
并新增导出 `OCTOP_JOB_REMOTE` / `OCTOP_JOB_REF`，**那次改了就得重装**。

### 5.3 手动跑一轮

三组件检查入口 `run-full-test.sh` 默认检查三组：`--backend-only` 只检查后端，
`--js-only` 检查 Dashboard 和 Electron，`--dry-run` 用于预检；原 `run-full-test-parallel.sh`
路径继续可用，转到同一个入口按三组顺序执行。调度调用会固定 pytest 为 `tests -m "not live"`，
并忽略 `TEST_PYTEST_ARGS` 与 `PYTEST_ADDOPTS`；直接运行 Python 工具仍可传目标路径作局部排查，
也可以用 `PINNED_SHA` 指定已有提交。编排第 3 段以完整 SHA 调用它，并核验它签发的门禁证据。


```bash
# 00:30 编排（四段）
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-orch \
    scripts/nightly/orchestrate/run-orchestrator.sh [--dry-run|--simulate] [--prs <json>]

# 01:15 巡检
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
    scripts/nightly/upstream-scan/run-scan.sh [--dry-run]

# 02:30 镜像预热
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-mirror \
    scripts/nightly/pypi-mirror-sync/sync-daily.sh

# 三组件检查单独跑（排查用；发布判定要走上面的编排）
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-fulltest \
    scripts/nightly/full-test/run-full-test.sh [--full] [--dry-run|--backend-only|--js-only] [--emit-gate <path>]
```

`--dry-run` 只做预检。`--backend-only` / `--js-only` 是排查用法，**不能**当发布依据：
它们写进 `run-state.json` 的 `scope` 不是完整范围（`--dry-run` 干脆不写状态），
编排器会拒绝推进。单独跑测试入口时可以用 `PINNED_SHA` 指定已有提交。

编排的三种跑法：

| 跑法 | 做什么 | 会不会写远端 |
|---|---|---|
| `--dry-run` | 只读：列名单、算依赖顺序 | 不会 |
| `--simulate` | 隔离仓库 + 替身跑通四段 | 不会（除非同时 `PUSH=1`） |
| 直接跑 | 真流程 | 由 `OCTOP_NIGHTLY_PUSH` / `PROMOTE_MODE` 决定 |

### 5.4 编排的演练（不改仓库也能验证）

编排自带一套端到端演练：一个裸库当「GitHub」、一个裸库当镜像、若干工作树造出带
冲突的 PR，runner 与测试都是替身。六种情形逐个走一遍（当前 39 个用例）：

```bash
cd scripts/nightly/orchestrate
python3 -m unittest discover -s tests -t . -v
```

仓内的 pytest 也通过 `tests/unit/test_nightly_orchestrator.py` 把它拉起来，所以 CI
上编排器不是「没人跑」的死代码；那条测试还会从**真实脚本源码**里抽出
`write_run_state` 跑一遍，断言它写出的字段与 `gate.py` 声明的完全一致——脚本改了
门禁口径而编排器没跟上，测试就会红。

| 用例 | 验的是 |
|---|---|
| `TestNormalMerge` | 正常合并；不合格 PR 不入队（缺标签 / 未批准 / 草稿 / 目标不是 develop / 作者不在白名单） |
| `TestResolvableConflict` | 可解冲突在临时分支上解掉、保留双方意图、不动 PR 分支；要取舍时跳过；复核回调不串 PR（`test_revalidator_binds_each_pr_separately`） |
| `TestModelTimeout` | 超时 → 跳过该 PR **及其依赖项**，无依赖的继续处理；没有 runner 时同样跳过而不是报错 |
| `TestTestFailureKeepsMain` | 门禁 `fail` → `main` 保持原位 |
| `TestPartialRunBlocked` | `backend-only` / `js-only` / `blocked` / `running` / 少阶段 / `run_id` 不符 / 证据不属本轮，全部被拒 |
| `TestDevelopMovedDuringTest` | 测试期间 `develop` 前进 → 仍只推进被测 SHA；门禁写的 SHA 对不上即拒 |
| `TestPromoteGuards` | 分叉停手、`never` 与 `PUSH=0` 不写、已在目标 SHA 不算错、镜像状态只读 |
| `TestPlanOrdering` | 依赖顺序、成环跳过、入队后的新提交留到下一轮 |
| `TestRunStateFile` / `TestSchemaMatchesScript` | `run-state.json` 的读写与命令行核验；门禁字段与真实脚本逐字对齐 |

演练全部走本地路径，「凭据不存在」也是被验证的一部分。

也可以直接在已铺好的工作树里跑（跳过 fetch）：

```bash
/opt/octop-nightly/launcher-scan/utils/nightly/upstream-scan/run-scan.sh --dry-run
```

### 5.5 产物与日志

| 作业 | 日志 | 报告 |
|---|---|---|
| 00:30 编排（待启用） | `<ORCH_HOME>/logs/orchestrator-*.log` | `<ORCH_HOME>/runs/<run_id>/summary.md`（另有 `plan.json` / `integration.json` / `evidence.json` / `promote.json`） |
| 01:15 | `/opt/octop-scan/logs/nightly.log` | `/opt/octop-scan-reports/<run_id>/upstream-scan.md`（另有 `.json`） |
| 全量测试（现由 00:40 那行跑） | `/opt/octop-nightly/logs/cron.log` | `/opt/octop-nightly/reports/`、`/opt/octop-nightly/run-reports/<run_id>/run-state.json` |
| 02:30 | `/opt/scripts/pypi-mirror-sync/logs/cron.log` | 月度归档 `logs/sync-YYYYMM.log` |

编排每轮一个目录，里面按四段各留一份证据：

```
/opt/octop-nightly/orchestrate/runs/<run_id>/
  plan.json        入队 / 跳过（含原因）
  integration.json 每个 PR 的结局、集成提交 SHA、blocked 列表
  evidence.json    门禁证据（run-state.json 的字段 + 阶段实测结果 + 来源路径）
  fulltest/        本轮测试脚本写下的 run-state.json（路径即「属于本轮」的凭据）
  full-test.log    测试脚本的完整输出
  promote.json     GitHub 推进结果 + CNB 镜像状态
  summary.md       给人看的一份
```

全量报告只汇总本轮所选检查。按完整 SHA 和 `run_id` 查找日志与报告。
运行状态以临时文件写入后原子替换，记录 Asia/Shanghai 日期、完整 SHA、完整范围、
聚合结论和阻塞原因；预检失败也会留下 `blocked` 状态。Dashboard / Electron 阶段与依赖安装有超时，
发送 TERM 后最多等待 30 秒再强制结束；超时作为阻塞，不能当成检查失败或通过。
LLM 复核提供归因建议，后端报告会先于复核写出，模型凭据缺失或服务不可用时仍能执行测试且不改变测试结论。
01:15 只读取当日、完整三组件范围、SHA 与巡检基线相同且已经结束的运行状态；若找不到，
巡检报告会说明缺失、SHA 不匹配、范围不完整或仍在运行，不借用旧报告。

### 5.6 启用 00:30 编排：部署时要提供的配置

**代码合入 `develop` 不等于已经启用。** 默认配置是「只演练」：不写远端、不推 `main`。
维护者按下面几张表在服务器上补齐，才会真的跑。

#### 首次启用步骤

```bash
# 1. 启动器多装一个专用工作树（与 01:15 / 02:30 各一份，互不干扰）
git -C /opt/Octop-electron show origin/develop:scripts/nightly/run-from-develop.sh \
    > /opt/octop-nightly/run-from-develop.sh && chmod 755 /opt/octop-nightly/run-from-develop.sh

# 2. crontab 把 00:30 那一行换掉（先备份 crontab）
#    30 0 * * * /opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-orch \
#      scripts/nightly/orchestrate/run-orchestrator.sh >> /opt/octop-nightly/logs/orchestrator.log 2>&1

# 3. 本机专用配置（不进仓库；权限 600）
#    /opt/octop-nightly/orchestrate.env

# 4. 先演练一轮，确认名单与门禁都正常
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-orch \
    scripts/nightly/orchestrate/run-orchestrator.sh --dry-run
```

#### 必须由维护者提供（代码无法从仓库确认）

| 配置项 | 用途 | 缺了会怎样 |
|---|---|---|
| `GITHUB_TOKEN` 或 `GH_TOKEN` | 读 PR / 读检查 / 开 PR | 读不到 PR 清单 → 退出码 2（演练可继续用 `--prs`） |
| `OCTOP_NIGHTLY_PUSH=1` | 允许写远端 | 缺省 `0`：只跑本地，不推 `develop` 也不推 `main` |
| `OCTOP_NIGHTLY_PROMOTE_MODE` | `never` / `direct` / `auto` | 缺省 `never`：只测不推（首次接入建议先跑几轮 `never`） |
| `OCTOP_NIGHTLY_CONFLICT_RUNNER` | `codebuddy` / `claude` / `luna` | 为空则按 `codebuddy → claude → luna` 取第一个可用的；一个都没有时冲突 PR 全部跳过（`model-unavailable`） |
| `OCTOP_NIGHTLY_CONFLICT_MODEL` | 传给 runner 的模型名 | 空 = 用 runner 自己的默认模型 |

#### 环境与目录

| 配置项 | 缺省 | 说明 |
|---|---|---|
| `OCTOP_NIGHTLY_REPO` | `/opt/Octop-electron` | 锚定仓库（只取对象 + 推送，不在它的工作树里改文件） |
| `OCTOP_NIGHTLY_ORCH_HOME` | `/opt/octop-nightly/orchestrate` | 运行目录、锁、日志、每轮报告 |
| `OCTOP_NIGHTLY_WORKSPACE` | `<ORCH_HOME>/worktree` | 集成工作树（合并与解冲突发生在这里） |
| `OCTOP_FULLTEST_HOME` | `/opt/octop-nightly` | 全量测试的运行根目录；阶段台账 `stages-<run_id>.tsv` 在它下面的 `logs/` 里 |
| `OCTOP_NIGHTLY_SOURCE_REMOTE` | `origin` | PR 来源（GitHub） |
| `OCTOP_NIGHTLY_MIRROR_REMOTE` | `cnb` | 只读校验同步状态 |
| `OCTOP_NIGHTLY_REMOTE_<NAME>` | — | 远端名 → URL 的显式映射（裸库没有 remote 时用，演练就是这么跑的） |
| `OCTOP_NIGHTLY_DEVELOP_BRANCH` / `_MAIN_BRANCH` | `develop` / `main` | 分支名 |

#### 行为可调项

| 配置项 | 缺省 | 说明 |
|---|---|---|
| `OCTOP_NIGHTLY_MERGE_LABEL` | `nightly-merge` | **唯一**的「允许夜间合并」标记；缺它不进队 |
| `OCTOP_NIGHTLY_REQUIRE_APPROVED` | `1` | `0` 表示不要求 APPROVED（不建议） |
| `OCTOP_NIGHTLY_ALLOWED_AUTHORS` | `*` | 逗号分隔的允许作者 |
| `OCTOP_NIGHTLY_CONFLICT_TIMEOUT` | `900` | 单次解冲突超时（秒） |
| `OCTOP_NIGHTLY_CONFLICT_RETRIES` | `2` | 解冲突重试次数 |
| `OCTOP_NIGHTLY_CONFLICT_CHECKS` | 空 | 解冲突后要跑的检查命令；空 = 用内置的 `git diff --check` + 冲突标记扫描 |
| `OCTOP_NIGHTLY_TEST_TIMEOUT` | `14400` | 全量测试超时（秒） |
| `OCTOP_NIGHTLY_FULL_TEST` | `scripts/nightly/full-test/run-full-test.sh` | 测试入口（相对锚定仓库） |
| `OCTOP_NIGHTLY_PROMOTE_PR_PREFIX` | `nightly/promote-` | `PROMOTE_MODE=auto` 时的候选分支前缀（实际推成 `release/nightly-<sha>`） |
| `OCTOP_NIGHTLY_PROMOTE_PR_TIMEOUT` | `1800` | 等 PR 合并的窗口（秒） |
| `OCTOP_NIGHTLY_MAX_PRS` | `0` | 单轮最多处理几个（0 = 不限），用于短窗口演练 |
| `OCTOP_NIGHTLY_DRY_RUN` | `0` | 等价于命令行 `--dry-run` |

#### 分支保护要配合的两件事

1. **`main` 的写权限归编排**：`direct` 模式要求编排用的账号能推 `main`。若仓库开了
   分支保护，用 `auto` 模式走 PR。
2. **`release/nightly-*` 前缀**：`auto` 模式的分支名固定落在这个前缀里，因为
   `.github/workflows/restrict-pr-authors.yml` 只接受本仓 `release/*`、`hotfix/*`
   开向 `main` 的 PR。改前缀等于绕过那条规则，需要同时改工作流。

#### 已验证 / 待验证

- **已验证**：隔离仓库演练（39 个用例，见 §5.4）覆盖六类情形；门禁口径与真实脚本
  逐字对齐由 `tests/unit/test_nightly_orchestrator.py` 守住。
- **待验证**：**未**在生产主机执行整仓夜间全量；**未**改 crontab；**未**迁移服务
  账户；**未**开启 `OCTOP_NIGHTLY_PUSH`。首轮真跑请用 `PROMOTE_MODE=never` 先跑
  几轮，只看报告。

### 5.7 退出码约定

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
- **crontab 里的脚本相对路径必须与远端内容一致**：启动器是
  `TARGET="$WT/$REL"`，完全按 crontab 传的相对路径取文件，不做新旧兼容。
  `utils/nightly/` → `scripts/nightly/` 迁移时，crontab 必须与远端合入**同时或之后**改；
  先改 crontab 会 `exit 2`。切换步骤见
  [nightly-utils-to-scripts-cutover.md](./nightly-utils-to-scripts-cutover.md)。
  同一份启动器也被 `/opt/octop_blender` 使用（该仓库仍是 `utils/nightly/`），
  所以锁判定同时匹配两种前缀，别把它收紧成只认 `scripts/`。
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
| [nightly-full-test-review.md](./nightly-full-test-review.md) | 三组件测试为何分组、历史误报和验收口径 |
| [backend-nightly-repair.md](./backend-nightly-repair.md) | 旧 Octop 仓库的 02:10 后端候选修复流程及接入记录 |
| [upstream-sync.md](./upstream-sync.md) | **人**去接上游的固定流程（接的动作在这里定义） |
| [archive/port-upstream-1.0.3b8.md](./archive/port-upstream-1.0.3b8.md) | 已退役的老批次手册（历史证据，不是实现依据） |
| [cnb-mirror.md](./cnb-mirror.md) | GitHub → CNB 单向镜像：为什么要分开记 GitHub 推进结果与 CNB 同步状态 |
| `scripts/nightly/` | 各作业的脚本（唯一出处） |
| `scripts/nightly/orchestrate/` | 00:30 编排（**待启用**）的实现；各模块的 docstring 是细节手册 |

## 8. 脚本目录规范：运维脚本统一到 `scripts/`

> **变更日期**：2026-12-21。本节记录仓库脚本目录的一次规范调整，供运维与接手者查证。

**规范**：`scripts/` 是仓库唯一的运维脚本目录。Windows 专用的构建 / 发行 / 启动 /
环境自举脚本此前散在 `utils/`，夜间定时作业此前散在 `utils/nightly/`；现均统一收进
`scripts/`，`utils/` 不再保留脚本。

**迁移范围**（用 `git mv` 保留历史，共 33 个 Windows 脚本；夜间作业随后一并迁入 `scripts/`）：

| 去向 | 内容 | 数量 |
|---|---|---|
| `scripts/` | `utils/*.ps1`：打包 / 发行 / 环境工具链 / 运行时装配 / 启动调试 | 27 |
| `scripts/` | `utils/*.cmd`：`build-green` / `dev-hot` / `start-green` / `start-bridge` / `start-qr` / `stop-green` | 6 |
| `scripts/nightly/` | 夜间定时作业、PyPI 镜像预热、上游增量巡检 | — |

**为什么不改脚本的根目录推导**：所有 Windows 脚本用 `$repo = 脚本目录的上一级` 定位仓库根
（`utils/` 与 `scripts/` 同为仓库根的一级子目录），迁移后该推导仍然成立。真正修改的是
脚本内 `utils\xxx.ps1` 这类**字面量引用**（含相互调用与自检路径表），统一改为
`scripts\xxx.ps1`；`scripts/check-video-component-locks.py` 的 `LOCK_CONSUMERS` 路径表同步更新（版本锁唯一来源为仓库根 `component-locks.json`）。
`publish-green-release.ps1` 的 `Resolve-Builder` 保留 `scripts\` / `utils\` / 仓库根三个候选，
兼容尚未迁移的旧分支布局。两个 `start-*.cmd` 里 `%~dp0..\scripts\wechat-login\` 简化为
`%~dp0wechat-login\`（同目录直接定位）。

**唯一保留的 `utils\` 引用**：`build-exe.ps1` / `stage-capsule-runtime.ps1` 里的
`utils\video-extras-wheels` —— 那是**本地离线 wheel 数据目录**（不在 git 内），不是脚本，
迁移后仍按原地读取。

**活文档索引**：迁走的 Windows 脚本手册见 [scripts/README-windows.md](../scripts/README-windows.md)；
`scripts/` 目录总览见 [scripts/README.md](../scripts/README.md)。
