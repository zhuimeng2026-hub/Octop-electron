# develop 集成与夜间测试流程

> 状态：活文档（规范性）
> 最新核实日期：2026-12-02
> 适用范围：Octop-electron 的功能分支、GitHub `develop` 集成和 00:30 三组件全量测试。

本流程把日间 PR 检查、高风险改动的合入前全量测试和每日夜间回归组合起来。测试脚本行为及运行记录见[夜间全量测试评估](./nightly-full-test-review.md)，作业调度与主机安装见[夜间作业说明](./nightly-jobs.md)。

## 分支入口

- GitHub 是 `main` 与 `develop` 的集成入口。日常功能和修复从 `develop` 切出独立分支，通过 PR 合入 `develop`。
- CNB 只镜像 `main` 与 `develop`。在 CNB 上开发的功能先导入 GitHub 的独立分支，再提 PR 合入 `develop`。不得把 CNB 功能分支当作 GitHub 的直接合并入口。
- 合入 `main` 继续使用 `release/*` PR 和既有发版流程。本文件不改变生产发版规则。

## 日间合入

1. 每项功能或 Bug 修复使用独立功能分支，提交 PR 到 `develop`。
2. 普通改动的 PR 检查覆盖候选合并结果的构建、类型检查和相关专项测试。必须以最新 `develop` 为基线验证。CI 侧的 pytest 默认是**快速档**（见[三个平台各自的测试职责](#三个平台各自的测试职责)）；高风险改动按下一节在合入前跑三组件全量。
3. 常规检查通过后可以在白天合入。本文将“当天 11 点截止”按当日 23:00（Asia/Shanghai）理解，即 23:00 后不再新增当天的 `develop` 合入。该时间用于协作安排，脚本不强制拦截。开发继续留在各自功能分支，等待后续验证窗口。
4. 若 PR 检查与实际合入之间 `develop` 前进，重新验证更新后的候选合并结果。

## 高风险改动

涉及 Electron 主版本或构建链、登录与鉴权、渲染环境安装、数据格式迁移、并发或跨组件接口的改动，合入前对 PR 的候选合并提交运行三组件全量测试。

候选应来自目标 PR 与最新 GitHub `origin/develop` 的实际合并结果。脚本通过 `PINNED_SHA` 固定候选提交，并在隔离工作树执行测试。候选测试使用独立报告目录，避免与 00:30 nightly 的工作树和锁冲突：

```bash
PR_NUMBER="<PR号>"
PR_REFS="refs/octop-candidates/pr-$PR_NUMBER"
git fetch origin \
  "+refs/heads/develop:$PR_REFS/base" \
  "+refs/pull/$PR_NUMBER/head:$PR_REFS/head" \
  "+refs/pull/$PR_NUMBER/merge:$PR_REFS/merge"
BASE_SHA="$(git rev-parse "$PR_REFS/base")"
PR_HEAD_SHA="$(git rev-parse "$PR_REFS/head")"
CANDIDATE_SHA="$(git rev-parse "$PR_REFS/merge")"
test "$(git rev-parse "$CANDIDATE_SHA^1")" = "$BASE_SHA"
test "$(git rev-parse "$CANDIDATE_SHA^2")" = "$PR_HEAD_SHA"
env -u OCTOP_JOB_SHA \
  -u OCTOP_JOB_LOCK_HELD \
  -u OCTOP_JOB_LOCK_FILE \
  -u OCTOP_NIGHTLY_REMEDIATION_HANDLER \
  OCTOP_REPO="$PWD" \
  OCTOP_FULLTEST_HOME="/opt/octop-nightly/candidates/pr-$PR_NUMBER" \
  PINNED_SHA="$CANDIDATE_SHA" \
  scripts/nightly/full-test/run-full-test.sh
```

该候选命令可在白天按需执行。测试后重新获取上述三个 ref，并与测试前保存的 `BASE_SHA`、`PR_HEAD_SHA` 和 `CANDIDATE_SHA` 比较。任一值变化就重新生成 PR 合并结果并全量测试。只有候选全量通过且三个 ref 与测试前一致，才可合并 PR。PR merge ref 提供了可复现的实际合并结果。

## 每日 00:30 夜间回归

00:30 作业从 GitHub `origin/develop` 获取一次最新提交 SHA，将该完整 SHA 固定为本轮测试对象，运行 Python 后端、Dashboard 和 Electron 桌面壳三组检查。它验证当天已经合入的代码组合，不在此时合并尚未进入 `develop` 的功能分支。工作树、日志、报告和状态都必须绑定同一完整 SHA 与运行 ID。

测试期间 `develop` 即使继续前进，报告仍然只代表锁定的那一个 SHA。后续合入的提交由下一轮夜间回归覆盖。发布候选仍须遵循 `docs/release-readiness.md` 的固定版本验收。

## 三个平台各自的测试职责

三个地方都能跑测试，职责不重叠：

| 环境 | 默认跑什么 | 角色 |
|---|---|---|
| **夜间机器**（`scripts/nightly/`） | 全量三件套（后端 + Dashboard + 桌面壳） | **唯一权威**。签发机器可读的门禁证据（`run_id` / 被测 SHA / `scope=full` / `conclusion=pass`）。推进 `main` 只认这份证据（`orchestrate/promote.py`：没有证据 / 不是完整范围 / 不是 pass → 不推），发版预检（`scripts/release_preflight.py`）也只认它 |
| **GitHub CI**（`.github/workflows/ci.yml`） | 快速档：`make test-fast`（`not live and not slow`） | 日间快速反馈 |
| **CNB**（`.cnb.yml`） | 快速档：`scripts/ci-run-pytest.sh` | 同上；`main` 的推送在这里过一遍 |

CI 默认只跑快速档，是因为全量套件（185 个测试文件）在 CI 上跑不完——CNB 有 10 分钟「静默无输出」硬超时，跑也是白跑。**两个平台都能跑全量，必要时可启用**：

- **GitHub CI**：把 `ci.yml` 的 `make test-fast` 改成 `make test`。GitHub runner 的时限比 CNB 宽松，跑得完。
- **CNB**：在该 stage 的 `env` 里加 `CI_PYTEST_MARKER: "not live"`，并把范围改成 `tests`（脚本读该环境变量覆盖默认标记）。

启用全量后判断结果要看日志里的 `Finished, code:`，**不要只看流水线颜色**——CNB 上被静默超时掐断的 stage 仍会被标成 success（12-07 那次 tag_push 就是这么"绿"过去的，日志里明明写着 `RUNNER_EXEC_FAIL`）。

CI 跑全量**不能替代**夜间机器的证据：门禁证据要求 `scope=full`（三组件齐全）且绑定被测 SHA，CI 跑出来的结果不满足这个口径，也不能用于推进 `main`。

## 失败处理与升级

- 测试结论由构建、类型检查和测试命令的实际退出码决定。模型输出不能把失败改写为通过。
- 当前 `run-full-test.sh` 的 LLM 阶段提供失败诊断建议。为接入受信任的修复执行器，脚本接受可选绝对路径 `OCTOP_NIGHTLY_REMEDIATION_HANDLER`。执行器接收本轮报告目录与目标 SHA，必须在独立修复分支上工作，不得合并到 `develop`，且仅可写机器结果文件。其 JSON 结果仅接受 `repair_candidate_ready`、`needs_human` 或 `blocked`。`repair_candidate_ready` 的 JSON 示例：

```json
{
  "status": "repair_candidate_ready",
  "branch": "codex/nightly-fix-20261202",
  "pr_number": 123,
  "commit": "<40位PR合并提交SHA>",
  "base_sha": "<40位develop SHA>",
  "pr_head_sha": "<40位修复分支SHA>",
  "full_test_status": "pass",
  "full_test_report": "/opt/octop-nightly/remediation-runs/<run_id>/run-reports/<candidate_run_id>/run-state.json"
}
```

该结果必须给出 `codex/nightly-*` 分支、PR 编号、40 位完整候选 SHA、候选基线 SHA、PR head SHA、`full_test_status: pass`，以及保存在独立修复测试目录中的 `run-state.json` 路径。脚本核对该状态中的完整候选 SHA、三组件范围和 pass 结论，再重新获取 GitHub `origin/develop`、PR head 和 PR merge ref，并核对 SHA 与合并提交的两个父提交后才接受该状态。处理器最长运行 30 分钟，使用隔离的 `HOME`，不会继承测试模型密钥、webhook 地址或夜间工作树锁。脚本不解释或执行其自由文本输出。
- 失败后由受信任执行器或接手的 LLM 根据本轮完整报告分析并在独立修复分支推进。修复分支必须再次通过相应 PR 检查；若属于高风险改动，合入前重跑候选全量测试。脚本将执行器状态写入 `remediation-result.json`。若执行器缺失、超时、返回无效 JSON 或标记需要人工判断，脚本通过 `OCTOP_NIGHTLY_WEBHOOK` 通知，并将通知正文与机器结果保存在本轮报告目录。
- 遇到无法稳定归因、规格或产品行为需要取舍、涉及数据安全或权限边界的失败时，停止自动推进并通知用户作人工判断。报告标记 `blocked` 或待人研判，保留原始证据。
- 当前没有已配置的 `OCTOP_NIGHTLY_REMEDIATION_HANDLER`，所以仓库具备回调和人工升级机制，但运行机器仍需安装并配置可信执行器与 webhook，才能自动修复或实际通知。遇到预检阻塞时不会启动修复处理器，会按阻塞原因写运行状态并发送已配置的 webhook。

## 验收记录

每次夜间测试记录运行 ID、完整目标 SHA、测试范围、每组退出码、日志和报告路径。高风险候选测试还记录 PR 编号、`develop` 基线 SHA、候选合并 SHA、测试结果，以及合入前基线是否变化。完整验收状态及现场安装要求以[夜间全量测试评估](./nightly-full-test-review.md)和[夜间作业说明](./nightly-jobs.md)为准。
