# 工程待办登记（Backlog）

> 状态：**活文档**（最近核实 2026-11-28）
> 文档类型：**规范性文档** —— 规定「工程待办」的登记格式与落点规则。
> 适用范围：**不属于任何单一需求、但需要实施**的工作（规范建设、工具、评测体系、跨模块改造）。
> 不适用范围：需求条目自身的实现 → 见该需求文档的「实现状态」；需要人工/特定环境的 → 见 [todo.md](./todo.md)；未决的决策 → 见 [PRD.md §8 开放问题](./PRD.md)。
> 单一权威：每条待办的**行为语义**写在它引用的权威文档里，本文件只写**执行规格**（范围、步骤、验收、停止条件），不复述口径。
> 落点规则见 [docs/README.md §文档维护规范](./README.md)。

---

## 1. 为什么要单独一份

三类待办的执行方式完全不同，混在一份清单里会互相拖累：

| 待办类型 | 执行者 | 落点 |
|---|---|---|
| 需要人 / 特定环境（扫码、真机、真实账号） | 人 | [todo.md](./todo.md) |
| **口径已定、代码未实施**（属于某条需求） | 智能体 | 该需求文档的「实现状态」+ eval 任务 `status: planned` |
| **工程待办**（不属于任何单一需求） | 智能体 | **本文件** |

本文件存在的意义：让「可以安排在凌晨由智能体自行开发」的活儿有**一份可被无人值守执行的规格**——凌晨的智能体不需要问人，它按条目里的白名单、步骤、验收命令和停止条件做即可。

---

## 2. 优先级语义

| 级别 | 含义 | 执行安排 |
|---|---|---|
| **P0** | 紧急，阻塞其它工作或线上问题 | 立即，白天做 |
| **P1** | **重要不紧急** | **适合夜间无人值守批次**；白天不插队 |
| **P2** | 常规改进 | 有余力再做 |

**P1 条目的硬性要求**（否则不许进本文件）：条目必须写全 §3 的所有字段，使一个**没有上下文、没有追问机会**的智能体也能独立完成；凡是需要人拍板的分歧，必须在条目里已经收口成唯一动作。

---

## 3. 条目格式（必填字段）

```markdown
## B-0NN · <标题>

**状态**：待实施 | 进行中 | 已完成 | 已阻塞        （登记日期：YYYY-MM-DD）
**优先级**：P0 紧急 | P1 重要不紧急 | P2 常规
**语义来源**：<权威文档 + 章节>            ← 行为口径只在这里定义
**可无人值守执行**：是 / 否               ← 「是」时必须写全停止条件

**背景**：为什么现在做（两三句，含不做的后果）
**范围**：允许修改的文件（白名单，逐条列全）
**不在范围**：明确禁止顺手做的事（防跑偏）
**前置条件**：依赖、需要的凭据/环境、必须先读的文件
**步骤**：有序、每步可机械判定
**验收命令**：可直接粘贴执行的命令 + 通过标准
**停止条件**：遇到什么情况必须停下并报告，而不是硬扛或扩大范围
**完成后回写**：哪些文档的状态/记录需要同步更新（逐条列）
```

---

## 4. 登记条目

### B-001 · 停用素材的整单失败口径落地（第 25 条实现）

**状态**：进行中（登记日期：2026-11-24；后端已实现 2026-11-24，commit `5a3ccce5`）
**优先级**：P1 重要不紧急（适合夜间无人值守）
**跟踪**：CNB issue [#24](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/24)
**语义来源**：[product-video-multi-category-materials.md A8.1](./product-video-multi-category-materials.md) —— **行为契约只以 A8.1 为准，本条目不得另立口径**
**可无人值守执行**：是

**剩余工作**：后端部分（错误码、409、`details.assets`、不写库、文案、OpenAPI 描述、
后端用例）已随 `5a3ccce5` 落地；**前端「显示具体提示而非通用失败」的回归用例尚未补**
（`dashboard/src/pages/ProductVideoWizard/index.test.tsx` 目前只断言通用的
`videoWizard.generateFailed`），步骤 7 的前端半条仍未完成。

**背景**：验收条目 A7.3 第 25 条已定口径「整单失败并提示」，但 `snapshot_project()` 仍静默跳过 `active = 0` 的素材，该条目前不通过。不做的后果是：用户以为素材已入选，快照里却没有，规格与实现长期背离。

**范围**（白名单，越界即停）：
- `src/octop/infra/errors.py`
- `src/octop/infra/product_library/service.py`
- `src/octop/api/routers/product_library.py`
- `src/octop/i18n/en.json`、`src/octop/i18n/zh.json`
- `dashboard/src/locales/en.json`、`dashboard/src/locales/zh.json`
- `dashboard/src/pages/ProductVideoWizard/index.tsx`
- `tests/unit/db/test_product_library_repo.py`、`tests/unit/api/test_product_library.py`
- `dashboard/src/pages/ProductVideoWizard/index.test.tsx`
- 回写：`docs/product-video-multi-category-materials.md`（需求复核记录）、`docs/eval/examples/product-video-multi-category.yaml`（PVQ-008）、本条目（状态/commit）

**不在范围**：不改 `ProductResponse` / 快照结构（不做「部分成功」）；不改归属校验语义（他人素材仍 404）；不新增 API；不碰迁移、插件、桌面端其它模块；不顺手重构 `service.py`。

**前置条件**：先读 A8.1 全文；读 `AGENTS.md` §7（i18n / 时区 / 迁移）与 §12（DoR / DoD）；确认工作区干净（`git status`）。

**步骤**：
1. 在 `ErrorCode` 增加 `PRODUCT_LIBRARY_ASSET_INACTIVE`，默认 HTTP 状态 **409**。
2. `snapshot_project()`：归属校验通过后，若所选素材存在 `active = 0`，抛该错误并**不写入项目**；归属校验失败仍返回 `None` → `NOT_FOUND`。
3. 后端文案：两个 i18n bundle 的 `errors.PRODUCT_LIBRARY_ASSET_INACTIVE`，占位符 `{assets}`。
4. 前端文案：两个 dashboard locale 的 `apiErrors.PRODUCT_LIBRARY_ASSET_INACTIVE`，占位符 `{{assets}}`（**双花括号**，与后端不同）。
5. 路由 `POST /product-library/projects` 的 OpenAPI `description` 写明 409 触发条件。
6. 向导在创建项目被拒时显示该错误（含被停用文件名），不得只显示通用失败文案；**其它错误的现有表现不得改变**。
7. 补后端用例（停用素材 → 抛错、状态码 409、`details.assets`、无半成品项目残留）与前端用例（显示具体提示而非通用失败）。
8. 跑完验收命令后再更新文档状态（见「完成后回写」）。

**验收命令**：
```
uv run pytest tests/unit/db/test_product_library_repo.py tests/unit/api/test_product_library.py -q
uv run pytest tests/unit/i18n -q
cd dashboard && npx vitest run src/pages/ProductVideoWizard/index.test.tsx
cd dashboard && npx tsc -b --pretty false
```
通过标准：上述全部通过，且新增用例确实断言了「整单失败 + 点名文件 + 无残留项目」。

**停止条件**（遇到即停并报告，不要自行扩大范围）：
- 需要改 `ProjectResponse` 或快照结构才能实现 → 停，说明需要产品确认。
- 需要新增数据库迁移 → 停（当前口径不需要迁移）。
- 现有用例（如 `test_asset_paths_and_snapshot_remain_stable_after_product_edit_or_delete`）因新行为失败 → 先判断该用例是否与新口径冲突；冲突则**停下报告**，不要自行改写历史用例的断言含义。
- 前端既有断言（`videoWizard.generateFailed`）受影响 → 停下报告。

**完成后回写**：
- `docs/product-video-multi-category-materials.md`：A8 复核表 A7.3 行改为「第 25 条已实现并验证」；A9 验证记录追加本次命令与结果。
- `docs/eval/examples/product-video-multi-category.yaml`：`PVQ-008` 的 `status` 改为 `active`、`blocking` 改为 `true`，并在 `notes` 写明实施日期。
- 本条目状态改为「已完成」，并记录完成日期与 commit。

---

### B-002 · 评测首批任务集补齐（E2：PLB 与 LLW 两个领域）

**状态**：已完成（登记日期：2026-11-24；完成日期：2026-11-24）
**优先级**：P1 重要不紧急
**跟踪**：CNB issue [#29](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/29)
**语义来源**：[eval/README.md §8.2 迁移计划](./eval/README.md) —— 步骤 E2；格式与判定规则见同文档 §2–§6
**可无人值守执行**：是

**实际产出**：`docs/eval/examples/product-image-batch-import.yaml`（PLB 14 条）与
`docs/eval/examples/local-library-wizard.yaml`（LLW 8 条）；两条任务集已接入夜间
执行器 `scripts/run_eval_nightly.py`（见 [archive/backend-full-test.md](./archive/backend-full-test.md)
「L4 评测（夜间集合）」）。PLB 是后端任务，夜间可直接产出结论；LLW 是桌面/前端
命令，在后端生产机上按边界闸门记为 blocked + 原因（规范 §5 的诚实要求），
需在桌面 / 前端环境执行。回链已写入两份需求文档。

**背景**：评测体系目前只有 `PVQ` 一个领域的样板（[examples/product-video-multi-category.yaml](./eval/examples/product-video-multi-category.yaml)）。规范已立但覆盖面不足，`PLB`（批量导入）与 `LLW`（桌面本机素材库）两个领域的 `must` 需求条目还没有对应的可执行任务，不做的后果是这两块需求永远只能靠人读文档验收。

**范围**：仅新增/修改 `docs/eval/examples/` 下的 YAML 任务集文件与 `docs/eval/README.md` 的 §8.2 状态行；必要时在对应需求文档补入任务 ID 反向链接；**不写代码、不改 CI**。

**不在范围**：不改任何 `src/`、`dashboard/`、`tests/` 文件；不改变需求语义；不实现校验脚本（那是 B-003）。若反向链接缺失，完成 B-002 时可按需补入需求文档的任务 ID 引用。

**前置条件**：读 `docs/eval/README.md` 全文（尤其是 §3 字段表、§4 判定红线、§6 领域前缀表）；读两份需求文档（`docs/product-image-batch-import.md`、`docs/design/video-production-workbench/local-library-wizard.md`）。

**步骤**：
1. 为 `PLB` 领域写 `docs/eval/examples/product-image-batch-import.yaml`：覆盖 `docs/product-image-batch-import.md` 的 FR-1…FR-8 与 §11 的验收条目 1–9，每个 `must` 条目至少一条任务。
2. 为 `LLW` 领域写 `docs/eval/examples/local-library-wizard.yaml`：覆盖该文档 §5 的验收条目 1–6。
3. 判定器只用已在样板中出现过的五种（`test` / `steps` / `threshold` / `rubric` / `visual`）；命令必须**真实存在于仓库**，引用测试文件时写准确的用例名。
4. 需要真实模型或真实账号的任务标 `live: true` 且 `regression: nightly`、`blocking: false`。
5. 暂时无法判定的任务标 `status: planned` 并在 `notes` 写明缺什么（照抄样板 PVQ-007 的写法）。

**验收命令**：
```
uv run python -c "import yaml,pathlib; [yaml.safe_load(p.read_text(encoding='utf-8')) for p in pathlib.Path('docs/eval/examples').glob('*.yaml')]"
```
外加人工检查：每个 `must` 需求条目都能在任务集里找到至少一条对应任务；任务里的命令路径确实存在。

**停止条件**：某个需求条目本身还没收口（存在二选一或未定义行为）→ 不要为它编任务，改为在 `docs/product-video-multi-category-materials.md` / 对应需求文档的开放问题处登记，或在本文件新增一条 P2 待办。

**完成后回写**：`docs/eval/README.md` §8.2 的 E2 行状态；本条目状态。

---

### B-003 · 评测任务集校验与 PR 门禁接入（E3）

**状态**：待实施（登记日期：2026-11-24）
**优先级**：P2 常规
**跟踪**：CNB issue [#30](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/30)
**语义来源**：[eval/README.md §5 集合划分与 CI 接入](./eval/README.md) —— 步骤 E3
**可无人值守执行**：否（涉及 CI 策略改动，需要人确认门禁范围）

**背景**：任务集目前靠人工维护，字段写错不会被拦下；PR 也不会按 `owner` 自动挑选受影响任务。

**范围（白名单）**：`tests/evals/` 下的校验脚本与任务集目录、pre-commit 对 `docs/eval/**` 变更的增量校验、CI workflow 的增量校验/选择步骤。

**不在范围**：不改 `.github/workflows/ci.yml` 既有门禁的通过标准；不引入新的第三方依赖（脚本用标准库 + 已有的 `pyyaml`）；不改评测判定语义；不落地 E2/E3 之外的行为评测。

**前置条件**：B-002 已完成；读 `docs/eval/README.md` §3 与 §5。

**步骤**：
1. 建 `tests/evals/validate_tasks.py`：校验必填字段、枚举值、id 唯一且不复用、`requirement` 指向的文档存在、`status: planned` 的任务不得出现在门禁集合。
2. 明确白名单后分别接入：pre-commit 只做 `docs/eval/**` 变更时的格式/字段校验；CI 做任务选择并按明示配置执行受审命令，不把校验误写成已启用的行为门禁。
3. 按 `docs/eval/README.md` §5 实现任务选择：覆盖 direct owner、共享配置/锁文件、任务集改动、未知代码四类变更；共享路径无法安全判定时跑受影响领域全集，无法识别领域时跑全量非 live；明确文档-only 时才可回退 `smoke`。

**验收命令**（只验证本条范围）：
```
uv run python tests/evals/validate_tasks.py
```
通过标准：故意写错的字段能被拦下（附一条自测用例）；自测还必须证明零匹配命令不会因退出码 0 被判通过，并覆盖 direct owner、共享锁/配置、任务集改动、未知代码四类选择；实际接入 pre-commit/CI 的选择与路径须以仓库配置为准，不以“脚本可运行”冒充门禁已启用。

**停止条件**：需要改动既有 CI 门禁的通过标准，或需要新增依赖 → 停，报告。

**完成后回写**：`docs/eval/README.md` §8.2 的 E3 行；本条目状态。

---

### B-004 · 首个 rubric 量表与 live 任务配额口径（E4）

**状态**：待实施（登记日期：2026-11-24）
**优先级**：P2 常规
**跟踪**：CNB issue [#31](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/31)
**语义来源**：[eval/README.md §8.1 已知缺口](./eval/README.md)
**可无人值守执行**：否（涉及模型调用成本，需人定配额）

**背景**：`rubric` 型判定（LLM 输出质量）缺量表模板；`live` 任务跑一次真实模型要花钱，没有口径就无法决定能否进 PR 门禁。

**范围**：`docs/eval/rubrics/` 下的量表文件、`docs/eval/README.md` 中关于 `live` 的说明。

**不在范围**：不改任何产品代码；不发起真实模型调用来「试跑」（除非拿到明确额度授权）。

**前置条件**：B-002 完成且至少存在一条 `rubric` 型任务。

**步骤**：
1. 写第一份 rubric 量表（建议以「分镜文案质量」为对象），格式与判定规则见 `docs/eval/README.md` §3.1。
2. 在 `docs/eval/README.md` 写清 `live` 任务的配额口径建议：默认只在 `nightly` 跑、单次成本上限、失败不阻断合并。
3. 给出一份 `live` 任务的登记模板。

**验收命令**：`docs/eval/README.md` §3.1 的字段表与新量表字段一致；两份文档中的占位符写法各自正确。

**停止条件**：需要真实调用模型才能定稿 → 停下并请求一次明确授权。

**完成后回写**：`docs/eval/README.md` §8.2 的 E4 行；本条目状态。

---

### B-005 · 桌面端会话续期：blob / stream / probe 三条路径接上续期

**状态**：待实施（登记日期：2026-11-25）
**优先级**：P1 重要不紧急
**跟踪**：未建 issue（本条由 backlog 自身承载；若需要协作跟踪，建 issue 后回填链接）
**语义来源**：[PRD.md §4 R6](./PRD.md) —— 桌面 local 账号的会话续期必须覆盖全部请求路径；判定口径见 [eval/examples/desktop-shell-session.yaml DSK-001](./eval/examples/desktop-shell-session.yaml)
**可无人值守执行**：是 —— 但**必须在有前端环境的机器上执行**（Node + 依赖已装，能跑 `npx vitest`）。后端生产机按 [deployment-boundary.md §1 NEVER 行](./deployment-boundary.md) 禁止 npm/npx/vite，在后端环境的夜间集合里本条记 blocked + 原因，不得静默跳过、不得算作通过。

**背景**：`dashboard/src/api/request.ts` 的 `request()` 遇到 401 会走 `retryWithDesktopSession()` —— 只有桌面 local 账号才续期（口令账号落登录页），续期后原地重试一次。`requestBlob` / `requestStream` / `probeAuthResource` 各自复制了一遍认证前置，唯独漏了这段续期，直接 `throwIfUnauthorized`。后果：桌面 local 账号的 token 过期后，走这三条路径（语音 TTS 的 blob/stream、素材库资产下载与工程包打包、工作区打包与文件下载、agent 工作区归档、认证资源探测）会被丢到登录页 —— 桌面端**没有密码可填**，用户只能重启应用。现状已由 `8c44f88f` 用 `it.fails` 钉在仓库里（CI 保持绿），但实现没修：缺口会一直存在，且随时间被人遗忘。

**范围（白名单）**：
- `dashboard/src/api/request.ts`
- `dashboard/src/api/request.blobRetry.test.ts`
- `docs/eval/examples/desktop-shell-session.yaml`（DSK-001 的 `status`）
- `docs/PRD.md` §4 的 R6 状态行

**不在范围**：不改后端（`src/octop/**`）；不改 `desktop/`（桌面壳与 bridge 契约）；不改 `renewDesktopSession` / `isLocalDesktopUser` 的既有语义（谁有资格续期是产品口径，不在本次范围）；不改另外两条护栏用例的断言；不动认证策略（口令账号仍落登录页）；不构建或部署前端产物（由前端环境的构建流程负责）。

**前置条件**：读 `dashboard/src/api/request.ts` 的 `retryWithDesktopSession`（`:412`）与调用点（`:473`）；读 `dashboard/src/api/request.blobRetry.test.ts` 的 5 条用例（3 条 `it.fails` + 2 条护栏）；读 [eval/README.md §3、§4](./eval/README.md)（任务字段与判定红线）。

**步骤**：
1. 把 `request()` 里的续期逻辑抽成可复用的公共函数（如 `renewAndRetry`），由 `request()` / `requestBlob` / `requestStream` / `probeAuthResource` 各自调用 —— **不要复制第二份「谁有资格续期」的判断**。
2. 三条路径补上与 `request()` 现状一致的判定：仅桌面 local 账号续期；口令账号与无 bridge 场景直接落登录页。
3. 把 `request.blobRetry.test.ts` 里 3 条 `it.fails` 改回普通断言（`it`），2 条护栏用例**保持原样**。
4. 跑验收命令；全绿后再改状态（本步骤 5）。
5. `docs/eval/examples/desktop-shell-session.yaml` 的 DSK-001 `status` 改为 `active`；`docs/PRD.md` §4 的 R6 状态改为 `✅ 已实现·已验证` 并附任务 id 与 commit。

**验收命令**：
```bash
cd dashboard && npx tsc -b && npx vitest run src/api/request.blobRetry.test.ts && npm run lint
```
通过标准：5 条用例全绿，文件中**不再有** `it.fails`；`npx vitest` 输出里必须收集到 5 条目标用例 —— 退出码 0 但零匹配不得判为通过（[eval/README.md §4 第 1 条](./eval/README.md)）。

**停止条件**：
- 需要改后端或 `desktop/` 的契约才能实现 → 停，报告；
- 需要改「谁有资格续期」的判定（`isLocalDesktopUser` / `renewDesktopSession` 语义）→ 停，报告 —— 那是产品口径，须走 PRD §8 开放问题；
- 当前机器没有前端环境 / 目标用例收集不到 → 记 blocked + 原因，**不得**静默跳过，也不得判为通过；
- 需要动 `src/octop/**` 或改认证策略 → 停，报告（超出白名单）。

**完成后回写**：`docs/eval/examples/desktop-shell-session.yaml` 的 DSK-001 状态；`docs/PRD.md` §4 的 R6 状态行；`docs/eval/README.md` 的任务集计数行；本条目状态。

---

### B-006 · 夜间候选分支自动合并到 develop（阶段 2）与主干口径（阶段 3）

**状态**：待实施（登记日期：2026-11-25；阶段 1 已于同日落地，见下「已完成的部分」）
**优先级**：P1 重要不紧急
**跟踪**：未建 issue（需要协作跟踪时建 issue 并回填链接）
**语义来源**：[backend-nightly-repair.md §7 接入授权](./backend-nightly-repair.md) 与 [AGENTS.md §10 分支与发布规则](../AGENTS.md)；本条目只写执行规格，行为口径仍以上述两处为准
**可无人值守执行**：否 —— 阶段 2 需要人提供**能建 PR 的凭据**并拍板门禁范围；阶段 3 是产品/运维口径决策，不可由智能体自行决定

**已完成的部分（阶段 1，2026-11-25）**：夜间任务已获授权在候选分支命名空间
（`codex/nightly-backend-<run_id>` / `nightly/<run_id>`）内提交并推送，推送经受限脚本
`/usr/local/sbin/octop-nightly-push.sh`（三道硬约束：候选命名空间白名单、拒绝
`main`/`develop`/`release/*`/`hotfix/*`、必须在夜间隔离 workspace 内；默认
`~/.gitconfig` 仍保留 `pushInsteadOf` 封禁）。推送目标为 GitHub 与 CNB 两个仓库。
**合并仍然由人完成** —— 本条目处理的是「把人工合并这一步也自动化」。

**背景**：要把「夜间自动修复」真正闭环到主干，还差四段链路：
1. **建不了 PR** —— GitHub 的 fine-grained PAT 有 admin 无 PR 写权限，开 PR 返回 403；
   CNB 的合并请求不会回流 GitHub，而 GitHub 才是权威源；
2. **没有 PR 就没有门禁** —— `.github/workflows/ci.yml` 的触发条件是 `on: pull_request`
   （无 push 分支），且本仓是 fork，push 事件不触发 workflow。当前团队实际是
   「本地提交 → 双推 → 直接快进推 develop」，这条路**没有任何 CI 门禁**；
3. **PR 作者白名单 + 分支保护** —— `restrict-pr-authors.yml` 会关闭不在
   `PR_AUTHOR_ALLOWLIST` 里的作者开的 PR；同一 workflow 规定「main 只接受
   `release/*` 与 `hotfix/*` 的 PR」；
4. **eval 门禁未接** —— B-003（任务集校验脚本 + PR 按 `owner` 选任务）仍未实施。

阶段 3 还叠一个未决口径：`docs/todo.md` T-003「生产部署来源切到 `develop`」与
`docs/wip-branch-workflow.md` §5.1「生产该跑 `v*` tag」冲突未拍板 —— 「主干是哪个
ref」本身还没定论，此时谈「自动合并到主干」是空谈。

**范围（白名单）**：
- `.github/workflows/` 下的门禁工作流（仅在阶段 2 明确选定改动范围后）
- `docs/eval/` 下的任务集校验脚本与 PR 任务选择（与 B-003 同一范围，二者择一推进，避免重复）
- 服务账号的凭据配置（`/var/lib/octop-nightly/` 下的 git 配置与凭据）
- 本条目与 `docs/backend-nightly-repair.md` §7 的状态回写

**不在范围**：不改 `src/octop/**` 与 `dashboard/**` 的产品逻辑；不改 AGENTS.md §10 的分支模型（`develop` → `release/*` → `main` → `v*` tag）；不打 `v*` tag；不部署；不改生产 checkout、生产数据与生产服务配置；不动 nightly 之外的定时任务。

**前置条件**：
- 阶段 1 已落地（候选分支推送能力可用）；
- 人提供**能建 PR 的凭据**（GitHub fine-grained PAT 增补 PR 写权限，或等价的机器账号），并把服务账号加入 PR 作者白名单；
- 人拍板阶段 3 的「主干」口径（T-003）；
- 读 `AGENTS.md` §10、[docs/backend-nightly-repair.md](./backend-nightly-repair.md) §7 与本文件 §2/§3。

**步骤**（分阶段，每阶段单独可交付、可验收）：
1. **阶段 2a · 恢复门禁链路**：确认候选分支能在 GitHub 上开出 PR 且 `ci.yml` 的
   `dashboard` / `quality` / `helm` / `command-install` 四个 job 能在该 PR 上跑起来；
   门禁未绿时禁止任何自动合并。
2. **阶段 2b · 自动合并到 develop**：在 develop 上配置「PR + 必需检查全绿 → 自动合并」，
   目标分支**只限 develop**，且 MUST NOT 合并到 `main`。
3. **阶段 2c · 评测门禁接入**：按 B-003 实施任务集校验与按 `owner` 选任务，使夜间候选
   也受同一门禁约束（B-003 若已完成则本步只补夜间任务集的注册）。
4. **阶段 3 · 主干口径与合并策略**：先由人拍板 T-003（生产跟 `develop` 还是跟 `v*` tag），
   再把自动合并的边界写进本条目 —— 建议**自动到 develop 为止**，`release/*`、tag 与
   部署保留人工；若确要全自动到 `main`，必须先补齐该口径与保护规则。

**验收命令**：
```bash
# 阶段 2a/2b：候选分支的 PR 上，四个必需检查都必须真实跑起来（不是 skipped）
gh pr checks <PR 号> --required
# 阶段 2b：合并目标分支必须是 develop，且合并后 main 与 release/* 未被触碰
git ls-remote origin refs/heads/main refs/heads/develop refs/heads/release/
```
通过标准：PR 的四个 job 全部 `pass`（不得是 `skipped` 或「零匹配」）；自动合并只落在
`develop`；`main` 与 `release/*` 的 SHA 在合并前后不变。

**停止条件**：
- 需要改动 `main` 的分支保护规则，或需要新开一条定时任务 → 停，报告；
- PR 门禁在 fork 上无法按预期触发（push 不触发 workflow）→ 停，报告，不要用「本地跑过了」冒充门禁已启用；
- 需要动产品逻辑或部署 → 停，报告；
- 阶段 3 的「主干」口径未拍板 → 停，报告，**不得**默认按 `develop` 处理。

**完成后回写**：`docs/backend-nightly-repair.md` §7 的接入授权行与 §7.2 的推送目标行；本条目状态；`docs/todo.md` T-003（若阶段 3 已拍板）。

---

### B-007 · 视频生产工作台剩余项（本机向导配音配乐 / 多语言与授权 / VPW 评测任务集）

**状态**：待实施（登记日期：2026-11-26）
**优先级**：P1 重要不紧急
**跟踪**：未建 issue（本条由 backlog 自身承载；若需要协作跟踪，建 issue 后回填链接）
**语义来源**：[design/video-production-workbench/PRD.md §6](./design/video-production-workbench/PRD.md) 与该文 §2（四阶段步骤模型）、§4（多平台输出规格）、§7（验收判据）；能力口径见 [PRD.md §3.2](./PRD.md)
**可无人值守执行**：部分——「VPW 评测任务集」可无人值守；「本机向导配音配乐接入」需要前端环境；「多语言 TTS 与配乐授权」涉及授权口径，**未收口前不得开工**。

**背景**：视频生产工作台的 P0A/P0B/P0C 已随 `3edfe70d` / `02a64452` 落地，多平台逐 target 真实尺寸渲染也已实现（`remotion/desktop-worker.mjs` 批量分支）。但三件事没做完，导致文档与实现长期带缺口：(1) 桌面本机向导（`LocalVideoWizard`）没接配音配乐，与 Web 路径能力不一致（PRD §8 Q5 已关闭，口径写在 PRD §3.2）；(2) 多语言 TTS 与配乐授权未覆盖，`OutputTarget.language` 也不在桥接载荷里；(3) `VPW` 评测域在 [eval/README.md](./eval/README.md) 已登记但**没有任务集**，该域的需求条目缺少可自动判定的证据。缺口不补，文档会再次漂移。

**范围（白名单）**：
- `dashboard/src/pages/LocalVideoWizard/**`
- `dashboard/src/api/localLibrary.ts`（仅新增配音/配乐选项的请求封装）
- `desktop/src/main/video/`（仅在桥接载荷需要 `language` 时扩展 `VideoTargetRequest`）
- `docs/eval/examples/video-production-workbench.yaml`（新建 VPW 任务集）
- `docs/eval/README.md`（VPW 任务集登记与计数行）
- `docs/design/video-production-workbench/PRD.md`（状态回写）

**不在范围**：不改 `src/octop/**`（服务端配音/配乐接口已实现，不在本次范围）；不新增曲库、不改曲库授权结论（属 [PRD.md §8 Q4](./PRD.md) 待决）；不改四阶段步骤模型与不变量；不引入在线渲染服务；不构建或部署前端产物（由前端环境的构建流程负责）。

**前置条件**：读 [design/video-production-workbench/PRD.md](./design/video-production-workbench/PRD.md) 全文（尤其 §2 步骤模型与 §0.1 不变量）；读 [PRD.md §3.2](./PRD.md) 的配音配乐路径口径；读 [eval/README.md §3、§4、§6](./eval/README.md)（任务字段、判定红线、领域前缀表）；读 `dashboard/src/pages/ProductVideoWizard/PlanStage.tsx`（Web 路径已有的配音/配乐选项实现，作为本机路径的实现参照）。

**步骤**：
1. **VPW 评测任务集（可先行，无阻塞）**：新建 `docs/eval/examples/video-production-workbench.yaml`，覆盖工作台 PRD §7 的 8 条验收条目，每条至少一条任务；按 [eval/README.md §6](./eval/README.md) 的 `VPW` 前缀命名；字段与判定红线照 `docs/eval/examples/local-library-wizard.yaml` 的既有格式。
2. 在 [eval/README.md](./eval/README.md) 的领域前缀表与任务集计数行登记 VPW，并把「任务集尚未建立」的说明改成实际条数。
3. **本机向导配音配乐接入**（需前端环境）：把 Web 路径 `PlanStage.tsx` 的配音/配乐选项按同一语义接到 `LocalVideoWizard`——免费档走本机 SAPI，付费档走服务端 MiniMax，失败按免费档降级；**不得**在客户端引入新的模型调用或新的授权结论。
4. **多语言与授权**：**在 [PRD.md §8 Q4](./PRD.md) 收口前不得开工**。收口后再决定 `language` 是否进入 `VideoTargetRequest`；若进入，桥接变更必须同步 [design/desktop-video-bridge-contract.md](./design/desktop-video-bridge-contract.md) 的动作表与 `VideoTargetRequest` 定义。

**验收命令**：
```bash
cd dashboard && npx tsc -b && npx vitest run src/pages/LocalVideoWizard
uv run pytest tests/unit/i18n -q
```
评测任务的判定命令按 [eval/README.md §3](./eval/README.md) 的格式写在任务 yaml 内，由夜间执行器 `scripts/run_eval_nightly.py` 运行。
通过标准：类型检查与定向用例全绿；VPW 任务集可被校验脚本识别（**退出码 0 但零匹配不得判为通过**，见 [eval/README.md §4 第 1 条](./eval/README.md)）。

**停止条件**：
- 需要改 `src/octop/**` 或新增服务端接口才能实现 → 停，报告；
- 触及配乐授权结论或曲库分发 → 停，报告（须走 PRD §8 Q4）；
- 需要改动四阶段步骤模型或 §0.1 不变量 → 停，报告（须产品负责人批准并更新工作台 PRD §0.1 变更记录）；
- 当前机器没有前端环境 → 该子项记 blocked + 原因，**不得**静默跳过，也不得判为通过（VPW 任务集子项不受此限）；
- 需要动 `desktop/` 的桥接动作集合（新增 action）而非扩展既有载荷 → 停，报告（契约变更须同步桥接契约文档）。

**完成后回写**：`docs/design/video-production-workbench/PRD.md` §6 与 §7 的状态；`docs/eval/README.md` 的 VPW 登记与计数行；`docs/PRD.md` §3.2 的配音配乐路径限制（若本机向导已接入）；本条目状态。

**后续项（未排期，进度不计入本条目）**：版本对比、模板库、智能素材推荐、批量产品出片、多个分镜方案 A/B 对比。
（来源：2026-11-25 前的 `docs/design/video-production-workbench/PRD.md`「P1 — 成本优化与易用性增强（后续）」；随本次合并保留，避免想法随文档收敛丢失。）

**已从本列表移出**：单镜头重生成——已实现为胶囊影棚 MCP 工具 `repair_scene`（`c998b164` 合入 develop），
前端入口在视频重渲染弹窗，桥接动作见[桌面视频桥接契约 §2.3](./design/desktop-video-bridge-contract.md)；
该能力**可能调用付费视频供应商**。同一行里的「版本对比」仍未排期。


---

### B-008 · Concat 接入编辑界面（双窗口，路径 A）

**状态**：待实施（登记日期：2026-11-28）
**优先级**：P1 重要不紧急
**跟踪**：CNB issue 四条并行跟踪（规格只在本条目，不在 issue 里复制）：
[#34 引擎打包与发布管线](https://cnb.cool/mengxa.com/Octop/-/issues/34)、
[#35 客户端按需下载与校验](https://cnb.cool/mengxa.com/Octop/-/issues/35)、
[#36 Go 侧桥接与进程生命周期](https://cnb.cool/mengxa.com/Octop/-/issues/36)、
[#37 前端入口与导出物回流](https://cnb.cool/mengxa.com/Octop/-/issues/37)
**语义来源**：[concat-editor-integration.md §1–§7](./concat-editor-integration.md)（结论与依据）、
[desktop-video-bridge-contract.md](./design/desktop-video-bridge-contract.md)（桥接动作现行契约）、
[RELEASE-MATRIX.md §6](./RELEASE-MATRIX.md)（两条产品线安排）、
[PRD.md §4.1](./PRD.md)（桌面壳六条红线）
**可无人值守执行**：**否** —— 前置 1、2 已收口（启动 ✓、分发口径 = 乙 ✓），仍需产品位置拍板（前置 4）与前端构建环境

**背景**：极简一键生成版覆盖不了的成片场景，缺的是「在 PC 上再剪一刀」的能力。Concat 侧已有
MCP / JSON-RPC 两种进程外接口与绿色（portable）模式，接入路径清晰（见结论文档）；不做的后果是
这类需求继续落在用户自己找外部编辑器，产物回不到 Octop 素材库，链路断在最后一段。

**范围（白名单）**：
- `desktop/src/main/concat/`（**新建**：安装检测、启动进程、握手、导出路径交接、产物回收）
- `desktop/src/main/video/`（**仅**在需要扩展 `VideoTargetRequest` 载荷时）
- `dashboard/src/pages/**`（编辑入口与状态 UI）
- `desktop/src/*_test.go`（Go 侧定向用例）
- `docs/design/desktop-video-bridge-contract.md`（动作表、状态机、错误码同步）
- `docs/concat-editor-integration.md` / `docs/backlog.md` / `docs/RELEASE-MATRIX.md`（状态回写）
- `docs/eval/README.md`（若新增 eval 任务，登记任务集与计数行）

**不在范围**：
- 不把 Concat 源码或 `.slint` 界面并入 Octop（AGPL + Rust ↔ Python/TS + 体量）
- 不修改 Concat 二进制，也不改其代码后随 Octop 分发（AGPL 下只能独立进程调用）
- 不自研时间轴 / 预览 / 导出界面（那是路径 B，不在本条目）
- 不改四阶段步骤模型与工作台 PRD §0.1 不变量
- 不构建或部署前端产物（前端环境负责，见 [deployment-boundary.md](./deployment-boundary.md)）
- 不改 `src/octop/**`（服务端不感知 Concat）

**前置条件**：
1. 「是否启动 Concat 接入（编辑版）开发」拍板为「启动」；
2. ~~Concat 引擎分发口径三选一收口~~ —— **已定：乙（客户端按需下载并校验）**，2026-11-28；
   三渠道差异与理由见 [concat-editor-integration.md §8.1](./concat-editor-integration.md)。
3. 上游版本锁定：记录 Concat 版本号 / commit、下载地址与 sha256，并复核许可边界
   （AGPL-3.0-or-later，独立进程调用，不改其代码随包分发）；
4. 编辑入口的产品位置拍板（工作台第三阶段内 / 独立一级入口）；
5. 前端环境可用（`dashboard/` 构建）；后端环境只做 Go 侧与契约。

**步骤**：
1. **先做不依赖前端的部分**：Go 侧桥接 action + 契约文档同步 + 定向用例；
2. **进程拉起与握手**：优先 `concat --mcp`（stdio JSON-RPC），备选 7420 socket
   （`CONCAT_API_ADDRESS` / `CONCAT_API_TOKEN`）；超时或失败必须能降级为「直接打开 Concat 窗口让用户自己剪」；
3. **工作目录放开**：按已定口径设置 `CONCAT_MCP_ROOTS`，并把工程与导出目录约束在约定路径内；
4. **导出物回流**：约定导出目录 → 登记进本机素材库（复用 library bridge 的 `ingest` 语义）；
5. **前端入口与状态**：安装检测 / 启动中 / 失败降级 / 导出中 / 完成；
6. **分发侧**：按已定口径实现（随包 = 打包脚本带目录；按需下载 = 复用 `environment_install` 校验链；
   用户自备 = 文档 + 路径探测）。

**验收命令**：
```bash
cd desktop && go build ./... && go vet ./... && go test ./src/...   # Go 侧定向
cd dashboard && npx tsc -b && npx vitest run <触达页面>              # 前端环境
uv run pytest tests/unit -k bridge -q                                # 契约相关单测
```
手动复验：Win10 上从「用 Concat 剪辑」入口拉起 Concat，剪一条素材并导出，成片回到素材库。

**停止条件**：
- 需要改 `src/octop/**` 或新增服务端接口 → 停，报告；
- 需要新增桥接 action 之外的契约变更（ZIP 安全不变量、错误码语义）→ 停，报告，先改契约文档；
- 上游许可或分发条款与 AGPL 边界冲突 → 停，报告；
- Concat 二进制在本机起不来（依赖缺失 / GPU 不满足）→ 记 blocked + 证据，**不得**判为通过；
- 无前端环境 → 前端子项记 blocked，**不得**静默跳过；
- 需要触及四阶段步骤模型或 §0.1 不变量 → 停，报告（须产品负责人批准并更新工作台 PRD §0.1 变更记录）。

**完成后回写**：
- `docs/design/desktop-video-bridge-contract.md`：新增 action、状态机、错误码；
- 本文 §8：两条待决 → 已决，并写明结论与日期；
- `docs/RELEASE-MATRIX.md` §6：分发口径一行落定；
- `docs/backlog.md`：本条目状态 → 已完成；
- `docs/eval/README.md`：若新增 eval 任务，登记任务集与计数行。

### B-009 · Windows CI 上的桌面壳测试红点（`library/render.test.ts`）

**状态**：待实施（登记日期：2026-12-02）
**优先级**：P2 常规 —— 不进 P1 是因为 §2 要求 P1 必须能由夜间无人值守批次独立完成，而本条只能在 Windows runner 上验证；夜间批次跑在 Linux 上，看不见这条红点。
**跟踪**：PR [#11](https://github.com/zhuimeng2026-hub/Octop-electron/pull/11) 的 CI 结果（run [46758697432](https://github.com/zhuimeng2026-hub/Octop-electron/actions/runs/46758697432)，SHA `521f90b1`）；最近一次命中为 PR [#15](https://github.com/zhuimeng2026-hub/Octop-electron/pull/15) 的 run [46776702339](https://github.com/zhuimeng2026-hub/Octop-electron/actions/runs/46776702339)，SHA `5db6ac86`
> **2026-12-02 平台冻结后本条的口径变化**：`windows-arm64` 已按[支持平台与冻结口径](./RELEASE-MATRIX.md#7-支持平台矩阵与冻结口径2026-12-02-定)冻结，不再分配 runner，因此「CI 里 `windows-arm64` 变绿」不再是可达的验收标准。保留本条的理由是：同样的失败签名在 **`windows-amd64`（维护中的 Win10 目标平台）** 上于 `2872ae26` 那轮出现过——这是一个**潜在竞态**，只是那之后未再命中。验收改为「`windows-amd64` 连续两轮不红」。
**语义来源**：[desktop-video-bridge-contract.md §5](./design/desktop-video-bridge-contract.md) 第 2 条「完成判定」——任务只有在渲染进程成功退出且校验出非空 MP4 之后才算完成。本条目不改该口径，只修测试与环境差异。
**可无人值守执行**：**否**——复现与验证只能在 Windows runner 上完成，本机（Linux）10/10 通过；agent 无法自行判定修复是否真的生效，必须借助 PR 的 CI 结果。

**背景**：桌面壳有一条既有的 Windows-only 红点（`saveLocal` 用例），它已经**连续两轮**把 `Octop Desktop Package` 的 Windows job 打红，于是该 PR 的 `mergeable_state` 停在 `unstable`，绿色包（含 windows-arm64）也随 `package` job 一起被跳过。不做的后果：桌面壳的 Windows 流水线长期挂着一条没人认领的红，**新回归与旧红点混在一起**——`2872ae26` 那轮 Windows 两个 job 一共 9 条失败用例，`521f90b1` 修掉 MCP 会话 EBUSY 之后只剩 1 条，下一次真回归同样会被当成噪声放过。

**现象**（各轮 Windows job 的失败用例明细）：

| run | SHA | 平台 | 失败用例 |
|---|---|---|---|
| 46776702339 | `5db6ac86` | **windows-latest** | 1：`renderLocal renders every target of a batch…`（断言 `state === "completed"`，实际 `failed`，`render.test.ts:322`） |
| 46758697432 | `521f90b1` | **windows-arm64** | 1：`saveLocal routes single vs batch…` |
| 46758697432 | `521f90b1` | windows-amd64 / darwin-arm64 / darwin-amd64 | 全绿 |
| 46674590504 | `2872ae26` | **windows-arm64** | 5：MCP 会话 EBUSY ×3、`the video stream route…`（`Invalid URL`）、`saveLocal routes…` |
| 46674590504 | `2872ae26` | **windows-amd64** | 4：MCP 会话 EBUSY ×3、`saveLocal routes…` |
| 46674590504 | `2872ae26` | darwin-arm64 / darwin-amd64 | 2（各）：`preset-paths` 两条 |
| 本机复跑 | `521f90b1` / `5db6ac86` | linux | 10/10 通过（`5db6ac86` 那轮全量测试 desktop-test 374 pass / 0 fail） |

失败栈（`521f90b1`，windows-arm64）：

```
✖ saveLocal routes single vs batch, and jobStatus returns the local job
  Error [LibraryError]: LIBRARY_NOT_FOUND
      at saveLocal (desktop/src/main/library/render.ts:507)
      at TestContext.<anonymous> (desktop/src/main/library/render.test.ts:404)
```

**判断**：不是 `521f90b1` 引入的——该提交的 7 个文件里没有 `render.ts` / `render.test.ts`。`saveLocal` 这条用例在**两轮、两个 Windows 架构上都红**，而同一提交在 darwin 两个架构上全绿、本机 Linux 也 10/10 通过。属于**既有红点，只在 Windows 上出现，且是否命中取决于 runner 时序**（arm64 命中、amd64 这轮没命中）。

**`5db6ac86` 那轮的补充判断**：失败的是**另一条用例**——`renderLocal renders every target of a batch…`（`render.test.ts:306`），断言 `state === "completed"` 实得 `"failed"`。它与 `saveLocal` 那条**同源**，不是独立问题：`settled()` 把 `failed` 也当结束条件（见线索 2），所以 job 在 Windows 上落到 `failed` 终态时，两条用例都会以不同的表象红掉——一条红在 `LIBRARY_NOT_FOUND`（错误码误导），一条红在 `state` 断言（直白）。**同一条根因，两种表象**。修 `settled()` 应同时让这两条转绿；只修一条，另一条会在下一轮 CI 又红。

**本机不处理**：本机（Linux）无 Windows 环境，无法复现也无法验证「是否真的修好」。按 2026-12-02 的约定，**Windows-only 红点由 Windows 侧单独处理**，本条目在 Windows 侧接手前只做「登记 + 取证」，不在本机强行修。Linux 全量测试（`scripts/nightly/full-test/run-full-test.sh`）**不覆盖 Windows**，desktop 段全绿不能用来否定本条。

**已知线索**：

1. `render.ts:507` 是 `if (record.job.state !== "completed") throw new LibraryError("LIBRARY_NOT_FOUND")`——断言的是**状态**，不是「文件不存在」；错误码名与实际原因不符，容易把人引向存储层。
2. 测试的 `settled()`（`render.test.ts:131`）以「状态不在 `preparing|rendering|saving` 里」为结束条件，**`failed` / `cancelled` / `interrupted` 也算结束**。所以任务在 ARM64 上落到别的终态时，`settled()` 照样返回，随后 `saveLocal` 抛错——真实原因被吞掉。**这条线索同时解释 `5db6ac86` 那轮的 `renderLocal` 失败**：`settled()` 提前返回后，断言直接看到 `state === "failed"`。
3. `makeDeps()` 的 `logger: () => undefined`（`render.test.ts:112`），`fail()` 里那句 `library render <id> failed: <code>` 永远不会出现在测试输出里。
4. Windows 与平台差异尚未区分：darwin 全绿、Linux 全绿，Windows 两个架构都出现过红点；arm64 命中、amd64 这轮没命中——**更像时序/竞态**，而不是路径或进程派生的平台差异。`5db6ac86` 那轮命中的是 `windows-latest`（amd64），说明**两个架构都可能命中**，只是命中率不同。

**范围**（白名单，越界即停）：
- `desktop/src/main/library/render.test.ts`
- `desktop/src/main/library/render.ts`（仅当需要让错误码反映真实原因时）
- 回写：本条目状态、`docs/design/desktop-video-bridge-contract.md` §4 错误码表（若新增/拆分错误码）

**不在范围**：
- 不改渲染产物格式、manifest、`render-slot` 互斥语义；
- 不改 `desktop/src/main/video/*`（G1 视频桥）与 Go 时代语义；
- 不改 nightly 作业脚本或 `scripts/nightly/**`；
- 不顺手修同轮的 MCP 会话 EBUSY（临时目录 rmdir 占用）与 `Invalid URL`——那两条是**另一起** Windows 特有问题（见下方「相邻问题」），需要各自成条。

**相邻问题**（不属本条，仅记录证据）：
- `2872ae26` 的 windows-arm64 上，`external-apps/session-reuse.test.ts` 三条用例以 `EBUSY: rmdir 'C:\...\Temp\octop-mcp-session-*'` 失败——子进程/MCP 会话退出前清理临时目录的竞态。**已由 `521f90b1` 修掉**（该提交改了 `session-reuse.test.ts`），本条不重复处理。
- `2872ae26` 的同轮 `the video stream route resolves a local render...` 以 `TypeError: Invalid URL` 在 `render.test.ts:355` 失败——`status.videoUrl` 为空时 `new URL("")` 抛错。它在 `521f90b1` 那轮通过了，但**症状与本条同源**（job 没到 completed ⇒ `videoUrl` 为空），不是独立问题；修本条时应一并验证它。
- `preset-paths` 两条已在 `521f90b1` 修掉（夹具改为平台正确的 `.venv/Scripts/python.exe`），不在此列。
- `5db6ac86` 那轮的 `renderLocal renders every target of a batch…`（`render.test.ts:306`）——已并入本条正文（同源，见「`5db6ac86` 那轮的补充判断」），不是独立条目。

**扩散教训**（为什么本条要按「族」而不是按「用例」记）：同一个 Windows 时序根因，在 `render.test.ts` 里会因**断言点的不同**表现成不同的红点——`saveLocal` 那条红在错误码（`LIBRARY_NOT_FOUND`，误导），`renderLocal` 那条红在 `state` 断言（`failed` vs `completed`），`videoUrl` 那条红在 `Invalid URL`。**三条是同一个根因的三张脸**。所以：修的时候按根因（`settled()` 的终态判定）一次性修，别按红点逐条追；记录的时候把新表象追加进本条的现象表，别新开条目——否则下一次真回归会被当成"又一条新的 Windows 偶发"放过。

**取证要点（给 Windows 侧接手时用）**：`5db6ac86` 那轮的 job log 里**没有** `fail()` 打出的 errorCode——因为 `makeDeps()` 的 `logger` 是 `() => undefined`（线索 3）。要定位真实原因，**第一步必须是先把 logger 接到 `console.error`**，否则只能看到 `failed` 这个结论，看不到原因。

**前置条件**：
1. 先读 [desktop-video-bridge-contract.md §3、§4、§5](./design/desktop-video-bridge-contract.md)；
2. 先读 `desktop/src/main/library/render.ts` 的 `runWorker` / `handleEvent` / `fail`；
3. 需要能触发 `Octop Desktop Package` 工作流的 Windows x64 job（提 PR 即可；ARM64 已冻结，见上方口径变化）。

**步骤**：
1. 先**取证**不改逻辑：把 `makeDeps()` 的 `logger` 接到 `console.error`，让 `fail()` 打出真实 errorCode；再在 `settled()` 超时/终态非 `completed` 时打印最终 `job.state` 与 `errorCode`。只提交这一版，看 Windows x64 的 CI 输出。
2. 按证据二选一：若是 `settled()` 提前返回 → 改为「等到 `completed` 或明确的终态 + 断言终态为 `completed`」，失败时报出 state/errorCode 而不是让下游抛一个误导性的 `LIBRARY_NOT_FOUND`；若是 worker 真失败（exitCode≠0 或产物校验不过）→ 查 Windows 上的进程派生与产物路径。
3. 若确认为「完成判定」口径被测试绕过，考虑让 `saveLocal` 在非 `completed` 时返回能区分「任务未完成」与「记录不存在」的错误码；**改动错误码必须同轮更新契约文档 §4**。
4. 修完在 PR 上等到 `Octop Desktop Package` 的 `windows-amd64` 变绿，并连续两轮不红（darwin/linux 已冻结，无从验证；见上方口径变化）。

**验收命令**（Windows 侧只能靠 CI，本机仅能做类型与 Linux 回归）：
```bash
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test "main/library/render.test.ts"
cd desktop/src && npm run typecheck
```
通过标准：CI 的 `Octop Desktop Package / windows-amd64` 退出码 0，且**连续两轮**不红；本机 Linux 上该文件仍 10/10 通过。

**停止条件**：
- 需要改渲染产物格式、manifest 校验或不变量才能复现 → 停，报告；
- 条目的白名单之外需要动 `main/video/**` 或 `session-reuse.test.ts` → 停，那属于相邻问题，另立条目；
- 两轮 CI 仍无法定位（证据不足以区分时序与平台差异）→ 停在「取证」步骤，把日志贴进本条目，转人工在真机 Windows x64 上复现；
- 需要放宽 `settled()` 之外的门禁（例如把这条用例 skip 掉）→ **不许可**；要么修好，要么记 blocked 并写明原因。

**完成后回写**：
- 本条目状态 → 已完成，记录 commit 与 CI run 链接；
- `docs/design/desktop-video-bridge-contract.md` §4：若新增/拆分错误码，同轮更新；
- 若确认 nightly 也要覆盖 Windows，另立条目改 `scripts/nightly/full-test/`，**不在本条内顺手做**。
---

### B-010 · 「改文案 → 只回灌 audio」的重新配音链路（new-api 契约收口 + 端到端验收）

**状态**：进行中（登记日期：2026-12-01；MVP 已实现，服务端 `new-api` 契约仍是占位）
**优先级**：P1 重要不紧急
**跟踪**：CNB issue [#13](https://cnb.cool/mengxa.com/Octop-electron/-/issues/13)
**语义来源**：本条目自身（口径由派发方在 issue #13 拍板：数据源 A = 工作区 `script.json`；
先做「字幕 + 配音文案」一刀；`new-api` 走后台，前端用占位实现）。行为落在
[design/video-production-workbench/PRD.md §2](./design/video-production-workbench/PRD.md) 的第 3 阶段（分镜生产）。
**可无人值守执行**：否——第 3 步需要 `new-api` 的接口契约（地址、鉴权、模型名、规格与计费），
契约未到之前只能停在占位实现。

**背景**：桌面端的「重新渲染视频」只能重跑胶囊影棚的 `reassemble_workspace`，改不了文案；
而改文案必须重渲染画面（文案烧进画幅）。仓内唯一「可改文案 + 可确认 + 只回灌 audio」的数据源是
product-library 的分镜草稿（`PUT/GET .../storyboard` + `storyboard-package` 里的 `audio.json`）。
本次把这条链路做成 MVP：改文案 → 确认 → 服务端每镜出一段配音 → 桌面端把片段写成
`assets/voice-*.mp3` + `audio.json`，用**同一份 `script.json`** 重渲染，画面逐像素不变。

**已完成（MVP，2026-12-01）**：
- 服务端 `POST /api/product-library/projects/{id}/narration`：只读**已确认**草稿，每镜一轨，
  返回 `clips[]` + `audio_plan` + `plan_digest`；未确认返回 409 `PRODUCT_LIBRARY_STORYBOARD_UNCONFIRMED`。
- `GET /api/product-library/projects/{id}/narration/{filename}`：按白名单服务片段。
- 占位实现 `src/octop/infra/product_library/narration_clips.py`：`OCTOP_NEW_API_BASE_URL` /
  `OCTOP_NEW_API_KEY` / `OCTOP_NEW_API_TTS_MODEL` 三者齐全时走 `new-api` 的 OpenAI 兼容
  `/v1/audio/speech`；缺一即回落到服务端既有 TTS（付费档出包用的同一条链）；都没有则不报错，
  返回空 `clips` 并标记 `degraded`。
- 桌面壳 `renderLocal` 载荷新增 `narrationClips[]`：写入 `assets/`（`audio.json` 只允许引用随包带上的片段，
  否则按 `LIBRARY_INVALID` 拒绝），`script.json` 不变。
- 侧栏动作行「修改配音」（`video-narration`），四处 key 已同步；弹窗 `VideoNarrationModal`。

**剩余步骤**：
1. 收 `new-api` 接口契约（地址 / 鉴权头 / 模型名 / 计费口径 / 失败语义），改 `narration_clips.py` 的
   `synthesize_line` 与 `new_api_settings`；配置是否改成 `settings` 表面向管理员，与契约一起定。
2. 弹窗内的音色选择：接 `/product-library/narration-options`（当前用草稿里的 `narration_voice`）。
3. Windows 发行包端到端复验：改文案 → 确认 → 出片，第 ④ 条要听到新音轨且画面不变。

**验收命令**：
```bash
uv run pytest tests/unit/product_library/test_narration_clips.py -q
cd dashboard && npx tsc -b
cd dashboard && npx vitest run src/components/VideoNarrationModal.test.tsx src/layouts/sidebarNavLayout.test.ts
cd desktop/src && pnpm run typecheck   # 桌面壳改动
```
通过标准：以上全绿；且 `render.ts` 的 `writeNarration` 在「plan 引用了没带的片段」时拒绝。

**停止条件**：
- `new-api` 契约与本文 §剩余步骤 1 冲突（例如要求前端直连）→ 停，报告，先改契约；
- 需要改 `script.json` 的语义或让画面重生成 → 停，报告（违反工作台 PRD §0.1 不变量 3）；
- 需要在浏览器环境实现（没有本机渲染器）→ 记 blocked，**不得**假装可用。

**完成后回写**：
- 本文：本条目 → 已完成，写完成日期与 commit；
- `docs/design/video-production-workbench/PRD.md` §6/§7 的对应验收行；
- `docs/design/desktop-video-bridge-contract.md` §2.2 的 `renderLocal` 行（已在本次先行写入）；
- 若新增 eval 任务，登记到 `docs/eval/README.md` 的计数行。

---

### B-011 · 微信快登宿主耗时压缩：去掉「为拿 state cookie 先渲染整站 SPA」

**状态**：**已关闭 —— 核心假设被实测推翻，方案 A 不做**（2026-12-06）
**优先级**：~~P1~~ —— 链路已通、功能可用，只是用户感知慢
**语义来源**：[diagnostics/wechat-quick-login/sso-host-latency-2026-12-06.md](./diagnostics/wechat-quick-login/sso-host-latency-2026-12-06.md) §5
**实施记录**：[diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md](./diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md)
**关闭理由**：本条目的核心假设是「1.6 MB 首屏在关键路径上、值得新增一个轻量同源页」。
受控对照实测（连接已热，只差旁边有没有 SPA 在下，3 轮）显示 **SPA 下载对微信授权页的加载
没有可测量的负面影响**；且注入脚本在 document-start 就发出了 `/oauth/start`，首屏 JS 本就不在
拿 code 的路径上。⇒ **方案 A 收益 ≈ 0，不做；后端零改动，也不需要产品拍板。**
真实成本是**三次冷 TLS 握手**（后端 ×2 + 微信 ×1），已改由下面的 B-012 承接。

**本条目实际落地了什么**（2026-12-06）：
- 方案 C（占位页）：✅ `desktop/sso-host/main_windows.go` —— 初始页由空白标题页换成
  「正在连接微信登录…」，`bridgeWaitingPage`（微信桥未就绪）保持不变。
- 方案 E（前端 bootstrap 并行）：✅ `dashboard/src/components/AuthGuard.tsx` ——
  `/setup/status` 与 `/auth/me` 并行；语义保持不变，单测覆盖。
- 方案 A（轻量同源引导页）：❌ 实测收益 ≈ 0，**不做**。
- 方案 B（窗口先 Hidden、文档到了再 Show）：❌ 不做 —— 观感问题由方案 C 覆盖，
  而「隐藏窗口」在 Wails v3.1.0 下有额外坑（Hidden 窗口首次 `NavigationCompleted` 会
  再触发一次 `chromium.Hide()`）；真正的大头是冷握手，由 B-012 处理。

**不在范围**：
- 不改 `wechat-webview2-sso-bridge.md` §7 的 OAuth 契约（`/oauth/start`、`/oauth/callback`、`/oauth/exchange` 形状不变）；
- 不引入 iframe / LNA 那套 Electron 专属补丁（宿主用顶层导航已被验证）；
- 不动微信授权页自身的 6 端口串行探测（不可控，且 map 端口的 trick 风险高）；
- 不改 `desktop/src/main/sso/desktop-sso.ts` 的二维码兜底路径。

**背景**（保留供追溯）：宿主（`desktop/sso-host/`）为了拿到后端下发的 `HttpOnly` state cookie，必须先导航到
`{base}/login?desktop=1` 并真实渲染整个 Dashboard SPA（5 个 chunk，gzip ≈1.62 MB），
再在页面内 `fetch /api/auth/oauth/start`。**已实测证伪「必须先渲染 SPA」**：裸 HTTP
`POST /oauth/start` 就下发 cookie，后端只比对 cookie 与 query 的 state——带 cookie 回跳得到
`oidc_error=exchange`（假 code），不带 cookie 才得到 `oidc_error=state`。
2026-12-06 的复测进一步表明：首屏 JS 既不在关键路径上，也**不抢**微信授权页的带宽（见上）。

**原方案与处置**：
- 方案 B/C（零后端改动）：C ✅ 已落地；B ❌ 不做（观感由 C 覆盖，Hidden 窗口在 Wails v3.1.0 下有额外坑）。
- 方案 A（轻量同源页，需产品放行）：❌ 不做（实测收益 ≈ 0）。
- 方案 E（前端 bootstrap 并行）：✅ 已落地。

**验收命令**（已执行）：
```bash
cd desktop/sso-host && go build ./... && go vet ./... && go test ./...
cd dashboard && npx tsc -b && npx vitest run src/components/AuthGuard.test.tsx
```

**剩余工作**：宿主侧的冷 TLS 握手 → 见 B-012。

---

### B-012 · 微信快登宿主预热常驻：把两次冷握手挪到用户点按钮之前

**状态**：待实施（登记日期：2026-12-06）
**优先级**：P1 —— 唯一还能显著改善「登录慢」的、我方可控的改动（预计省 4.8–7.9 s）
**语义来源**：[diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md](./diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md) §7
**可无人值守执行**：否 —— 宿主协议从「一次性」变「常驻」是接口级变更，且端到端验收需要真人点一次快登

**背景**：宿主现在是「点一次登录起一个进程」。一轮真机时间线（本机，2026-12-06，3 轮）：

```
bridge 0.08–0.71 s │ 后端文档 2.96–4.09 s │ oauth-start→authorize 2.45–4.06 s
                 │ 微信页导航 7.78–9.34 s  │ 快登按钮 14.76–15.63 s
```

其中「后端文档 2.3–3.9 s」与「oauth-start→authorize 2.5–4.1 s」两段**都是冷 TLS 握手**
（服务端本身只花 0.3 s：`POST /oauth/start` 直连总 1.57–1.68 s，其中 TLS 1.23–1.30 s）。
宿主每次都是新进程、新 profile ⇒ 连接永远是冷的。

**范围**：
- `desktop/sso-host/supervisor_windows.go`：常驻化；stdin 协议从「1 字节闸门」扩成「闸门 + go 信号」；
  授权截止时间从**进程启动**起算改为**用户点击**起算。
- `desktop/sso-host/main_windows.go`：worker 建好窗口、加载后端页后，等 go 信号再触发 OAuth start。
- `desktop/src/main/sso/webview2-sso.ts`：登录请求改为「向已存在的宿主写 go 信号 + 等 stdout 的 code」；
  宿主不可用时回落到现的一次性模式。

**不在范围**：
- 不改 OAuth 契约（`/oauth/start`、`/oauth/callback`、`/oauth/exchange` 形状不变）；
- 不动微信授权页自身的端口探测与长轮询；
- 不改后端（本轮实测后端不需要任何改动）。

**前置条件**：
- 读 [login-latency-fix-2026-12-06.md](./diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md) §7；
- 微信客户端已登录，`127.0.0.1:14013` 在 Listen；
- 产品/运营确认「桌面端常驻一个隐藏的 WebView2 进程」可接受（内存 + 安全面）。

**步骤**：
1. 复跑基线：`node scripts/wechat-login/host-timeline.mjs --rounds 5`，记 `blank-window` 与 `login->btn`；
2. 宿主常驻化（supervisor + worker + stdin 协议），保持一次性模式可用；
3. Electron 侧改为「写 go 信号 + 等结果」，宿主缺失时回落；
4. 复跑：预期「点击 → 后端文档」这段显著下降；
5. 端到端：真人点一次「微信快捷登录」，按 [todo.md T-002](./todo.md) 走查。

**验收命令**：
```bash
node scripts/wechat-login/host-timeline.mjs --rounds 5
cd desktop/sso-host && go build ./... && go vet ./... && go test ./...
cd desktop/src && pnpm run typecheck && pnpm run test
```

**停止条件**：
- 需要改 OAuth 契约或 cookie 属性才能成立 → 停，报告，不要改协议；
- 常驻进程导致桌面端启动明显变慢或内存不可接受 → 停，把数据贴进本条目；
- 需要在前端环境构建 `src/octop/dashboard/` 产物 —— 当前会话若在后端环境 → 停，按
  [deployment-boundary.md](./deployment-boundary.md) 记为 NO-OP + 报告。

**完成后回写**：
- 本条目状态 → 已完成，记录 commit；
- [login-latency-fix-2026-12-06.md](./diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md) §7 填验证结果；
- [wechat_login.md](./wechat_login.md) §5 的 T5 状态同步。

---

### B-013 · 绿色版组件内置化：受管组件随包分发，替换「拷进 data\ 目录」的临时做法

**状态**：待实施（登记日期：2026-12-05）
**优先级**：P2 常规 —— 功能链路已由 `scripts/fix-green-capsule-cinema.ps1` 调通，本条只做「临时做法 → 正式分发」的形态收敛，不阻塞功能
**语义来源**：[portable-video-components/PRD.md §4 部署原则](./design/portable-video-components/PRD.md) —— 「优先采用 Octop 启动目录内的可移动目录，不写系统目录、不依赖全局 PATH」；[§5 组件封装决策](./design/portable-video-components/PRD.md) 同节要求组件封装边界稳定后再定单文件形态
**可无人值守执行**：**是**——步骤与验收命令可机械判定，不依赖人工拍板

**背景**：2026-12-05 排查绿色版弹窗报 `Capsule Cinema is not available` 时，根因是受管组件只有清单没有安装器（`data\components\**` 与 `data\runtime\python\python.exe` 从未落盘）。当时用 `scripts/fix-green-capsule-cinema.ps1` 把 capsule 组件与便携 Python **拷进** `data\` 目录来调通功能 —— 这解决了「功能不可用」，但形态上有三个问题：

1. **绿色版不再自包含**。拷贝源是开发机的 `C:\capsule-cinema` 与仓库的 `.octop\portable\packages`，换一台机器、或者只把绿色目录拷走，`data\` 里的副本仍在，但**来源不可追溯、版本不可校验**，与「绿色目录插上即用」的承诺有落差。
2. **体积失控**。实测绿色版 `data\components\capsule-cinema\<version>\` 达 **1543.8 MB**，其中 `.venv` 1168.7 MB（已被便携 Python 取代，属冗余）、`output\` 343.2 MB（用户产物，不该进包）、`capsules\` 28.2 MB（配方本身）。
3. **绿色版约束是靠配置绕过的，不是靠设计满足的**。`strictGreenRoot` 在 `desktop/src/main/external-apps/validate.ts` 有 4 处硬校验（`:111` path、`:124` command、`:150` resolved、`:154` cwd 都必须物理位于应用目录内）。当前是靠脚本把 `external-apps.json` 的条目改写成应用目录内的路径才通过的 —— **配置合法 ≠ 分发形态正确**。

不做的后果：绿色版每次分发都要额外跑一次「拷 1.5 GB」的脚本，体积超出绿色版的体积预期，且组件版本与清单里的 pinned SHA 没有强制绑定关系。

**范围**（白名单，越界即停）：
- `desktop/src/main/external-apps/managed-registry.ts`（受管清单的入口与目录解析）
- `desktop/src/main/external-apps/managed-components.ts`（路径解析规则）
- `desktop/src/main/index.ts`（受管组件注册处的构造参数）
- `desktop/src/electron-builder.config.ts`（把组件与运行时纳入 `extraResources`）
- `pack-green-desktop.ps1`（绿色目录组装：随包分发组件与运行时）
- `scripts/fix-green-capsule-cinema.ps1`（改为「检测 + 引导安装」，或标记为仅开发机用）
- 新增：`desktop/src/main/external-apps/managed-component-distribution.ts`（分发清单与校验）
- 测试：`desktop/src/main/external-apps/managed-registry.test.ts`、`managed-component-distribution.test.ts`
- 回写：`docs/design/portable-video-components/PRD.md`（§4 目录规范与 §7 组件清单字段）、本条目（状态/commit）

**不在范围**：
- **不改 MCP 工具契约**。`read_editable_project` / `preview_edit` / `get_edit_job` / `render_edit_version` 已在 capsule 侧实现并跑通（2026-12-05），本条不碰它们的语义；
- **不实现组件下载器**（P0C 的「分块下载 + 校验 + 断点续传」是另一条线，不在本条内顺手做）；
- 不改 capsule 仓库（`C:\capsule-cinema`）的源码；
- 不把 `.venv` 打进包（由便携 Python 运行时替代）；
- 不动 `preset-rea-video` 的历史手工配置语义；
- 不顺手重构 `managed-registry.ts` 里与分发无关的逻辑。

**前置条件**：
- 先读 `docs/design/portable-video-components/PRD.md` §4 / §5 / §7；
- 读 `desktop/src/main/external-apps/validate.ts` 的 `strictGreenRoot` 4 处校验，确认哪些是分发形态必须满足的、哪些可以放宽；
- 读 `desktop/src/main/external-apps/managed-registry.ts` 与 `managed-components.ts`，确认现有路径解析规则；
- 确认工作区干净（`git status`）。

**步骤**：
1. **定形态**：组件源码与便携 Python 运行时随绿色包分发到应用目录内（`components\<id>\<version>\` 与 `runtime\python\`），由 `electron-builder` 的 `extraResources` 携带，落地位置与 `managed-components.ts` 的解析规则对齐。**打包时排除** `.venv`、`output\`、`__pycache__`、`*.pyc`。
2. **定版本绑定**：分发清单里记录组件版本与来源，运行时校验其与 `managed-registry.ts` 里的 pinned SHA/版本一致；不一致时该组件报 `invalid` 并说明原因，**不得静默降级**。
3. **对齐受管入口**：受管清单的 `entry` 从仅支持直接重渲的 `scripts/run_concat.py`（CLI）调整为支持编辑的 `scripts/mcp_server.py`（MCP stdio 服务），同步更新 `managed-registry.ts` 里 `isCapsuleCinema` 的入口白名单判断。
4. **改写分发逻辑**：`pack-green-desktop.ps1` 组装绿色目录时随包带上组件与运行时；`scripts/fix-green-capsule-cinema.ps1` 降级为「检测是否已随包分发 + 缺失时给出指引」，不再承担拷贝职责。
5. **补测试**：受管组件在「已随包分发」时状态为 `ready`；版本不匹配时为 `invalid`；缺文件时为 `missing` 且列出缺失路径。

**验收命令**：
```bash
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test "main/external-apps/managed-registry.test.ts"
cd desktop/src && npm run typecheck
```
外加人工一次绿色包冒烟（**不作为无人值守验收条件**）：打包 → 解压到空目录 → 双击 `Octop.exe` → 打开「编辑 Capsule Cinema 项目」→ 能读到工作区快照。

通过标准：上述命令全部通过；绿色包解压后 `data\components\capsule-cinema\<version>\` 与 `data\runtime\python\python.exe` **已存在**（不再是首次运行后才出现）；绿色目录总体积相比当前下降（`.venv` 与 `output\` 已被排除）。

**停止条件**：
- 需要改 `validate.ts` 的 `strictGreenRoot` 语义才能通过 → 停，报告（这是安全约束，不许为了省事放宽）；
- 需要引入组件下载器才能满足验收 → 停，那属于 P0C 的另一条线，另立条目；
- 组件体积压缩后仍超出绿色版的体积预算且无明确口径 → 停，报告体积数据与可选方案（拆分下发 / 按需下载 / 独立包）；
- 需要动 capsule 仓库源码才能满足 → 停，报告，本条只管 Octop 侧分发。

**完成后回写**：
- 本条目状态 → 已完成，记录 commit；
- `docs/design/portable-video-components/PRD.md` §4：把最终目录规范（含排除项）写实；§7：把组件清单新增字段写实；
- `docs/desktop-external-apps-mcp.md` §3：若受管入口语义有变，同轮更新「配置在哪」的口径；
- `scripts/README-ops.md`：若 `fix-green-capsule-cinema.ps1` 的职责变化，同轮更新说明。

---

### B-014 · 把混入胶囊影棚提交的微信快登改动单独拆出（谁做谁提）

**状态**：已完成        （登记日期：2026-12-08，结论：主线无需拆分）
**优先级**：P1 重要不紧急
**语义来源**：`AGENTS.md` §5（模块边界）、`AGENTS.md` §10（分支与发布）
**可无人值守执行**：是               ← 本条已按实测结论结案

**背景**：提交 `9ffba2d6`（`feat(video): 接通胶囊影棚重渲染与绿色版组件管理`）把 18 个胶囊影棚文件和一个**不相干的微信快登改动**捆在一起提交。后者是 `dashboard/src/components/AvatarDropdown.tsx` 的登出保持逻辑（引入 `holdDesktopWechatAutoStart()`，该符号由 `05cff2d6` 引入，此前一直无调用点）。一次 `git add` 范围过宽导致两条本无关联的改动混进同一提交。

**结论（2026-12-08 实测）**：**主线不需要拆分，改写历史也不可取。**

1. **内容已在主线**：实测 `git cherry-pick 716de7dd` 到 `develop` 是**空提交**——`AvatarDropdown.tsx` 的当前内容与 `9ffba2d6` 之后完全一致（`git diff 9ffba2d6 develop -- dashboard/src/components/AvatarDropdown.tsx` 为空）。胶囊影棚那 18 个文件同理，早已随 `9ffba2d6` 进入 `develop` 与 `main`。所以「把拆分提交重放进主线」是零收益的空操作。
2. **改写历史不可行**：`9ffba2d6` 已合并进受保护的 `origin/main` 与 `origin/develop`（`allow_force_pushes: false` + `enforce_admins: true`），且还挂在另外 17 个 ref 上。改写需要 force-push 全部这些 ref，被 `AGENTS.md` §10 明令禁止，也过不了 GitHub 保护。
3. **收益仅为历史整洁**：两种路径下**代码行为完全相同**，拆分不改变任何运行时结果。

**已完成的核查（2026-12-08）**：曾在独立 worktree 上生成内容等价的拆分链并验证：

| 拆分提交 | 内容 |
|---|---|
| `716de7dd` `fix(dashboard): 登出桌面端时保持微信快登自动启动` | 只含 `AvatarDropdown.tsx` 的登出保持逻辑 |
| `815dc169` `feat(video): 接通胶囊影棚单分镜重生成` | 只含 18 个胶囊影棚文件（= 原提交去掉 `AvatarDropdown.tsx`） |

- 拆分链相对 `9ffba2d6^` 的文件集合**精确一致**（18 + 1 = 19）。
- 两处 tree 差异仅来自 pre-commit 的 prettier 换行重排 + 补文件尾换行，**无内容丢失**。
- 在格式化后的终态上复跑：dashboard 20 项、desktop 22 项测试全绿。
- 拆分链与临时 worktree 已按「主线已有内容、无需保留」的决定清理；`develop` 上的代码内容不受影响。

**留给后人的纪律（非本条待办）**：`9ffba2d6` 的成因是 `git add` 范围过宽。后续提交请**只 add 本次明确改过的路径**，避免再出现两条不相关改动混进一个提交（`AGENTS.md` §10 已要求，本条只是留个现场）。

**停止条件**：不要对受保护分支做 force-push、不要 amend 已发布的 `9ffba2d6`、不要再把拆分链 cherry-pick 进 `develop`（已实测为空操作）。

**完成后回写**：
- 本条目状态 → 已完成（结论：主线无需拆分）；
- `AGENTS.md` §5：若希望「提交只含本任务文件」成为硬性纪律，补一条；
- `utils/README.md` 无关，无需回写。


---

### B-015 · 影棚编辑页的 Agent 全能力（阶段 A–F）

**状态**：已完成        （登记日期：2026-12-10；阶段 A–F 全部实现）
**优先级**：P1 重要不紧急（适合夜间无人值守；阶段 F 需要人给素材与授权）
**语义来源**：[capsule-editing.md §Agent 全能力（下一轮迭代）](./design/video-production-workbench/capsule-editing.md#agent-全能力下一轮迭代)
—— **行为口径只以该节为准，本条目不得另立口径**
**可无人值守执行**：部分（阶段 A–E 可；阶段 F 需人提供素材与生成授权）

**已完成的部分**（2026-12-10）：**阶段 A–F 全部落地**。能力表与音色进两条规划器的提示词；
被关掉的能力不再产出提案而是回缺项说明；改动卡落地前过滤掉执行不了的改动并写明缺什么；改动卡
可提镜头运动并采纳为 `video` 编辑；渲染请求 id 由修订与已确认候选推导（重试复用同一版本）、候选按
修订存取；烧录字幕可指定要擦除的区域、逐句校对超出镜头时长有提示、两种整片配音模式互斥；卡片在
采纳前显示付费供应商；评测任务集登记在 `docs/eval/tasks/capsule-agent-editing.yaml`（CAP 12 条）。

**背景**：Agent 已经能驱动影棚的编辑链路，但离影棚的**全部能力**还差七件事（G1–G7，见语义来源的
差距清单）：改动卡够不到局部生成视频、Agent 不知道当前工作区能不能做这件事、前置条件不在契约里、
候选与版本不能恢复、付费口径只有界面标签、逐句校对与区域一致性缺位、没有 eval。不做的后果是
「Agent 提了方案但影棚执行不了」，每次失败都要用户自己猜缺了什么。

**范围**（白名单，越界即停）：
- `desktop/src/main/external-apps/capsule-agent.ts`
- `desktop/src/main/external-apps/capsule-agent-llm.ts`
- `desktop/src/main/external-apps/capsule-agent-llm.test.ts`
- `desktop/src/main/external-apps/capsule-change-cards.ts`
- `desktop/src/main/external-apps/capsule-change-cards.test.ts`
- `desktop/src/main/external-apps/capsule-cinema-client.ts`
- `desktop/src/main/index.ts`
- `desktop/src/shared/ipc-contract.ts`
- `desktop/src/preload/index.ts`
- `dashboard/src/utils/desktopBridge.ts`
- `dashboard/src/components/CapsuleAgentPanel.tsx`
- `dashboard/src/components/CapsuleAgentPanel.test.tsx`
- `dashboard/src/components/CapsuleChangeCardList.tsx`
- `dashboard/src/components/CapsuleChangeCardList.test.tsx`
- `dashboard/src/components/CapsuleEditDialog.tsx`
- `dashboard/src/components/CapsuleEditDialog.test.tsx`
- `dashboard/src/locales/en.json`、`dashboard/src/locales/zh.json`
- 回写：`docs/design/video-production-workbench/capsule-editing.md`、本条目

**不在范围**：不改后端（`src/octop/`）、不改影棚本体、不新增 MCP 工具、不改 `capsuleAgentPlan`
的 5 参数签名、不做时间轴重排、不做云端部署、不在本条目里做真机验收（E2/E3 属人）。
**不跑全量测试**：只跑本条目的验收命令与仓库门禁。

**前置条件**：先读语义来源一节全文；读 `AGENTS.md` §7（i18n / 时区）与 §12（DoR / DoD）；
读 `docs/eval/README.md` §3；确认工作区干净。

**步骤**（按阶段推进，每阶段独立可提交、独立可停）：

1. **阶段 A · 能力对齐**：把 `read_editable_project` 的 `capabilities` 与 `voices` 透进规划器输入；
   做不了时返回缺项说明而不是产出注定失败的编辑。落点：`capsule-agent.ts`、`capsule-agent-llm.ts`、
   `capsule-change-cards.ts`、`ipc-contract.ts`。
2. **阶段 B · 覆盖四种编辑**：改动卡字段扩到 `video`（图生 / 文生 + `image_preview_id`）与
   `image_region` 的参考图。落点：`capsule-change-cards.ts`、`desktopBridge.ts`、
   `CapsuleChangeCardList.tsx`。
3. **阶段 C · 候选、版本与恢复**：读 `get_edit_job` 的候选，按 `edits/` 版本恢复已确认候选与
   `preview_ids`。落点：`desktop/src/main/index.ts`、`CapsuleEditDialog.tsx`、`desktopBridge.ts`。
4. **阶段 D · 逐句校对与区域一致性**：整片换语音与换语音+字幕复用同一份校对文字与时间段；
   烧录字幕先指定区域并预览擦除；区域外画面与片长可核对；两种配音模式互斥。落点：
   `CapsuleEditDialog.tsx`、`ipc-contract.ts`。
5. **阶段 E · 付费口径与授权**：提案带 `paid` / `provider` / 代价说明，界面在付费动作前显示并要求
   显式确认；未知结果的付费请求不在后台自动重发。落点：`capsule-agent.ts`、`CapsuleAgentPanel.tsx`、
   `CapsuleChangeCardList.tsx`。
6. **阶段 F · 评测任务集**：按 eval 规范登记任务集并更新计数行。落点：`docs/eval/examples/`、
   `docs/eval/README.md`。**需人提供素材与生成授权**，无人值守批次跳过本阶段。

**验收命令**（可直接粘贴）：

```bash
# 桌面端：单镜头规划器 + 改动卡
cd desktop/src
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test \
  main/external-apps/capsule-agent-llm.test.ts main/external-apps/capsule-change-cards.test.ts
node ../../node_modules/typescript/bin/tsc --noEmit -p .

# 前端：三个组件 + 类型 + 打包
cd ../../dashboard
node node_modules/vitest/vitest.mjs run src/components/CapsuleAgentPanel.test.tsx \
  src/components/CapsuleChangeCardList.test.tsx src/components/CapsuleEditDialog.test.tsx
node node_modules/typescript/bin/tsc -b
node node_modules/vite/bin/vite.js build

# 中英 key 对齐
cd ..
python -m pytest tests/unit/i18n/test_dashboard_locale_keys.py -q
```

通过标准：以上四组命令全部 exit 0；每阶段新增用例覆盖该阶段的能力与失败分支。

**停止条件**：
- 本机没有配置胶囊影棚外部应用、或影棚不暴露 `read_editable_project` / `preview_edit` /
  `get_edit_job` / `render_edit_version` —— **停下报告**，不要改契约去迁就旧版影棚；
- 需要付费生成才能验证的分支（E2/E3 真机）—— **停下报告**，交给人；
- 需要改动本条目白名单以外的文件 —— **停下报告**，先回写语义来源；
- `uv run` 造成 `uv.lock` 实质改动 —— 按 `AGENTS.md` 的锁文件纪律用 `make restore-lock` 还原，
  不要把主机索引源写进提交。

**完成后回写**：
- `docs/design/video-production-workbench/capsule-editing.md`：阶段 A–F 各自标「已实现」并补证据；
- 本条目状态 → 已完成（附日期与 commit）；
- 若新增 eval 任务：`docs/eval/README.md` 的计数行与 `docs/eval/examples/` 任务集同步登记。

---

## 5. 与其它文档的关系

- 需求条目自身待实施 → 该需求文档的「实现状态」+ eval 任务 `status: planned`（见 [eval/README.md §3](./eval/README.md)）
- 需要人 / 特定环境 → [todo.md](./todo.md)
- 未决决策 → [PRD.md §8 开放问题](./PRD.md)，决策后转 [ADR](./adr/)
- 已写好但未发布 → `CHANGELOG.md` 的 `## [Unreleased]`
- 落点规则与状态词表 → [docs/README.md §文档维护规范](./README.md)
- 执行规范 → [AGENTS.md §12](../AGENTS.md)（DoR / DoD）
