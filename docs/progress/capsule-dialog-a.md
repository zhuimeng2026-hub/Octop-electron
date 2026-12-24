# Capsule Dialog A 进度

> 状态：A0 已认领；首轮 A1 待实现。
> 日期：2026-12-24（北京时间）

- 负责人：Luna A（台式机）
- 分支：feature/capsule-dialog-a
- 基线：develop，已读取包含实施单 §12 的基线提交 6d4313dcb4b9ccbb31c6aff180570225cb2b47e1
- 代码提交：尚无（本笔为 A0 认领）
- 允许路径：desktop/src/shared/capsule-conversation.ts、desktop/src/main/video/capsule-conversation*.ts、本进度文件
- A0 完成：已建立独立分支；只认领 A 线；不改 dashboard、旧计费开关、供应商配置；首轮不发网络请求、不消耗积分、不写生产工作区。
- 验证：未运行测试，符合执行单要求。
- 下一步：A1 新增共享 RequestV1/ReplyV1/Draft/Shot 类型、通道常量和无状态纯函数实现；随后补针对性测试并推送断点。
- 阻塞：无。A2 IPC/preload 接线与整包编译由主线负责人处理。

