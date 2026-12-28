# Capsule Dialog 集成联调进度

> 状态：§8.1 文本首窗联调完成（模拟预览，已通过临时跨线联调测试）；未做 Electron 真机 IPC 与 §13.5 素材联调。
> 日期：2026-12-25 06:00（北京时间）

### 2026-12-25 06:00（北京时间） / 集成联调 / 已完成（§8.1 文本首窗）

- 负责人：主线（本机集成工作树，代 A 线执行合流联调）
- 工作树：`D:/Octop-electron-capsule-integration`
- 分支：`feature/capsule-dialog-integration`
- 基线 SHA：`github/develop` `8f11cd931a922d029aadb093695d9344bf5361a9`（Merge PR #93，已包含 A 线 PR #92 合并提交 `bd0b11c6`、B 线修复提交 `bd377b47` 与 B 线 PR #93）
- 合并情况：A 线 `feature/capsule-dialog-a` 已由 PR #92 合并进 develop；B 线 `feature/capsule-dialog-b` 先修复审查发现（F2 修改失败时保留输入、F3 版本对比/历史标点移入 locale，提交 `bd377b47`），再经 PR #93 合并。集成工作树直接从 `8f11cd93` 建立，两条线代码已在同一基线中，无额外合并冲突，不重复创建合并提交。
- 已改文件（本记录）：`docs/progress/capsule-dialog-integration.md`
- 联调方式：在 Vitest/jsdom 中通过可选 `window.octopCapsuleConversation.invoke` 把 B 页面（`dashboard/src/pages/CapsuleConversation/index.tsx`、`adapter.ts`）接到 A 线真实 `runCapsuleConversation` 处理函数；临时测试文件 `dashboard/src/pages/CapsuleConversation/__integration__.test.tsx` 不提交（仅验证期跨构建单元导入 A 源码，产品代码不跨构建单元导入），验证后已删除。非 Electron 真机、非真实 preload IPC。
- 验证命令与结果（均在集成工作树执行）：
  - `desktop/src`：`node node_modules/typescript/bin/tsc --noEmit --pretty false` → 退出码 0
  - `desktop/src`：`node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/video/capsule-conversation.test.ts main/video/capsule-conversation-library.test.ts` → 10 tests / 10 pass
  - `dashboard`：`npx tsc -b --force` → 退出码 0
  - `dashboard`：`npx vitest run src/pages/LocalVideoWizard/index.test.tsx src/components/CapsuleStoryboardPanel.test.tsx src/components/CapsuleAgentPanel.test.tsx src/components/CapsuleEditDialog.test.tsx` → 4 files / 30 tests pass
  - `dashboard`：`npx vitest run src/pages/CapsuleConversation/__integration__.test.tsx` → 1 file / 4 tests pass
- §8.1 对照：
  1. 契约与样例：A 共享类型/preload 与 B 本地声明一致；B 仅通过可选 `window.octopCapsuleConversation.invoke` 调用；开发模式样例桥与 A 真实回复逐字段相等；生产无桥不加载样例。
  2. 主流程：输入「做一个 15 秒城市通勤短片」→ 文字发送仅收到简报，不调用桥；回答「9:16 竖屏」后调用 `draft`（brief 保留原始简报）并展示 s1/s2/s3 三个镜头；确认当前分镜后点选 s2 输入「改成雨天」，发送 `edit`（`expectedRevision=1`、`sceneId="s2"`、`text="改成雨天"`），返回 `revision=2`：仅 s2 描述变为「改成雨天」，s1/s3 保持「（镜头 1）」「（镜头 3）」；出现「版本 2」标签与「版本对比：v1 → v2」；旧版快照仍可查看；旧确认失效（不再显示「已确认（本地）」，确认按钮可再次点击）；无导出/付费/支付/立即生成按钮。
  3. 迟到事件：切换 `projectKey` 后清空当前会话、选择与简报输入；旧项目迟到的 edit 回复不替换当前预览（预览占位仍在、无「版本 2」、无 s2 选择按钮）。
  4. 缺桥：生产模式无桥显示「对话式工作台不可用」并可点「返回原向导」触发 `onExit`；开发模式加载与 A 一致的样例；全程显示「模拟预览」标识与“不发送网络请求、不消耗积分、不写生产工作区”提示。
  5. 旧入口：`CapsuleAgentPanel`、`CapsuleEditDialog`、`CapsuleStoryboardPanel`、`LocalVideoWizard` 既有测试 30/30 通过；未改 `dashboard/src/api/capHandoff.ts`，未新增绕过主进程直接提交生产任务的路径。
- 真实或模拟：仅模拟预览。未发网络请求、未调用 LLM/MCP/供应商、未扣积分、未写生产工作区。
- 偏离说明：B 未复用 `CapsuleStoryboardPanel.tsx`（该组件只接受真实 `appId/workspaceDir` 读取工作区文件，与首轮内存 Draft 不兼容），改为页内自绘镜头列表；旧编辑提案入口仍可用。
- 未验证项 / 阻塞：
  - §13.5 的 B-L1/B-L2（`localLibrary.capsuleDraft` 与选品/素材 UI）B 线尚未实现；A 线 A-L1/A-L2 已在 develop。属后续素材窗口范围，不阻断本次 §12/§8.1 文本首窗。
  - 未在 Electron 真机验证真实 preload 暴露与 IPC 通道 `octop:capsule-conversation:v1` 端到端（窗口来源校验、渲染进程调用）。
  - 未验证重启恢复（A3）、真实规划/计费/生产/导出。
- 下一步第一条操作：合并本联调记录；安排 Electron 真机 IPC 冒烟（需 A 线接线确认）；B 线启动 §13.5 B-L1/B-L2 并与 A-L1/A-L2 联调。
- 更新时间：2026-12-25 06:00 +08:00
