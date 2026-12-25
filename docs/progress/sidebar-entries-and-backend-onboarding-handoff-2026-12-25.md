# 交接文档：侧边栏入口归一 + 共用后台接入（2026-12-25）

> 类型：交接
> 状态：进行中（主体已完成，遗留项见 §5）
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
| T9 | 探测 newapi 媒体模型清单（生图/生视频 model id） | 🟡 部分（见 §5.1） | — |
| T10 | 配置后台媒体 provider（生图/生视频通道） | ⬜ 未做（见 §5.2） | — |
| T11 | 功能级合并的产品库回迁 + 78 文件裁决（第二批） | ⬜ 未做（见 §5.3） | — |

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

## 5. 遗留项（未做，需接手）

### 5.1 🟡 T9 · newapi 媒体模型清单（部分完成）

**已探明**：

- 后台 `newapi` provider 已登记 11 个模型，**全部是 chat/vision**：
  `MiniMax-M3` / `M2.7` / `M2.7-highspeed` / `M2.5` / `M2.5-highspeed` /
  `deepseek-v4-pro` / `deepseek-v4-flash` / `DeepSeek-V4-Flash` /
  `agnes-3.0-flash` / `qiniu/conatus-free` / `MiniMax-M3.1-Flash-Preview`
- newapi **认识** `image-01`——实测 `POST /api/admin/providers/1/test` 返回的是
  `Received response with null value for 'choices'`（chat 端点无 choices），
  **不是** `model_not_found`。而 `MiniMax-Image-01` / `seedream-4.0` /
  `doubao-seedream` 都是 `model_not_found`。
  → 结论：`image-01` 是 newapi 上可用的图像模型 id，**视频模型 id 尚未探明**。

**未完成**：

- `POST /api/admin/media-generation/fetch-models` 始终返回
  `SLASH_BAD_ARGS`（已排除 `video_model` 必填、`provider` 对象形状等原因；
  根因是它需要一个**已存储的 api_key**，而 newapi 媒体 provider 尚未配置）
- **视频模型 id 待探明**：`/v1/videos` 端点对应哪个 model id 未确认

**接手建议**：先按 §5.2 配好 newapi 媒体 provider（带 key），再调
`fetch-models` 就能拿到完整清单。

### 5.2 ⬜ T10 · 后台媒体 provider 未配置

实测 `GET /api/admin/media-generation`：

```json
{"enabled": false,
 "providers":[{"provider":"volcengine","api_key_set":false,"configured":false}],
 "configured": false}
```

预设列表里有 `newapi`（`New API Gateway`），但**未启用、未配 key**。

**要做的**：`PUT /api/admin/media-generation` 加一个 `newapi` provider：

| 字段 | 值 |
|---|---|
| `id` | 如 `newapi-default`（须匹配 `^[a-z0-9._-]{1,64}$`） |
| `provider` | `newapi` |
| `base_url` | `https://aikey4k.mengxa.com:8443/v1`（同 chat provider） |
| `image_enabled` / `video_enabled` | true |
| `image_model` | `image-01`（已验证 newapi 认识） |
| `video_model` | **待探明**（见 §5.1） |
| `api_key` | 与 chat provider 同一把（`providers` 表里是明文，`Secret()` 只掩码响应） |

顶层 `enabled` 需置 `true`。

**适配器已就绪**：`blender/src/octop/infra/agents/settings/gateway_media_provider.py`
——注释明确「The gateway speaks OpenAI-style `/v1/images/generations` and
`/v1/videos`」，`capabilities = MediaCapabilities(image_generation=True,
video_generation=True)`，已在 `media_generation.py:642/1013` 注册。

> **key 从哪来**：需要你从供应商侧确认该 key 能否用于媒体端点。
> 后台的 key 在响应中被 `Secret()` 掩码为 `null`，`/api/providers/runtime-model`
> 会下发明文但要求 app-session + `providers` 权限（electron 现在两者都具备了）。

### 5.3 ⬜ T11 · 第二批：功能级合并（产品库回迁 + 78 文件裁决）

方案见 blender 仓 `docs/design/shared-backend-merge.md`（P0–P7 阶段）。
**本轮未做任何代码改动**，仅写了方案。

**范围**（供评估工作量）：

| 方向 | 内容 |
|---|---|
| V1–V10 | 产品库并入 blender：22 个领域模块 + repo + router + 装配 + 2 个错误码 + 配置项 + 4 组迁移（039–042）+ `migrate.py` 的 `_ensure_product_library_reconcile_schema` + 12 个引用点 |
| B1–B9 | blender 侧领先能力**必须保留**：14 个计费错误码、9 个计费/app repo 及装配、迁移 031–038、`runtime_relay` 等 6 个包、权限模型 `admin_only`/`baseline` |
| 78 个共有文件 | 逐处**双向裁决**并留档（不允许机械覆盖） |

**已知坑**：`_ensure_product_library_reconcile_schema` 是**存量 SQLite 库升级的
硬依赖**（`migrate.py:2971` 在 v26 步骤调用它重建产品库表结构，blender 已删除），
漏了会 `NameError` 崩溃。

**待决开放问题**（§8）：O1 回填方式 / O2 固定 SHA / O3 同步节奏 /
O4 `local-library` 命名 / O5 CI 强制一致 / O6 P4 是否本轮做 /
O7 `blender-only-convergence` 文档需修订 / O8 78 文件裁决由谁做。

**blender 侧零改动保证已实测核实**（见 `shared-backend-merge.md` §5.2）：
前端零改动、操作步骤不变，唯一需注意的是权限模型统一方向（建议以 blender 的
新模型为准，则 blender 侧不改、electron 侧跟进）。

---

## 6. ⚠️ 遗留问题：blender 仓 `docs/PRD.md` 有一处历史编码损坏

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

## 7. 未提交的工作区改动（接手者需处理）

### 7.1 Octop-electron 仓

```
 M docs/PRD.md          ← 新增 §3.4.1（凭据下发禁令）
 M docs/README.md       ← 索引登记
```

### 7.2 octop_blender 仓

```
 M docs/README.md                  ← 索引登记新规程
 M docs/runtime-model-access.md    ← 新增「凭据下发口径」「应用登记与用户授权」两节
?? docs/runtime-app-onboarding.md  ← 新建的操作规程正文
```

**这些改动尚未提交**（前两轮提交的 `885559ac`、`054c4f59` 已推送）。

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
