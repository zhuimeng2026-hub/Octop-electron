# Capsule Dialog A 进度

> 状态：首轮 A0–A2 完成，等待华为笔记本 B 线联调。
> 日期：2026-12-24（北京时间）

- 负责人：Luna A（台式机）
- 分支：feature/capsule-dialog-a
- 基线：develop，包含实施单 §12 的提交 4ca25fd7f2baa565e248947c62d6f998a6a2dfdc
- A0 认领提交：240e4de29ccffd156ef856ec3fe17df3105f2d24
- A1 共享契约提交：ffd7ea1f47212888c589f020d88e5ca0010f1a72
- A1 纯函数实现提交：b99ccac1f6a3d64561de4336fd9b83b9f69fa5e4
- A1 针对性测试源码提交：b2c94ddcba3e5da5087049c0673b90b6fd198b7e
- 已改文件：
  - desktop/src/shared/capsule-conversation.ts
  - desktop/src/main/video/capsule-conversation.ts
  - desktop/src/main/video/capsule-conversation.test.ts
  - docs/progress/capsule-dialog-a.md
- A1 完成：导出 CAPSULE_CONVERSATION_CHANNEL、RequestV1、ReplyV1、Draft、Shot；实现严格对象键/类型/范围/版本/镜头校验；纯函数只返回模拟分镜或局部改镜头结果，不发网络请求、不消耗积分、不写生产工作区；旧 Draft 不被修改。
- 验证：未运行测试或编译，当时仅推送源码；测试文件已写入，待主线负责人按仓库策略运行 focused checks。
- 下一步：A2 注册 IPC/preload 入口（由主线负责人）；A 线保持不改 dashboard、旧计费开关、供应商配置。
- 阻塞：无。


### 2026-12-24（北京时间） / A2 / 已完成，待双机联调

- 台式机 A，分支 `feature/capsule-dialog-a`，基线见上。A2 代码 f478588cde818197ca9e89c483411b2279294992。
- 在 `desktop/src/main/index.ts` 校验发送窗口来源和主框架，注册固定通道。在 `desktop/src/preload/index.ts` 仅暴露 `window.octopCapsuleConversation.invoke`。修正长简报生成后无法编辑的问题，并补边界用例。
- v1 仅生成模拟草稿。简报最长 2000 个 UTF-16 单元，修改文本最长 500，输入去掉首尾空白。画幅 9:16 或 16:9。固定 s1、s2、s3，每镜 5 秒，描述为“简报（镜头 1）”等。修改只替换目标描述。旧版本和迟到结果由 B 在当前会话中管理。
- 验证：在隔离目录按远端基线同步 desktop/src，复用本机依赖，执行 `tsc --noEmit --pretty false` 返回 0。已核对提交范围。尚未运行测试套件、Electron 真机、前端联调或真实 LLM/MCP，没有付费调用。
- 断点：先检查 B 分支的 `docs/progress/capsule-dialog-b.md`。B2 就绪后在独立集成工作树组合两条线，按方案 §8.1 验证追问、s2 修改、旧版不变、过期响应和缺桥提示。记录结果后再评审合并，不自动进入付费生产。
