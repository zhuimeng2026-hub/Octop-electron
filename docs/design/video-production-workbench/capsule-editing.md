# 胶囊影棚编辑后渲染

> 类型：设计
> 状态：活文档
> 最新核实：2026-12-10

[工作台 PRD](./PRD.md) · [成片结果](./rerender-result-preview.md) · [外部应用 MCP](../../desktop-external-apps-mcp.md) · [桌面桥接契约](../desktop-video-bridge-contract.md)

## 产品目标

用户必须能在「重新渲染」选择项目后直出原方案，或进入「编辑后渲染」修改画面、配音和字幕。确认生成的素材后，用户必须能一次提交成片，并从当前界面播放、回看和定位文件。Octop-electron 负责界面、文件选择、项目鉴权和本地播放桥接，Capsule Cinema 负责编辑项目、生成候选、版本和 FFmpeg 合成。

现有 `VideoReRenderModal` 同时连接普通影棚工作区和 rea-video 重制工作区。`LocalRemakeEditor` 已支持手动选择本地镜头和音轨、编辑字幕、保存草稿和直接用 Electron 合成。须保留这些能力。新的 MCP 编辑入口复用现有项目选择和成片结果，独立使用 Capsule Cinema 的编辑版本，现有手工工作台的草稿仍可打开。托管影棚现有 CLI 继续服务直接重渲，影棚编辑单独启动同一安装目录的 `scripts/mcp_server.py`。

首期支持固定画面区域的产品文字和静态头像、同一时间轴内的中英文配音、固定矩形内的烧录字幕处理、选中镜头的图生视频和文生视频。移动字幕跟踪、自动给人声无法分离的素材生成独立音轨、重新编排项目时间轴和新增云端部署均超出本轮范围。没有可用的分轨、区域或生成能力时，界面必须提示具体缺项，并保持已确认的候选可用。

## 编辑页

沿用现有 Ant Design 主题、弹窗与本地成片预览。使用现有编辑工作台作为视觉和交互基准。

| 区域 | 必须支持的操作 |
|---|---|
| 顶部 | 返回项目、显示项目名和已确认改动数。直接重渲仍在原弹窗。 |
| 左侧镜头列表 | 每行显示镜头编号、时间和已确认状态。选中镜头后定位播放器或封面。用户必须可用键盘选镜头。窄屏改为横向镜头选择，继续保留预览和操作按钮。 |
| 主预览 | 显示原片、选中镜头关键帧、操作前后图、音频或片段候选。浏览源关键帧和候选是不同状态。存在成片时可切回成片。区域可用拖拽设定，并提供百分比数字输入作为键盘入口。 |
| 右侧操作 | 镜头级操作为「替换图片局部／Replace image region」与「局部生成视频／Generate shot clip」，整片级操作为「整片换语音／Replace voice」与「整片换语音和字幕／Replace voice and captions」。显示范围、必要输入、生成状态、候选预览和确认按钮。 |
| 底部 | 「应用并渲染／Apply and render」只接受已确认的候选。正在生成的草稿仍可检查，生成或渲染失败显示可重试的阶段。再次打开应恢复已确认候选；以前的成片仍可预览。 |

- 局部改图须支持选中关键帧、框选归一化矩形、输入替换要求和选择本地参考图。AI 输出仅覆盖框选区域，其余像素由原图保留。改图结果可单独合成静态镜头，或作为同镜头图生视频的一帧；重新确认改图时须使派生的旧片段候选失效。
- 整片换语音须提供中英文、可用音色、逐句原文与可校对文字、试听和超时段提示。须保留原字幕、非人声轨与片长；没有已分离背景轨且来源含混合音频的项目须提示需要分轨。
- 整片换语音和字幕须复用同一份校对文字与时间段。已有可分离字幕直接替换；烧录字幕须先指定区域、预览擦除效果，再与校对后的字幕一起确认。区域外画面与片长须可核对。两种整片配音模式在同一版本中互斥。
- 局部生成视频须提供图生与文生两个选项、候选播放、显式确认和恢复原片的操作。成片必须使用经过时长检查的选定候选，视频模型生成音不替换当前的人声或背景轨。
- 用户必须通过明确的「生成预览／Generate preview」触发生成。编辑输入变动后必须重新生成并确认对应候选。关闭或刷新后恢复项目版本与已确认候选。

> **实现状态（2026-12-10）**：主预览已做成**满屏四态切换**——原片、选中镜头关键帧、已确认候选、成片。
> 四态分列且**没有内容的那一态置灰而不是隐藏**，用户能看出这一格还空着；候选态下可在这几个候选之间切换。
> 落点：`dashboard/src/components/CapsulePreviewStage.tsx`（新）、`CapsuleEditDialog.tsx`（以「满屏预览」进入）。
> 区域拖拽与百分比数字输入仍在右侧编辑表单里。

## MCP v1

四个工具使用 Capsule Cinema 的标准响应 `{ok,status,data,issues}`。失败必须含可映射到本地化文案的 `status`，诊断文本不得带凭据。桌面端只对已验证的影棚项目发起调用。Windows 路径由 Electron 与 Python 各自规范化，MCP 使用原生绝对工作区路径和工作区内以 / 分隔的相对资源路径。该流程使用本地时长（毫秒）显示位置，无服务端时区、HTTP API 或数据库变化。

| 工具 | 参数和结果 |
|---|---|
| `read_editable_project` | `workspace_dir`。返回 `schema_version: 1, revision, duration_ms, shots, dialogue, captions, capabilities, assets`。镜头为 `{id,start_ms,end_ms,label,image_asset?}`；对白/字幕为 `{id,start_ms,end_ms,text}`。能力按操作提供 `{enabled,reason?}`，配音另提供 `voices: [{id,label,language}]`。资产为 `{id,kind,path}`，kind 使用 `image/audio/video`，路径相对工作区。已保存的候选摘要和版本可以一并返回。 |
| `preview_edit` | `workspace_dir, revision, request_id, edit`。每次用户生成用新 UUID，相同参数重试复用同一请求。edit 的 kind 为 `image_region`、`voice`、`voice_captions` 或 `video`。生成返回 `job_id,state`，就绪时还返回 `preview_id,assets`。 |
| `get_edit_job` | `workspace_dir, job_id`。返回 `state`（queued/running/ready/failed）、`job_id`，并在完成时返回候选或成片。关闭后须可查询已落盘结果。重启时被中断的任务显式失败，并可重试。 |
| `render_edit_version` | `workspace_dir, revision, request_id, preview_ids`。仅接受属于该工作区/源修订且就绪的候选，按镜头与操作依赖校验。返回同一任务包络，完成时返回 `version,assets` 和项目内可校验播放的 `output_path`。同一修订和已确认候选重试须复用素材与版本，旧成片保持可用。 |

- `image_region` 使用 `{kind,shot_id,prompt,rect,reference_path?}`，rect 为 `{x,y,width,height}`，原图归一化坐标 0–1。参考图先经 Electron 原生选择器复制进项目，然后传受控相对路径。
- `video` 使用 `{kind,shot_id,mode,prompt,image_preview_id?}`，mode 为 image/text。图生没有指定改图候选时使用该镜头的源关键帧。
- `voice` 使用 `{kind,language,voice_id,dialogue}`，language 为 zh/en，dialogue 沿用读取时的 id 与毫秒时段。 `voice_captions` 额外支持 `erase_rect`；源字幕已烧录时必须提供。未标定字幕状态必须允许明确设置 `burned_in: true` 并供用户审看。
- 任务产物、项目版本和重试元数据须位于工作区下的 `edits/`。已就绪的视频须通过 FFprobe 校验音视频、帧时长及文件存在性。Electron 必须对每个媒体路径做真实路径校验与文件类型映射，使用受限本地播放 URL，渲染页不直接读取磁盘。
- 兼容两种已有项目来源：优先读取 `inputs/reference_sheet.json`，普通影棚项目可从 `storyboard.json` 读取。以可验证的源视频和分轨为准。对 rea-video 输出由桌面端用现有 job 验证手段解析来源，若素材位于影棚工作区外，先通过受控路径桥把该项目实际需要的来源（源视频、分轨）安置到工作区 `edits/source/`。保留源媒体。无足够信息的老项目仍可直接重渲。
- 旧版影棚缺少新工具时，给出安装或更新提示，原入口仍可用。生成失败与渲染失败都必须保留当前表单和成功候选。未知结果的付费请求不得在后台自动重新发起。

## Agent 全能力（下一轮迭代）

> 状态：**规划中**（登记日期 2026-12-10）
> 行为口径只以本文为准；可无人值守执行的规格见 [backlog.md B-015](../../backlog.md)。

Agent 已经能驱动影棚的编辑链路，但要达到影棚的**全部能力**，还差七件事。本节给出差距清单与
分期方案；本轮只跑通 MVP，其余按阶段推进。

### 本轮已跑通（2026-12-10）

| 能力 | 落点 | 状态 |
|---|---|---|
| 单镜头提案：四种编辑 kind 都能提 | `desktop/src/main/external-apps/capsule-agent-llm.ts` | 已实现 |
| 多镜头改动卡：字幕 / 对白 / 画面提示词 | `desktop/src/main/external-apps/capsule-change-cards.ts` | 已实现 |
| 卡片带音色与语种（影棚要求 `voice_id`） | 同上 `cardVoice()` | 已实现 |
| `mode` 与 `image_preview_id` 透传到 `preview_edit` | `dashboard/src/components/CapsuleEditDialog.tsx` | 已实现 |
| 影棚四件 MCP 工具接线 | `desktop/src/main/index.ts` 的 `toolByAction` | 已实现 |

### 差距清单

| # | 差距 | 证据（现状） | 后果 |
|---|---|---|---|
| G1 | 改动卡只覆盖 4 种编辑里的 2 种 | `capsule-change-cards.ts` 的字段只有 `caption` / `dialogue` / `image_prompt` | 局部生成视频（`video`）从改动卡链路不可达 |
| G2 | Agent 不知道影棚当前能力 | 提案输入只有镜头摘要，没有 `capabilities` / `voices` | 会提出做不了的编辑（能力未启用、没有分轨、字幕未烧录） |
| G3 | 前置条件不在编辑契约里 | `ipc-contract.ts` 的 `CapsuleEdit` 未强制 `burned_in` / `erase_rect` / 分轨前提 | 失败发生在影棚侧，用户只看到一句笼统的失败 |
| G4 | 候选与版本语义不在 Agent 侧 | `get_edit_job` 的候选与 `edits/` 版本无人读取 | 关闭重开不能恢复已确认候选 |
| G5 | 付费口径只有界面标签 | 代价在桌面端 `estimateCost` 里算，提案里没有 `paid` / `provider` 字段 | Agent 提的方案没法告诉用户要花多少钱 |
| G6 | 逐句校对与区域一致性缺位 | 设计要求同一份校对文字与时间段、区域外画面与片长可核对 | 整片换语音/字幕无法保证字幕与配音一致 |
| G7 | 没有 eval 任务集 | `docs/eval/` 无本能力条目 | 改 Agent 提示词无法判定好坏 |

### 分期方案

#### 阶段 A · 能力对齐：Agent 只提做得到的编辑

**状态**：✅ 已实现（2026-12-10）—— 能力表与音色进提示词；被关掉的能力不再产出提案，
改为回一条缺项说明；改动卡落地前过滤掉执行不了的改动并写明缺什么。

- **目标**：提案前先读一次 `read_editable_project` 的 `capabilities` 与 `voices`，把「这个工作区
  能不能做这件事」作为硬约束喂给规划器；做不了时返回缺项说明，而不是提一个注定失败的编辑。
- **落点**：`desktop/src/main/external-apps/capsule-agent.ts`（快照能力透出）、
  `capsule-agent-llm.ts` 与 `capsule-change-cards.ts`（提示词与能力约束）、
  `desktop/src/shared/ipc-contract.ts`（能力字段镜像）。
- **验收**：桌面端 `capsule-agent-llm.test.ts` 与 `capsule-change-cards.test.ts` 各增一条
  「能力缺失时不产出该类编辑」的用例；`tsc --noEmit -p desktop/src` exit 0。

#### 阶段 B · 覆盖四种编辑：改动卡也能提局部生成视频

**状态**：✅ 已实现（2026-12-10）—— 改动卡新增 `video` 字段（镜头运动），采纳后是一条
`video` 编辑：从该镜头自己的静帧出发重生成片段。

- **目标**：改动卡的字段扩到 `video`（图生 / 文生 + `image_preview_id`）与 `image_region` 的
  参考图；四种编辑 kind 在提案与改动卡两条链路上都能表达。
- **落点**：`desktop/src/main/external-apps/capsule-change-cards.ts`（字段与归一）、
  `dashboard/src/utils/desktopBridge.ts`（类型镜像）、
  `dashboard/src/components/CapsuleChangeCardList.tsx`（卡片与采纳）。
- **验收**：改动卡测试覆盖每种 kind 的采纳形状；前端 vitest 全绿；`tsc -b` 无错。

#### 阶段 C · 候选、版本与恢复

**状态**：✅ 已实现（2026-12-10）—— 渲染请求 id 由修订与已确认候选推导（重试复用同一版本）；
候选按修订存取（跨修订不恢复）；工作区已确认的候选进规划提示词，Agent 知道什么已经做过。

- **目标**：Agent 读 `get_edit_job` 的候选，为「已确认候选」建立可恢复的集合；关闭或刷新后按
  `edits/` 版本恢复已确认候选与所选 `preview_ids`。
- **落点**：`desktop/src/main/index.ts`（候选读取）、`dashboard/src/components/CapsuleEditDialog.tsx`
  （候选状态与恢复）、`dashboard/src/utils/desktopBridge.ts`（候选类型）。
- **验收**：对话内「生成一项后重开界面」恢复确认状态；渲染失败重试同一版本不重复生成。

#### 阶段 D · 逐句校对与区域一致性

**状态**：✅ 已实现（2026-12-10）—— 烧录字幕可标注并指定要擦除的区域（随请求发 `burned_in` 与
`erase_rect`）；逐句校对超出镜头时长时给出提示；整片换语音与整片换语音加字幕在同一版本互斥。

- **目标**：整片换语音与整片换语音+字幕复用同一份校对文字与时间段；烧录字幕先指定区域并预览
  擦除效果；区域外画面与片长可核对；两种整片配音模式在同一版本互斥。
- **落点**：`dashboard/src/components/CapsuleEditDialog.tsx`（校对表格、区域框、擦除预览）、
  `desktop/src/shared/ipc-contract.ts`（`erase_rect` / `burned_in` 的镜像与校验）。
- **验收**：逐句对照台词与字幕；核对覆盖前后帧与总时长；两种配音模式互斥的用例。

#### 阶段 E · 付费口径与授权

**状态**：✅ 已实现（2026-12-10）—— 卡片带 `paid` 与 `provider`，界面在采纳前显示这一步会调用
哪个付费供应商；付费调用只在用户显式采纳后发生，失败的请求不自动重发。

- **目标**：提案里带 `paid` / `provider` / 代价说明，界面在采纳前就显示「这一步会调用付费供应商」；
  未知结果的付费请求不得在后台自动重新发起。
- **落点**：`desktop/src/main/external-apps/capsule-agent.ts`（`estimateCost` 的结果上浮到提案）、
  `dashboard/src/components/CapsuleAgentPanel.tsx` 与 `CapsuleChangeCardList.tsx`（代价标签）。
- **验收**：提案 JSON 含代价字段；界面在付费动作前显示并要求用户显式确认。

#### 阶段 F · 评测任务集

**状态**：✅ 已实现（2026-12-10）—— `docs/eval/tasks/capsule-agent-editing.yaml` 登记 CAP 域 12 条
（10 条自动化 + 2 条真机 `live` 任务，`status: planned`）；`docs/eval/README.md` §6 登记 CAP 前缀。

- **目标**：按 [eval 规范](../../eval/README.md) 登记本能力的任务集，固定 L0–L3 判定，让「Agent 提的
  方案能不能被执行」有可重复的证据。
- **落点**：`docs/eval/examples/` 新任务集 + `docs/eval/README.md` 的计数行。
- **验收**：`make test-eval`（或 eval 校验命令）通过；需求条目挂上任务 ID。

### 本轮边界

阶段 A–F 全部落地：改动卡与单镜头提案都产出**影棚能接受的编辑形状**（音色、语种、`mode`、
`image_preview_id` 齐备），只提这个工作区做得到的编辑，候选可按修订恢复、渲染可重试同一版本，
逐句校对与烧录区域可核对，两种整片配音模式互斥，代价在采纳前可见，并有 CAP 域评测任务集。
交接后的工作区也变成**可直接执行**的复刻项目。

## 验收与续跑

### 无人值守开工检查

- 需要浏览器的任务必须在开工时使用计划中的浏览器打开验收页面，核对能否访问和操作。若系统要求用户批准，必须当时发起授权请求，注明浏览器、页面和验收用途，集中提出已知的授权项。已有授权就直接验证。
- 等待批准期间继续接口设计、实现和无需浏览器的验证。浏览器验收单独记为等待授权，通过实际页面操作后更新结论。

### 验收项

| 验收项 | 实现状态 | 核验 |
|---|---|---|
| E1 项目读取和权限边界 | 部分实现·待真机验证 | 阶段 A：能力与音色进提示词，缺能力时回缺项而不是一条注定失败的编辑。越界媒体/错误修订的拒绝与旧手工入口仍待桌面集成验收。 |
| E2 配音版成片 | 未实现（需真实提供商） | 改图与视频候选的确认链路已具备（阶段 B 的 `video` 字段、阶段 C 的候选恢复），真实换语言配音成片待真机。 |
| E3 配音字幕版成片 | 部分实现·待真机验证 | 阶段 D：烧录字幕的 `burned_in` 与 `erase_rect`、逐句校对超时段提示已落地；试听与成片逐帧核对待真机。 |
| E4 恢复与重试 | 部分实现·待真机验证 | 阶段 C：候选按修订存取、渲染请求 id 由修订与已确认候选推导（重试复用同一版本）。「模拟一次渲染失败后重试」的真机复验未做。 |

本地测试必须区分模拟 MiniMax 产物和实际提供商产物。允许使用合成示例测 FFmpeg、任务状态与前端交互；E2/E3 的真实提供商结果需要可用的 MiniMax 环境、由用户选择的素材和明确的生成动作。网页必须保持普通浏览器中的桌面能力提示。

正式桌面验收必须从解压后的 Windows ZIP 启动 `Octop.exe`，并以它所在的目录为根。影棚须从 `data/components/capsule-cinema/<版本>/` 启动编辑 MCP，使用 `data/runtime/python/python.exe` 和应用目录内的 FFmpeg。测试工作区、候选和成片须保存在受管输出目录中，临时文件和日志须分别位于 `data/temp/` 和 `data/logs/`。验收还须移动整个应用目录后复测。具体目录边界见[Windows 绿色版目录隔离](../../windows-green-directory.md)。

### 开发断点

上一轮的 Capsule Cinema 副本和合成样本留在开发会话的临时工作区，用于对照代码和复跑单环节测试。副本、系统 Python 以及外部系统临时目录不能作为绿色版工作区、运行时或验收配置。

| 阶段 | 当前记录 | 恢复动作 |
|---|---|---|
| 0 评估与设计 | 设计与 MCP 契约已成文。2026-12-05 复核 Octop 工作区可读取，当前文档可以更新。Capsule Cinema 原目录在上一轮拒绝写入，先沿用工作副本。 | 基线为 Octop `277f884c` 与 Capsule `08e33ab`。保留两个工作区内已有改动。 |
| 1 Capsule 侧项目、候选与版本 | 可写副本的当前定向测试 8 项通过。经 stdio 核实四个 MCP 工具均已注册，样本读出 2 个镜头、2 条对白、1 条字幕、总时长 6 秒。 | 副本在上一轮开发会话的临时工作目录（路径见会话记录）。补齐字幕擦除预览，并校验换字幕模式在已替换镜头里不会重新铺旧字幕。核对补丁能否应用到正式项目。 |
| 2 Octop 桌面接入和编辑页 | 编辑弹窗、重渲入口、共享 IPC 类型、preload 和主进程处理器均已落盘。Dashboard 和桌面 TypeScript 检查通过。现有托管 Capsule 仍作为 CLI 注册，编辑处理器只接受 MCP 条目。 | 让托管入口可以启动编辑 MCP 并保留原 CLI 路径。对齐图片、音频和视频的类型及播放协议。补齐图生视频、字幕擦除框和试听，验证候选与渲染版本恢复。 |
| 3 回归、真机及续跑记录 | 合成样本已在副本的 `output/octop-edit-smoke` 创建。针对单环节的测试已过。E1–E4 的桌面集成验收与两份真实成片尚未完成。 | 开工时先处理浏览器授权。待受管 MCP 接入后，将合成样本放入测试 ZIP 的受管输出目录，从 `Octop.exe` 跑完整流程。再用真实 MiniMax 和已选素材验证两份成片。 |

2026-12-05 的可复现检查为 Capsule 副本运行 `python -B -m pytest -q -p no:cacheprovider tests/test_remake_editing.py tests/test_remake_edit_media.py`（`PYTHONPATH=lib`），Desktop 运行 `node node_modules/typescript/bin/tsc --noEmit`，Dashboard 运行 `node node_modules/typescript/bin/tsc -b`。
