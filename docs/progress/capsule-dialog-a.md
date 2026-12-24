# Capsule Dialog A 进度

> 状态：A1 已完成；A2 IPC/preload 接线由主线负责人处理。
> 日期：2026-12-24（北京时间）

- 负责人：Luna A（台式机）
- 分支：feature/capsule-dialog-a
- 基线：develop，包含实施单 §12 的提交 6d4313dcb4b9ccbb31c6aff180570225cb2b47e1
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
- 验证：未运行测试或编译，按用户要求仅推送源码；测试文件已写入，待主线负责人按仓库策略运行 focused checks。
- 下一步：A2 注册 IPC/preload 入口（由主线负责人）；A 线保持不改 dashboard、旧计费开关、供应商配置。
- 阻塞：无。
