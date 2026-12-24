# Capsule Dialog B 进度

> 状态：B0–B2 开发完成，已推送本分支；PR 待审（模拟开发桥，不改 desktop，未做真实联调）。
> 日期：2026-12-24（北京时间）

### 2026-12-24 22:10（北京时间） / B0 / 已完成
- 负责人：华为笔记本 B，分支 `feature/capsule-dialog-b`（工作树 `D:/Octop-electron-capsule-dialog-b`），基线 SHA `4ca25fd7f2baa565e248947c62d6f998a6a2dfdc`（`github/develop`，含实施方案第 12 节；CNB `origin/develop` 当时停在 `3f956244`，不含本节）。
- 已改文件：`docs/progress/capsule-dialog-b.md`（仅本文件）。
- 完成项：核对 `github/feature/capsule-dialog-b` 不存在，按 §12.3 从含 §12 的 `github/develop` 建立独立工作树并登记认领；读取 §12 执行单与 v1 接口，确认 A 线 `github/feature/capsule-dialog-a` 已到 A2。
- 接口版本：v1（RequestV1/ReplyV1/Draft/Shot，独立 preload 桥 `window.octopCapsuleConversation.invoke` 与固定通道 `octop:capsule-conversation:v1`）。
- 验证命令、结果、未验证项：仅 `git worktree add` / `git status` 检查通过；未运行编译与测试（B1/B2 后执行 `npx tsc -b`）。
- 阻塞：无。下一步第一条操作：读取现有本机视频向导、`desktopBridge.ts`、路由与 locales，按 v1 实现开发模拟样例与入口。
- 待另一线配合事项：无，B1/B2 不依赖 A 代码；联调由 A 在本进度文件出现 B2 记录后进行。
- 更新时间：2026-12-24 22:10 +08:00

### 2026-12-24 22:26（北京时间） / B1、B2 / 已完成
- 负责人：华为笔记本 B，分支 `feature/capsule-dialog-b`，基线 SHA `4ca25fd7f2baa565e248947c62d6f998a6a2dfdc`，最后已推送代码 SHA `1b3da14e881f864a0823a930b582c53a77b3f99e`（实现提交；当前进度提交由 git log 定位）。
- 已改文件：`dashboard/src/pages/CapsuleConversation/{index.tsx,adapter.ts,devSampleBridge.ts,validation.ts}`（新增）、`dashboard/src/utils/desktopBridge.ts`、`dashboard/src/pages/LocalVideoWizard/index.tsx`、`dashboard/src/locales/{zh,en}.json`、`docs/progress/capsule-dialog-b.md`。
- 完成项、接口版本：
  - B1：本机视频向导标题栏新增「对话式制作（模拟）」入口，进入后为左对话、右预览双栏；未给画幅时先追问 9:16 / 16:9 并保留原始简报；全程显示「模拟预览」标识与“不发送网络请求、不消耗积分、不写生产工作区”提示；原向导状态与默认流程不变。
  - B2：点击右侧镜头选中并带入左侧修改上下文；修改按 `expectedRevision` 调 `edit`，成功后旧版快照保留在历史版本并展示 v(n-1)→v(n) 逐镜头对比（仅目标镜头标记已修改）；本地确认状态在修改/重新生成后自动撤销；错误码 `INVALID_INPUT`/`STALE_REVISION`/`SCENE_NOT_FOUND` 与请求失败、无效响应均有明确提示。
  - 桥接与样例：按 v1 在 `desktopBridge.ts` 本地声明类型并仅通过可选 `window.octopCapsuleConversation.invoke` 调用，不直接触达 IPC 通道、不跨构建单元导入 desktop 源码；缺桥时仅开发模式（`import.meta.env.DEV`）加载与 A 契约一致的本地样例桥，正式版显示不可用并可返回原向导。
  - 迟到结果拦截：以当前会话（项目切换即失效）、请求序号与基准版本三项校验，过期响应只提示“已忽略过期响应”，不替换当前预览；`projectKey` 变化时清空选择与当前会话；旧版快照不被原地修改。
- 验证命令、结果、未验项：`cd dashboard && npx tsc -b --force`（及格式化后 `npx tsc -b`）退出码 0；`zh.json`/`en.json` 解析通过且 `capsuleConversation` 键 53/53 一致；ESLint 改动文件 0 error（`LocalVideoWizard/index.tsx` 保留 5 条既有 hooks warning）；仓库 pre-commit 门禁（含前端 `npm run build`）通过。未运行 vitest 定点/全量测试（按 §12.4 本机只执行编译检查，测试交专业机）；未在 Electron 真机运行，未与 A 线 `feature/capsule-dialog-a` 的 `window.octopCapsuleConversation` 真实 preload 联调；未调用真实 LLM/MCP/供应商，无付费调用。
- 阻塞、下一步第一条操作、待另一线配合事项：无阻塞。下一步：A 线在独立集成工作树组合 `feature/capsule-dialog-a` 与本分支，按 §8.1 验证追问、s2 修改、旧版不变、过期响应和缺桥提示。待 A 确认契约一致；本线不自行合并。
- 更新时间：2026-12-24 22:26 +08:00

### 2026-12-25 06:25（北京时间） / §14.1 B 线原创入口对接 / 已完成代码、本地聚焦测试并提交推送，PR #96 待审（未真机联调）

- 负责人：本机 B 线续作；分支 `feature/capsule-dialog-b`；基线 SHA `5203fa6f47a0bedbd9d07982b5586d4198e948fc`（origin/develop，含 PR #92–#95 与 A3–A5 PR #94）；工作树 `C:/workspace/Octop-capsule-b`。
- 已改文件：`dashboard/src/utils/desktopBridge.ts`（新增 `CapsuleCreateBridge` / `window.octopCapsuleCreate` 类型与 `getCapsuleCreateBridge`，独立于 v1 模拟桥与复刻入口）、`dashboard/src/pages/CapsuleCreate/{index.tsx,validation.ts,index.test.tsx,validation.test.ts}`（新增原创视频工作台与校验/测试）、`dashboard/src/pages/LocalVideoWizard/index.tsx`（原工作台新增「原创视频（真实规划）」入口，保留「对话式制作（模拟）」）、`dashboard/src/locales/{zh,en}.json`（新增 `capsuleCreate.*` 双语 111 键，键数 111/111 对齐）。
- 完成项：
  - 按 §14.1 通过 `window.octopCapsuleCreate.invoke(token, request)` 接入 `list / read / quote / confirm / produce / export`；令牌只作为第一参数传入，不进入草稿、页面状态或日志。
  - 原创入口与原模拟入口、参考视频复刻入口完全独立：独立组件与状态、独立恢复指针 `octop.capsule-create.last-project.<account>`、独立镜头选择与提交按钮，不自动重试。
  - 流程：简报（≤4000）+ 画幅 9:16/16:9 + 可选商品素材 → 先报价（展示「即将发送给模型的内容」摘要与 BillingQuoteConfirm 报价卡）→ 用户确认 quoteId 后才调用模型；支持按项目 ID 恢复（list + read）、局部镜头修改报价、生产（需填写并勾选正十进制积分上限）、已完成任务导出 MP4。
  - 商品素材选择（原创入口内）：按商品名/型号关键词筛选、多候选手动选一个主商品、素材多选 1–200 不重复、主图仅允许所选商品 `usage==="scene"` 的 PNG/JPEG/WebP、缺失主图阻止报价、本地预览；无桌面素材库时退回纯文字并明确提示。
  - 错误与边界：`BUSY`、`STALE_REVISION`、`REQUOTE_REQUIRED`、`RECONCILE_REQUIRED`、`TASK_BUDGET_UNAVAILABLE`、`REPAIR_CAPABILITY_MISSING`、`NO_MATCHING_PARENT` 等均映射到本地化提示；存在 unknown 任务或 uncertain 时展示对账提示并禁用修改/生产；切换账号/项目/主商品/素材集合清空旧确认与报价并丢弃迟到响应。
- 验证命令与结果：
  - `cd dashboard && node node_modules/typescript/bin/tsc -b --force` → 退出码 0。
  - `cd dashboard && node node_modules/vitest/vitest.mjs run src/pages/CapsuleCreate/validation.test.ts src/pages/CapsuleCreate/index.test.tsx` → 2 文件 9 项通过（报价→确认调用参数、无桥不可用、失败码本地化、草稿/选择/积分上限/回复解析）。
  - `cd dashboard && node node_modules/vitest/vitest.mjs run src/pages/LocalVideoWizard/index.test.tsx` → 11 项通过（原有向导回归）。
  - ESLint 改动文件 0 error（LocalVideoWizard 仅保留 5 条既有 hooks warning）。
- 未验证项 / 阻塞：
  - 实现提交 `f4231eef` 已推送至 `origin/feature/capsule-dialog-b`；PR #96（https://github.com/zhuimeng2026-hub/Octop-electron/pull/96）待审，未合并。
  - 未在 Electron 真机/真实账号/真实计费联调；未发起真实付费调用；打包版累计预算合约仍阻断真实生产（A 端返回 `TASK_BUDGET_UNAVAILABLE`）。
  - §13.5 的 B-L1/B-L2（旧模拟对话页接入 `localLibrary.capsuleDraft` 与选品 UI）本轮未改；本轮选品 UI 仅服务 §14.1 原创入口。
  - 未运行 dashboard 全量 vitest 或构建产物；本机仅执行上述聚焦检查。
- 下一步第一条操作：等待 PR #96 审核；随后在真实桌面端做原创入口报价/确认/恢复冒烟。
- 更新时间：2026-12-25 06:25 +08:00

### 2026-12-25 07:00（北京时间） / §13.5 B-L1/B-L2 MVP-A 最小闭环（素材库上下文带入模拟对话）/ 已完成代码、聚焦测试与进度回写（随本分支提交推送，未真机联调）

- 负责人：本机 B 线续作；分支 `feature/capsule-dialog-b`；基线 SHA `5203fa6f47a0bedbd9d07982b5586d4198e948fc`；工作树 `C:/workspace/Octop-capsule-b`。
- 已改文件：`dashboard/src/api/localLibrary.ts`（新增 `capsuleDraft(request, productId, assetIds)` 与 `CapsuleLibraryProduct/Asset/Context/ErrorCode/Reply` 类型；载荷精确三键 `request/productId/assetIds`）、`dashboard/src/pages/CapsuleConversation/validation.ts`（新增 `isCapsuleLibraryContext` 白名单校验）、`dashboard/src/pages/CapsuleConversation/index.tsx`（props 增加 `productId/assetIds`；上下文提示条；draft/edit 请求分流到 `capsuleDraft`；新错误码本地化；`libraryContext` 状态随 projectKey 变化清空）、`dashboard/src/pages/LocalVideoWizard/index.tsx`（记录显式选择 `libraryTouched` 并持久化；带入选中的 `productId/assetIds`，`projectKey` 追加素材集合）、`dashboard/src/locales/{zh,en}.json`（`capsuleConversation` 新增 17 键，70/70 对齐）；新增 `dashboard/src/pages/CapsuleConversation/{index.test.tsx,validation.test.ts}`、扩展 `dashboard/src/api/localLibrary.test.ts`。
- 完成项（MVP-A）：
  - 新增 `localLibrary.capsuleDraft(request, productId, assetIds)`，沿用 `call()` 的 token 注入与 `LocalLibraryBridgeError` 错误码映射；只通过桌面 `octopDesktopLibrary.request("capsuleDraft", token, payload)` 调用，不触碰 desktop 主进程与 IPC。
  - 向导只有在用户显式选择过商品或素材（`libraryTouched`）时才把 `productId/assetIds` 带进对话页；初始自动填充（`prods[0]` 与全部素材）不算显式选择。
  - 对话页在「有商品 + 素材 1..200 去重 + 桌面素材库可用」时进入素材库模式：draft/edit 走 `capsuleDraft`；否则保持原 v1 模拟桥不变。展示「素材库上下文（模拟）」提示条：未生成前显示带入数量与「素材仅以摘要文本带入、图片不会发送给模型」，生成后显示商品名/型号/卖点与每个素材的用途或描述（缺用途与描述时标注）。若显式选了商品但无素材，提示按纯文本生成。
  - 错误码映射：`INVALID_INPUT/STALE_REVISION/SCENE_NOT_FOUND/PRODUCT_NOT_FOUND/ASSET_NOT_FOUND/ASSET_NOT_OWNED/ASSET_LIMIT_EXCEEDED/LIBRARY_UNAVAILABLE/AUTH_REQUIRED/LOCAL_LIBRARY_UNAVAILABLE`；同时捕获 `LocalLibraryBridgeError`。
  - 切换商品或素材集合 → 向导生成的 `projectKey` 变化 → 复用现有会话重置（清空草稿/确认/上下文/选择）与 `sessionRef/seqRef` 迟到响应丢弃。
  - 未做（MVP-A 范围外）：对话页内的选品筛选/弹窗、缩略图预览、跨商品重确认提示、200 上限的额外 UI 提示；真实图片透传与真实模型调用。
- 验证命令与结果：
  - `cd dashboard && node node_modules/typescript/bin/tsc -b --force` → 退出码 0。
  - `node node_modules/vitest/vitest.mjs run src/api/localLibrary.test.ts src/pages/CapsuleConversation/validation.test.ts src/pages/CapsuleConversation/index.test.tsx src/pages/LocalVideoWizard/index.test.tsx` → 4 文件 24 项通过。
  - ESLint 改动文件 0 error（`LocalVideoWizard/index.tsx` 仍只有 5 条既有 hooks warning）；`capsuleConversation` 语言包 zh/en 70/70 一致。
- 未验证项 / 阻塞：未在 Electron 真机/真实账号素材库联调；未验证真实桌面端 `octopDesktopLibrary.request("capsuleDraft", ...)`（A 端实现已读并按其契约编写，A 端首镜头描述截断 2000 字符合现有 2016 上限校验）；未跑 dashboard 全量 vitest 或构建；无阻塞。
- 下一步第一条操作：本次提交推送后更新 PR #96，等待审核并安排桌面端真机冒烟。
- 更新时间：2026-12-25 07:00 +08:00
