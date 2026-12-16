---
name: octop-nightly-check
description: 检查 Octop 二开仓库（/opt/Octop-electron）每晚 00:30 跑的「全量测试 + LLM 复核」nightly 结果，定位红点并定性（真回归 / 测试侧缺陷 / 抖动 / 环境泄漏），给出修法与落地路径。当用户说「检查 nightly 结果」「看昨晚的全量测试」「00:30 那轮跑得怎么样」「nightly 判红了」「全量测试红点」时使用。
---

# Octop nightly 全量测试 · 检查与定性

把「昨晚那轮跑得怎么样」从**翻日志**变成**一条固定流程**：采集事实 → 定位红点 → 定性 → 定向复跑 → 修 → 落地。

**这个技能的核心价值不在采集，在定性。** 采集只要一条命令；难的是判断「这个红点是谁的错」——
是实现有 bug、是测试写错了、是机器负载抖动、还是 nightly 特有的环境泄漏。
下面每一步都给出判据，不要凭印象下结论。

---

## 执行流程（Runbook，先照着这条跑）

一条命令一步，从上到下走。**在任一可停下判断的关口出来了，就别硬往下钻。**

| # | 做什么 | 命令 / 判据 | 详见 |
|---|---|---|---|
| 0 | **认领哪一轮** | `run-state.json` 的 `scheduled_date` + `scope`（以 `Python backend` 开头）；同一天可能有手动轮次，别认错 | §1 |
| 1 | **采集事实** | `python3 .cursor/skills/octop-nightly-check/scripts/collect_nightly.py` | §1 |
| 2 | **先看状态** | `status != running` 才算跑完；`pass` → 直接跳到第 10 步写报告，**结束** | §1 |
| 3 | **定位哪一段红** | 看输出的「红点定位」行：`backend:pytest` / `js:fe-test` / `js:desktop-test` …；**一轮判红不一定是后端红的** | §2 |
| 4 | **读失败现场** | pytest 看 traceback；前端看 `*fe-test.log`（注意 `退出码1 但全 passed` = unhandled error）；桌面壳看 `*desktop-test.log` | §2 |
| 5 | **拿基线、定位引入提交** | 基线在采集输出里；`git log -S'<报错符号>'` 找引入提交；`git merge-base --is-ancestor <引入提交> <上一轮被测SHA>` 判「本轮新引入 vs 既有红点」 | §3.1 |
| 6 | **定性（四选一）** | 真回归 / 测试侧缺陷 / 抖动 / 环境泄漏，各有判据；`At index N diff` 先怀疑**断言过期**；**别信 LLM 复核的归因** | §3.2–3.4 |
| 7 | **定向复跑拿证据** | 用 fulltest 工作树的 venv 跑**那一个文件**（先清 `.pytest-tmp`）；复跑就绿 → 抖动，别改代码 | §4 |
| 8 | **修** | 真回归改实现；测试侧缺陷**同步断言、别放宽**；抖动记录判据不改 | §3.2 §5.1 |
| 9 | **验证 + 落地** | 对着将被测的 SHA 验证；`fix/*` 分支 → PR 进 `develop`（不是 `main`）；只推 GitHub，CNB 单向镜像（额度耗尽期例外见 §5） | §5 |
| 10 | **写报告** | 结论 → 根因+证据（带提交号与基线对比）→ 定性 → 修法+落地 → 验证命令与结果 | §6 |

**最容易错的三处**：认错轮次（第 0 步）、只盯后端而实际是 JS 段红（第 3 步）、把 LLM 复核
的「无法判断」当成结论而不去翻基线（第 5 步）。

---

## 0. 背景（先知道这套东西是什么）

| 事实 | 值 |
|---|---|
| 调度 | **系统 crond**，`30 0 * * *`（不是 Claude 的定时器） |
| 入口 | `/opt/octop-nightly/run-from-develop.sh` → `launcher-fulltest` → `utils/nightly/full-test/run-full-test.sh` |
| 被测版本 | **`origin/develop`（GitHub）的最新 SHA**，铺在独立工作树 `/opt/octop-nightly/fulltest-worktree` |
| 覆盖 | Python 后端（ruff / ruff format / mypy / `pytest -m "not live"`）+ dashboard（tsc + vitest）+ Electron 桌面壳（tsc + `node --test`） |
| 复核模型 | MiniMax M3.1 Flash（`minimax/MiniMax-M3.1-Flash-Preview`），**只在失败后跑，是诊断线索不是判据** |
| 报告落点 | `/opt/octop-nightly/run-reports/<run_id>/` 与 `/opt/octop-nightly/reports/summary-<run_id>.md` |
| 一轮时长 | 约 20 分钟（后端 pytest 约 13 分钟） |

> ⚠ **nightly 测的是 `origin/develop`，不是你本地的工作区。** 本地主工作树
> `/opt/Octop-electron` 是并发会话的战场，随时在变；nightly 不参与。
> 所以「本地能跑过」**不能**证明 nightly 会绿。

---

## 1. 采集事实

```bash
# 在仓库根目录执行（或在任意目录用绝对路径）
python3 .cursor/skills/octop-nightly-check/scripts/collect_nightly.py
```

产物目录默认 `/opt/octop-nightly`，别的机器 / CI 上目录不同时用
`OCTOP_FULLTEST_HOME=<目录>` 覆盖（与 `utils/nightly/run-full-test.sh` 同一套约定）。

常用参数：`--date 2026-12-09`、`--run-id 20261209T003019+0800-23908`、`--baseline 0`（不要基线）、`--json`。

输出包含：被测 SHA、状态、**哪一段红了**、失败用例 id、pytest 计数、前端/桌面壳各阶段退出码、
LLM 复核结论、以及**此前若干轮的基线**。

产物对应关系（需要看原始日志时）：

| 想看什么 | 去哪 |
|---|---|
| 这一轮的机器结论 / 被测 SHA / 原因 | `run-reports/<run_id>/run-state.json` |
| 后端门禁表（ruff / mypy / pytest） | `run-reports/<run_id>/report-<ts>.md` |
| pytest 完整输出（含 traceback） | `run-reports/<run_id>/<ts>-pytest.log` |
| 前端 / 桌面壳阶段退出码 | `logs/stages-<run_id>.tsv` |
| 前后端汇总 | `reports/summary-<run_id>.md` |
| LLM 复核全文 | `run-reports/<run_id>/backend-analysis/report-<ts>.md` |
| 整个作业的时序日志 | `logs/cron.log`（搜 run_id）、`logs/full-test-<run_id>.log` |

**认领哪一轮**：`run-state.json` 的 `scheduled_date` + `scope`（以 `Python backend` 开头）。
同一天可能还有手动轮次（如 12-07 有 00:30 与 14:25 两轮）——**别把上一轮的红点记到今天头上**。
判「跑没跑完」看 `status != running`（`running` / `pass` / `fail` / `blocked`），**不要**用文件是否存在来判断。

---

## 2. 定位红点在哪一段

**一轮判红不一定是后端红的。** 12-07 那轮后端全绿，是 `desktop-test` 红的；12-08 那轮后端也全绿，
是 `fe-test` 红的。所以先看 `红点定位` 那一行，再往下走。

| 红点 | 去哪看 |
|---|---|
| `backend:pytest` | `run-reports/<run_id>/*pytest.log`，搜 `FAILED` / `ERROR`，看 traceback |
| `backend:mypy` / `backend:ruff-*` | `run-reports/<run_id>/*mypy.log` / `*ruff-*.log` |
| `js:fe-test` | `logs/<run_id>-fe-test.log` |
| `js:desktop-test` | `logs/<run_id>-desktop-test.log` |

前端红点的两个坑：

- **`fe-test` 退出码 1 但摘要写着 `N passed` 全过 → 红点在 unhandled error，不是断言失败。**
  vitest 因此给非零退出码，门禁判红。（真实案例：2026-12-08 的 `Login.ssoRedirect.test.tsx`）
- **`Login.sso.test.tsx` 的 S2 用例有 5s 超时**：机器有并发 node 作业时会被压超时（实测 5049ms 判红），
  独占重跑就绿。判红时先看耗时是不是卡在超时边界附近，别直接改代码。

---

## 3. 定性（最关键的一步）

### 3.1 先建立基线，别急着定性

**LLM 复核说「缺少基线、无法判断是本次引入还是既有红点」时，那是它的局限，不是结论。**
基线就在历史目录里——`collect_nightly.py` 已经把前几轮的结论、**被测 SHA** 和红点列出来了。

拿到基线后用 git 定位引入提交：

```bash
cd /opt/Octop-electron
# 1) 引入红点的那次提交是谁？用报错里的符号/字符串反查
git log --oneline -S'<报错的符号或字符串>' origin/develop -- <相关路径>
# 2) 上一轮被测的 SHA 里有没有它？
git merge-base --is-ancestor <引入提交> <上一轮被测SHA> && echo "上一轮已含 → 既有红点" \
                                                     || echo "上一轮不含 → 本轮新引入"
# 3) 断言的测试文件上次什么时候改的？
git log --oneline -3 origin/develop -- <测试文件路径>
```

判定：上一轮**不含**引入提交 + 上一轮该段**全绿** → **本轮新引入的真红点**。

### 3.2 四类定性，对号入座

| 类别 | 判据 | 典型修法 |
|---|---|---|
| **真回归**（实现有 bug） | 引入提交改了实现逻辑，断言反映的是**正确**的旧契约 | 改实现 |
| **测试侧缺陷**（断言过期/写错） | 实现新增了能力、断言写死了旧的全集；或断言的类型与契约不符 | 改测试（**同步断言，别放宽**） |
| **抖动**（时序/超时/负载） | 定向复跑不复现，或复跑就绿 | 先别改；记录判据 |
| **环境泄漏**（nightly 特有） | 用例断言「默认值 / 未设置」语义，而 nightly 导出了相关环境变量 | 改测试隔离环境变量 |

**「精确列表断言」是高频真凶。** 断言里写死 provider / 模块 / 文件的全集，新增一个就必然对不上。
遇到 `At index N diff: ...` 或 `Left contains one more item` 这类失败，**先怀疑断言过期**，
再去查「新增项的引入提交 vs 断言的修改提交」谁更晚。

### 3.3 别信 LLM 复核的归因

复核模型（MiniMax M3.1 Flash）给的根因**可能看错日志**。实测过两次：
它说 repair 那条「无法区分是完全未调用还是实际参数不符」——日志里其实**调用了**，纯粹是类型不匹配。

**以原始日志为准。** 它的价值是给出排查方向和复跑建议，不是结论。

### 3.4 定性前先定向复跑

能稳定复现 → 确定性缺陷；复跑就绿 → 抖动。同一条用例复跑 3 次，全绿才叫抖动。

---

## 4. 定向复跑

**后端**（用 nightly 工作树的 venv，它 editable 指向工作树自己的 `src/`）：

```bash
cd /opt/octop-nightly/fulltest-worktree
find .pytest-tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} +   # 必须先清，否则 fixture setup 被 delete-guard 打断
.venv/bin/python -m pytest <文件> -q
```

- 换 SHA 要先 `git checkout --detach --force <SHA>`（venv 指向工作树的 `src/`，不换就测的是旧代码）
- **验证要对着将被测的 SHA**：nightly 测 `origin/develop` 最新，不是你本地分支

**前端**：

```bash
cd /opt/octop-nightly/fulltest-worktree/dashboard && npx vitest run <文件>
# 只在全量并发下出现的抖动，要再跑一次全量 npx vitest run 才能复现
```

**桌面壳**：

```bash
cd /opt/octop-nightly/fulltest-worktree/desktop/src && node --test <文件>
```

**不要在本机跑全量套件。** 本机不跑全量（`.githooks/local.env` 的 `SKIP_TESTS=1`），全量是 nightly 的活。
本地只做「受影响的那一个测试文件」这一级验证。

---

## 5. 修与落地

### 5.1 改测试时的纪律

- **同步断言，别放宽**。契约没确认前不要把精确列表改成子集判断——那会把真回归一起放过。
- 断言顺序要跟实现一致（例：`MEDIA_PROVIDER_PRESETS` 是字典序，接口按字典序返回）。
- 新增 provider / 模块时，**同一次提交里**把断言一起更新。

### 5.2 提交

```bash
git add <只点自己的文件>          # 绝不 git add -A —— 仓库有并发会话，会卷走对方的在制品
git commit ...
```

- pre-commit 门禁会跑 `make format` / `lint` / `typecheck`（`SKIP_TESTS=1` 时跳过 smoke）。
- **`uv run` 会把 `uv.lock` 改写成内网索引源**（几千行 diff 全是主机名）。门禁自带
  `make restore-lock` 兜底；自己手动跑过 `uv run` 的话，提交前再确认一次：
  ```bash
  python3 scripts/restore_lock.py     # 只还原工作区；若暂存区带非公网索引源会拦下提交
  git status --short                 # 期望只剩自己的改动
  ```

### 5.3 落地路径

仓库约定（`AGENTS.md` §10）：**feature 分支 → PR 进 `develop`（不是 `main`）**，`main` 只能经 PR 合并。

```bash
git fetch origin develop                       # 推前必须 fetch，否则 pre-push 凭据守卫会拦
git checkout -b fix/<主题> origin/develop
# ... 改、验、提交 ...
git push -u origin fix/<主题>
# PR: https://github.com/zhuimeng2026-hub/Octop-electron/pull/new/fix/<主题>
```

**CNB 与 GitHub 的关系是单向镜像**（GitHub → CNB）：**只推 GitHub**，别只推 CNB 一边，
否则 CNB 单边前进，镜像脚本报 non-fast-forward（那是设计行为，不是故障）。

**例外：GitHub Actions 额度耗尽期间（2026-12 本月）**——流水线全断（所有 workflow
2-3 秒即失败、`runner_name` 为空），镜像不会自动跑，只能手动同步。此时规则改为：

1. 先查分叉 `git rev-list --left-right --count github/develop...origin/develop`
2. CNB 领先 → 把那批提交合回 GitHub develop（走 PR），再推 CNB
3. GitHub 领先 → 确认 `git merge-base --is-ancestor <CNB_REF> <github/develop>`
   为真（可快进），再用 `cnb-api` token 推：
   ```bash
   # CNB 的 slug 与 GitHub 不同，从 `git remote -v` 的 origin 取
   envctl creds --show CNB_TOKEN_WECHATBRIDGE_API --out /tmp/c.txt
   git push "https://cnb:$(cat /tmp/c.txt)@cnb.cool/<CNB_REPO>.git" \
       github/develop:refs/heads/develop
   ```
   实际例子：`octop_blender` 的 CNB 是 `cnb.cool/mengxa.com/octop_blender`，
   `Octop-electron` 是 `cnb.cool/mengxa.com/Octop-electron`。
4. **绝不用 `--force`**（会丢别人的提交）；收尾核对两边 SHA 与 tree hash
5. 凭据报错（含 `Repository Not Found`）先查 `/opt/envctl`——CNB 的无效 token
   不返回 401，详见全局 CLAUDE.md「凭据失效」一节

GitHub API 可用（`gh` 未登录，用 token）：

```bash
envctl creds --show GITHUB_ZHUIMENG_TOKEN --out /tmp/gh_token.txt
TOKEN=$(cat /tmp/gh_token.txt | tr -d '\n')
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/json" --data-binary @/tmp/pr_body.json \
  https://api.github.com/repos/zhuimeng2026-hub/Octop-electron/pulls
```

---

## 6. 报告格式

给用户的结论按这个顺序写（中文，先结论后细节，引用 `path:line`）：

1. **结论**：哪一轮、判红还是判绿、红点在哪一段、是不是本轮新引入
2. **根因 + 证据**（带 git 提交号与基线对比，不要只说「疑似」）
3. **定性**：真回归 / 测试侧缺陷 / 抖动 / 环境泄漏 —— 选一个，并说明判据
4. **修法与落地**：改了什么、推到哪里（PR 链接）
5. **验证**：跑了什么命令、结果是什么；没跑的（以及为什么）要写明

---

## 7. 已知坑速查

| 坑 | 症状 | 处理 |
|---|---|---|
| 判红误记 | 把上一轮的红点记到今天头上 | 先按 `scheduled_date` + `scope` 认领轮次 |
| 只看 pytest | 后端绿、实际是 `desktop-test` / `fe-test` 红的 | 看「红点定位」那一行 |
| 断言过期 | `At index N diff` / `Left contains one more item` | 查引入提交 vs 断言修改提交，同步断言 |
| LLM 复核归因错 | 复核报告与原始日志矛盾 | 以原始日志为准 |
| 缺基线 | 复核说「无法判断本次引入还是既有红点」 | 基线在历史目录里，用 `merge-base --is-ancestor` 判 |
| 环境泄漏 | 断言「默认值」语义却红 | nightly 导出的 `OCTOP_JOB_*` 等变量被用例继承，改测试隔离 |
| pytest 退出码 5 | 一条没跑 | `TEST_PYTEST_ARGS` 引号被吃掉（`-m "not live"` 要带引号） |
| vitest 退出码 1 但全过 | 门禁判红却没失败用例 | unhandled error，不是断言失败 |
| 5s 超时压测假红 | S2 用例耗时卡在 4999~5049ms | 独占重跑，判为抖动 |
| lock 被改写 | `git status` 总显示 ` M uv.lock` | `python3 scripts/restore_lock.py` |
| `git add -A` 卷走他人改动 | 提交里出现你没碰的文件 | 只 point-add 自己的路径 |
| 工作树被并发会话动 | 提交内容对不上 | 每次动手前重看 `git status` + `git log --oneline -5` |
| 推前没 fetch | pre-push 报 `git diff failed (status=killed/overflow)` | 先 `git fetch origin develop` 再推，**别用 `--no-verify` 绕** |

---

## 8. 这份技能与仓库脚本的关系

| 位置 | 是什么 | 何时用 |
|---|---|---|
| `utils/nightly/full-test/run-full-test.sh` | **跑测试**的作业脚本（crond 入口的落点） | 只有调整 nightly 本身（超时、覆盖范围、报告格式）时才改 |
| `.cursor/skills/octop-nightly-check/` | **看结果 + 定性**的检查流程（本技能） | 每轮跑完之后，读那一轮的产物、定位红点、定性、修 |
| `docs/nightly-jobs.md` | nightly 作业的设计口径与坑（**人读**的权威文档） | 想改作业调度 / 理解产物布局时先读 |

分工记住一句话：**跑不跑、测哪版、测什么，在 `utils/nightly/`；跑完红了怎么判、怎么修，在本技能。**

`~/.claude/skills/octop-nightly-check/`（本机全局副本）是指向本目录的软链；
**改这里才是改源**，改全局副本不会回流仓库。
