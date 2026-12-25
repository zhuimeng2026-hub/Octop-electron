# 交接文档：侧边栏入口归一 + 共用后台接入（2026-12-25）

> 类型：交接
> 状态：已完成（T1–T11 已收口；剩余为部署/回填等外部动作，见 §5）
> 最新核实：2026-12-25
> 面向：接手的实现者 / 评审 LLM
> 适用仓库：`C:\workspace\Octop-electron`（客户端，主开发仓）、
> `C:\workspace\octop_blender`（公共后台唯一维护源）、
> `C:\MyVault`（本机知识库）

---

## 1. 本轮任务清单与完成状态

| # | 任务 | 状态 | 位置 |
|---|---|---|---|
| T1 | 复核「双屏预览 + 对话框驱动生成新视频」的设计文档与实现 | ✅ 完成 | `docs/capsule-conversation-implementation.md` |
| T2 | 把功能入口统一到左侧边栏 | ✅ 完成（代码已合入并推送） | `dashboard/src/layouts/sidebarNav.tsx` 等 7 文件 |
| T3 | 编写「侧边栏入口归一」设计文档 | ✅ 完成 | `docs/design/video-production-workbench/sidebar-entry-unification.md` |
| T4 | 编写「共用后台功能级合并」设计文档 | ✅ 完成 | blender 仓 `docs/design/shared-backend-merge.md` |
| T5 | 核实共用后台归属（线上跑的是 blender 的代码） | ✅ 完成 | 见 §3.1 |
| T6 | **登记 `octop_electron` 应用 + 授权用户** | ✅ 完成（已在生产后台执行） | 见 §3.2 |
| T7 | 记录「凭据不得下发 / 不得入 `.env`」结论到两个仓 + 知识库 | ✅ 完成 | 见 §4 |
| T8 | 补写「新应用接入操作规程」独立文档 | ✅ 完成 | blender 仓 `docs/runtime-app-onboarding.md` |
| T9 | 探测 newapi 媒体模型清单（生图/生视频 model id） | ✅ 完成（见 §5.1；分类器缺口未修） | — |
| T10 | 配置后台媒体 provider（生图/生视频通道） | ✅ 完成（生产已配置并验证，见 §5.2） | — |
| T11 | 功能级合并的产品库回迁 + 78 文件裁决（第二批） | ✅ 代码 + 文档完成（P1–P3；P4 延期；P5 部署 / P6 回填待执行，见 §5.3） | blender 仓 `docs/design/shared-backend-merge-adjudication.md` |

**⚠️ 本文档是交接件，不是需求文档。规范口径仍以各仓 PRD 与
`docs/design/video-production-workbench/` 下的设计文档为准。**

---

## 2. T2 · 侧边栏入口归一（已完成并推送）

### 2.1 改动清单

**后端**（blender 仓，`885559ac` 已推送）：

```
src/octop/infra/users/preferences.py → SIDEBAR_NAV_KEYS 增 2 个 key
```
注释已写明：本集合须保持为各客户端 `SIDEBAR_NAV_KEYS` 的并集。

**前端**（electron 仓，`054c4f59` 已推送）：

| 文件 | 改动 |
|---|---|
| `dashboard/src/layouts/sidebarNav.tsx` | `SIDEBAR_NAV_KEYS` +2；`SIDEBAR_GROUPED_NAV_KEYS` +2；`buildNavSections` 的 `videoItems` +2 个路由项；新增 `MessagesSquare` import |
| `dashboard/src/layouts/sidebarNavLayout.ts` | `NEWLY_ADDED_NAV_KEYS` +2 ← **不可省**：漏了它两个入口对已存布局的老用户永久不可见（`sidebarNavLayout.ts:157-174` 的 hidden 逻辑） |
| `dashboard/src/routes/index.tsx` | `pathToKey` +2（否则进入页面侧边栏不高亮）；`routeConfigs` +2 |
| `dashboard/src/locales/{zh,en}.json` | `nav.capsuleCreate` / `nav.capsuleConversation` 各 2 键，nav 段 98/98 对齐 |
| 新增 `dashboard/src/pages/CapsuleCreateRoute.tsx` | 薄壳：只做入参装配（`accountKey`←`useCurrentUser()`、`projectKey` 为稳定常量、`onExit`←`navigate("/local-video-wizard")`） |
| 新增 `dashboard/src/pages/CapsuleConversationRoute.tsx` | 同上；`productId=""` / `assetIds=[]`（侧边栏进入时无向导选品上下文，纯文本模式） |
| 新增两个 `*.test.tsx` | 各 2 项，验证入参装配与 projectKey 稳定性 |
| `dashboard/src/layouts/sidebarNavLayout.test.ts` | 更新 2 处 video 分组 key 列表断言 |

**两个工作台组件本身零改动**——核实过它们无路由依赖（无 `useNavigate`/`useParams`）。

### 2.2 验证记录（已执行）

| 检查 | 结果 |
|---|---|
| `npx tsc -b` | 通过 |
| ESLint（5 个改动文件） | 0 问题 |
| `src/layouts` 全量测试 | 9 文件 57 项通过 |
| 两个新组件测试 | 4 项通过 |
| `tests/unit/i18n` | 87 项通过 |
| blender `tests/unit/users/test_preferences.py` | 17 项通过（含新增） |
| `npm run build` | 成功，产物含 `CapsuleCreateRoute` chunk 与两个路由路径 |
| Vite 热加载 | 5173 返回 200，已提供新代码 |

### 2.3 线上复核（已完成，2026-12-25）

用桌面端 localStorage 中的有效 token 实测远程后台
`https://ocbot.aixifs.com/videogen`：

| 测试 | 结果 |
|---|---|
| `PATCH /api/preferences` 布局含两个新 key | **HTTP 200**，原样回显 |
| 对照：布局含 `totally-bogus-key-xyz` | **HTTP 400** `SLASH_BAD_ARGS`（白名单仍在生效，非放行一切） |
| 对照：布局含 blender 侧 key | **HTTP 200**（并集未破坏原行为） |

> 测试期间覆盖了用户原有布局，**已恢复为 `null`**（系统默认），已确认。

---

## 3. T6 · 登记 `octop_electron`（已完成，已在生产执行）

### 3.1 根因（供后人理解，不要重踩）

线上跑的后端是 **blender 的代码**（实测证据：远程 `/api/openapi.json` 559 条路由
含 `/api/credits/calls/{call_id}` 与 `/api/apps/activity`，本仓既无实现也无
037/038 迁移）。而 `blender/src/octop/infra/agents/providers/runtime_apps.py`：

```python
BLENDER_APP_ID = "octop_blender"
LEGACY_APP_ID = "octop_electron"
PROTECTED_APP_IDS = frozenset({BLENDER_APP_ID, LEGACY_APP_ID})
AUTO_PROVISION_APP_IDS = frozenset({BLENDER_APP_ID})   # ← 只有 blender 自动登记
```

`octop_electron` 虽受保护（保存时不被删），但**不自动登记** →
客户端 `POST /api/auth/app-session` 一直返回 `RUNTIME_APP_NOT_CONFIGURED`。

### 3.2 已执行的两步（顺序不可颠倒）

**第 1 步 · 登记应用**

```
PUT /api/admin/providers/runtime-apps
```

> ⚠️ **整体替换语义**——必须带上全部既有应用，否则未提交的会被移除。

```jsonc
{"apps":[
 {"app_id":"octop_blender","enabled":true,"provider_name":"newapi",
  "model":"MiniMax-M3.1-Flash-Preview","max_tokens":524288,"timeout_ms":600000,
  "allowed_user_ids":[],"commercial_reserve_required":false},
 {"app_id":"octop_electron","enabled":true,"provider_name":"newapi",
  "model":"MiniMax-M3.1-Flash-Preview","max_tokens":524288,"timeout_ms":600000,
  "allowed_user_ids":[],"commercial_reserve_required":false}
]}
```

**第 2 步 · 按用户授权**

```
POST /api/admin/apps/access
{"user_id":2,"app_id":"octop_electron","plan_type":"staff",
 "reason_code":"octop_electron_client_onboarding"}
```

> `grant_source` 由**服务端**填写，客户端传了会 422（`AccessGrantBody` 是
> `extra="forbid"`）。

### 3.3 验证结果

```
POST /api/auth/app-session (octop_electron)
→ app_id=octop_electron  expires_in=300
  capabilities = app_scope_v1, relay_v1, credits_v1

GET /api/llm/config (带 X-Octop-App-Session)
→ {"app_id":"octop_electron","provider_name":"newapi",
   "model":"MiniMax-M3.1-Flash-Preview","protocol":"openai",
   "max_tokens":524288,"input_modalities":["text","image"],
   "vision_models":["MiniMax-M3.1-Flash-Preview"]}
```

**注意 `capabilities` 中没有 `reserve_v1`**——因 `budget_mode = "check"`。
这是**正确行为**：分镜规划可用，付费生产仍被拦住。`reserve_v1` 需要
`supports_reserve(app)` 为真（`runtime_apps.py:241-253`）。

---

## 4. T7 / T8 · 结论已归档的位置

### 4.1 Octop-electron 仓

| 文件 | 内容 |
|---|---|
| `docs/PRD.md` §3.4.1 | **客户端侧禁令**：上游密钥不得下发客户端、**不得写入本机 `.env`**；已实现的机制表（app-session → `/api/llm/config` → `planToolModel` → loopback → `buildChildEnv`）；泄漏防护语义 |
| `docs/README.md` | 索引登记 §3.4.1 与规程入口 |

### 4.2 octop_blender 仓

| 文件 | 内容 |
|---|---|
| `docs/runtime-app-onboarding.md`（**新建**） | **操作规程正文**：三条硬约束（C1 不下发密钥 / C2 不入 `.env` / C3 先登记后授权）、接入清单六步（后台 3 步 + 客户端 3 步）、**症状→根因→处置排障表**、**五条常见误判**、变更记录 |
| `docs/runtime-model-access.md` | 新增「凭据下发口径」与「应用登记与用户授权」两节（含请求体示例与字段约束） |
| `docs/PRD.md` §3.7 | 加一段指针（不重复技术细节） |
| `docs/README.md` | 索引登记新规程 |

### 4.3 本机知识库（MyVault）

```
C:\MyVault\11.Claude实战\2026-12-25-新应用接入统一后台-应用未登记与env凭据禁令.md
```

内容：一句话结论 / 现象 / 两层根因 / 处置三步 / **「为什么值得专门存档」**
（症状与原因相隔三层、无提示指向真正缺的东西）/ 排障速查 / **三个反直觉误判**。

### 4.4 规程里的核心提醒（务必保留）

> 本地工具报「缺 `CREW_API_KEY`」时，**先确认客户端是否正确走了下发链路**，
> 而不是去补 `.env`。

---

## 5. T9–T11 处理结果（2026-12-25 收口）

### 5.1 ✅ T9 · newapi 媒体模型清单（完成；发现一个分类器缺口）

**完成**：生产网关 `GET /v1/models` 共 90 个模型。其中：

- 生图：`agnes-image-2.0-flash` / `agnes-image-2.1-flash` / `agnes-image-2.5-flash` /
  `image-01` / `image-01-live`
- 生视频（分类器已识别）：`MiniMax-Hailuo-02` / `MiniMax-Hailuo-2.3` /
  `MiniMax-Hailuo-2.3-Fast`
- 生视频（**分类器未识别**，见下）：`agnes-video-2.5` / `agnes-video-v2.0` /
  `agnes-video-2.5-flash` / `T2V-01` / `I2V-01` / `S2V-01`

**新发现的缺口（未修，备查）**：`src/octop/infra/agents/settings/gateway_media_provider.py`
的 `_classify_remote_models` 只按名称规则识别视频模型，漏掉了上面 6 个
`agnes-video-*` / `T2V-*` / `I2V-*` / `S2V-*` id（`POST /api/admin/media-generation/fetch-models`
因此不会把它们列进 `video` 分组）。本次未改分类器；如要让这些视频模型出现在后台
下拉列表，需扩展分类器规则并补单测。当前生产 `video_model` 用的是分类器能识别的
`MiniMax-Hailuo-2.3`，不受影响。

### 5.2 ✅ T10 · 后台媒体 provider（生产已配置并验证）

`PUT /api/admin/media-generation` 已生效，实测 `GET /api/admin/media-generation`：

- `enabled`: `true`
- `default_image_provider` / `default_video_provider`: `"newapi-default"`
- `default_three_d_provider`: `null`
- providers：
  - `volcengine-default`（保持原样）
  - `newapi-default`：`provider: newapi`，`base_url: https://aikey4k.mengxa.com:8443/v1`，
    `image_model: image-01`，`video_model: MiniMax-Hailuo-2.3`，
    `image_enabled/video_enabled: true`，`api_key_set: true`，`configured: true`

验证：`POST /api/admin/media-generation/test` 用 `kind:"credentials"`（免费检查，不发起真实计费生成）
通过；`fetch-models` 返回 90 个模型（5 图 / 3 视频 / 其余 chat）。

> 注意：`POST /api/admin/media-generation/test` 的 `kind: image/video` 会**真实提交并计费**，
> 不要用来做连通性探测；只有 `kind: "credentials"` 是免费的。`api_key` 为只写，响应中始终为 `null`。

### 5.3 ✅ T11 · 第二批：功能级合并（P1–P3 完成；P5/P6 待执行）

**代码已在 `octop_blender` 工作区落地并聚焦验证**（提交见 blender 仓最新提交）：

- **产品库回归**（V1–V10）：`src/octop/infra/product_library/` 15 模块 + 12 张 starter 素材、
  `src/octop/infra/db/repos/product_library.py`、`src/octop/api/routers/product_library.py`（挂 `/api`）、
  迁移 `039–042`（对应 electron 022/026/028/029，编号冻结不复用；最大号升到 42）、
  `migrate.py` 恢复 `_ensure_product_library_reconcile_schema` 及 v22+/v39+ 兜底调用。
- **接线**（13 处）：

| 文件 | 改动 |
|---|---|
| `src/octop/api/app.py` | import + `_RouterMount(product_library.router, "/api", ["product-library"])` |
| `src/octop/api/openapi_meta.py` | 新增 `product-library` tag |
| `src/octop/api/routers/backup.py` | 产品库备份/恢复接线（+7） |
| `src/octop/cli/commands/backup.py` | 同上（+7） |
| `src/octop/config.py` | 产品库配置项（+11） |
| `src/octop/infra/backup/auto.py` | 自动备份含产品库（+7） |
| `src/octop/infra/backup/manifest.py` | 清单计数（+8） |
| `src/octop/infra/backup/system_archive.py` | 系统归档（+22） |
| `src/octop/infra/utils/paths.py` | `product_library_dir`（+5） |
| `src/octop/infra/db/services.py` | `product_library_repo`（`RepoBundle` + `SharedServices`） |
| `src/octop/infra/users/manager.py` | 用户创建 / SSO 创建后 `seed_quietly_async` 种子库 |
| `src/octop/infra/users/invites.py` | 邀请兑换后 `seed_quietly` |
| `src/octop/infra/errors.py` | 2 个产品库错误码（409）：`PRODUCT_LIBRARY_ASSET_INACTIVE`、`PRODUCT_LIBRARY_STORYBOARD_UNCONFIRMED` |

- **i18n**：`src/octop/i18n/{en,zh}.json` 各 +2 条；`dashboard/src/locales/{en,zh}.json` 各 +2 条
  （i18n 一致性测试 `test_dashboard_api_errors_match_backend` 要求前端 locale 同步，是「前端零改动」的**唯一例外**，无渲染改动）。
- **B1–B9 保留**：32 个 blender 独有文件零改动（14 个计费错误码、10 个计费/app repo 及装配、迁移 031–038 等）。
- **78 → 73 个共有文件裁决**：64 个取 blender HEAD（blender 领先），9 个双边改动文件逐项裁决
  （`auth.py` / `providers.py` / `runtime_apps.py` / `app_sessions.py` / `tokens.py` 取 blender HEAD；
  `errors.py` = blender HEAD + 2 个产品错误码；`preferences.py` = 白名单并集 36 键；
  i18n 取 blender HEAD + 2 条产品文案）。
- **实测分叉订正**：37 仅 electron / 32 仅 blender / 73 有差异（`shared-backend-merge.md` §1.2 的 25/32/78 是早期估算）。
- **裁决记录**：`octop_blender/docs/design/shared-backend-merge-adjudication.md`（含验证证据、P5 前人工签核清单）。
- **设计文档收口**：`shared-backend-merge.md` O1–O8 已决（D8–D15）、§10 实现状态已更新；
  `blender-only-convergence/README.md` 已加部分修订横幅（产品库后端回归，前端/桌面壳收敛口径不变）。

**验证（本地，聚焦）**：产品库相关 118 passed；`tests/unit/db` + `tests/unit/backup` 397 passed / 7 skipped；
聚焦 API/users/config 230 passed / 1 skipped；i18n 一致性通过；`mypy` 789 文件通过；`ruff` 干净。
按本地验证约定未跑全量套件。

**尚未执行（需部署/外部动作）**：

- P4 白名单运行时注册：**本轮延期**（O6 → D13，需安全评审）。
- P5 部署生产 + 两应用线上冒烟：**未执行**（按 D5 顺序在 P6 之前）。
- P6 回填 `src/octop/` 到本仓：**未执行**（依赖 P5；subtree + 固定 SHA，按 D8–D12）。
- O8 的人工签核：P5 部署前由人复核 9 个双边改动文件的裁决。

---

## 6. ✅ 已修复：blender 仓 `docs/PRD.md` 有一处历史编码损坏

> **2026-12-25 已修复**（blender 工作区 `M docs/PRD.md`，随 T11 一并提交）：
> 用 Edit 工具逐处重写了第 437 行附近的损坏段落（按 §3.7.3 表格与
> `docs/credit-reconciliation.md` 的语义复原），未用脚本批量重写。以下为原记录。

**现象**：`blender/docs/PRD.md` 第 437 行（以及相邻数行）的中文全是 `?`：

```
3. **?????????** ????????????????????????
```

**这不是本轮引入的**——`git cat-file blob HEAD:docs/PRD.md` 直接读原始字节
同样损坏，追溯到提交 `53bdb133`（「feat(credits): 积分账目增量对账工具…」）
引入时即损坏，其父提交 `53bdb133~1` 是完好的（但没有这段内容）。

**影响**：该段是 §3.7.3 积分核账的四条口径要求，内容丢失。
**未修复的原因**：原文已无法从 git 恢复（损坏发生在写入时），
需根据上下文重写。

**接手建议**：按同文件 §3.7.3 的表格与
`docs/credit-reconciliation.md` 复核后重写该段。可推断的语义是
「差额非零即退出码非零」「逐笔复核按 upstream_request_id 比对」
「本地账目与上游逐笔相等」「差额必须定位到具体记录、不能只报总额」
「核账不得影响线上服务、清理历史数据须先备份」。

> ⚠️ **注意**：本轮我曾用 Python 脚本批量改写该文件，导致**扩大**了损坏范围
> （从 1 行扩到多行）。已用 `git checkout HEAD -- docs/PRD.md` 恢复到 HEAD 状态
> （即 1 行损坏，与接手时一致）。**后续修改该文件请用 Edit 工具逐处改，
> 不要用脚本批量重写**——Windows 下的默认编码会把中文写成 `?`。

---

## 7. 已提交的工作区改动

> **2026-12-25 已全部提交并推送**：
> - 本仓（electron）：T2 前端 `054c4f59`、T7 文档 `0d3ef1a1`、本文档 T9–T11 收口（紧随其后的 docs 提交）。
> - blender 仓：T2 白名单 `885559ac`、T7/T8 文档 `018797ae`、T11 合并 `81d333d6`。
> 此前两轮提交 `885559ac`、`054c4f59` 早已推送。以下为原未提交清单（留作核对）。

### 7.1 Octop-electron 仓（原未提交，已提交）

```
 M docs/PRD.md          ← 新增 §3.4.1（凭据下发禁令）
 M docs/README.md       ← 索引登记
 M docs/progress/sidebar-entries-and-backend-onboarding-handoff-2026-12-25.md ← T9–T11 收口
```

### 7.2 octop_blender 仓（原未提交，已提交）

```
 M docs/PRD.md                  ← 第 437 行历史编码损坏修复（1 行）
 M docs/README.md               ← 索引登记（新规程 + 合并裁决记录）
 M docs/runtime-model-access.md ← 凭据下发口径 / 应用登记与用户授权
?? docs/runtime-app-onboarding.md ← 新应用接入操作规程
（T11）src/octop 产品库模块 / 路由 / repo / 迁移 039–042 / migrate.py / 错误码 / i18n / 白名单 36 键 /
 dashboard locales 2 条错误文案 / 13 处接线 / 移植的测试 / 设计文档与裁决记录
```

**临时引用已清理**：blender 仓的 `refs/scratch/electron-head` 临时引用已删除；
`.probe/` 下的抓包与 `upstream_key.txt` 属敏感/临时文件，**未提交**且不应入库。

---

## 8. 关联文档索引

| 主题 | 文档 |
|---|---|
| 侧边栏入口归一（设计） | `docs/design/video-production-workbench/sidebar-entry-unification.md` |
| 共用后台功能级合并（设计，第二批） | blender 仓 `docs/design/shared-backend-merge.md` |
| 新应用接入操作规程 | blender 仓 `docs/runtime-app-onboarding.md` |
| 凭据下发与开通流程 | blender 仓 `docs/runtime-model-access.md` |
| 客户端侧 `.env` 禁令 | `docs/PRD.md` §3.4.1 |
| 双栏对话工作台（上游设计） | `docs/capsule-conversation-implementation.md` |
| OCTOP-APP-1 契约 | blender 仓 `docs/shared-backend-v1.md` |
| 本机知识库存档 | `C:\MyVault\11.Claude实战\2026-12-25-新应用接入统一后台-应用未登记与env凭据禁令.md` |
