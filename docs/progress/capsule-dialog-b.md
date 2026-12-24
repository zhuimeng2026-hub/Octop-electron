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
