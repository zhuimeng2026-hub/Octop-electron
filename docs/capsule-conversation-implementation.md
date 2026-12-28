# 文字对话与视频工作台一体化实施方案

> 状态：活文档，核心链路已实现（§15 真实 LLM 端到端、§16 对话式出片与视频模型切换 MVP、§16.5 文生图图片模式）。最新核实日期为 2026-12-28。尚未完成真实付费视频验收。

## 1. 基线、范围与不做什么

### 1.1 已核实基线

方案基于 `zhuimeng2026-hub/Octop-electron` 的 `develop` 提交 `3f956244a79cf9b016e170ac3b3195123629c47b`。实施时从最新 develop 建独立工作树，记录实际基线。本机未提交改动不作为已发布能力。

已存在、可复用的职责（只列已在工作树找到的文件，不宣称其行为已满足新需求）：

| 区域 | 已有文件/入口 | 复用边界 |
|---|---|---|
| Electron 视频主进程 | `desktop/src/main/video/types.ts`、`job-store.ts`、`job-manager.ts`、`bridge-ipc.ts` | 复用作业持久化、单任务占用、结果导出和恢复基础；新功能不得绕开主进程权限检查 |
| 外部应用/MCP | `desktop/src/main/external-apps/capsule-agent.ts`、`capsule-agent-llm.ts`、`capsule-cinema-client.ts`、`mcp-client.ts` | 复用“先计划、再用户确认、再执行”的边界；不得让模型直接调用付费工具 |
| 工作区/局部重做 | `capsule-workspaces.ts`、`capsule-shots.ts`、`capsule-change-cards.ts`、`capsule-remake-project.ts` | 复用 workspace 与 shot 发现、变更卡和版本隔离；输入必须落在被允许的工作区树内 |
| IPC / preload | `desktop/src/main/video/bridge-ipc.ts`、`desktop/src/preload/video.ts`、`desktop/src/shared/ipc-contract.ts` | 增加受约束的 typed channel，不暴露任意命令执行 |
| Dashboard API/UI | `dashboard/src/api/capsuleCinema.ts`、Capsule 相关组件、`dashboard/src/locales/{zh,en}.json` | 复用已有对话面板、预览阶段、变更卡、版本列表和 i18n 约定；所有请求仍经 `/api` 或 preload bridge |
| 现有文档约束 | `docs/design/video-production-workbench/PRD.md`、`docs/design/desktop-video-bridge-contract.md`、`docs/capsule-edit-loop-2026-12-10.md` | 四个产品阶段仍是 canonical；本方案不是第五阶段，也不改变既有桥接 action/state/error contract |

### 1.2 目标

用户在一个工作台中用左侧对话逐步确认需求、分镜版本、成本和成片，用右侧预览查看文字、商品图片、参考视频复刻和分镜/成片；用户可以点选镜头，再用对话局部重做、合成、导出。模型只产出受约束意图和计划，Electron 主进程执行白名单动作并维护状态、授权和计费结果。

文字生成、商品图注入、参考视频复刻共用一个项目/版本/工作区模型；原向导和微短剧继续作为入口或特化流程，不被替换。产品阶段仍严格映射既有 `docs/design/video-production-workbench/PRD.md §2`：产品与素材 → 营销方案 → 分镜生产 → 输出交付；本方案的对话状态机是执行别名，**不得取代、改名或扩展这四个 canonical 阶段**。

### 1.3 明确不做

- 不凭空定义或声称已有 HTTP/MCP 字段；外部 studio、rea-video、provider 的实际 schema 以探测结果和其仓库实现为准。
- 不把一次 `reserveCapable`、额度窗口或渲染等待时长当成累计任务预算或运行时长。
- 不在模型输出中放入可直接执行的 shell、任意路径、任意 MCP tool 名或价格；不允许模型绕过主进程授权。
- 不把“模拟预览”描述为真实生图、生视频或已跑通的成片。
- 不顺手修改 `octop-harness`、`octop-gateway`、`rea-video` 或外部服务；外部能力缺口记录为阻塞项。

## 2. 用户流程与状态机

### 2.1 双栏工作台

左栏是会话、澄清问题、报价/授权、执行进度与错误；右栏是当前版本的素材、分镜、镜头预览、成片和版本对比。点选右侧镜头会把 `project/version/scene` 上下文带入下一条对话，不能仅靠自然语言猜镜头。

流程顺序固定为：

1. 收集目标、平台/比例、时长、商品和参考素材；缺字段时提问。
2. 生成分镜草案（可标记模拟/真实），用户确认或要求局部修改。
3. 产生版本化报价：按版本和动作列出 provider、预计费用、免费/付费、未知项；用户授权后才进入付费动作。
4. 生成或复刻镜头，展示逐镜头状态和中间结果。
5. 组合成片，用户确认版本后导出；导出不得改变已确认版本。

状态机（持久化状态名应与已有 bridge contract 对齐；新增状态先在 contract 中注册）：

```mermaid
stateDiagram-v2
    [*] --> collecting
    collecting --> storyboard_draft: 澄清完成
    storyboard_draft --> awaiting_confirmation: 展示分镜
    awaiting_confirmation --> quoted: 用户请求执行
    quoted --> awaiting_authorization: 已知付费或有强制上限
    quoted --> blocked_unknown_cost: 未知费用且无可执行上限
    quoted --> executing: 全部免费且确认
    awaiting_authorization --> executing: 用户明确授权且报价仍有效
    executing --> scene_review: 镜头结果可预览
    scene_review --> quoted: 局部重做/合成/重试先回报价
    scene_review --> assembling: 已通过报价检查
    executing --> reconciliation: 外部结果未知
    reconciliation --> scene_review: 对账确认成功
    reconciliation --> quoted: 对账确认失败并需重做
    assembling --> final_review: 合成完成
    final_review --> exported: 用户导出
    executing --> recoverable_failure: 可恢复失败
    recoverable_failure --> quoted: 重试或更换能力前重新报价
    assembling --> reconciliation: 合成结果未知
    executing --> final_review: 整片文件已验证
```

### 2.2 意图类型

模型只允许输出以下结构化意图（示例为类型形状，不是承诺已有 API）：

```ts
type CapsuleIntent =
  | { kind: "clarify"; questions: string[] }
  | { kind: "draft_storyboard"; brief: string; sourceAssetIds: string[] }
  | { kind: "edit_scene"; versionId: string; sceneId: string; patch: ScenePatch }
  | { kind: "quote"; versionId: string; action: "scene" | "assemble" | "export" }
  | { kind: "produce"; versionId: string; sceneIds: string[] }
  | { kind: "assemble"; versionId: string }
  | { kind: "export"; versionId: string; target: ExportTarget };
```

主进程必须对 `kind`、ID、路径、素材类型、能力、版本、授权和报价再次校验；拒绝多余字段、未知动作和不在白名单内的工具。模型不得返回 `workspace_dir`、URL、命令行或 provider token。

## 3. 主进程、IPC、preload 与 Dashboard 职责

### 3.1 Electron 主进程

新增一个小型 `capsule-conversation` orchestration 层（具体文件名待现有目录审阅后确定），只负责：

- 把模型输出解析为受限意图，调用真实能力探测器，再生成可展示计划；
- 维护 `projectId/versionId/conversationId/jobId` 关联和单项目并发；
- 执行白名单计划：分镜准备、produce、repair、reassemble、导出；
- 在执行前做授权和报价绑定，在执行中记录不可抵赖的请求幂等键；
- 向 renderer 推送可恢复事件，重启后从持久化记录重建状态。

主进程不得承担业务文案翻译，不得把未验证的外部响应当成功，不得直接信任 renderer 传入的用户/所有者 ID。

### 3.2 IPC 与 preload

只增加 typed request/response/event；建议最小形状：

```ts
type CapsuleConversationRequest =
  | { op: "send_message"; conversationId: string; text: string; context?: SelectionContext }
  | { op: "confirm_plan"; planId: string; authorizationId?: string }
  | { op: "retry"; operationId: string }
  | { op: "cancel"; operationId: string }
  | { op: "export"; versionId: string; target: ExportTarget };

type CapsuleConversationEvent = {
  conversationId: string;
  projectId: string;
  versionId?: string;
  operationId?: string;
  state: string;
  payload: unknown;
  observedAt: string;
};
```

字段最终必须与仓库已有 `ipc-contract.ts` 的命名和错误码合并，不能另起第二套状态。preload 只暴露上述函数和只读订阅；不得暴露 `ipcRenderer.send`、任意 URL fetch 或 filesystem。

### 3.3 Dashboard

Dashboard 只做布局、输入、选择、预览和状态展示：

- 左侧会话组件显示澄清、计划、报价、授权、进度和失败恢复按钮。
- 右侧预览根据 `versionId` 显示素材、分镜、镜头候选、模拟/真实标记、局部重做前后对比、成片和导出。
- API wrapper / bridge adapter 统一处理错误码；组件不得直接 fetch、读本地路径或猜测能力。
- 所有新文案同步 `zh` 与 `en`；服务器拥有的工具名/错误码遵循现有 i18n 规则。

## 4. MCP 与外部能力门槛

### 4.1 produce_video

上游 `capsule-cinema` 的 `lib/src/mcp_server/tools.py` 接受非空字符串 `requirements`。以下是两次调用的伪代码。项目 ID、版本、授权记录留在 Octop。首次调用前也要通过第 6 节的预算检查。

```text
produce_video(
  requirements="制作一条城市通勤主题的竖屏视频，分三个镜头",
  target_duration=15, aspect_ratio="9:16", storyboard_only=true
)
```

`storyboard_only=true` 只允许生成/校验分镜预览，必须明确标为模拟或 planning-only，不能声称产生真实成片；真实执行必须有可验证的 storyboard、能力、授权、成本绑定和结果文件。若实际 schema 不是上述形状，必须以探测到的 schema 为准，文档只记录转换器，不编造兼容字段。

真实成片是第二次具名请求，必须再次经过报价/授权和能力检查；不能把第一次分镜规划当成必然免费：

```text
produce_video(
  requirements="按确认的三个镜头制作城市通勤竖屏视频",
  target_duration=15, aspect_ratio="9:16", storyboard_only=false,
  storyboard_path="<主进程校验并解析出的本机绝对 JSON 路径>"
)
```

第一次分镜规划本身也可能计费；只有探测到明确免费能力并在报价中记录为 0，才能按免费路径执行。上面字段名是适配器示例，最终必须由真实 MCP schema 验证，不能直接宣称现有工具已经接受它们。

### 4.2 repair_scene / reassemble_workspace

局部重做调用 `repair_scene` 时必须绑定 `workspace/version/scene`，结果写入新版本或新候选，不覆盖用户已确认版本。合成调用 `reassemble_workspace` 时必须校验所有输入镜头属于同一 workspace/version，且 storyboard 与素材清单 hash 一致。

### 4.3 分镜转换与真实商品素材

- 分镜格式转换器必须是显式、可测试、带 schema/version 的纯函数；转换前后执行必填字段、时间轴、镜头 ID、素材引用和未知字段策略校验。
- 商品图片只有在真实文件/资产 ID 已上传、可读、类型和所有权验证后才能注入。占位图、文本 URL、未验证的模型描述不得作为“已使用商品素材”。
- 参考视频复刻必须先探测 rea-video 的真实能力、输入格式、版本和工作区限制；没有能力时只能展示缺口，不能用模拟结果冒充复刻。
- `rea-video` 的拆解/交接必须记录：输入资产、分析版本、输出 storyboard/素材清单、交接 workspace、失败原因和可回退点；外部改造不在本仓库实施范围。已知上游风险必须保留在验收门槛：`tools.py` 对 `produce_video` 的 `output_dir` 解析后未传入 `run_video.py`，因此必须以外部返回值和核实到的实际工作区为准，不能把请求中的 output_dir 当作产物位置。
- 商品图能力存在明确的跨仓差异：上游 `scripts/run_video.py` 已有 `--user_reference_images` JSON 列表，但 MCP `produce_video` 当前没有该参数，且 `tools.py` 未透传。Octop 不得绕过 MCP 直接塞参数；如确需支持，必须在独立的 `capsule-cinema` 仓增加可选参数、验证模型实际收到图片并先发布该能力，再在本仓库做能力探测和适配。

## 5. 版本、持久化、恢复与并发

### 5.1 版本隔离

项目包含不可变的 `version` 快照；每次分镜修改、局部重做、合成和报价都产生新的 operation/version reference。`confirmed`、`candidate`、`rendered`、`exported` 必须可区分。任何修复都不能静默修改已导出版本。

### 5.2 持久化

复用现有按 owner/server 隔离的 `VideoJobStore` 约束；会话记录建议保存到项目工作区的受保护系统目录（最终位置服从现有工作区约定），至少记录：

`conversationId/projectId/versionId`、输入消息、结构化意图、计划、schema hash、能力快照、报价快照、授权状态、幂等键、operation 状态、外部 job id、结果路径/资产 ID、错误码、时间戳和父版本。

恢复时：加载最后一个事件和版本；将 `preparing/downloading/rendering/saving` 等中断状态转为现有可恢复失败语义；未知外部结果标为 `unknown`，要求查询/人工确认，绝不能自动重新付费。

### 5.3 并发

- 同一项目同一版本最多一个付费生成/合成操作；不同项目可并发，但仍服从现有 render slot/provider 限制。
- 同一幂等键重试返回原 operation，不重复 reserve/charge。
- cancel 只改变本地意图；外部取消是否成功必须由真实 API 结果证明。
- 双击确认、重启恢复、网络超时和重复事件必须是幂等的；事件按序号或版本号去重。

## 6. 计费、报价与授权

报价必须绑定 `projectId + versionId + operation fingerprint + provider capability snapshot + expiresAt`，展示单项和总计，并区分免费、已知价格、未知价格和不可用。用户授权必须明确到该版本和动作；计划变化、素材变化、能力变化或报价过期后必须重新报价。

执行前保存 reserve/charge 请求幂等键；执行后只在得到明确成功或明确失败时结算。网络超时、进程崩溃、provider 返回未知状态均为 `unknown`：先查询原 operation，查询不到时进入人工对账/恢复，禁止重付。额度窗口只用于“是否允许发起/上限”判断，绝不等同运行时长或累计任务预算。

发布阻塞：远端基线已核实 `desktop/src/main/index.ts` 的 `envForEntry` 在无 `taskBudget` 时不打开模型，打包态明确禁用付费工具 adaptor；现有单次 `reserveCapable` 也不是累计任务预算。已有 `TaskBudgetAck` 仅能作为 `taskId`、`maxCredits` 字符串和 `confirmed: true` 的确认回执，不能推导运行时长或累计额度。除非这些点得到代码/配置/外部服务的正式解决与验证，本方案不能宣称付费端到端可用。

## 7. 真实能力探测与模拟边界

启动工作台和每个执行前都要探测：studio/rea-video 版本、MCP tool 名与 schema、provider、工作区可写性、素材存在性、渲染 runtime、登录/授权、报价能力和取消/查询能力。探测结果有时间戳和来源，展示给用户。

模拟路径只使用固定 fixture，并在 UI、事件和日志中带 `simulation=true`；真实分镜调用标记为 planning-only，不属于模拟，也不代表成片。真实路径必须有外部响应、产物存在且非空、格式校验通过、版本 hash 匹配。验收报告必须分别写“模拟通过”和“真实未验证/已验证”，不得把前者升级成后者。

## 8. 交付切片与粗估

以下是单 Luna 的有效开发小时粗估，不含外部服务改造、凭证配置、排队和等待；额度窗口不等同运行时长：

| 切片 | 估时 | 交付边界 |
|---|---:|---|
| 首窗：文字对话 → 分镜预览 | 3–5h | 左右栏、受限意图、版本草案、storyboard-only；模拟/真实明确标注 |
| 成片计费与授权 | 6–10h | 报价绑定版本、幂等、未知结果不重付；受远端 `taskBudget`/付费 adaptor 阻塞影响 |
| 局部重做与恢复 | 4–7h | 点选镜头、repair/reassemble 适配、版本隔离、重启恢复和并发 |
| 商品图与复刻 | 6–10h | 商品素材真实注入门槛、能力探测、rea-video 拆解交接 |
| 双机联调 | 3–6h | IPC/preload/dashboard/i18n、模拟与真实分流、验收矩阵 |
| 合计 | **22–38h** | 不含外部服务改造和等待 |

依赖顺序：先固定类型/状态/错误码与能力探测 → 首窗模拟分镜 → 主进程白名单和持久化 → 计费授权 → 局部重做/恢复 → 商品素材/复刻 → 双机真实联调。任何切片都不得绕过前一切片的 contract。

### 8.1 首个五小时窗口的验收样例

1. A 线先交付共享契约及固定样例。B 线用样例开发。仅 A 线编辑 `desktop/src/shared/ipc-contract.ts` 和 preload，B 线负责 `dashboard/src/utils/desktopBridge.ts` 及页面适配。
2. 用户输入“做一个 15 秒城市通勤短片”，回答画幅追问后展示 3 个镜头。点选第 2 镜并输入“改成雨天”，仅第 2 镜发生变化，旧版仍可查看，旧确认失效。收到旧版本的迟到事件时不替换当前预览。
3. 复用 `CapsuleStoryboardPanel.tsx` 展示分镜，`CapsuleAgentPanel.tsx` 的旧编辑提案入口仍可用。对照 `dashboard/src/api/capHandoff.ts` 的交接参数，避免绕开主进程直接提交生产任务。
4. 到窗口结束时回写分支、提交、类型检查结果、真实或模拟、下一步阻塞。若无可用预算通道，停在显式标注的模拟分镜，禁用付费按钮。单人按 A 契约、B 界面、A 接线顺序实施。

## 9. 双机分工与验收矩阵

| 角色 | 负责 | 交接物 |
|---|---|---|
| A 线 · 台式机 | Electron 主进程、IPC/preload、工作区/持久化、白名单执行、provider/能力探测 | typed contract、事件日志、恢复证据、无凭证的模拟 fixture |
| B 线 · 华为笔记本（前端环境） | dashboard、API wrapper、i18n、真实 MCP/rea-video/provider 联调与能力报告 | schema/版本/错误样例、真实产物路径或明确阻塞、前端构建证据 |

| 场景 | 必须证明 |
|---|---|
| 文字对话到分镜 | 澄清、版本、storyboard-only 预览和模拟/真实标签正确；无任意命令执行 |
| 商品素材 | 真实商品资产被引用并可追溯；缺失时阻断而非占位成功 |
| 参考视频复刻 | 能力探测通过且输入输出 schema、workspace 交接可核对；否则显示不可用 |
| 局部重做 | 只影响新候选/版本；重启后恢复；重复点击不重复付费 |
| 成片合成 | 同版本素材校验、reassemble 结果非空且可播放；失败可重试/回退 |
| 计费 | 版本绑定、授权前不扣费、超时未知不重付、查询/对账路径存在 |
| 导出 | 用户选择的已确认版本导出；路径白名单和取消行为正确 |
| 安全/i18n | preload 无任意 IPC/filesystem；zh/en key 对齐；无秘密写入日志 |

## 10. 失败、回退和发布条件

失败分类至少包括：输入不完整、能力缺失、schema 转换失败、素材不可用、授权/报价失败、外部 job 失败、超时未知、产物校验失败、恢复冲突。每类都要给用户下一步：补充信息、换能力、重试原 operation、回退到父版本、人工对账或导出已有版本。

发布前必须满足：

1. 真实能力探测报告与实际外部 schema 已留档；未验证能力标阻塞。
2. 主进程/IPC/preload/dashboard 类型检查和 focused tests 通过；本机仅在对应目录做类型检查，测试交由夜间任务执行。
3. 模拟与真实验收分开，真实商品素材、局部重做、合成、导出至少各有可复现证据。
4. 计费授权和未知结果处理通过双击、崩溃、网络超时、重复事件场景；不把 reserveCapable 当累计预算。
5. `taskBudget` 缺失、打包态付费 adaptor 禁用或外部服务未改造时，发布条件明确为“不发布真实付费端到端”，只能发布模拟/非付费界面。
6. 本文实施状态表、验收结果、外部阻塞和实际 develop SHA 已回写；不能声称“已跑通”或“已同步远端”而无证据。

## 11. 实施状态

| 条目 | 状态 |
|---|---|
| 需求范围和不做什么 | 口径已定·实现待做 |
| 左对话/右预览首窗 | 口径已定·实现待做 |
| 主进程白名单、IPC/preload、状态机 | 口径已定·实现待做 |
| 分镜转换验证、真实商品素材门槛 | 口径已定·实现待做 |
| repair/reassemble 版本隔离与恢复 | 口径已定·实现待做 |
| 报价/授权/幂等/未知不重付 | 口径已定·实现待做；受远端能力阻塞 |
| rea-video 拆解交接 | 口径已定·实现待做；外部服务 schema 待核实 |
| 真实端到端 | 未验证，不得宣称已实现 |

## 12. 双机执行单 · 2026-12-24

本节锁定首轮接口，优先于第 3 节的远期示意。共同基线为包含本节的 develop 提交。仅 A 开始执行，B 由华为笔记本认领。两台机器各用独立工作树，不复制未提交文件，不提交生成目录。两条线各提 PR 到 develop，先核对契约再合并，不自动发布。

| 负责人及分支 | 只写这些路径 | 禁止跨线修改 |
|---|---|---|
| 台式机 Luna A · `feature/capsule-dialog-a` | `desktop/src/shared/capsule-conversation.ts`、`desktop/src/main/video/capsule-conversation*.ts`、`desktop/src/main/index.ts`、`desktop/src/preload/index.ts`、`docs/progress/capsule-dialog-a.md` | 不动 dashboard、旧计费开关和供应商配置 |
| 华为笔记本 B · `feature/capsule-dialog-b` | `dashboard/src/pages/CapsuleConversation/**`、`dashboard/src/utils/desktopBridge.ts`、`dashboard/src/locales/{zh,en}.json`、本机视频向导入口组件和必要的路由、`docs/progress/capsule-dialog-b.md` | 不动 desktop、旧编辑助手、微短剧或默认首页 |

### 12.1 首轮 v1 接口

A 新增独立、最小 preload 桥 `window.octopCapsuleConversation.invoke(request)`。B 只在 dashboard 的 bridge adapter 中读取可选桥，按以下结构本地声明类型，不跨构建单元导入源码。A 注册固定 IPC 通道 `octop:capsule-conversation:v1`。首轮只做显式模拟预览，不发网络请求、不消耗积分、不写生产工作区。B 缺桥时仅开发模式可加载相同样例，正式版显示不可用并可返回原向导。

```ts
type Shot = { id: string; seconds: number; description: string };
type Draft = { revision: number; brief: string; aspectRatio: "9:16" | "16:9"; shots: Shot[] };
type RequestV1 =
  | { op: "draft"; brief: string; aspectRatio: Draft["aspectRatio"] }
  | { op: "edit"; draft: Draft; expectedRevision: number; sceneId: string; text: string };
type ReplyV1 =
  | { ok: true; simulation: true; draft: Draft }
  | { ok: false; code: "INVALID_INPUT" | "STALE_REVISION" | "SCENE_NOT_FOUND" };
// invoke(request: RequestV1): Promise<ReplyV1>
```

首轮 A 是无状态草稿转换。输入“城市通勤短片”及 9:16，返回 revision=1、s1/s2/s3 各 5 秒。B 在缺画幅时先追问，保留原始简报；点击 s2 发送“改成雨天”，A 仅把 s2 的描述替换为该文本并返回 revision=2。旧快照保持不变。无效参数、错版、未知镜头按上表返回。A 校验输入，B 以当前会话、请求序号、基准版本三者拦截迟到结果，切换项目后清空选择，修改后撤销旧确认。首轮仅当前会话内保留版本，重启恢复属于 A3。模拟分镜不表示 LLM 已理解指令。

### 12.2 阶段和交付依赖

| 阶段 | A 台式机 | B 华为笔记本 | 合流验收 |
|---|---|---|---|
| 0 认领 | 记录基线、分支、依赖和现有类型错误 | 独立记录相同信息，按 v1 写开发样例 | 各自进度文件可从远端取回 |
| 1 并行首窗 | A1 共享类型、纯转换及异常用例，A2 注册 IPC 和 preload，执行 desktop/src 下 tsc --noEmit | B1 向导内可选对话入口、双栏、追问、模拟标识，B2 镜头点选、前后版本和错误提示，执行 dashboard 下 npx tsc -b | 两边可独立编译，合并后按 §8.1 验证，禁用付费和导出 |
| 2 真实规划 | A3 服务与用户隔离的会话存储、重启恢复、受限 LLM 意图、能力探测和规划报价，另定 v2 契约 | B3 用冻结后的 v2 接线，区分真实规划、模拟、缺能力和预算确认 | 核对真实分镜文件、费用和版本，缺条件记录阻塞 |
| 3 生产 | A4 锁定分镜、预算、幂等对账、局部重做及重新合成 | B4 确认、任务状态、失败恢复、播放导出 | 打包版预算和真实产物通过后才能开放 |
| 4 素材 | A5 参考图透传与 rea-video 交接，跨仓缺口独立登记 | B5 上传与用途、来源标记、缺素材引导 | 按 §9 三条路径分别留证，不能用模拟验收 |

首轮只实施 0、1。后续每轮先由 A 在进度文件提出向后兼容的接口，B 确认后再换版本。B 无需等待 A 的代码即可开始首窗。合流由台式机负责，不能将单边类型检查等同于双机联调。

### 12.3 断点、提交和恢复

每条线在自己的分支创建上表指定进度文件。认领、每个子任务结束、阻塞或切换机器前均提交并推送。只暂存本线清单。记录代码 SHA 时引用上一笔实现提交，当前进度提交由 git log 定位。保留历次记录，不写令牌、用户素材或敏感路径。

```md
### 日期时间（北京时间） / A1 或 B1 / 进行中、已完成、受阻
- 负责人、分支、基线 SHA、最后已推送代码 SHA
- 已改文件、完成项、接口版本
- 验证命令、结果、未验证项
- 阻塞、下一步第一条操作、待另一线配合事项
```

恢复先 fetch origin，核对同名远端分支和最后两笔提交，读本线最后一条记录，检查 git status。已有分支直接续接，禁止重开覆盖。没有分支才从含本节的 develop 建分支。推送失败保留本地断点并注明未同步。两条线均不改本方案和对方进度文件。

### 12.4 华为笔记本启动提示词

> 在 zhuimeng2026-hub/Octop-electron 只认领 B 线。先读取 develop 的 docs/capsule-conversation-implementation.md 第 12 节，检查 origin/feature/capsule-dialog-b 是否已存在，按 §12.3 建立或恢复独立工作树。立即推送 B0 认领，再按 v1 独立完成 B1、B2，每段保存 docs/progress/capsule-dialog-b.md 并推送本分支。保留默认向导和微短剧，不改 desktop，不接真实付费。仅执行 dashboard 的 npx tsc -b，记录结果和未验项。提交 PR 到 develop 待审，不自行合并。


## 13. 版本修订：第一阶段接入桌面商品素材库（覆盖 §12 冲突部分）

> 状态：**已被 §15 / §16 取代**（§15 起对话式制作已切到真实 LLM 端到端，§16.5 起支持文生图图片模式；本节的「第一阶段只做模拟分镜」口径不再生效）。该节优先于 §12 中关于“首轮仅文本/不接商品库”的冲突描述；§12 其余双机、分支、断点和“不接真实付费”的约束继续有效。第一阶段只接入已有桌面商品素材库并生成模拟分镜，真实模型图片透传仍属于 A5/B5，不得提前宣称已实现。

### 13.1 第一阶段目标和边界

第一阶段复用现有桌面商品库和原视频向导的真实选品结果：用户可按商品名或型号关键词筛选，查看候选商品及素材，选择一个明确主商品及其名下的 1–200 个不同素材，再生成/编辑模拟分镜。商品名、卖点、素材描述只作为本地模拟草稿展示上下文，不表示图片已经输入 LLM 或 provider。

文本无素材请求保持原 v1 行为。已有商品不重复上传；多商品来源必须保留全部候选，歧义必须让用户选择；单次执行必须明确一个主商品。切换账号、主商品或素材集合时清空旧确认并拒绝迟到结果。不得新建商品库、token 通道或接受路径作为商品/素材身份。

### 13.2 跨端契约（v1 扩展）

共享类型新增：

```ts
type CapsuleLibraryRequest = {
  request: RequestV1;
  productId: string;
  assetIds: string[];
};

type CapsuleLibraryProduct = {
  id: string;
  name: string;
  model?: string;
  category?: string;
  sellingPoints?: string[];
};

type CapsuleLibraryAsset = {
  id: string;
  mediaType: string;
  usage?: string;
  description?: string;
  tags?: string[];
};

type CapsuleLibraryContext = {
  product: CapsuleLibraryProduct;
  assets: CapsuleLibraryAsset[];
};

type LibraryReplyV1 =
  | { ok: true; simulation: true; draft: Draft; context: CapsuleLibraryContext }
  | { ok: false; code:
      | "INVALID_INPUT"
      | "AUTH_REQUIRED"
      | "STALE_REVISION"
      | "SCENE_NOT_FOUND"
      | "PRODUCT_NOT_FOUND"
      | "ASSET_NOT_FOUND"
      | "ASSET_LIMIT_EXCEEDED"
      | "ASSET_NOT_OWNED"
      | "LIBRARY_UNAVAILABLE" };
```

实际导出名称应与现有 TypeScript 风格一致；上述字段是约束，不是新增 HTTP API。成功响应不得含路径、storedName、token、绝对文件名或内部存储字段。错误响应只返回安全错误码。

请求约束：`productId` 为真实库中的 ID；`assetIds` 长度 1..200 且不得重复（文本无素材的原 v1 请求仍走原路径，不强制虚构素材）。每次 draft/edit 都把商品上下文绑定到该 revision；商品或素材集合变化必须重新 draft，不能在旧 draft 上静默替换。

### 13.3 主进程实现和复用边界（A 线）

A 线只改已有授权清单中的：

- `desktop/src/shared/capsule-conversation.ts`：新增请求/上下文/安全错误类型，并保留原 RequestV1/ReplyV1 与文本路径。
- `desktop/src/main/library/bridge.ts`：在已有 `LibraryAction` 增加 `capsuleDraft`，沿用已有 `libraryAction` 的 owner/token/store.init 校验和错误映射；不得另建 token 或 bridge。
- `desktop/src/main/video/capsule-conversation-library.ts`：实现纯 orchestration。接收 `{request, productId, assetIds}`，调用现有 `store.listProducts`、`store.productAssets`、`pathFor` 做主进程核对，再调用现有 `runCapsuleConversation`。不得把 pathFor 结果返回 renderer。
- `desktop/src/main/video/capsule-conversation-library.test.ts`：只写针对性测试源码。
- `docs/progress/capsule-dialog-a.md`：追加阶段断点。

核对顺序必须是：已登录 owner → productId 存在且归属 owner → assetIds 非空、唯一、数量在 1..200 → 每个素材存在、属于该商品和 owner、media metadata 可安全投影 → `pathFor` 只用于主进程可读性/存在性核对 → 生成无路径 context → 调用 `runCapsuleConversation`。任何失败在调用前返回安全错误码。鉴权只用现有桥单独传入的登录令牌，业务负载不得包含路径、storedName、token 或任意 owner。pathFor 仅证明文件存在且为普通文件，正式生产前仍须验证解码。

### 13.4 草稿语义

A 线应将 context 变成草稿中的可见文本：主商品名称、卖点（存在时）和所选素材的描述/用途/标签摘要可出现在 brief 或镜头描述中；若字段缺失，使用稳定的中性占位描述，不捏造图片内容。reply 的 `simulation=true` 必须保留。编辑请求只修改目标镜头描述并保留同一 revision 关联的商品/素材 context；旧 draft/context 不可变。

长简报仍按原 v1 的字符串校验和业务上限处理，不因商品摘要而截断用户原文；实现应使用结构化摘要或明确的校验错误，不能悄悄丢弃尾部文本。商品/素材变化、账号变化或迟到的旧请求不得覆盖当前会话。

### 13.5 B 线职责和启动指令

B（华为笔记本）保持独立分支和工作树，不改 A 文件或 desktop 代码。B 可追加 `dashboard/src/api/localLibrary.ts`，沿用现有 `localLibrary.listProducts`、`productAssets`、`previewUrl` 与原向导入口 `productId`、`assetIds`：

- 用商品名/型号关键词筛选；多候选显示全部，歧义要求用户选一个主商品。
- 支持素材多选，展示用途/缺失提示和预览；已有素材不重复上传。
- 私有封装 `localLibrary.capsuleDraft(request)`，沿用 `window.octopDesktopLibrary.request("capsuleDraft", token, request)`；未登录沿用原桥错误/登录流程。
- 将返回 context 绑定每个 revision；切换账号/商品/素材清空旧确认、取消旧选择并防止迟到结果。
- 文本无素材继续调用原 v1；第一阶段只展示模拟分镜，不接真实图片透传。

B 启动提示词：

> 你是 B 线。先从 develop 读取本节 §13，检查并恢复/创建 `feature/capsule-dialog-b` 独立工作树。只改 `dashboard/src/api/localLibrary.ts`、Capsule 对话/选品 UI 必要文件和 `docs/progress/capsule-dialog-b.md`，不改 desktop、A 线文件、旧计费、默认向导或微短剧。复用 localLibrary.listProducts/productAssets/previewUrl、原向导 productId/assetIds（sourceProductIds 保留为候选来源，跨商品选择须提示重新确认）和 `window.octopDesktopLibrary.request("capsuleDraft", token, request)`。先推 B-L0 认领，保留 §12 的 B1/B2 双栏、追问、点选编辑及版本展示工作，同时实现 B-L1 筛选/歧义选择/素材多选/预览/缺失提示，B-L2 revision 绑定、切换清空和迟到防护；只做模拟，不接真实模型图片。每段推送断点并记录验证命令、未验证项和阻塞，向 develop 提 PR，不自行合并。

### 13.6 验收矩阵

| 场景 | 必须验收 |
|---|---|
| 文本无素材 | 原 v1 draft/edit 输出不变，simulation=true |
| 商品筛选 | 名称/型号关键词显示全部候选，多个候选不自动选主商品 |
| 素材选择 | 可多选 1..200 个、不重复；展示用途/缺失；已有素材不重复上传 |
| 归属安全 | 未登录、商品不存在、商品越权、素材不存在/越权、数量越界均只返回安全错误码 |
| 路径隔离 | pathFor 只在主进程核对；任何成功/失败响应不泄露路径、storedName、token |
| 草稿内容 | 模拟草稿可见商品名/卖点/素材描述摘要；不声称图片已输入模型 |
| 局部编辑 | 只改目标镜头，保留商品/素材 context；旧 draft 不可变，错 revision 拒绝 |
| 切换和迟到 | 账号/商品/素材变化清空确认；旧响应不能覆盖当前会话 |
| 双机边界 | A 只改授权路径；B 只改 dashboard/API；两线可独立回读和恢复 |
| 真实能力 | 第一阶段不验真实图片透传；A5/B5 单独记录真实能力探测和阻塞 |

本节设计提交后立即通知 A 线，再开始 A-L1 实现；每个 L 阶段分段推送，保留原有 A0/A1 进度，不合并 PR #92。

## 14. A3–A5 原创和复刻隔离（2026-12-25，优先于旧分工）

两种用户目标各自有入口、状态和任务。文字与商品图片属于「原创视频」，无需参考视频。选择「参考视频复刻」才进入现有 VideoBreakdownModal、rea-video、capHandoff、LocalRemakeEditor 流程。原入口、计费和历史不迁移，不自动从一个流程切到另一个。两条线可以读取同一商品库和调用底层 MCP，不能互相读写会话、任务、报价或生产目录。

| 归属 | 原创视频（本次 A 线） | 参考视频复刻（独立保留） |
|---|---|---|
| 输入 | 文字、可选商品及选定的主图 | 参考视频、拆解结果、替换素材 |
| 计划 | LLM 规划或修改，用户确认版本 | 从对标视频提取节奏、镜头和时间轴 |
| 数据 | 按服务、用户、原创项目分目录，保留各版分镜和指令 | 现有拆解工作区和复刻记录，不导入原创项目 |
| 运行 | 仅使用主进程生成的锁定分镜和已验证的生产结果 | 保留原有交接与编辑调用，不复用原创确认 |
| 禁止 | 外部路径、复刻 ID、任意工具名、页面自带分镜作为确认依据 | 写入原创会话、借用原创预算和主图确认 |

### 阶段实施

- A3 使用独立 v2 桥。首次和多轮规划先报价再确认，模型只返回分镜 JSON。以主进程保存的上一版为上下文。拒绝错版、未知字段与未选中的镜头。中断后可以读取历史，结果不明不自动重试。旧 v1 模拟接口保持可用，真实规划失败不得假装成功。
- A4 用户确认具体版本，检查工具和任务预算后才能生产。只在可执行的预算范围内调用 produce_video。对同一版重复提交返回已有状态。原工作区禁止就地修改，修复必须在独立候选目录完成，合成后核实成片。打包版没有累计预算合约时保持阻塞，不能用单次 LLM 报价替代。
- A5 只做原创商品图。更正 §4.3：上游 develop 的 lib/video_workflows/general_video/flow.py 在锁定分镜中读取 user_reference_images，lib/custom_tools/image_generation/reference_image_tool.py 按零基索引取 object_reference。主图显式指定，校验属于本次选品并在生产前复查，禁止从输入文字或复刻结果猜测路径。其余素材只提供规划元数据。上游实际收到主图、成片商品一致性须另验。
- B 线在原工作台增加原创入口、真实规划报价与版本恢复，保留旧模拟标识和独立复刻入口。禁止共用选中镜头、恢复指针、提交按钮或自动重试。跨入口切换后丢弃迟到响应，按项目 ID 恢复。

验收分别验证无参考视频也能规划、携带复刻字段被拒绝、切换用户不串项目、过期报价不执行、局部修改不改变其他镜头、重复确认不多扣费、商品主图缺失阻塞、复刻原有路径未改动。真实计费和真机媒体验收与模拟测试分别记录。

## 15. 对话式制作切换为真实 LLM 端到端（2026-12-25）

> 状态：代码已改造并通过类型检查与聚焦测试；真实付费出片仍需在运行中的开发版桌面端做一次真机冒烟。以下口径优先于 §12 中「首轮仅模拟预览」的描述；v1 模拟桥与 devSampleBridge 保留兼容但不再是「对话式制作」入口的主链路。

- 入口 `dashboard/src/pages/CapsuleConversation` 改接 `window.octopCapsuleCreate.invoke(token, request)`（与 `CapsuleCreate` 共用 `octop:capsule-create:v2`），仍保留对话气泡、画幅追问、点选镜头、版本对比/历史；新增真实报价确认、生产积分上限确认、任务状态、MP4 导出、项目恢复与对账入口。原向导带入选品时按真实 `selection`（含用途 `scene` 的主图）传递，不再只做文字摘要模拟。
- 主进程 `parseCreationPlan` 增加去 Markdown 围栏/提取首个完整 JSON 对象、忽略 LLM 附带的标题/总时长/镜头备注等附加字段，规范化镜头 ID 与字符串秒数，并把 `id/seconds/description/kind` 写入 Draft（`kind` 的边界与旧草稿兼容见 §15.2）；`confirm` 失败时通过 `parseCreationPlanDetailed` 在日志中记录脱敏失败原因与最多 2000 字符响应供排障。
- `creationRequest` 新增 `reconcile` 操作：`check` 只在 `verifyProductionDetailed`/job id 绑定证据下恢复已存在的 MP4，`abandon` 由用户明确放弃未知任务以解锁项目；两者都不自动重试、不重复扣费。对应 `reconcileProduction` 在受管影棚输出目录内按 `octop_creation_id` 有界查找。
- 技术路线与 MiniMax 套餐口径一致：锁定分镜按 `Shot.kind` 输出 `video_generation_type=image_to_video`（真实视频镜头）或 `still_image`（显式静帧镜头，见 §15.2），由受管影棚经任务级 loopback adaptor 调用后台服务端媒体中继完成「文生图 → 图生视频」；客户端不下发上游密钥、不写 `.env`。开发版开放生产；打包版维持 `TASK_BUDGET_UNAVAILABLE` 策略阻塞（后台累计预算合约未就绪）。
- 聚焦验证：desktop `capsule-create-planner/capsule-create/capsule-create-production` 15/15 通过；dashboard `tsc -b` 通过，`CapsuleConversation`/`CapsuleCreate`/`CapsuleConversationRoute`/`LocalVideoWizard` 20/20 通过，zh/en `capsuleConversation` 115/115 对齐。

### 15.1 后台服务端媒体中继（2026-12-25，替代本地 .env 方案）

实测发现 `CREW_*` loopback adaptor 只覆盖影棚 LLM 规划；影棚默认 `volcengine-seedream` + `seedance2.0` 需要 `ARK_API_KEY`，导致 `produce_video` 在零付费调用下失败并被误判为 `unknown`。按「参数全部由后台下发」口径改为服务端代发，已删除 `dev-media-gateway.ts` 与 `desktop/src/.env.local`，回退 `child-env.ts` / `manager.ts` 的开发网关键放行。

- `octop_blender` 新增 `src/octop/api/routers/runtime_media.py`，挂载到 `/api/llm/media`：`GET /config`、`POST /images/generations`、`POST /videos`、`GET /videos/{task_id}`。沿用 `/api/llm` 的应用会话鉴权（`_app` + `assert_entry_policy`），读取 `media_generation` 已保存的 `newapi-default` 凭证代发；请求模型锁定为后台 `default_image_provider/default_video_provider` 的 `image_model/video_model`，Upstream Key 永不回传客户端。
- desktop `GET /api/llm/media/config` 严格校验响应无凭证字段；`LoopbackAdaptorManager` 在同一任务票据下开放媒体路径并转发到后台中继，模型白名单即后台下发模型；`adaptor.env` 只注入 loopback URL + 随机票据 + 模型名（`MINIMAX_*`、`NEW_API_*`），`maxRequests=256`。
- `creationProducer` 在生产前从后台取媒体配置，未配置时直接 `blocked(STUDIO_MEDIA_GATEWAY_MISSING)`（可重试）；配置就绪时传 `capsule_params={image_engine:"minimax-image-01", video_engine:"gateway-minimax-hailuo-2.3"}`。打包版仍按 §15 保持 `TASK_BUDGET_UNAVAILABLE`。
- 已知边界：媒体中继目前由后台应用会话鉴权 + 模型锁定 + 审计日志记录，尚未纳入 `credit_budget_prices` 的逐次积分结算；正式上线前需在后台补媒体定价与预算 hold/settle 合约。

### 15.2 分镜规划的资源能力边界（2026-12-26）

> 状态：**已实现（桌面端隔离 worktree `feature/t1-shot-kind`，影棚侧 `feature/t2-still-scene`）**，
> 产品口径见 [PRD §3.2.4](./PRD.md#324-图生视频资源边界与静帧补齐2026-12-26补入)。
> 本节优先于 §15 中「每个镜头都是 `image_to_video`」的旧表述。

**能力常量与动态时长范围**（`desktop/src/main/video/capsule-create-planner.ts`）：

| 常量 / 配置 | 值 | 含义 |
|---|---|---|
| `videoDurationSpec(mediaConfig.video)` | `{min, max, allowed?}` | 当前引擎/模型单次图生视频时长范围；优先取后台 `video.duration`，缺字段时按 `capsule-cinema/lib/config/video_engines.yaml` 回退 |
| `MAX_VIDEO_SHOTS` | 3 | 每日真实视频镜头配额 |
| `MAX_SHOTS` | 6 | 单份分镜总镜头上限（含静帧） |
| `MAX_SECONDS` | 300 | 单份分镜总时长上限 |

单次时长按引擎/模型固定：`gateway-minimax-hailuo-2.3` 为离散档位 `[6, 10]`（768P 6/10s，1080P 仅 6s），
`gateway-minimax-h3` + `MiniMax-H3` 为 `[4, 15]` 整数秒，+ `MiniMax-H3-Max` 为 `[5, 15]` 整数秒，
`gateway-seedance2.0` 为 `[4, 15]` 整数秒。

**契约与实现映射**：

- `Shot` 增加可选 `kind?: "video" | "still"`（`desktop/src/shared/capsule-conversation.ts`）；
  规划器输出的新 Draft **总是显式写入 `kind`**。
- `lockedDocument(draft, anchor, spec)` 按 `normalizeShotKind(shot, spec)` 输出
  `LockedScene.video_generation_type`：`video` → `image_to_video`，`still` → `still_image`。
- 解析新增失败码：`SHOT_KIND`（非法 kind）、`SHOT_VIDEO_SECONDS`（视频镜头秒数不在当前引擎合法范围/档位）、
  `VIDEO_SHOT_COUNT`（视频镜头超过 3 个）；原有 `SHOT_COUNT` 对应总镜头数 1–6。
- 旧草稿兼容：无 `kind` 时 `normalizeShotKind` 按当前引擎 `spec.min` 归一——`seconds < spec.min`
  一律视为 `still`，`seconds >= spec.min` 视为 `video`；整版修订与单镜编辑均复查
  视频镜头秒数、数量及总时长。
- **可调整拆分与默认资源策略**：规划器不再写死 15 秒拆法。`targetSecondsFromBrief` 解析用户声明的
  目标时长，`suggestedShotSplit` 按「优先用满当前引擎单镜最大时长、最少视频调用、剩余用 still 补齐」
  计算确定性拆分并写入规划指令；对话中仍可修改目标时长或逐镜调整。例：15 秒在 HL2.3 下为
  `10s video + 5s still`（1 次视频调用），在 H3-Max 下为 `1 × 15s video`（1 次视频调用）。
  该策略是生成期约束，不作为分镜方案的存储字段。

**影棚侧不变式**（`capsule-cinema` `feature/t2-still-scene`）：

- `video_generation_type == "still_image"` 的场景由 `VideoGenerator._generate_still_scenes` 用
  `ImageToVideoFallbackTool(animation_type="static")` 从已生成的场景图片生成静态片段：
  16:9 → 1920×1080，9:16 → 1080×1920；**不调用视频引擎、不消耗配额**，
  也不受 `_allows_static_video_fallback` 的「静态兜底禁止」影响（该开关只约束真实视频失败后的兜底）。
- `SceneContract` 接受 `still_image` 并校验 `duration > 0`；`summary` 增加
  `still_scene_count` / `video_scene_count` 便于审计混合分镜。
- `flow.py` 两处 `audio_generated` 改为 `_has_audio_outputs()`：仅当 `audio_generation_result.outputs`
  中存在真实非空音频文件时为 true，修复空 `outputs` 被 `bool(dict)` 误判为 true 导致的 QA
  `expect_audio` 误报。

**验收**：桌面 `tsc --noEmit` 与聚焦测试 41/41 通过；影棚 `tests.test_still_scene` +
`tests.test_produce_video_storyboard` 9/9 通过（含静帧不触发视频引擎、静态片段时长/分辨率、
混合分镜 summary、`audio_generated` 真实输出判定）；未调用付费视频引擎。

### 14.1 华为笔记本 B 线对接与恢复

调用 `window.octopCapsuleCreate.invoke(token, request)`，与旧模拟桥和复刻入口分开。登录令牌只通过第一个参数传入，不写进草稿、进度或调试日志。以下操作名均为 request.op。真实调用前明确展示会发送给模型的简报、商品信息以及生产时会使用的主图。首轮只保留一个商品主图，不能把仅供参考或风格分析的素材当主图。

| op | 其他输入 | 返回或处理 |
|---|---|---|
| list / read | list 无参数，read 传 projectId | 只列当前服务与账号的原创项目 ID，read 返回 project.turns、selection、jobs、uncertain。页面恢复后重新报价 |
| quote | 首次 expectedRevision=0，text、aspectRatio（9:16 或 16:9），可选 selection={productId,assetIds,mainImageId} | 保存返回的 projectId，展示 billing.quote 与 expiresAt。不自动确认。初次报价前显示服务未登录或缺素材原因 |
| quote（修改） | projectId、expectedRevision、text、原画幅，可传 sceneId 指定一个镜头，不再传 selection | 仅从已存版本修改。换商品或主图须新建项目，替换报价使旧确认失效 |
| confirm | projectId、expectedRevision、quoteId、confirmed=true | 确认规划费用。成功刷新 turns 的最后一版；过期需重新报价。规划器接收 1–6 镜、合计不超过 300 秒；其中 `video` 镜头 6–10 秒且最多 3 个/天，其余为 `still` 静帧镜头（详见 §15.2） |
| produce | projectId、expectedRevision、confirmed=true、maxCredits 为正十进制字符串 | 另行确认本次生产积分上限。只在受管开发版计费适配器就绪时执行。上一版已有成片且此次是单镜修改时尝试普通竖屏局部重做，不支持的条件明确阻断，不擅自整片重做 |
| export | projectId、jobId | 仅已完成版本，通过本机保存对话框导出 MP4，不接受任意源路径 |

遇 BUSY 不重复提交。遇 RECONCILE_REQUIRED 显示任务号和待核对提示，不重新扣费。TASK_BUDGET_UNAVAILABLE 表示打包版累计预算合约未就绪。所有响应按账号、项目、请求序号过滤。B 线不要将复刻的 videoPath、breakdown、workspace_dir 传给该桥，也不要从复刻历史恢复原创项目。A 线的成功检查包含文件头和分镜摘要，不等同于完整解码、视觉一致性或供应商计费验证。

## 16. 对话式出片与视频模型切换 MVP（2026-12-27 定稿）

> 状态：**口径已定，核心链路已落地（2026-12-27）**。本节只覆盖 MVP 范围，不新增多模型允许列表、管理新接口或前端 UI；落地记录与组件版本锁见 §16.4。

### 16.1 范围（仅四项）

1. **T0 下载通路**：`loopback-adaptor.ts` 放行 `GET /videos/{id}/content`；`relay-client.ts` 的 `forwardMedia` 改为 `arrayBuffer()` → `Buffer` 字节透传，`loopback-adaptor.ts` 以 `res.end(forwarded.body)` 写回；`service.ts` 类型同步。**不改后台**（后台 `GET /api/llm/media/videos/{task_id}/content` 已存在且按字节返回）。
2. **参数后台下发**：`GET /api/llm/media/config` 增 `video` 字段（服务端口径见 octop_server `docs/PRD.md` §1）：

   ```jsonc
   "video": {
     "model": "MiniMax-Hailuo-2.3",
     "engine": "gateway-minimax-hailuo-2.3",
     "duration": { "min": 6, "max": 10, "allowed": [6, 10] },
     "h3": { "allowed_models": ["MiniMax-H3-Max"], "submit_path": "/v2/video_generation", "query_path": "/v2/query/video_generation/{task_id}" }
   }
   ```

   `duration` 是当前模型单次图生视频的合法秒数（`allowed` 仅在离散档位引擎提供，如 HL2.3 的 6/10s；
   H3-Max 为 `{ "min": 5, "max": 15 }`），供桌面规划器做确定性拆分与分镜校验；服务端取值见
   `capsule-cinema/lib/config/video_engines.yaml`（octop_server 需按当前 `video_model` 下发）。
   `resolution` 可选，指定本次请求的分辨率档位；缺省时由影棚引擎目录按模型决定（H3-Lite 480P、H3 2K）。
   `billing-contract.ts` / `relay-client.ts` 只解析并校验无凭据字段；字段缺失（旧后台）按引擎目录回退。
   `adaptorEnv` 只把后台下发的值通过进程 env 透传给影棚进程（`NEW_API_MINIMAX_VIDEO_MODEL` / `NEW_API_SEEDANCE_VIDEO_MODEL` / `NEW_API_H3_VIDEO_MODEL` / `NEW_API_H3_ALLOWED_MODELS` / `NEW_API_H3_SUBMIT_PATH` / `NEW_API_H3_QUERY_PATH`），不写任何 env 文件，桌面不硬编码占位默认值或 V2 路径；loopback 模型校验保持单模型，V2 路径按后台下发匹配。
3. **对话式生产跟随后台引擎**：`desktop/src/main/video/capsule-create-production.ts` 的 `capsule_params.video_engine` 取 `mediaConfig.video.engine`（旧后台缺字段才回退旧固定值），`capsule_params.video_resolution` 取 `mediaConfig.video.resolution`（后台下发才带）；`image_engine` 与 `MINIMAX_IMAGE_MODEL` 链路保持不变。
4. **单模型切换**：默认模型仍由后台 `media_generation` 的 `video_model` 决定（当前 `MiniMax-Hailuo-2.3`）；管理面板「拉取模型」的 newapi 分类补 H3/Seedance token 后，可把 `video_model` 切到 `MiniMax-H3-Max` / `MiniMax-H3`，新任务自动走 `gateway-minimax-h3` 引擎与其 V2 路径。

### 16.2 明确不做

多模型允许列表 / `provider_runtime_media_apps` / 新管理接口 / 前端 UI；打包版解除 `TASK_BUDGET_UNAVAILABLE`；流式下载；D1、D2-lite、D3b；计费 hold/settle 与 `credit_budget_prices`；异步任务库；影棚 `capsule-cinema` 改动；`octop_blender` 行为变更；`MEDIA_PROVIDER_PRESETS` / `MediaProviderName` 改动。可选模型仅限影棚三类引擎（HL2.3、Seedance 2.0、H3 系列），其他 new-api 模型需新影棚引擎，不在本次。

### 16.3 验收

- T0：`/v1/<ticket>/v1/videos/{id}/content` 经 loopback 返回的字节与上游逐字节一致（含非 UTF-8 字节），`status`/`content-type`/请求计数正确；
- 旧行为不回归：`/videos/{id}` 轮询、`/images/generations`、`/videos`、chat 转发、请求数上限；
- 新字段解析与缺失兼容（旧后台无 `video` 走旧引擎）；`adaptorEnv` 仅注入后台值且不含凭据；
- 后台 `video_model` 切到 `MiniMax-H3-Max` 后，开发版对话式出片走 H3 引擎并完成提交/轮询；`octop_blender` 无回归。

### 16.4 落地状态与组件版本锁（2026-12-27）

**已完成**
- octop_server（推送 `origin/main`）：`/api/llm/media/config` 下发 `video`；H3 中继路径为 `/v2/video_generation` 与 `/v2/query/video_generation/{task_id}`。
- capsule-cinema（提交 `0183ca02900043371805f8d7e18f4f9aa898475f`，推送 `origin/develop` 与 `cnb/main`，单测 47 项通过）：`scripts/run_video.py` 新增 `resolve_video_engine`（CLI `--video_engine` > `capsule_params.video_engine` > 胶囊默认值），通用流程写入 `kwargs["video_engine"]`；H3 家族（含 H3-Max）此前已实现，本次仅补参数选择链路。
- 桌面端（推送 `github/develop`）：媒体转发字节化、子进程 env 白名单透传、`submit_path`/`query_path` 带 `/api/llm/media` 前缀时归一化为挂载相对路径，并有回归测试；`managed-registry.ts` 的组件锁指向 `0183ca0`（提交 `cf039944`）。
- 版本锁收敛：仓库根 `component-locks.json`（schema `octop-component-locks/1`）成为唯一来源；`managed-registry.ts` build 时 import 它派生 `version`/`repository`/`source`；打包/安装/发布/校验脚本全部从它读取并在不一致时报错（详见 `AGENTS.md` §13.1 与 `docs/distribution-single-release.md` §9.2）。

**尚未做（按 MVP 口径可暂缓）**
- CNB Release `dist-2026-12-09` 上的组件包与 `manifest.json` 仍是 `capsule-cinema-71bef73`；`0183ca0` 组件包未重新打包/上传。真机走本地源码/开发覆盖即可使用 H3 映射；走受管已安装组件路径前需按 `docs/design/portable-video-components/PUBLISH-COMPONENTS.md` 重新打包发布，并让 `publish-dist-release.py` / `verify-dist-release.py` 对齐 `component-locks.json`。

### 16.5 对话式制作「文生图」图片模式（2026-12-28 落地）

> 状态：**已实现（开发版桌面端 + 后台中继已就绪）**。条目见 docs/todo.md T-009。

- 规划层（`desktop/src/main/video/capsule-create-planner.ts`）：`Draft.mode: "image" | "video"`（缺省按视频兼容旧项目）；
  图片模式下规划器只产出 ≤4 个 still 提示词，不强制视频镜头、不校验视频时长，解析失败码新增
  `MODE_MISMATCH`；新简报默认自动判定（视频关键词优先，其次图片关键词，其余按视频），用户也可在
  页面显式选「自动识别 / 视频 / 图片」。
- 生产层（新增 `desktop/src/main/video/capsule-create-images.ts`）：图片模式只走
  `POST /api/llm/media/images/generations`（经主进程 `billingService.forwardMedia` 直连服务端中继，
  不经过影棚子进程/loopback adaptor；请求体由 `capsule-create-images.ts` 按后台 `MediaCallMeta`
  必填字段注入 `task_id`（job id）与每次调用随机的 `call_id`
  （后台 `extra="forbid"`，缺字段会 422））；不启动影棚 `produce_video`、不出 MP4；响应支持
  OpenAI 与 MiniMax 两种 b64 形状，按签名校验图片头，图片写入
  `{root}/runs/{jobId}/images/s{n}.png|jpg|webp` 并记录 `images.json`；HTTP 4xx 按服务端
  `error.code` 阻断（日志带 422 `detail` 摘要，不落 prompt）、5xx/无图归 `RECONCILE_REQUIRED`。
  视频链路行为不变。
- 页面层（`dashboard/src/pages/CapsuleConversation`）：右栏图片模式下渲染生成图片预览（经
  `octop://app/video/creation-image/<capability>` 由主进程按文件能力令牌下发），导出按钮改为
  「导出图片」逐张保存；生产确认卡片与问候语按模式切换文案。zh/en 同步。
- 计费：报价/确认/结算沿用现有 LLM 报价与任务预算链路，不新增未计费调用；图片模式放行条件只要求
  `mediaConfig.imageEnabled`（图片模式不再要求 `videoEnabled`）。

### 16.6 T-009 完成回写（2026-12-28）

- `docs/todo.md` T-009 状态改为 ✅ 已完成（本条）。
- 验收：图片意图不产生 `produce_video` 调用（`capsule-create-images.test.ts` 断言 studio 零调用）；
  图片预览以 `<img>` 渲染并带 capability URL（`index.test.tsx`）；导出按钮在图片模式导出图片文件；
  视频简报仍走 `produce_video → MP4`（既有测试未回归）；报价/确认/结算走现有 LLM 链路
  （`creationRequest` 测试覆盖）。

### 16.7 已知边界

- 图片模式当前只做「文本提示词 → 文生图」，不带商品主图参考；后续可复用 `reference_image`
  （上游 MiniMax 工具支持 character/object 参考）。
- `exposeImage` 的 capability URL 由主进程在读取 `read` 快照时按路径签发，12 小时有效、随文件变更失效；
  使用独立的 `creationImageCapabilities` / `creationImageTokens` 表（不沿用 scene-media 令牌表）。
- 后台 `/api/llm/media/images/generations` 沿用 `media_generation` 应用会话鉴权与模型锁定，未纳入
  逐次积分 hold/settle（与 §15.1 同一边界）。
