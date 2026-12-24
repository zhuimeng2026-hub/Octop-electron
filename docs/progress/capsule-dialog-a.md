# Capsule Dialog A 进度

> 状态：A0–A2、A-L1、A-L2 已通过桌面类型检查，待 B 线接入与联调。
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


### 2026-12-24（北京时间） / A-L1 / 已完成

- 设计基线：develop 设计修订提交 361eec0468313567a2c71ec3d4644674e00783f0；A 线继续基于 feature/capsule-dialog-a，不合并 PR #92。
- 共享契约提交：bba5fbc4aa599de0750cd659cc14411062c5f3ef（CapsuleLibraryRequest、LibraryReplyV1、商品/素材 context；保留 STALE_REVISION/SCENE_NOT_FOUND）。
- 主进程 orchestration 提交：a517fd4c983fac10a9b384b96127c34bbffd311c，后续校正提交 e7d64942f7916e1ca75a4b25dd4fa47526053842。
- library bridge action 提交：99b761dd8f4daa6857825ae5cf33f75f5f51621e（仅增加同名 capsuleDraft case，复用 owner/token/store.init 校验）。
- 测试源码提交：5d512057137407a2360fdaff53ef1e907c2be9d4，后续断言修正提交 a07c50ca8432af96e66b3eeb1ef3325498ddfff4。
- L1 行为：复用 listProducts/productAssets/pathFor；只接受真实 productId/assetIds；1..200 素材且去重；主进程核对素材 productId、所有权和文件存在性；成功返回仅 metadata context，不泄露路径/storedName/token；调用既有 runCapsuleConversation，分镜保持 simulation=true。
- L2 行为：保留原 brief；仅在 draft 首镜头前置截断摘要；edit 保持原函数错误码和局部修改；非法内层请求先由 runCapsuleConversation 校验；201 个素材返回 ASSET_LIMIT_EXCEEDED。
- 验证：当时尚未运行测试或 tsc；测试源码覆盖缺素材/越权、路径泄漏、局部编辑、非法内层请求、长简报和 201 上限。
- 下一步：等待主线负责人在隔离目录 tsc；B 线独立实现 localLibrary.capsuleDraft 与选品 UI；A5/B5 才能处理真实图片透传。


### 2026-12-24（北京时间） / A-L2 复核完成

- 台式机 A，`feature/capsule-dialog-a`。实施说明以 develop 提交 03967743 第 13 节为准。代码断点 `8e1683a66da6d5bbbbdd90c24d7adf9f6adfebe2`，修正了错误码换行、商品摘要断言及未使用导入。
- 在隔离的 desktop/src 按远端分支同步源文件，`tsc --noEmit --pretty false` 退出码 0。未执行测试套件，未验证真实账号、文件、Electron 交互或模型生成。
- 接手先读 B 线进度，检查是否已接入 §13.5。用真实账号从本机商品库选一个商品及两份素材，确认首镜摘要、原简报和 revision；重做 s2 后核验其他镜头不变。再核对文件已删、切换账号、歧义选品、跨商品素材与旧响应。无素材的纯文本仍走 §12。
- 尚未自动合并。当前只读取商品元数据及验证本地文件存在，未传图片给生成模型，未付费。
### 2026-12-25 / A3 / 原创视频分支

- 基线 bd0b11c6，分支 feature/capsule-create-a3-a5，分工见实施方案 §14。
- 新增独立 v2 桥、已有模型计费流程接线、原创项目隔离、报价确认、分镜校验及历史恢复。主进程只接受原创字段，拒绝外部工作区和拆解数据。
- 隔离目录 tsc --noEmit 通过。规划器与持久化 6 个用例通过，使用模拟计费响应。未使用真实账号、真实积分。下一步 A4、A5 接入生产，打包模式保持付费阻断。

### 2026-12-25 / A4 / 生产和候选版本

- A3 提交 45b44f28。原创 v2 使用独立的受管 stdio 进程和任务预算，不读取或关闭复刻编辑器的会话。生产和导出按真实项目记录选取成片，不能从页面传工作区。
- 本阶段已接入锁定分镜、工具参数检查、按版本去重、未知状态阻断、成片路径和分镜摘要核对、MP4 文件头、独立候选目录及另存为。上游 repair_scene 暂无主图和横屏参数，因此只允许普通竖屏片局部重做。已成片但父版缺片段时保留原片并提示缺口。
- tsc --noEmit 通过，12 个新增用例通过，包含模拟 MCP 生产、局部重做后合成与超时。未执行真实收费任务，缺打包版累计预算合约。下一步 A5 用临时本机库检查主图传递和程序边界。

### 2026-12-25 / A5 / 原创商品主图与复刻隔离

- A4 提交 a63c4c67。主图必须是选中商品的 scene 用途 PNG、JPEG、WebP 之一，重查本机文件与内容摘要。锁定分镜携带 job ID 和一张主图，验收时对照上游工作区中的复制件内容。其余选中素材仅提供元数据。原创工作区排除在原有复刻工作区发现与通用编辑入口之外。
- 验证为 desktop/src 下 tsc --noEmit 和 Node 定向测试 27/27（在内存转译 TypeScript 后运行 capsule-create*、capsule-conversation*、capsule-workspaces 的 .test.ts）。真实临时库和图片，模拟模型、MCP 与计费响应。未跑真实外部任务和 Electron 界面。
- 恢复时先检查 A 分支与 develop 的差异。B 对照 §14.1 接入新桥。正式验证先用真实账号报价，再确认一次低预算任务，核查供应商是否采用主图、成片完整播放和工作区隔离。未知结果需按返回任务号查账，当前无自动解锁或自动重付。禁止以开发环境测试替代打包版累计预算验收。
