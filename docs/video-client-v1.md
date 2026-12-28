# 视频客户端统一 LLM 与积分接入设计

当前为视频客户端真机联调候选版本。§10 是合并前的自检记录，当前限制见 §11.2，真机步骤见 §12。公共后台由 octop_blender 维护，尚未完成 X01–X10 联调验收。

公共后台权威设计位于 sibling 仓库 `C:/workspace/octop_blender/docs/shared-backend-v1.md`。冲突时先停止并报告，以公共后台设计为准。本仓库范围为 React、Electron main、preload/IPC 及对应测试，不改 Python 后台、共享数据库或生产配置。用户已经指定 octop_blender 为公共后台唯一维护来源。

## 1. 目标与边界

视频应用固定 `app_id=octop_electron`，继续通过 `https://ocbot.aixifs.com/videogen` 上同一微信 OAuth、Octop 账号和 JWT 登录。使用模型或积分的请求必须带用户 JWT 和绑定用户、JWT、app_id 的短期 `X-Octop-App-Session` 票据。视频仓库不得取得或注入 shared New API 管理凭据/用户 token。

项目文件、素材、视频任务及本地聊天仍由视频业务侧保存。共享后台只收取身份、低敏活动和 LLM 账务数据，不收集视频内容、prompt、素材字节、模型回复或本地绝对路径作为活动记录。非 LLM 视频生成供应商若收费，必须另有公共计费契约，不能用 LLM 预算模拟。

## 2. 当前代码入口及待盘点项

- `desktop/src/main/external-apps/runtime-model.ts` 当前申请 `octop_electron` app-session，但随后仍请求 `GET /api/providers/runtime-model`；取票失败时只是省略 app-session header，仍请求旧接口。旧响应可能返回 `api_key`。
- `desktop/src/main/index.ts` 托管 Capsule / rea-video 子进程并供给环境变量。
- `desktop/src/main/external-apps/capsule-agent-llm.ts`、`capsule-change-cards.ts`、`remake-edit-planner.ts` 含直接模型请求或应逐一确认的规划请求。
- `desktop/src/main/session/device-session.ts` 维护后台用户会话。
- `desktop/src/shared/ipc-contract.ts`、preload、dashboard bridge/API/context 定义 main 与 renderer 边界。
- `dashboard/src/api/modules`、`dashboard/src/pages` 实现余额、报价、用量 UI。
- `dashboard/src/locales/{zh,en}.json` 新 UI key 须双语同步。

实现前搜索完整所有 provider URL、`/chat/completions`、密钥变量和 MCP 子进程入口。逐项登记进程、模型用途、多模态支持、收费类型、是否支持统一 relay、取消及调用 ID。不能只迁移已知的一个 UI 入口而遗漏工具子进程。

### 实施逐点对照表

| 代码入口/动作 | 当前处理 | 改造目标 | 必须给出的验收证据 |
|---|---|---|---|
| `runtime-model.ts:fetchRuntimeModelInfo/fetchAppSession`；工具启动前配置获取 | 请求 app ticket 后仍走旧 runtime-model，失败会省略票据头并继续旧 endpoint | 新契约协商并校验 capabilities，再用 /api/llm/config；无能力禁用收费，绝不取旧 key | mocked server 分别返回成功、无能力、拒绝、ticket expiry，验证 endpoint/header/key 行为 |
| `index.ts` managed component env 回调；Capsule Cinema / rea-video 启动 | 从 config 映射 CREW_API_KEY、REA_VLM_API_KEY、NEW_API_TOKEN | 移除服务端 key 的子进程注入；改为 main relay IPC，或严格受限 loopback adaptor；不支持的收费入口禁用 | 检查进程 effective environment，包括 inherited env；无旧 key，工具请求确实抵达 relay |
| `capsule-agent-llm.ts` 与调用它的 IPC/Panel action | 独立 LLM HTTP 请求 | 同一 main relay、task/call ID、quote/reserve/status 生命周期 | 从具体 UI action 到 relay 端点的请求 trace，账本一条记录 |
| `capsule-change-cards.ts` 及 change card UI action | 直接请求 /chat/completions | 映射 messages 与结果结构，保留编辑卡业务语义，费用先确认 | change-card 路径集成证据及 call_id/usage 对账 |
| `remake-edit-planner.ts`、remake action IPC/UI | 独立 planner completion | 加入同一 relay 生命周期、取消与余额状态；不可重复提交 | 真实任务失败/取消/断线处理和账本核对 |
| `desktop/src/main/index.ts` WS/SSE session handlers 与 dashboard chat route（实现前搜索精确 handler） | 通用 agent chat 可能经 WS/SSE、attachments、stream event | 按 JWT user_id + app_id 对 thread/history/attachments/stream ticket 做服务端验证；视频客户端只请求 octop_electron 作用域。WS/SSE 事件、附件下载和断线恢复均不得仅信任 renderer 提交的 app_id | 用户 A/B × app A/B，列表、读取、SSE resume、attachment fetch 均拒绝越权 |
| 具体 UI：Dashboard 通用聊天、Capsule agent、Change Card、视频重制/规划 action 与模型重试控件 | 入口分散 | 每入口标出费用提示、任务 ID、cancel 和结果/账单独立状态；在其组件挂积分余额/明细入口 | 每条 UI 入口到 IPC handler 到 endpoint 的表格；逐入口截图和 typed IPC 测试 |
| `device-session.ts`、electron store/logout/account switch | 当前账户凭证生命周期 | main 端 single-flight ticket；注销/换人取消请求和清理票据；本地根按 account id 隔开 | 换账号时无旧消息、旧线程、迟到请求或计费状态泄漏 |
| `desktop/src/main` task 启动与退出 / process restart | 重启可能丢失 renderer 状态 | 在 main 保存最小 pending tuple: user id, app id, task id, call id, start time, last known status，不存 prompt/token/key；重启只查单不重发。只保留必要 TTL 后删除 | kill/relaunch 后原 call_id 查询、pending 状态 UI；日志字段审查 |

调用点、IPC 名和 UI handler 由实现者在开工时用当前源码搜索确认。表中引用的业务文件不是完整枚举承诺。

## 3. OCTOP-APP-1 API 契约

base URL 沿用现有 device session 配置和反向代理前缀。路径相对该 base URL。普通 API 发送 `Authorization: Bearer <access JWT>`；应用请求增加 `X-Octop-App-Session: <ticket>`。ticket 不落 renderer storage，不写日志。

| 接口 | 约定和客户端责任 |
|---|---|
| `POST /api/auth/app-session` | 既有 body 加可选 `contract_version="OCTOP-APP-1"`、`client_version`、随机无身份信息的 `installation_id`；保留 `app_id`。响应保留 `app_id,app_token,expires_in`，增加 `capabilities:string[]`。必须包含 `app_scope_v1,relay_v1,credits_v1`，商业视频首发另须 `reserve_v1`。校验返回 app_id 等于 `octop_electron`。 |
| `GET /api/llm/config` | 现有字段 `app_id,provider_name,model,protocol,max_tokens,timeout_ms,input_modalities,vision_models`。严格验证；不存在 API key 字段，也不得要求/缓存 API key。 |
| `POST /api/llm/v1/chat/completions` | 现有请求 `task_id,call_id,model,messages,max_tokens,stream,reasoning_effort,budget_ack_quota,budget_pricing_version,budget_quote_id`；JSON 或 SSE 结果。UUID call_id 每个逻辑调用唯一；其传输重试复用同 ID 和同请求摘要。 |
| `POST /api/credits/budget/quote` | `task_id?,call_id?,model,max_tokens?,messages`。响应含 `control,status,quote_id,estimated_quota,estimated_credits,available_credits,sufficient` 及价格版本/预算信息。只读报价不是扣款；调用前由服务端 reserve。错误、过期或不可用时 fail closed。 |
| `GET /api/credits/balance` | 展示钱包积分、应用限额、可用及已预留额度、时间戳、reason/status。 |
| `GET /api/credits/usage` | Cursor 分页 `items,next_cursor`。条目字段含 `app_id,task_id,call_id,model,input_tokens,output_tokens,net_credits,status,budget_state,reserved_credits,created_at`。严格限于当前用户与 app_id。 |
| `GET /api/credits/calls/{call_id}`（新增） | 只读且不触发对账。返回 `task_id,call_id,status,net_credits`；状态含 `processing,pending,settled,uncharged,refunded,failed,review`。其中 failed 仅代表后端已确认未扣款，未知情况必须归 pending/review。未知调用 404；不能因此换 call_id 盲目重发。 |
| `POST /api/apps/activity`（新增） | `event_id,event_type,task_id?,occurred_at?`；occurred_at 可选 RFC3339；event_type 仅 `app_open,task_started,task_succeeded,task_failed,task_cancelled`；成功 202，event_id 幂等去重。活动不作为扣费依据。 |

保留现有 6 个 API（含 app-session）兼容，增加 2 个 endpoint。旧 client 不提供 contract_version 时由后台版本策略处理。新错误码 `APP_ACCESS_DENIED` 与 `APP_ACCESS_EXPIRED` 返回 HTTP 403；`CLIENT_UPGRADE_REQUIRED` 返回 HTTP 409。按结构化错误 envelope/code 判断，不按文本猜测。未知能力不视为可用。

状态处理：普通 access JWT 的 401 按现有登录机制最多续期一次。应用票据解码无效由后台报 AUTH_FAILED/401；仅当付费 completion 尚未发送时，允许获取新票据并重新进行一次只读 config/quote，不自动重发曾提交的 completion。若付费请求可能已提交或状态未知，先用原 call_id 查单，确认后才能继续。RUNTIME_APP_SESSION_REQUIRED/403 表示缺少票据，不表示票据过期；仅在尚未提交付费调用时允许取票一次。APP_ACCESS_EXPIRED/403 表示应用授权到期，不能自动刷新票据或绕过授权，应提示重新授权/联系管理员。APP_ACCESS_DENIED/403 表示账号无应用权限，不能自动重试。CLIENT_UPGRADE_REQUIRED/409 提示升级并关闭付费流程。pending/review 显示核对中并有界轮询。网络异常不自动生成新 call_id。insufficient 显示差额并阻止请求。无 reserve 能力时商业付费流程关闭，绝不回退到旧接口取凭据。400/422 提示输入错误；429/5xx 查账状态；不能把 timeout/abort 误判为截断并重试。

IPC 在共享 `IPC_CHANNELS` 中新增明确频道 `llmConfigGet: "octop:llm:config:get"`、`creditsBalanceGet: "octop:credits:balance:get"`、`creditsQuote: "octop:credits:quote"`、`llmComplete: "octop:llm:complete"`、`creditsCallGet: "octop:credits:call:get"`、`creditsUsageList: "octop:credits:usage:list"`、`appActivityReport: "octop:app:activity:report"`。Preload 暴露 versioned `window.octopDesktopBilling` typed methods `getLlmConfig`, `getBalance`, `quote`, `complete`, `getCallStatus`, `listUsage`, `reportActivity`。所有 handler 在 main 端验证 trusted sender、payload 和当前用户，不能把 generic invoke 或 ipcRenderer 直接暴露给页面。新增 channel 按仓库 shell/dashboard contract 流程 bump 版本并限制 hot-updated Dashboard bundle 匹配。

## 4. 登录及票据生命周期

由 Electron main 获取并内存缓存 app ticket，设置 expires_at。请求并发取票 single-flight。renderer 不接触票据和 secret。应用重启后重取；登出、JWT 轮换、切换用户时清除旧 ticket、请求及轮询。旧用户迟到响应不得更新新用户界面。

installation_id 仅用于诊断统计，不得作为身份或授权因子。应用票据也不证明二进制真实性。所有 API 禁止跳转到不受信任 origin。账号应用授权由服务端校验，客户端送 app_id 不能自行授权。

## 5. LLM 调用与积分 UI

实现 main-process relay client，将 endpoint、schema、ticket、预算/状态查询封装起来。renderer 只经 typed IPC 提交业务消息。main 校验消息大小、数组数量、max_tokens、task/call ID、取消及当前账户。日志仅记录脱敏 ID、耗时、状态码和账务状态，禁止记录 JWT、ticket、API key、prompt、回答、图片或文件内容。

业务调用映射成受限 chat messages。模型只能取自 app config。图像调用检查 input_modalities/vision_models，模型不支持时明确停用。每个 task_id 对应一个任务，每次独立模型调用各有 call_id。

付款流程是 config/balance → 生成 ID → quote → 展示估算和本次费用说明 → 用户确认（系统授权自动任务也必须有明确限额）→ completion 并携 quote_id、价格版本和 ack → terminal 后刷新余额与用量。积分用十进制字符串展示，分别标出钱包余额、应用额度、holds 和 available。后台结算是权威状态。

当前代码没有完整的统一 relay 付费截断重试。该行为是本设计拟新增功能，默认关闭，只有用户明确启用时才开放。第一次必须确认为 finish_reason=length、结果为空且首单已 settled。重试必须新 call_id、新 quote，且要求 reserve_v1；未 reserve 或额度不足就不重试。必须区分“传输重试”（同 call_id）与“第二次付费尝试”（新 call_id、明确提示）。

### Chat、WS/SSE 与本地资料隔离

通用 Octop chat、WebSocket session、SSE stream、stream resume token、thread list/read/write、附件 upload/download 和导出都需服务端按 user_id 与 app_id 强制过滤。若现有通用 Agent chat 没有 app scope，视频客户端不能据 thread id 自行宣称隔离；在公共后台补齐之前，禁止视频客户端把该路径用于多应用私密数据。每条请求的 app_id 从已验证 ticket 解出，不接受 query/body/header 中可覆盖的 app id。

本地视频项目根目录应从 userData 派生到 `users/<opaque-octop-user-id>/...`，其下再区分视频项目；禁止使用用户名、微信 OpenID 或昵称作路径。现存项目根可确定拥有者时按稳定本地 user id 迁移并保留校验清单。历史项目根 owner 不确定时只读列出并提供显式认领；认领前不得上传、自动索引或带入 prompt。不能清理/覆盖文件。

Electron 子进程启动时构造精简 allowlist 环境，绝不使用 `process.env` 全量 spread。显式删除旧的 CREW_API_KEY、NEW_API_TOKEN、REA_VLM_API_KEY 及同义 key 后，仅传无密钥配置与任务级 loopback ticket。创建 managed component 时也要清理磁盘 .env 注入来源；不得输出其值。

进程重启恢复账务只记录 user_id/app_id/task_id/call_id、开始时间及最后状态，不保存 prompt、素材路径或凭证。重启后用原 call_id 查单；未知/404 只报告账单不确定，禁止重新发模型请求。

### Quote 到 completion 的字段映射

| 预算报价字段 | 提交模型调用字段 | 规则 |
|---|---|---|
| task_id | task_id | 同一视频任务稳定不变 |
| call_id | call_id | 同一逻辑计费调用不变；明确第二次付费重试另起新值 |
| model | model | 取 /api/llm/config 校验通过的同一模型 |
| messages | messages | 必须与报价消息完全相同；hash 不一致则重新报价 |
| max_tokens | max_tokens | 实际值不得高于报价值或 config limit |
| quote.status / sufficient | 无 | 仅允许可提交的报价状态并 sufficient=true |
| quote_id | budget_quote_id | 原样提交；不得更换用户、应用、模型或输入后复用 |
| quote pricing version | budget_pricing_version | 原样传给完成接口 |
| estimated_quota | budget_ack_quota | 数字按契约整数传；展示积分可用十进制字符串 |
| stream preference | stream | 由调用入口决定；流式请求仍走同一预算和账本 |
| reasoning_effort | reasoning_effort | 若业务未指定则省略，不改变 quote 输入 |

支持三类响应：非 stream 正常 ModelResult（200）；SSE `Content-Type: text/event-stream`，处理 `thinking/content/done/error` 事件；replayed/status-only CallStatus（202，当前响应字段 call_id,billing_status）。202 可能表示已经结算但不含原始答案，不能当作“仍在处理”，也不能自动补发模型请求；按 call_id 使用只读查单，必要时用户明确选择新任务。客户端不得假定 JSON 一定有 `choices[0]`，也不得把截断/空 choices 当作已经成功。保留 HTTP status 和结构化 Octop error code；在非 2xx 解析错误 envelope，不把 HTML proxy error 当模型回答。SSE EOF 若无 terminal done/error 属状态未知，查单。

Balance/usage UI具 loading、空状态、失败、分页及 pending/review。活动仅上传允许字段，失败不影响任务，不用于计费。任务失败与模型已结算是两种状态，不能把任务结果覆盖账单结果。

## 6. Capsule、rea-video 与其他工具

每个子工具按第 2 节形成调用矩阵。可行时由 main-process relay 统一请求。如果工具只能接受 OpenAI-compatible API，可在 main 提供任务级 loopback adaptor：随机短期 token、只监听回环接口、限定当前用户/app/task/model/方法/路径和请求量、任务结束即撤销，不提供上游 key。工具不得把适配 token 回显给 UI 或日志。

如果第三方强制要求 New API key、无法经 main 路由或无法绑定可审计的任务调用，应硬性关闭该付费路径并告知原因。对该工具不得声称已进入统一积分账。视频/图像供应商费用另行设计后端计费接口。不能以客户端估值代替实际账务。

## 7. 同机运行与升级

视频和 Blender 使用不同 Electron appId、userData、本地数据库、缓存根目录、single-instance lock、更新通道。先检查 Blender 当前 appId，再定视频稳定 ID。迁移现有目录时保留原用户数据，不清空、不覆盖。两个 app 同一 Windows 登录下可以并行使用，账号状态和安装升级互不干扰。

## 8. 阶段与证据

1. **盘点及共享类型**：完整调用点和工具矩阵；定义 request/response/error 类型与字段校验。
2. **main relay client**：ticket single-flight、能力验证、config、balance、quote、complete、call status、usage/activity。
3. **业务迁移**：迁移可支持的 Capsule/planner/rea-video 调用；不支持路径禁用。
4. **界面与 IPC**：报价确认、余额/历史、错误状态、双语 strings、preload/IPC typed payload。
5. **本地隔离及兼容**：同机双应用、数据路径、更新和旧版阶段策略。

每阶段记录文件范围、最小 smoke/编译命令、结果、脱敏请求/响应和截图。由实现者提交修改后先由设计者评审；通过后另行安排推送与部署；部署后交另一 LLM 依据下表独立验收。完整测试由 CI/独立验收承担。

| ID | 独立验收要求 |
|---|---|
| X01 | 同一用户两个 app 分别签发票据，应用和业务记录不串。 |
| X02 | 两个用户同一个 app 不能读彼此项目、余额、usage、call status。 |
| X03 | 不同用户和不同 app 隔离；改请求里的 app_id 被后台拒绝。 |
| X04 | 共享钱包跨 app 并发边界 reserve 原子正确，holds/终账一致。 |
| X04 复现步骤 | 在隔离测试环境使用同一个 New API 网关钱包，先确认钱包可用余额精确为 100 积分，并确认不存在应用限额或其他并发扣款干扰。视频与 Blender 两客户端的用户已授权，分别对独立 call_id 报价 70；两边的用户分别明确确认后，在首笔尚未结算时用屏障同步发起 reserve/提交。最多一笔 reserve 成功，另一笔明确 insufficient；两客户端刷新后，实际扣款加剩余 hold 不得超过 100。保留网关真实流水和后台持久账本对照。 |
| X05 | 在隔离测试环境的测试账户断网/退出，以原 call_id 查账，不重复扣款。默认不在生产账户执行任何会实际扣费的验收。 |
| X05 复现步骤 | 预先使用隔离环境测试账户和 sandbox New API 网关钱包；供应商可用 mock/sandbox，但必须执行真实 Octop relay、reserve/settlement，并核对持久账本与 sandbox 网关流水，纯 mock ledger 不足。发起测试调用并记录 call_id；在响应抵达前断网或 kill 客户端，重启后只读查单；确认客户端没有新 call_id 的自动 completion。分别覆盖上游已完成、未完成和返回 202 replay/status-only 的情况。 |
| X06 | capability/version、撤权、票据过期行为正确；不降级到旧接口取 key；项目数据保留。 |
| X07 | 同机双 app 的 userData、锁、升级、登录状态独立。 |
| X08 | 活动事件幂等且无 prompt、素材、回复、secret、绝对路径。 |
| X09 | 任一工具环境无共享 New API token；loopback token 任务级、限量且自动撤销；不可支持的付费功能关闭。 |
| X10 | 升级和回滚留有版本/账务证据，回滚不丢账或项目文件。 |

验收者提交版本、步骤、预期/实测、脱敏调用证据和费用对账结果。实现者单测通过不能替代联调验收。

## 9. 上线及回退

先发布向后兼容的公共后台 API，再发布视频客户端。capabilities 不足时新客户端关闭付费调用，保留安全只读页面。客户端回滚不得撤销账单、项目或本地配置。监控按 app_id 的 relay 调用、授权拒绝及结算对账。上线、回退由后续独立操作安排。

客户端实现记录见下节；尚未推送、部署或验收。


## 10. 实施记录（实现者自检，待设计者复核）

> 合并前记录。以下仅为本地编译级与定向单测记录，不构成验收结论；X01–X10 需公共后台就绪后由独立验收者执行。

### 10.1 文件范围

**共享契约与主进程计费**

- `desktop/src/shared/billing-contract.ts`：OCTOP-APP-1 共享类型、能力名、错误码、状态、消息/活动校验、预算 ack、`OctopDesktopBillingBridge`。
- `desktop/src/main/billing/`：`app-session.ts`（票据 single-flight、过期与清理）、`relay-client.ts`（config/balance/quote/complete/call status/usage/activity；仅只读接口遇 401/AUTH_FAILED 或 403/RUNTIME_APP_SESSION_REQUIRED 自动取票重试一次；completion 不自动重发）、`service.ts`（能力校验、报价绑定与 ack 校验、缺 `reserve_v1` 即关闭付费、pending tuple 持久化与只读对账、取消保留原 call_id）、`pending-store.ts`（仅 user/app/task/call/start/lastStatus，24h TTL）、`installation.ts`、`loopback-adaptor.ts`（任务级随机回环 token、路径/方法/次数限额、结束即撤销）、`child-env.ts`（精简 allowlist，删除旧 key 及同义变量）、`billing-ipc.ts`（7 个固定频道；校验 trusted sender、token、当前用户与 payload）。
- `desktop/src/main/external-apps/runtime-model.ts`：移除 `/api/providers/runtime-model` 及全部 key 环境映射，仅保留 `planToolModel` 能力规划。
- `desktop/src/main/external-apps/{capsule-agent-llm,capsule-change-cards,remake-edit-planner}.ts`：改为 main relay completer，不再自行发 HTTP 请求，输出保留原有业务语义。
- `desktop/src/main/index.ts`：boot 创建 `BillingService` 与 `LoopbackAdaptorManager`；`envForEntry` 经 config → `planToolModel` → 任务级 adaptor 生成子进程环境（失败即不注入任何 key，不回落旧接口）；规划 IPC 走 `preparePlannerBilling`（未确认只做只读报价并返回 `payment_required`；确认后携带 quote_id/pricing_version/ackQuota 提交）；登出/换人/退出清理票据、adaptor 与 in-flight 请求；更新时间通道 `channel=octop-video`。
- `desktop/src/main/external-apps/{manager.ts,mcp-client.ts,managed-installer.ts}`：子进程/MCP fallback 环境走 allowlist；安装组件后清理 `.env`/`.env.*`（保留 `.env.example`/`.env.sample`）。
- `desktop/src/shared/ipc-contract.ts`、`desktop/src/preload/index.ts`：7 个固定频道名与 versioned `window.octopDesktopBilling`（version 1：getLlmConfig/getBalance/quote/complete/getCallStatus/listUsage/reportActivity）；规划/remake 参数与 `BillingCallInfo`；`SHELL_CONTRACT_VERSION` 4→5。

**Renderer 与界面**

- `dashboard/src/utils/desktopBridge.ts`：计费桥类型、billing 字段/参数、`getBillingBridge`、`billingAckFromInfo`。
- `dashboard/src/utils/billing.ts`：错误码/状态本地化映射、短期显示 ID。
- `dashboard/src/components/{BillingPanel,BillingQuoteConfirm,BillingStatus}.tsx`：钱包/应用限额/可用/已预留分列展示（十进制字符串原样展示）；用量分页；pending 列表 3s×10 有界轮询并按原 call_id 只读查单；报价确认卡片；任务结果与账单结果独立状态行（错误码、截断提示、不确定提示、查询账单、余额入口）。
- `dashboard/src/components/{CapsuleAgentPanel,LocalRemakeEditor,VideoReRenderModal,VideoBreakdownModal}.tsx`：规划入口携带 JWT 与可选预算 ack；`payment_required` 展示确认卡；确认后可在同一频道 `cancel:true` 取消本次调用；入口挂余额与明细按钮。
- `dashboard/src/locales/{zh,en}.json`：新增 `billing.*` 双语 key。

**本地隔离与兼容**

- `desktop/src/main/storage/user-data-root.ts`：`users/<opaque-user-id>` 根（`u-` + sha256 前 16 位，不含用户名/OpenID/昵称）；library/video-jobs 目录派生；已确认 owner 的历史根一次性复制迁移（不移动、不覆盖，同名不同内容记为 `exists`）、校验清单（相对路径/字节/sha256/跳过原因）与 `verifyMigrationManifest`；只读 `listLegacyRoots`；显式 `claimLegacyRoot`（限定源在 legacy 树内、目标在用户根内）。
- `desktop/src/main/library/store.ts`、`desktop/src/main/video/job-store.ts`：改用 `users/<opaque>/...` 根；`init()` / `load()` / `persist()` 按已验证 owner 触发一次性迁移，旧目录保留。`desktop/src/main/library/bridge.ts` 新增 `listLegacyRoots` / `claimLegacyRoot` action。
- `desktop/src/package.json`：`name` 改为 `octop-video`（与 Blender `octop-desktop` 分离默认 userData/sessionData/lock）。
- `desktop/src/electron-builder.config.ts`：`appId=com.tencent.octop.video`（Blender 为 `com.tencent.octop`），Linux `executableName` 与 deb/rpm `packageName=octop-video`。
- `desktop/src/main/windows/tray.ts`：`WINDOWS_APP_USER_MODEL_ID=com.tencent.octop.video`。

### 10.2 本地验证（编译级/定向单测，非验收）

- `cd desktop/src && pnpm exec tsc --noEmit` → 退出码 0。
- `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/billing/*.test.ts main/external-apps/{runtime-model,capsule-agent-llm,capsule-change-cards,remake-edit-planner,manager-env,managed-installer}.test.ts main/library/*.test.ts main/video/job-manager.test.ts main/storage/user-data-root.test.ts main/storage/app-data-dir.test.ts main/windows/tray.test.ts preload/index.test.ts shared/ipc-contract.test.ts` → 166 项通过、0 失败（含 billing 30 项、planner/工具 44 项、user-data-root 迁移 6 项）。

### 10.3 未验证项与依赖

- `dashboard/` 的 `tsc -b` 与 vitest 本机未运行（该目录未安装 node_modules）；dashboard 为独立部署单元，产物 `src/octop/dashboard/` 未重建，需在前端环境执行构建与测试。
- 公共后台（`octop_blender`）尚未实现 `capabilities/reserve_v1`、`GET /api/credits/calls/{call_id}`、`POST /api/apps/activity` 及新 403/409 错误码；客户端仅按共享契约与 mock 单测验证，未与真实后台联调。
- X01–X10 联调验收全部未执行；实现者单测不能替代独立验收。
- 通用聊天/WS/SSE/线程/附件隔离属服务端责任；视频客户端未改造该路径，在后台补齐前不得用于多应用私密数据。
- 历史根认领已有主进程与本地资料桥 action，但尚无专门 UI 入口；旧版项目目录未被自动删除或移动。
- 付费截断重试（新 call_id + 新 quote，默认关闭）未实现为可选项；当前仅展示截断提示并保留账务状态。
- `SHELL_CONTRACT_VERSION` 已升到 5：`dashboard/vite.config.ts` 在构建时读取该常量写入 `build-info.json`，因此前端产物必须同批重建（重建后即匹配 5）；已有的 contractVersion=4 热更新包会被 `resolver.ts` 的精确匹配拒绝并回退到随包产物（新 IPC 面要求如此）；发布新热更包时 manifest 的 `minContract/maxContract` 需覆盖 5。

### 10.4 入口 → IPC → endpoint 对照

| UI / 工具入口 | 渲染层调用 | 主进程处理 | 后台 endpoint |
|---|---|---|---|
| CapsuleAgentPanel 生成提案 | `externalApps.capsuleAgentPlan(appId, dir, intent, shotId, token, ack?)` | `octop:capsule-agent:plan` → `preparePlannerBilling` | 未确认：`POST /api/auth/app-session` → `GET /api/llm/config` → `POST /api/credits/budget/quote`；确认：`POST /api/llm/v1/chat/completions`（带 `budget_quote_id/pricing_version/budget_ack_quota`） |
| CapsuleAgentPanel 生成改动卡 | `externalApps.capsuleAgentChangeCards(...)` | `octop:capsule-agent:change-cards` → 同上 | 同上 |
| LocalRemakeEditor 编辑规划 | `reaVideoResult.localRemake(..., {action:"plan", intent, token}, capsuleAppId, ack?)` | `octop:rea-video:local-remake` → `preparePlannerBilling` | 同上 |
| Capsule / rea-video 子进程模型调用 | 工具读任务级 env（`CREW_BASE_URL/CREW_API_KEY/CREW_MODEL_NAME` 或 `REA_VLM_BASE_URL/REA_VLM_API_KEY/REA_VLM_MODEL`） | `LoopbackAdaptorManager` 回环 `POST /v1/<token>/chat/completions` → `BillingService.complete` | `POST /api/llm/v1/chat/completions` |
| 报价确认后取消本次规划调用 | `window.octopDesktopBilling.complete(token, {taskId, callId, messages:[], cancel:true})` | `octop:llm:complete` → `BillingService.cancelCompletion`（abort 内存中 in-flight，保留原 call_id 的 pending） | 无（仅中止本地请求） |
| 余额与用量面板 | `window.octopDesktopBilling.getBalance/listUsage/getCallStatus` | `octop:credits:balance:get` / `octop:credits:usage:list` / `octop:credits:call:get` | `GET /api/credits/balance`、`GET /api/credits/usage`、`GET /api/credits/calls/{call_id}` |
| 独立报价 | `window.octopDesktopBilling.quote` | `octop:credits:quote` | `POST /api/credits/budget/quote` |
| 模型配置 | `window.octopDesktopBilling.getLlmConfig` | `octop:llm:config:get` | `POST /api/auth/app-session`（含 `contract_version=OCTOP-APP-1`）→ `GET /api/llm/config` |
| 活动上报 | `window.octopDesktopBilling.reportActivity` | `octop:app:activity:report`（仅允许字段，202 视为成功，失败不影响任务） | `POST /api/apps/activity` |
| 历史目录列出/认领 | `window.octopDesktopLibrary.request("listLegacyRoots" / "claimLegacyRoot", token, payload)` | `libraryAction` → `storage/user-data-root.ts`（校验 owner、限定路径、复制不覆盖、写校验清单） | 无（纯本地） |

## 11. 代码复审记录（2026-12-21）

本节依据当前 Octop-electron 工作树记录待整改项。行号按本次读取版本定位。所有项目完成并复核前，相关收费能力不应发布。本节不表示已证实发生数据泄露或错扣。

### V-R1：pending 记录随余额全量返回

- **位置**：desktop/src/main/billing/service.ts:251-259；账号切换处理见 161、204-218。
- **触发与影响**：getBalance 把 relay 余额和 pending.list() 全量记录合并。旧账号未完成条目可能进入新账号响应或 UI，造成活动元数据串号风险。
- **整改**：按已验证的 opaque user_id 与 app_id 过滤。切换账号时旧条目只留在旧 owner 的本地记录中，不返回新账号。owner 不明条目不展示、不查询。服务端仍须从有效 app ticket 得出 app_id。
- **验证**：A 用户制造 pending 后断网，切换 B。核对 B 的余额响应、pending UI 和请求不含 A 的 call_id。切回 A 应恢复原 call_id。提交脱敏 IPC、HTTP 证据。该项依赖后台 B-R2 的服务端作用域验证；没有 B-R2 证据时不得宣称越权已证实或隔离已完成。

### V-R2：loopback adaptor 自动确认单次报价，缺少任务总预算确认

- **位置**：desktop/src/main/billing/loopback-adaptor.ts:153-176、317-440、515；entry 启动在 desktop/src/main/index.ts:3151-3190。
- **触发与影响**：工具请求经过 adaptor 自动 quote 并将报价数据交给 completion。entry 请求次数和 idle timeout 只限次数/生命周期，不代表用户确认了任务累计积分额度。多次低额调用仍可能超过用户预期。
- **整改**：任务启动前向用户展示并明确确认累计预算上限；每次调用受该上限约束，后台原子预留累计额度。缺少可执行任务总预算能力或用户确认时，收费工具关闭。单请求 quote、maxRequests 和 timer 都不能代替累计预算授权。
- **验证**：同一测试任务分次消耗，累计到确认上限后阻止下一次调用；确认不足或无确认时不发送 relay completion。提交 UI 确认、持久账本及 sandbox 网关流水证据。

### V-R3：本地 pending 写入失败不阻断付费调用

- **位置**：desktop/src/main/billing/pending-store.ts:145-172；付费前调用 record 在 desktop/src/main/billing/service.ts:440-441。
- **触发与影响**：persist 捕获文件写入异常，只发 onError 并消化异常。record 可能正常返回，后续付费请求继续发送。若应用随即退出，原 call_id 未可靠落盘，重启后无法安全查账。
- **整改**：付费请求必须 durable-before-submit。pending 持久化失败时 fail closed，不发送 completion。明确原子替换、刷盘和损坏恢复策略，不存 prompt/token/key；禁止吞掉错误后继续收费。
- **验证**：注入目录、写入、原子替换故障，验证 relay 未收到 completion 且 UI 显示无法安全提交。正常写入后强制结束进程，重启只查原 call_id。提交故障注入和 relay capture。

### V-R4：通用 chat / attachment / WS 隔离依赖公共后台 B-R2

- **位置**：客户端精确调用点须由实现者依据当前 dashboard/chat、thread、attachment 和 WS/SSE handlers 补充行号；后台契约为 sibling C:/workspace/octop_blender/docs/shared-backend-v1.md §4.2.1。
- **触发与影响**：多个应用共用 user JWT。renderer 隐藏、客户端传 app_id 或 opaque ID 均不能证明后台隔离。当前证据不足以据此认定存在越权。
- **整改**：列出 chat、thread list/read/write、WS connect/reconnect/resume、SSE、附件 upload/download/export 每条客户端路径与 endpoint。每项须由服务端以有效 app ticket 约束 user_id + app_id。后台 B-R2 未实现或证据不齐时，不能声明跨应用隔离完成。
- **验证**：用两个用户、两个 app 的交叉矩阵联调列表/读写、WS/SSE 恢复、附件读写和过期票据。提交脱敏 HTTP/WS 证据与后台审计记录。前端单测不足以证明服务端隔离。

复审结论：V-R1 至 V-R4 待修订并再次复核。尤其 V-R2、V-R3 未通过隔离环境验证前，收费工具保持未发布。

### 11.1 客户端整改快照（fix/video-billing-integration）

本次客户端修订已把 V-R1 至 V-R3 的 fail-closed 约束落在 main-process billing 层，并补充了单元/集成测试。它们不替代后台 B-R2 或真实隔离环境验收：

| 项目 | 客户端实现 | 覆盖测试 | 当前边界 |
|---|---|---|---|
| V-R1 | `PendingCallStore.listFor/getFor` 按服务端解析的 opaque `user_id` 与固定 `octop_electron` 过滤；`BillingService.getBalance/reconcilePending/getCallStatus` 不查询或返回未知 owner 的 tuple | `service.test.ts` 的账号切换、`pending-store.test.ts` 的 owner 过滤 | 仍需后台 B-R2 证据证明 ticket 的 user/app scope；客户端不能单独宣称跨应用隔离 |
| V-R2 | `TaskBudgetLedger` 在 task 启动时保存用户确认的累计上限；loopback 每次 quote 后原子 reserve，超上限或无确认时在 relay completion 前拒绝；明确失败/退款才释放本地 reservation | `task-budget.test.ts`、`loopback-adaptor.test.ts` 的累计超限、无确认和不足首笔报价场景 | 仍需 UI 确认证据及 sandbox 网关流水；未确认时视频模型调用保持关闭 |
| V-R3 | `PendingCallStore` 使用临时文件写入、文件 fsync、原子 rename，再更新内存；`BillingService.complete` durable-before-submit，写失败返回 `PENDING_STORE_FAILED` 且不发 completion；损坏文件先隔离 | `pending-store.test.ts` 的写入故障/损坏恢复、`service.test.ts` 的 relay capture | Windows 目录 fsync 不可用时依赖原子 rename；仍需进程崩溃/重启演练 |
| V-R4 | 本客户端不把 JWT、renderer `app_id` 或 opaque id 当作隔离证明，且不宣称后台已完成隔离 | 本次仅补充调用路径审计 | 必须由后台 B-R2 及双用户/双 app 联调验收后才能关闭 |

V-R4 客户端调用路径清单（用于和后台审计逐项对照）：

| 能力 | 客户端入口 | endpoint / 传输 | 需后台证明 |
|---|---|---|---|
| chat / completion | `BillingService.complete`、dashboard `externalApps` bridge | `POST /api/llm/v1/chat/completions`；收费视频工具经 main relay | user_id + app_id scope、重复 call_id 幂等 |
| task / call 状态 | `BillingService.getCallStatus`、余额恢复 | `GET /api/credits/calls/{call_id}`、`GET /api/credits/balance` | 只能读取当前 user/app 的 call |
| thread list/read/write | dashboard Chat API modules | 当前通用 chat/thread HTTP API | ticket 解析的 app scope，不能由 renderer 参数覆盖 |
| WS / SSE / resume | dashboard chat websocket 与 SSE consumers | Chat WS/SSE endpoints | reconnect、resume token 仍绑定 user/app |
| attachment upload/download/export | dashboard attachment/file API modules | attachment/export endpoints | 对象读写和导出均校验 user/app |

在 B-R2 或脱敏 HTTP/WS 证据到位前，本客户端版本将 V-R4 记为“客户端路径已盘点、服务端隔离未验收”，收费视频能力不得据此发布。

### 11.2 当前发布闸门（增量修订）

当前 dashboard 尚没有发送 `taskBudget` 的用户确认入口；因此不能把 renderer 的普通逐次报价确认误当作任务累计授权。生产壳现在同时执行两道闸门：

- 没有任务预算时，`ExternalAppManager` 不复用带有旧 task-scoped loopback 环境的 MCP 会话；新会话不获得付费 adaptor。
- 即使 renderer 传入了任务预算，当前也不把 `reserveCapable`（它只表示现有逐次 reserve 路径）当作任务级累计授权。由于尚无外部任务级契约，打包生产壳显式关闭视频工具 adaptor；这不影响免费工具、普通逐次 quote 或直接的非工具 billing 路径。开发壳仍可用于隔离测试。

因此真机验收范围暂定为：免费路径、普通逐次报价路径，以及双用户/双 app 的隔离联调。累计任务预算、后台预留凭证和收费视频工具保持未验收，不得以本客户端代码单独发布。

## 12. 另一台 Windows 机器的验证顺序

1. 在干净的 develop 上执行 `git pull --ff-only origin develop`，记录 `git rev-parse HEAD`。项目根目录运行 `.\scripts\dev-hot.ps1 -Check`，通过后用 `.\scripts\dev-hot.ps1` 启动。正式包另记版本与目录，开发壳结果不能替代包体验收。
2. 先验免费流程。检查视频制作、微短剧、本机素材库入口和审核子页刷新，打开已有重制项目，尝试重新渲染，确认切换应用与重启后旧项目仍可见。微短剧模拟结果单独标记。
3. 使用隔离测试账号和测试网关。检查余额、逐次报价和取消确认，取消时应无 completion 及扣费。缺票据或服务不可用时给出明确提示，免费路径仍可用。正式包中无任务累计授权时不得启动收费工具代理。
4. 按 §8 执行双用户、双应用和断网查账用例。换账号不显示旧账号待核对记录，重启只查原 call_id。后台未就绪的用例标记阻塞，不使用真实用户余额。
5. 每项记录提交号、壳类型、场景、期望、实测、通过或阻塞，以及脱敏截图和日志。不得附 JWT、票据、密钥、原始提示词或用户素材。
