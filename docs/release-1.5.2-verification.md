# v1.5.2 发布验收记录（后端全量测试）

> 状态：一次性验收记录（对应 `docs/README.md` §文档维护规范第 10 条 (c)）
> 记录日期：2026-11-29
> 验收对象：发布 tag `v1.5.2`（发布分支 `release/1.5.2`）
> 读者：复核本次发布结论的 LLM / 人

本文记录 v1.5.2 发布前的后端全量测试结果与判定依据。**它是证据，不是需求**：
判定口径与运行方式仍以 [backend-nightly-repair.md](./backend-nightly-repair.md) 为准，
本文只回答「这一次跑出来是什么、为什么可以据此打 tag」。

---

## 1. 结论

**通过。** 候选树相对基线**零回归**（失败集差集为空），可以打 `v1.5.2`。

| 判定项 | 结果 |
|---|---|
| 后端全量套件 | `1 failed, 6708 passed, 37 skipped`（14:42） |
| 基线失败集 | `{test_hermes_migration_with_skip_and_json}` |
| 候选失败集 | `{test_hermes_migration_with_skip_and_json}` |
| **回归（候选 − 基线）** | **空集 → 零回归** |
| 前端 vitest | 基线 33 失败 → 候选 20 失败，新增 0；另修复基线 13 条 |
| L4 评测（产品库） | 9 后端 + 4 前端，全绿 |
| 类型检查 | `mypy --strict` 通过（766 个源文件）；前端 `tsc -b` 通过 |

唯一那条失败**不是回归**，是本机环境变量泄漏导致的用例缺陷，见 §3。

---

## 2. 怎么跑的

| 项 | 值 |
|---|---|
| 命令 | `pytest -m "not live" -q -n auto`（等价于 `make test`，12 核并行） |
| 被测树 | commit `79a68f4e`（当时的隔离工作树 `/opt/octop-port/port-followup` 已于 2026-11-30 清理，该 commit 仍在 `develop` 历史里） |
| 原始输出 | `/tmp/pytest-parallel.txt` |
| 报告目录 | `/opt/octop-test-reports/` |
| 隔离 | `TEST_ISOLATED_HOME=/opt/octop-data-test-home`（不碰生产 `~/.octop`） |

**被测树与发布 tag 的代码一致性**（判定成立的前提）：

```
git diff --name-only 79a68f4e v1.5.2 -- src dashboard pyproject.toml uv.lock
→ 0 个文件
```

`79a68f4e`（被测树）与 tag `v1.5.2` 指向的提交之间，**后端代码与依赖清单零差异**。
差异只落在 CI 与文档上：`CHANGELOG.md`、`docs/README.md`、
`.github/workflows/ci.yml`、`scripts/nightly_backend_test.sh`、本文件，
以及新增的 `tests/unit/test_workflow_yaml.py`。所以这一轮的结果
**可以直接当作发布 tag 的结论**。

> `tests/unit/test_workflow_yaml.py` 是本次新加的回归用例（见 §4），
> 它不在被测树里，因此不计入这 6708 条；单独跑的结果是 **36 passed**。

### 基线口径

基线是移植前的上游树 `339b9084`，在同一台机器、同一命令下跑：

```
[baseline] pytest → rc=1  1 failed, 5399 passed, 6 skipped  (454.62s)
[candidate] pytest → rc=1 1 failed, 5948 passed, 10 skipped (446.59s)
```

差集口径：**回归 = 候选失败集 − 基线失败集**。两轮失败集都是同一条，
差集为空 → 零回归。基线本身就有 1 条失败，所以「候选也失败 1 条」不构成新增回归。

> 通过数从 5399 → 5948 → 6708 的增长来自测试树本身新增了用例（移植批次带进来的
> 新测试），不是用例被跳过或参数被放宽。

---

## 3. 唯一那条失败：环境变量泄漏，不是代码问题

```
FAILED tests/unit/cli/test_migrate_cmd.py::test_hermes_migration_with_skip_and_json
tests/unit/cli/test_migrate_cmd.py:170: AssertionError
```

**根因**：迁移逻辑会顺手从 `os.environ` 里捡频道凭据，而这条用例断言的是迁移
结果的**精确频道列表**。本机环境里有 `FEISHU_APP_ID` 与 `FEISHU_APP_SECRET`
（envctl 里的飞书个人应用凭据，由 shell profile 注入），于是结果里多出一条
feishu 条目，断言失败。

**证据**（同一棵工作树，同一条用例，只改环境）：

```bash
# 带着本机凭据跑
pytest tests/unit/cli/test_migrate_cmd.py::test_hermes_migration_with_skip_and_json -q
→ FAILED (9.77s)

# 清掉这两个变量再跑
env -u FEISHU_APP_ID -u FEISHU_APP_SECRET pytest <同上> -q
→ 1 passed (2.76s)
```

**定性**：用例自身没有隔离环境，属测试缺陷；产品代码在此处没有回归。
修复方式是用例内 `monkeypatch.delenv` 清掉频道类环境变量。

> ⚠️ 复核提示：在带飞书凭据的机器上跑这条用例仍会失败，这是预期的。
> 判断「是否回归」必须看**失败集差集**，不能只看单次是否全绿。

---

## 4. 顺带修掉的一个 CI 失效（本次发布前发现）

排查 CI 红灯时发现：**GitHub 上的 `ci.yml` 从移植批次起就一直是失效的**，
一个 job 都没真正跑过。

**根因**：二开侧（`ce3a165a`）与上游侧（`41254f2d`）各有一个同名的 `dashboard`
job，移植合并时两版都留下了，同一个 YAML 里出现两个 `dashboard:` 键。
GitHub 解析重复键会直接判定**工作流文件非法**——不是某个 job 失败，而是一个
job 都不跑。外部表现是每次 push 留下一条 0 job 的失败 run，且工作流名退化成
文件路径 `.github/workflows/ci.yml`（GitHub 连 `name:` 都读不到）。

PyYAML 默认对重复键是「后者覆盖前者」、不报错，所以光解析一遍检不出来。

**修复**（commit `993d866c`）：

- 删掉重复的第二份 dashboard job，保留二开那份的完整构建
  （`npm run build` = `tsc -b && vite build`，比上游只跑 `npx tsc -b` 多验证一次真实打包）
- action 版本对齐上游 `808380f7` 的全仓统一：`checkout@v4 → v7`、`setup-node@v4 → v5`
- Node 保持 22（与仓库其余工作流一致）
- 新增回归测试 `tests/unit/test_workflow_yaml.py`：用拒绝重复键的 loader 解析
  每个工作流文件，并要求每个文件都声明了 job

**验证**：

```bash
# 18 个工作流文件全部解析通过，ci.yml 的 jobs 为
# dashboard / quality / command-install / helm / test-windows / live-tests
uv run pytest tests/unit/test_workflow_yaml.py -q
→ 36 passed

# 反向验证：注入一个重复的 dashboard 键后
→ 解析器报「重复键 'dashboard' (行 29)」，即用例确实守得住这个故障
```

**发布后观察到的现象**（GitHub Actions API 实证）：

- 修复前：每次 push 都会**额外多出**一条 `.github/workflows/ci.yml` 的 0 job
  失败 run，工作流名退化成文件路径。
- 修复后：这类 run 归零。同一次 push 下 `CodeQL` 与 `Mirror to CNB`
  （两个都是 `on: push` 触发的工作流）照常触发并成功——说明 GitHub 已能正常
  解析并执行 `.github/workflows/` 下的文件。

对照（同一仓库、同一推送时刻）：

```
修复前  13:19:16  push  failure   .github/workflows/ci.yml   develop/ed430e59   ← 0 job
修复后  13:38:15  push  success   CodeQL                      main/a59e60d8
修复后  13:38:15  push  success   Mirror to CNB               main/a59e60d8
        （13:38 之后 ci.yml 的 0 job run 数：0）
```

> ⚠️ `ci.yml` 本身只在 `pull_request` 上触发，所以 push 不会产生它的正常 run；
> 上面这条证据的性质是「**非法工作流留下的残迹消失**」，而不是「ci.yml 跑过了」。
> 要拿到 ci.yml 真正跑起 job 的证据，需要开一个 PR（见 §5 的 PAT 权限卡点）。

---

## 5. 已知卡点（不影响本次发布结论）

| 卡点 | 状态 |
|---|---|
| GitHub PAT 缺 `pull_request: write` | 建不了 PR，`POST /pulls` 与 `workflow_dispatch` 均 403；故 `ci.yml`（仅 `pull_request` 触发）在本仓无法手动触发，修复后的真实 CI 证据待 PR 通道恢复后取得 |
| gitee 仓 `webheat/octop-electron` 为私有 | 与原先建议的公开设置不一致（用户决定） |
| `pyproject.toml` 的 `version = 1.4.0` | 是**制品命名用**的版本（`Octop-portable-<plat>-1.4.0.zip`、gitee 发布脚本、`tests/unit/test_gitee_release_assets.py` 都按这个来），与 CHANGELOG / tag 的 1.5.x 线是两套。`auto-tag-on-release.yml` 从 pyproject 取版本，若走 PR 合并触发会打 `v1.4.0`——本轮手工打 tag 避开了这个坑 |

---

## 6. 复核者该看哪里

| 想确认什么 | 看哪里 |
|---|---|
| 结论是否成立 | §1 判定表 + §2 的代码一致性 diff（后端代码 0 个文件） |
| 失败是否真不是回归 | §3 的两次对照运行（带凭据 FAILED / 清凭据 passed） |
| CI 失效是否真修好了 | §4 的解析结果 + 反向注入验证 + GitHub Actions API 前后对照 |
| 原始证据 | `/tmp/pytest-parallel.txt`、`/opt/octop-test-reports/` |

**重跑方式**：

```bash
cd <工作树>
uv run pytest -m "not live" -q -n auto
```

注意三点：

1. `pyproject.toml` 里 `addopts = "--basetemp=./.pytest-tmp"` 是**全局固定**的，
   并发跑同仓会互相清空临时目录（本轮遇到过一次），重跑请用
   `--basetemp=<独立目录>`。
2. 带飞书凭据的环境下 §3 那条用例会失败，属预期。
3. 新增的 CI 回归用例单独跑：`uv run pytest tests/unit/test_workflow_yaml.py -q`
   → 36 passed。它不在被测树里，所以不计入 §1 那 6708 条。

---

## 7. 复核补记（2026-11-29，发布前复核）

复核**没有重跑全量套件**：§2 的代码一致性前提在复核时仍成立——

```bash
git diff --name-only 79a68f4e d25b83be -- src tests dashboard pyproject.toml uv.lock
→ tests/unit/test_workflow_yaml.py        # 唯一差异
```

main 相对被测树只多这一个新增测试文件，产品代码零差异。复核补了三项定点验证，
全部复现了 §1 / §6 的结论：

| 验证项 | 命令 | 结果 |
|---|---|---|
| main 上唯一新增的测试文件 | `pytest tests/unit/test_workflow_yaml.py -q` | 36 passed（与 §6 一致） |
| §3 那条用例（宿主仍带 FEISHU 凭据） | `pytest tests/unit/cli/test_migrate_cmd.py -q` | 7 passed（修复后，见下） |
| L4 评测阶段（全量域） | `scripts/run_eval_nightly.py` | 通过 11 / 失败 0 / 跳过 9 / 受阻 16 |

16 条受阻均为前端工具链 / 桌面出包任务，按 `docs/deployment-boundary.md`
不在后端环境执行。

复核期间另修掉两处**使门禁在本机无法自证**的问题（已随本次发布提交）：

- `scripts/run_eval_nightly.py`：把解释器目录前置到 PATH 时用了 `resolve()`。
  venv 里的 `python` 是指向 uv 托管解释器的符号链接，resolve 之后前置的是那个
  **没装 pytest 的裸解释器目录**，任务命令里的 `python -m pytest` 一律报
  `No module named pytest`，PLB 域 9 条任务全判 fail。改用 `absolute()`，
  前置的就是 venv 自己的 bin。
- `tests/unit/cli/test_migrate_cmd.py`：按 §3 的定性，在 fixture 里
  `monkeypatch.delenv` 清掉频道类环境变量，用例不再依赖宿主环境。

修后：§3 那条用例在本机带凭据的环境下转绿（7 passed），L4 评测 PLB 域 9 条
由 fail 转 pass（评测阶段整体 失败 0）。

