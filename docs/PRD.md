---
标题: Octop 产品需求文档（PRD）
类型: 需求
状态: 活文档
最新核实: 2026-12-28
代码基线: /opt/Octop @ develop
代码核对日期: 2026-11-30
飞书文档: https://my.feishu.cn/docx/UEaUdKWvhogGGKxDdp6cjRYinoh
---

# Octop 产品需求文档（PRD）

> 文档类型：产品需求文档（Product Requirements Document）
> 状态：**活文档（Living Document）** — 随代码演进更新，最新核实 2026-12-28
> 代码基线：分支 `develop`（版本口径见 [交付矩阵 §4](./RELEASE-MATRIX.md)）
>
> 本文回答「产品是什么、为谁服务、要做什么、做到什么程度算完成」。
> **本文只维护产品口径与状态**：技术实现细节见 [架构文档](./architecture.md)，用户操作见
> [用户指南](./user-guide.md)，接口契约见 [API 参考](./api.md)，交付形态与渠道见
> [交付矩阵](./RELEASE-MATRIX.md)，**全部文档的索引只有一处**——[docs/README.md](./README.md)。
> 专题规格与步骤模型见 [视频生产工作台 PRD](./design/video-production-workbench/PRD.md)，
> 桌面桥接动作与错误码见 [桌面视频桥接契约](./design/desktop-video-bridge-contract.md)。

**最近一次修订（2026-12-28）**：新增 **§3.2.5.2 对话式制作「文生图」图片模式（T-009）**——对话式制作工作台支持自动识别图片意图或显式选择图片模式，只走 `/api/llm/media/images/generations` 生成图片并预览/导出，不调用 `produce_video`、不出 MP4；实现落点见 [胶囊对话实施文档 §16.5](./capsule-conversation-implementation.md#165-对话式制作文生图图片模式2026-12-28-落地)。

**上次修订（2026-12-22）**：新增 **§4.1.1.3 双机开发任务的公共后台边界（T-008）**，并落地对应收口——
A 组 PR #85 曾为 `/micro-drama` 侧栏入口在 `src/octop/infra/users/preferences.py` 增加 `"micro-drama"` 一行；
`feature/t008-integration` 已将侧栏布局改为**前端本机存储**（`sidebarNavStorage.ts`，按用户 id 隔离），
后端那份白名单**冻结为旧版远程布局的兼容读**（保留既有条目，不再为新侧栏 key 增加条目）。
后续跨入公共后台的改动仍须先确认归属。

**上次修订（2026-12-03）**：新增 **§4.1 S8「只引用当前目录内的资源，不依赖机器环境」**（红线级）——
绿色版运行时只允许引用应用目录内的资源，外部工具（ffmpeg / ffprobe）、字体、组件、运行时、
缓存与日志一律取自或落在应用目录内，不得依赖系统 `PATH`、注册表、全局安装工具或用户目录。
同批完成代码侧修复：ffmpeg / ffprobe 在正式绿色版只从应用目录查找（新增 `main/external-apps/tool-paths.ts`，
随包落在 `resources/tools/`）、中文字幕字体和预设组件也限定在应用目录内、
运行时分片安装根从 `%USERPROFILE%\.octop` 改为应用数据目录。

**上次修订（2026-12-01，2026-12-02 补充）**：新增 **§3.8 用户额度与用量体系（积分体系复核结论）**——记录「当前无积分体系、
已有 Token 配额 + 用量账本且与 LLM 调用关联」的复核结论、代码落点与接积分所需补齐项；
补充账号归属口径：额度绑在后台 `users.id`，微信扫码只是取得该 ID 的方式之一，并补入身份贯穿到 LLM 链路的代码落点。

**上次修订（2026-11-30）**：新增 **§4.1.1.2 登录身份来源与设备会话边界**（绿色执行版复用外部后台
微信 SSO；设备会话在外部后台下自动禁用）；新增 **§4.1 S7「一律使用外部后台、禁用本机后台」**（红线级，
调试与正式部署同口径）与 **§4.1.1 执行口径**（含收口清单与判定命令）；新增 §3.2.1
「PC 桌面端视频制作能力范围、入口与打包义务」（远程 thin 壳显示「本机视频制作仅在桌面客户端中可用」
属**预期行为**，不改壳、不补桥）；新增踩坑 D5。

**更早修订（2026-11-26）**：按「一个主题一份文档」瘦身本文——删除与 [交付矩阵](./RELEASE-MATRIX.md)、
[README 路线图](../README.md#-roadmap)、[docs/README.md 索引](./README.md) 重复的 §7/§9/§10，
把 §6 的执行细节指向 [后端夜间全量测试运行手册](./backend-nightly-repair.md)，把 §4.1 的打包事实
指向 [桌面 Windows 构建](./desktop-windows-build.md)；补入多平台规格导出能力、
桌面本机向导的配音/配乐路径限制；关闭 §8 Q5。

**历史设计变更摘要**（完整决策与依据见各章节）：

| 日期 | 变更 | 落点 |
|---|---|---|
| 2026-11-20 | 确立 §4.1 桌面壳六条产品硬约束（S1–S6）与 thin 内核绿色版为默认交付形态 | §4.1 / §5 |
| 2026-11-22 | 素材与数据所有权本地化：素材本体与分类信息归客户端本机，外部服务器仅承担 AI 识别 | §3.7 |
| 2026-11-23 | 桌面端开发模式（外壳直连远程后台 + 本地前端热更新） | §4.2 |
| 2026-11-24 | 桌面端本机素材库与本机视频向导落地；明确开发反馈优先级（先接通远程 API） | §3.7 / §4.2 |
| 2026-12-03 | 桌面端开发热重载：外壳源码保存后自动构建并重启应用 | §4.2 |
| 2026-12-03 | Windows 绿色版目录隔离覆盖开发依赖、打包验收和组件子进程 | §4.1 |
| 2026-11-30 | 新增 §4.1 S7「一律使用外部后台、禁用本机后台」红线与 §3.2.1 桌面端视频制作能力范围 | §4.1 / §4.1.1 / §3.2.1 |
| 2026-11-30 | 补回 §4.3 微信登录调试开关（D7）——上游有完整原文但二开线迁移时未随迁，导致文档与 DSK-003~006 引用断链 | §4.3 |
| 2026-11-30 | 新增 §4.1.1.2 登录身份来源与设备会话边界：绿色执行版复用外部后台微信 SSO，`DeviceSessionClient` 在非回环后端（S7 外部后台）下自动禁用，不产生 `/api/auth/device/*` 请求 | §4.1.1.2 |
| 2026-12-01 | 复核用户积分体系：确认无积分/余额体系，已有 Token 配额与用量账本并已关联 LLM 调用；记录补齐积分所需的账户、流水、预扣与旁路覆盖 | §3.8 |
| 2026-12-02 | 补充 §3.8 账号归属口径：额度绑后台 `users.id`，微信扫码建号/绑定与 JWT→configurable.user 链路，明确跨设备共享、换 openid 独立、非微信专属 | §3.8 |
| 2026-12-03 | 新增 §4.1 S8「只引用当前目录内的资源，不依赖机器环境」红线：绿色版只用应用目录内资源（工具/字体/组件/运行时/缓存/日志），并记录同批代码修复 | §4.1 |
| 2026-12-22 | 记录 T-008 公共后台边界例外：PR #85 为 `/micro-drama` 侧栏 key 修改 `src/octop/infra/users/preferences.py` 一行（`SIDEBAR_NAV_KEYS` 加 `"micro-drama"`）；重申公共后台原则上不修改，此为个例 | §4.1.1.3 |
| 2026-12-22 | 解决 T-008 公共后台例外：侧栏布局改为前端本机存储（按用户 id 隔离）；`preferences.py` 的 `SIDEBAR_NAV_KEYS` 冻结为旧版远程布局兼容读（保留既有条目，不再为新侧栏 key 增加条目） | §4.1.1.3 |

---

## 1. 产品定义

### 1.1 一句话定位

**Octop 是一个自托管（self-hosted）的多用户、多专家 AI 助手平台**——单进程启动，
同时提供 Web 控制台、原生桌面客户端、CLI、HTTP/WebSocket API 与 IM 通道接入，
面向团队、家庭与个人，强调数据留在自己的机器上。

> 素材与数据所有权的现行口径见 §3.7。

### 1.2 产品愿景

让用户拥有一套**独立且可协作**的「数字生命体」环境：每个专家有独立人格、工作区与
记忆，既能并行工作，也能通过 AgentTeams 协作完成多步骤任务；既能在本地完整运行，
也能按需把重活交给云端。

### 1.3 产品定位的分化（关键）

当前产品线实际上分化成**两个互补的产品面**，需求取舍必须按面区分，不能混为一谈：

| 产品面 | 定位 | 面向用户 | 交互形态 | 代表功能 |
|---|---|---|---|---|
| **通用助手平台**（Web / CLI / 桌面通用模式） | 完整的 Agent 控制台 | 开发者、进阶用户、管理员 | 专家/团队/云端多分组、模型配置、连接器、插件 | 创建专家、ACP、知识库、通道、定时任务 |
| **素材与视频专用应用**（桌面精简模式） | 面向素材管理与视频生成的专用工具 | 内容创作者、电商运营 | 单一对话框 + 产品素材库，不暴露通用控制台 | 目录导入 AI 识别、产品视频向导（四阶段）、多平台规格导出、配音配乐 |

> 这一分化是 [桌面端「直接对话框」改造](./desktop-direct-chat-panel.md) 的根本依据：
> 桌面端正在从「通用控制台」收敛为「专用应用」，**浏览器端行为保持不变**。

---

## 2. 目标用户与场景

| 用户画像 | 核心诉求 | 主要入口 | 关键场景 |
|---|---|---|---|
| **内容创作者 / 电商运营** | 把商品图片批量变成产品视频 | 桌面精简模式 | 目录导入素材 → AI 自动分组 → 选曲配音 → 向导出片 |
| **团队 / 家庭管理员** | 一套共享、可隔离的 AI 助手 | Web 控制台 | 多用户多专家、权限与页签勾选、专家共享 |
| **开发者 / 进阶用户** | 可编程、可嵌入的 Agent 能力 | CLI / API / ACP | `octop acp`、HTTP/SSE/WS、委派给 OpenCode/Claude Code |
| **IM 重度用户** | 在聊天软件里驱动 AI | IM 通道 | 飞书/钉钉/QQ/微信/企业微信、定时任务主动推送 |

### 2.1 核心用户旅程（专用应用面）

```
登录（扫码 SSO） → 自动获得默认助手（R1/R2）
    → 直接进入可输入的对话框（R3/R4，无「创建专家」墙）
    → 素材库目录导入 → 服务端调用远程多模态模型 AI 分组
    → 选取素材 → 产品视频向导四阶段（产品与素材 → 营销方案 → 分镜生产 → 输出交付）
```

> 素材本体与分组结果的落点见 §3.7；四阶段的步骤模型与阶段内的操作定义见
> [视频生产工作台 PRD §2](./design/video-production-workbench/PRD.md)。
> 本旅程每一步对应的需求条目见 §4。

---

## 3. 产品能力全景

能力按层组织，与 [架构分层](./architecture.md#1-layering) 对齐：

### 3.1 助手与专家
- 每用户可建多个专家，各自独立工作区、供应商、通道、定时任务
- 16 种 MBTI 人格模板 + 自定义系统提示词
- 专家库扫描、专家市场、同实例专家共享
- **AgentTeams（Beta）**：协调者 + 成员专家协作
- 默认助手引导：新账号（含 SSO）自动获得 `general-assistant`

### 3.2 素材与视频（专用应用核心）
- **产品素材库**：按用户隔离的素材管理。目录导入由**服务端**调用远程多模态模型识别分组
  （**推理职责边界的唯一权威**见 [导入架构](./product-library-import-architecture.md)，客户端不跑模型）；
  素材本体与分类信息的落点见 §3.7
- **产品视频创作**：四阶段——产品与素材 / 营销方案 / 分镜生产 / 输出交付；LLM 生成分镜、
  草稿编辑确认、导出。步骤模型见 [工作台 PRD §2](./design/video-production-workbench/PRD.md)
- **多平台规格导出**：同一份分镜按目标平台输出不同画幅的成片文件（抖音 / 小红书 / 视频号 / 快手 /
  B 站 / TikTok / Instagram / YouTube 及自定义），**只产出文件，不做平台自动上传**
- **跨产品分类选材（防回退）**：主产品与多选的素材来源分类独立管理，切换查看分类须保留已勾选素材，
  完整选材须用于分镜与渲染。口径见 [跨产品分类选材](./product-video-multi-category-materials.md)，
  验收以 [工作台 PRD §7](./design/video-production-workbench/PRD.md) 为准
- **成片交付与多输出不回退**：桌面端按各输出目标的真实尺寸与帧率渲染，逐目标进度、失败重试与
  单 MP4 / 批量 ZIP 交付；网页环境无本机渲染时提供 Remotion Studio 工程 ZIP 并标记交付类型。
  规格见 [工作台 PRD §4](./design/video-production-workbench/PRD.md)
- **配音**：免费档 Windows SAPI 本机合成 / 付费档服务端 MiniMax，失败按免费档降级。
  **路径覆盖**：Web 向导与桌面本机渲染路径已接入；**桌面本机向导（LocalVideoWizard）暂未接入**
- **配乐**：服务端曲库、试听与 BPM 搜索、时长按小节吸附；曲库不随客户端分发
  （客户端本地分发的合规边界见 §8 Q4）

#### 3.2.1 PC 桌面端视频制作：能力范围、入口与打包义务（2026-11-30 补入）

> 补入原因：`release-remote` 里出现「本机视频制作仅在桌面客户端中可用。」，容易被当成缺陷。
> **先说结论：远程 thin 壳是既有的、一直在正常使用的 Web 路径产品，显示该提示符合设计，
> 不要改它、也不要给它补桥。** 本节只固化「哪种壳承担本机出片」「入口在哪」「发版注意什么」，
> 避免拿远程壳去对标本机出片能力（见 §5 D5）。

**产品预期**：PC 桌面端应**直接具备可用的视频制作功能**——这一条由**注入完整桥的桌面壳**承载：
左侧栏三个入口（「视频制作」「本机素材库」「视频生成环境检测」）可直接使用，从本机素材
勾选后走完分镜到本机出片。远程 thin 壳不提供本机素材库与本机出片，它是**另一个既有产品**，
不是「本机出片没做出来」，二者不互相要求。

**能力范围按壳形态区分（唯一权威判定表）**：

| 壳形态 | 页面来源 | 注入桥 | 本机视频制作 |
|---|---|---|---|
| **注入完整桥的桌面壳**（预加载 `desktop/src/preload/index.ts`） | 内嵌 `octop://app` 或外部后台 | `octopDesktop` + `octopDesktopVideo` + **`octopDesktopLibrary`** + `octopDesktopRuntime` | **可直接出片**；完整本机素材库与本机渲染 |
| **远程 thin 壳**（`release-remote`，既有产品） | 远程服务器 `https://ocbot.aixifs.com/videogen` | **仅** `octopDesktopVideo`（`desktop/src/preload/video.ts`），**无** `octopDesktopLibrary` | 按设计走 Web 向导 + 服务端交付；「本机视频制作仅在桌面客户端中可用」是**正常提示**，不是故障 |

> **与 S7 的关系（2026-11-30 补）**：S7 禁用的是**本机后台**，**不禁用本机渲染**。
> 因此「注入完整桥 + 连外部后台」的桌面壳是 S7 之下**本机出片的正确形态**——
> 后台在远端，素材与渲染在本机，两者互不矛盾。要点见 §4.1 S7 与 §4.1.1。

**为什么远程壳必然显示该提示（设计如此，不需修复）**：

1. 前端 `LocalVideoWizard/index.tsx` 用 `isLocalLibraryAvailable()` 决定 `browserMode`；
   该函数只认 `window.octopDesktopLibrary?.request`（`api/localLibrary.ts`）。
2. 远程 thin 壳的 preload 是 `desktop/src/preload/video.ts`，按设计**只暴露视频桥**
   （注释明确 "no octopDesktop, no local file/shell surface"），因此 `browserMode` 必为 `true`。
3.  **结论**：这是远程壳的正确行为。**不要**改 `preload/video.ts`、不要补 `octopDesktopLibrary`、
   不要拿完整桥壳的验收标准去要求远程壳。

**打包/构建注意事项（发版必做，不可只改源码）**：

- 要让桌面端**直接出片**，交付物须是**注入完整桥**的壳；用哪套构建脚本取决于是否内嵌前端，
  但**两者都不应起本机后台**（S7）。发版说明写明当前产物形态，避免用户拿远程壳误以为本机出片可用。
- 远程 thin 壳的前端是**独立部署单元**：改 `dashboard/` 后需重新 `npm run build` 并把
  `src/octop/dashboard/` 部署到服务器；只重打 exe **不会**带回新 UI（见 [交付矩阵](./RELEASE-MATRIX.md) §1 认知坑）。
- 构建时的 `OCTOP_DESKTOP_URL` 一旦固化进 `REMOTE_DASHBOARD_URL`，产物即为远程形态；
  `electron.vite.config.ts` 的该行为与 S7 无关，但**内外形态不要混淆**（见 [桌面 Windows 构建 §7.3](./desktop-windows-build.md#73-桌面客户端显示本机视频制作仅在桌面客户端中可用)）。
- 发版前按 [桌面 Windows 构建 §7.3](./desktop-windows-build.md#73-桌面客户端显示本机视频制作仅在桌面客户端中可用)
  做一次真机入口检查（三个入口可点、素材库可列、本机渲染可提交），再对外发布。

#### 3.2.2 侧栏「动作行」与外部应用 MCP 入口（2026-12-01 补入）

> 补入原因：桌面端左侧栏可通过 MCP 调用本机其他应用（首个落地：胶囊影棚
> Capsule Cinema 的「重新渲染视频」）。这条链路横跨**前端动作行 → 桌面端 MCP 代理 →
> 外部应用进程**，外加一份**位于用户数据目录**的外部应用配置。任何一环缺失，用户看到的
> 都只是「入口不见了」或「点了没反应」，但根因完全不同——需要一张判定表来快速定位。
> **完整操作手册（给 AI Agent / LLM）：[桌面端外部应用 MCP 接入手册](./desktop-external-apps-mcp.md)。**
>
> **扩展架构（2026-12-07 建档，实施中）**：本节的现状是「用户手填目录 + 命令 + 参数」
> 才能接入一个外部应用。目标是改成**声明式 manifest 接入**——
> 应用自带一份 `octop-extension.json`，桌面端读 manifest 自动注册、校验、
> 列出工具、可视化调用，**加一个新应用不需要改桌面壳的源码**。
> 需求与验收（E1–E9 / AC-1..AC-13）：
> **[MCP 扩展架构需求](./mcp-extension-architecture-requirements.md)**。

**产品预期**：桌面端左侧栏可以出现**动作行**（不跳转路由，点击后执行一次任务），
用来通过 MCP 调用本机已配置的其他应用。当前落地入口：

| 入口 | 所在分组 | 行为 |
|---|---|---|
| **重新渲染视频** | 视频 | 调用胶囊影棚 MCP 的 `reassemble_workspace`，重跑配音、字幕与合成。成片交互见[重新渲染成片预览](./design/video-production-workbench/rerender-result-preview.md)。 |

**工作区从哪来（2026-12-03 补入）**：影棚只在**自己的** `output/` 下工作，且要读
`<workspace>/storyboard.json` 才知道镜头顺序 —— 那是「可重渲染工作区」的唯一判据。
所以桌面端不再让用户手填路径，而是**列出影棚 `output/` 下真实可用的工作区**供选择；
记不住的、属于别的工具的目录（比如 rea-video 的 `out/`）会被识别出来并说明原因。

> **这条链路的完整待实施清单**（按「Octop 侧 / capsule-cinema 侧 / rea-video 侧 / 待拍板」
> 四类分档，含落点、判定标准与实施顺序）：
> **[视频工具链集成：待实施清单](./video-toolchain-integration-plan.md)**。

**模型配置从哪来（2026-12-03 补入）**：桌面端是**统筹层** —— 它连接后台与本机 MCP 服务。
影棚调用模型时用的 `CREW_MODEL_NAME` / `CREW_API_KEY` / `CREW_BASE_URL` 由桌面端
**从后台读取后注入子进程环境**，影棚本地不再需要留一份配置副本。
换模型只在后台「模型」页操作，影棚下次启动就跟着换。

**与 §3.2.1 的关系**：§3.2.1 管「哪种壳承担本机出片」；本节管「侧栏动作行怎么加、
外部应用怎么配、为什么入口可能看不见」。两者共享同一条**打包纪律**（见下方 D6）。

**用户可见的前置条件（必须让用户知道）**：

- 动作行**只在桌面客户端可用**（需经 preload 的 IPC 通道起外部进程）。
  网页端点开会提示「当前环境不支持外部应用调用」。
- 动作行出现 ≠ 能用：**外部应用必须先在「外部应用」里配置**。
  未配置时点开会明确提示「未找到 XX 外部应用」，并给出配置指引——
  这是**设计如此**，不是故障。
- 外部应用配置**按机器保存**（Electron userData 目录下的 `external-apps.json`），
  **不随安装包分发**，也不上传服务器。用户需自行指向本机的应用目录。

**打包纪律（与 §3.2.1 同源，最易踩）**：

- `build-exe.ps1` **不构建前端**，只消费已有的 `src/octop/dashboard` 产物。
  → **改完 `dashboard/` 必须先重建前端再打包**（`cd dashboard && npm run build`），
  否则打出来的是旧 UI，入口「凭空消失」。
- 打包前置检查只校验前端产物**是否存在**、**不校验新鲜度** → 旧产物在即放行，
  **静默产出缺功能的 EXE**。发版前必须做一次
  「grep 新功能特征串 <exe 内嵌 dashboard>/assets/*.js」的实检（手册 §5.3）。
- 打包版加载的是**内嵌**前端（`resolveRemoteDashboardUrl` 在 packaged 时返回 `null`），
  内嵌资源是否更新直接决定用户能否看到新入口。

#### 3.2.3 对话修改拆解结果并渲染新版

> 状态：**部分已实现**（2026-12-10 核实）。
>
> **已实现（v1 切片）**：复刻编辑器内的对话面板 → 改动卡（按镜头展示字幕/配音文案的修改前后）
> → 「应用并渲染」→ 保存为**项目内递增版本**（`release/v<N>/local-remake.mp4`）→ 本机渲染 →
> 成片预览标明版本号。规划走中转站 LLM，请求体只含分镜摘要（镜头号、字幕文本、配音文案文本），
> 不含本机路径与素材库内容；模型不可达时回落到本地规则。

**2026-12-10 追加（胶囊影棚侧）**：影棚的改动卡链路补齐——多镜头多字段卡片（字幕 / 对白 /
画面运动）带音色与语种，只提这个工作区做得到的编辑；拆解结果的交接改为递**复刻项目**，
所以「重新渲染视频」里能直接进本地编辑器渲染成片，不必先生成付费的分镜视频。
详见 [capsule-editing.md](./design/video-production-workbench/capsule-editing.md)。
>
> **本切片的口径边界（已定）**：只做**字幕与配音文案**。字幕烧录进画面，改完在成片里立即可见；
> 配音文案只记录进草稿与版本，**声音仍由所选音轨决定**——本机渲染管线不读台词文本，
> 要让配音真正变化须另行接入 TTS 或影棚付费通道（不在本切片）。
>
> **尚未实现**：素材库选图、本机短片替换、后台图生视频、镜头重排、对话页（`/chat`）承载形态。
> 本切片的对话入口是**编辑器内的对话面板**，不是桌面对话页：后端对桌面端外部应用零感知，
> 走 `/chat` 需要新增服务端工具通路。
>
> 实施规格见
> [video-edit-change-card.md](./design/video-production-workbench/video-edit-change-card.md)。

从「拆解完成」窗口点击「用对话修改视频」，复用桌面对话页面并自动带入本次拆解结果。对话顶部始终显示正在编辑的视频及版本。用户可以用自然语言指定修改，例如「把第一个镜头的字幕改成『登机箱也能装下一周行李』，把结尾配音改成『点击查看尺寸』」。

Octop 生成改动卡，按镜头展示字幕和配音文案的修改前后。用户可以「继续调整」，也可以点击「应用并渲染」。确认后保存独立版本并发起本机渲染。完成后沿用现有成片预览，标明实际渲染版本，提供播放、打开文件位置和继续修改。渲染失败时保留已保存的版本，允许重试该版本。

- **文件与版本**：保留原始拆解产物（如 `report.html`、`VIDEO.md`）供回看。首次编辑时由客户端将已支持的拆解字段转换为可编辑的制作工作区。AI 提议针对镜头标识和允许字段的改动，客户端在用户确认后校验项目、基准版本及字段，将变更写入新版本的分镜与实际渲染输入。渲染任务绑定该版本，读取该版本的输入并输出独立成片。
- **首版范围**：支持按镜头修改字幕和配音文案，必要时重新生成配音。支持从本地素材库选择一张已有图片，替换指定镜头的画面。还支持用已有本机短片替换指定镜头，或将选中的本地图片交给已接入的后台生成短片。镜头重排安排在后续迭代。
- **从本地素材库选图**：用户可以说「把第 2 个镜头换成素材库里的黑色登机箱正面图」。客户端使用素材库现有的名称、标签和识别摘要检索，在改动卡展示候选缩略图。多张匹配时由用户点选，也可打开素材库手动挑选。确认后由客户端校验素材可用性，将所选图片引用写入对应镜头的新版本分镜及实际渲染输入。素材缺失时提示重新选择。
- **数据边界**：素材搜索、选取、文件读取和工作区写入均在本机完成。远程 AI 只接收当前修改所需的文本和分镜摘要，可以提取搜索条件。素材库、缩略图、本机路径及已有本机短片留在客户端。只有用户在改动卡确认用于图生视频的选中图片，才随任务上传到现有后台。
- **一次确认出片**：改动卡按镜头列出使用本地图、使用已有视频或生成短片，并显示所选素材、目标时长和生成要求。后台提供费用或积分估算时，在确认前展示。包含生成任务时，主按钮为「生成并渲染」。确认后自动生成短片、下载到本机项目、回填新版分镜、由胶囊影棚合成并展示完整 MP4。进度区区分镜头生成、合成和完成。
- **后台接入**：Octop 负责协调任务，现有后台提供图生视频，胶囊影棚负责本机合成。首版先验证并接通一条模型路线，核对已部署的任务提交、状态查询、视频取回以及规格与计费信息。通用对话接口提供制作指令，实际视频生成以后台已部署的专用接口为准。片段按项目、分镜版本和镜头绑定，成功片段可复用。某个镜头失败时仅重试失败镜头，或由用户明确选择静态图替代后继续合成。
- **验收**：从实际拆解结果进入对话，修改字幕和配音，从本地素材库选图替换镜头，并在同一版加入一个后台图生视频镜头和一个已有本机视频镜头。用户确认一次后，在完整 MP4 中看见并听见对应改动。原始拆解和旧版成片可回看，失败时可按同一版本重试并复用已成功的片段。

#### 3.2.4 图生视频时长边界与资源策略（2026-12-26 补入，2026-12-27 修订）

> 状态：**产品硬约束**。适用于对话式制作与锁定分镜生产；不改变 §3.2 的
> 「产品与素材 / 营销方案 / 分镜生产 / 输出交付」四阶段模型（不得改名或扩成五阶段）。
> 2026-12-27 修订：取消写死的「15 秒 = 2×6s video + 1×3s still」，改为按当前引擎的
> 单次生成时长范围动态约束，拆分可调整。

- **固定的是引擎时长范围，不是拆法**：单次图生视频的合法秒数由当前引擎/模型决定
  （真源 `capsule-cinema/lib/config/video_engines.yaml`，经 `GET /api/llm/media/config`
  的 `video.duration` 下发到桌面规划器；旧后台缺该字段时按引擎目录回退）：

  | 引擎 / 模型 | 单次时长 | 档位 |
  |---|---|---|
  | `gateway-minimax-hailuo-2.3` / HL2.3 | 6–10s | **离散档位**：768P 为 6s / 10s，1080P 仅 6s（不接收 7–9s） |
  | `gateway-minimax-h3` + `MiniMax-H3` | 4–15s | 任意整数秒 |
  | `gateway-minimax-h3` + `MiniMax-H3-Max` | 5–15s | 任意整数秒（H3-Max 最短 5s） |
  | `gateway-seedance2.0` / Seedance 2.0 | 4–15s | 任意整数秒 |

  规划器按该范围（含离散档位）校验每个 `video` 镜头的秒数，影棚侧
  `VideoEngineSpec.validate_duration()` 在提交付费任务前再次校验。
- **可调整拆分**：目标总时长、镜头数量与 `video`/`still` 组合不再写死；用户可在对话中说明
  目标时长或逐镜修改，规划器按引擎约束与每日配额生成合法方案。
- **默认资源策略**：优先用满当前引擎允许的单镜最大时长以减少视频调用次数，剩余时长由
  `still` 镜头补齐。例：同为 15 秒，HL2.3 下推荐 `10s video + 5s still`（1 次视频调用），
  H3-Max 下推荐 `1 × 15s video`（1 次视频调用）。该策略通过确定性拆分计算后写入规划指令，
  不是分镜方案中的存储字段；对话中仍可逐镜调整。
- **每日配额**：上游每天最多 **3 个真实视频镜头**；一份分镜方案中的 `video` 镜头数不得超过 3，
  且须在一天内可执行。
- **静帧补齐**：其余时长由 `still` 镜头（文生图静帧 + 静态片段）补齐，不占视频额度、
  不调用付费视频引擎；显式静帧镜头不等同于视频引擎失败后的静帧兜底，不得混淆或关掉兜底检测充数。
- **实现映射**：`Shot.kind` → `LockedScene.video_generation_type`（`video` → `image_to_video`、
  `still` → `still_image`），字段、校验与旧草稿兼容策略见
  [对话式制作实现 §15.2](./capsule-conversation-implementation.md#152-分镜规划的资源能力边界2026-12-26)。

#### 3.2.5 对话式出片与视频模型切换 MVP（2026-12-27 定稿）

> 状态：**口径已定，核心链路已落地（2026-12-27）**。后台侧对应口径见 octop_server `docs/PRD.md`；实施落点见 [胶囊对话实施文档 §16](./capsule-conversation-implementation.md#16-对话式出片与视频模型切换-mvp2026-12-27-定稿)。组件版本锁唯一来源为仓库根 `component-locks.json`，详见 §3.2.5.1。**2026-12-28 追加**：同一条对话式制作链路新增「文生图」图片模式（T-009），口径见 §3.2.5.2；视频四项范围不变，图片模式是叠加而非替换。

**目标**：未打包开发版的对话式制作端到端产出可下载 MP4；视频模型可按后台配置切换——当前默认 `MiniMax-Hailuo-2.3`，之后可改为 `MiniMax-H3-Max` / `MiniMax-H3` 等 new-api 支持的模型。

**范围（仅四项，不得扩展）**：

1. **T0 下载通路**：loopback 放行 `GET /videos/{id}/content`；媒体转发按字节（`arrayBuffer` → `Buffer`）透传，不得再用 `response.text()` 处理视频响应。
2. **参数后台下发**：`GET /api/llm/media/config` 增字段 `video`（model / engine / H3 路径与允许模型 / `duration: {min, max, allowed?}` 单次图生视频时长范围）；桌面只解析并透传，不读写 `.env` 或环境参数文件、不硬编码占位默认值；后台缺该字段时按影棚引擎目录回退。`duration` 的服务端取值见 §3.2.4 与 `capsule-cinema/lib/config/video_engines.yaml`（octop_server 侧需补齐下发）。
3. **对话式生产跟随后台引擎**：`capsule-create-production.ts` 的 `capsule_params.video_engine` 取后台下发的 `video.engine`，不再固定 `gateway-minimax-hailuo-2.3`（仅旧后台缺字段时回退旧值）。
4. **单模型校验 + H3 V2 中继**：`/videos` 维持当前 `video_model` 的等值校验；新增 `POST /v2/video_generation`、`GET /v2/query/video_generation/{task_id}` 占位转发，同样校验当前 `video_model`（V2 同时校验顶层 `model` 与 `metadata.model` 一致）；桌面 loopback 的 V2 路径由后台下发，不写死；后台管理端「拉取模型」的 newapi 分类补 H3/Seedance 等 token。

**明确不做**：多模型允许列表、`provider_runtime_media_apps`、新管理接口、前端 UI、打包版解除 `TASK_BUDGET_UNAVAILABLE`、流式下载/Range、D1（agent 网关 adapter 契约修复）、D2-lite（探测参数合法化）、D3b（octop-harness 加 model 入参）、计费 hold/settle、异步任务库、影棚 `capsule-cinema` 除已落地 H3 参数映射（提交 `0183ca0`）外的改动、`octop_blender` 行为变更、`MEDIA_PROVIDER_PRESETS` / `MediaProviderName` 改动、逐组件重打并上传新组件包（仅在需要真机受管安装时按发布文档执行，见 §3.2.5.1）。

**模型边界**：可选模型限于影棚现有三类引擎：`gateway-minimax-hailuo-2.3`（HL2.3 家族）、`gateway-seedance2.0`（Seedance 2.0）、`gateway-minimax-h3`（H3 系列，含 H3-Max/Highspeed/Lite）。kling/vidu/pixverse 等其他 new-api 模型需要新增影棚引擎，不在本次。

**验收**：T0 二进制字节逐字节一致；HL2.3 对话式出片得到可播放 MP4；后台把 `video_model` 改为 `MiniMax-H3-Max` 后新任务走 `gateway-minimax-h3` 引擎并完成提交/轮询；`octop_blender` 无回归；旧桌面与新后台、新桌面与旧后台均兼容。

#### 3.2.5.1 实现现状与组件版本锁（2026-12-27）

**已落地**

- 后台（octop_server，已推送 `origin/main`）：`/api/llm/media/config` 下发 `video` 字段；H3 中继路径为相对网关根的 `/v2/video_generation` 与 `/v2/query/video_generation/{task_id}`。
- 影棚（capsule-cinema，提交 `0183ca02900043371805f8d7e18f4f9aa898475f`，已推送 `origin/develop` 与 `cnb/main`，47 项单测通过）：新增 `resolve_video_engine`，`run_video.py` 按 **CLI `--video_engine` > `capsule_params.video_engine` > 胶囊默认值** 解析引擎并写入通用流程 `kwargs["video_engine"]`。H3 家族（含 H3-Max）此前已经实现，本次修正的是桌面/后台下发引擎没有被消费的问题。
- 桌面端：媒体转发字节化、子进程 env 白名单透传、`submit_path`/`query_path` 带 `/api/llm/media` 前缀时归一化为挂载相对路径并补回归测试；`managed-registry.ts` 的组件版本锁已指向 `0183ca0`（提交 `cf039944`，已推送 `github/develop`）。

**组件版本锁唯一来源（`component-locks.json`）**

- 仓库根 `component-locks.json`（schema `octop-component-locks/1`）是受管组件 commit 锁的唯一来源，记录 `rea-video` 与 `capsule-cinema` 的 `version`（40 位 commit）与 `repository`；当前 `capsule-cinema` = `0183ca0`，`rea-video` = `f7257dc`。
- `desktop/src/main/external-apps/managed-registry.ts` 直接 import 该 JSON 派生 `version` / `repository` / `source`；打包、绿色版安装、暂存装配、打 ZIP、发布清单与校验脚本都从同一文件读取并在不一致时报错，不再各处硬编码。
- 自检命令：`python scripts/check-video-component-locks.py`（加 `--require-checkouts` 时要求 `capsule-cinema/`、`rea-video/` 本地检出的 `HEAD` 等于版本锁；`scripts/zip-video-components.ps1` 要求 staging 目录版本等于锁）。

**分发状态（重要）**

- CNB Release `dist-2026-12-09` 目前仍只发布旧的 `capsule-cinema-71bef73` 组件包与对应 `manifest.json`；`0183ca0` 的新组件包**未重打、未上传**（本次 MVP 不要求发布；组件包约 450 MB，重打耗时且非 MVP 必需）。
- 因此：走本地源码/开发覆盖（developer override）时 H3 映射已生效；走受管已安装组件路径时仍会使用已安装的 `71bef73`，新锁 `0183ca0` 会显示组件缺失/需升级，直到按 `docs/design/portable-video-components/PUBLISH-COMPONENTS.md` 重新打包发布并与 `component-locks.json` 校验一致后才可下载安装。

#### 3.2.5.2 对话式制作「文生图」图片模式（T-009，2026-12-28 落地）

> 状态：**已实现·已验证（开发版桌面端 + 后台中继）**。实现落点见 [胶囊对话实施文档 §16.5–16.7](./capsule-conversation-implementation.md#165-对话式制作文生图图片模式2026-12-28-落地)，条目见 [todo.md T-009](./todo.md)。本节叠加在 §3.2.5 之上，不改变其四项视频范围。

**问题**：对话式制作工作台此前只有视频链路——用户输入「生成一张 XXX 图片」仍会被当作视频简报，规划器强制至少一个视频镜头，最终走 `produce_video` 出 MP4。

**目标**：客户端识别「文生图」意图（自动识别或用户显式选择），走生图链路，在右侧预览区显示生成图片并支持导出图片；视频模式行为不变。

**范围（图片模式）**：

1. **规划层**：`Draft.mode: "video" | "image"`（缺省按 `video` 兼容旧项目）；图片模式下规划器 MUST 只产出 1–4 个 `still` 提示词，MUST NOT 要求至少一个视频镜头、MUST NOT 校验视频时长；解析失败码新增 `MODE_MISMATCH`（已有项目的模式 MUST NOT 被静默改变）。
2. **意图识别**：新简报 MUST 按确定性规则自动判定（视频关键词优先，其次图片关键词，其余按视频）；用户 MAY 显式选择「自动识别 / 视频 / 图片」。
3. **生产层**：图片模式 MUST 只走 `POST /api/llm/media/images/generations`，MUST NOT 调用 `produce_video`、MUST NOT 生成 MP4；放行条件 MUST 只要求后台 `mediaConfig.imageEnabled`（不再要求 `videoEnabled`）；请求体 MUST 按后台 `MediaCallMeta` 必填字段注入 `task_id`（job id）与每次调用随机的 `call_id`。
4. **页面层**：右栏在图片模式下 MUST 渲染生成图片预览（经 `octop://app/video/creation-image/<capability>` 能力令牌，12 小时有效、随文件变更失效，渲染进程 MUST NOT 收到原始文件路径）；导出按钮 MUST 导出图片文件而非 MP4。

**明确不做**：新管理接口/UI、打包版解除 `TASK_BUDGET_UNAVAILABLE`、计费 hold/settle、异步任务库、影棚 `capsule-cinema` 改动、`octop_blender` 行为变更、多图参考（商品主图参考）——见 §16.7 已知边界。

**验收**：输入「生成一张 XXX 图片」并确认报价后，不产生 `produce_video` 调用、走 `/images/generations`（测试断言影棚零调用）；右侧预览区显示真实生成图片（`<img>` + capability URL）；导出按钮导出图片文件；视频简报仍按原分镜 → `produce_video` → MP4 链路完成（既有测试不回归）；报价/确认/结算沿用现有 LLM 报价与任务预算链路。

### 3.3 连接与自动化
- IM 通道：飞书、钉钉、QQ、微信、企业微信、Telegram、Discord 等
- 连接器（OAuth + MCP）、知识库 RAG、插件系统
- 主动定时任务（自然语言 / 斜杠命令触发）
- **ACP 双向**：入站为 IDE 提供 ACP 服务，出站委派给外部编程 Agent

### 3.4 认证与安全
- 多用户 JWT、管理员角色、首次运行向导
- SSO（微信开放平台扫码等）、LDAP、邀请码
- 工具审批、shell 命令护栏、PII 脱敏、按页签权限勾选

### 3.4.1 本地视频工具的凭据下发：禁止 `.env` 存上游密钥（2026-12-25 定）

**规范性结论（对所有本地视频工具：Capsule Cinema、rea-video 及其封装）**：

> **本地工具的上游 LLM 凭据 MUST NOT 存放于本机 `.env` / 明文配置文件。**
> 凭据 MUST 由统一后台在登录后下发，经任务级 loopback 适配器中转。
> 本机文件易泄漏、易随打包/备份/同步外流，故不得作为凭据载体。

**这条禁令的适用范围**：凡**规划、分镜、文案、审核等 LLM 能力**所需的
`CREW_API_KEY` / `CREW_BASE_URL` / `CREW_MODEL_NAME`（及 rea-video 的
`REA_VLM_*` 同类变量），一律走下发链路，**不得**写入本机 `.env`。

**不在禁令范围内的**（媒体供应商原生通道）：`ARK_API_KEY` / `AGNES_API_KEY` /
`MINIMAX_API_KEY` / `NEW_API_TOKEN` 等**生图、生视频、TTS 供应商凭据**由
后台的媒体 provider 统一持有与调用，不下发给本机工具——见
[共用后台归一](design/video-production-workbench/shared-backend-merge.md) 与
octop_blender 仓的 `NewApiGatewayMediaProvider`。

**已实现的机制（客户端侧，勿重复造）**：

| 环节 | 位置 | 行为 |
|---|---|---|
| 凭据获取 | `desktop/src/main/billing/app-session.ts` | 登录后向 `/api/auth/app-session` 申请**应用票据**（`app_id=octop_electron`） |
| 模型坐标 | `GET /api/llm/config` | 返回 `provider_name` / `model` / `protocol` / `max_tokens` / `input_modities`（不含上游密钥） |
| 工具可用性判定 | `desktop/src/main/external-apps/runtime-model.ts` `planToolModel()` | 按 `appId` / `protocol` / `vision` 能力决定工具是否启用，不满足即禁用而非回退到别的端点 |
| 中转 | `desktop/src/main/billing/loopback-adaptor.ts` | 起本机 `127.0.0.1` 回环服务；**任务级随机票据**（`randomBytes(24)`）作为子进程看到的 `CREW_API_KEY` |
| 环境装配 | `desktop/src/main/billing/child-env.ts` `buildChildEnv()` | 白名单合并：`BASE_ENV_ALLOWLIST`（仅 OS 变量）+ `OVERRIDE_ENV_ALLOWLIST`（仅适配器变量） |
| 泄漏防护 | 同上 `LEGACY_UPSTREAM_KEYS` | `NEW_API_TOKEN` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` 等上游密钥名**即使调用方传入也强制删除** |

**关键语义**：下发给子进程的 `CREW_API_KEY` 是**任务级随机票据**，指向本机
loopback，**不是上游密钥**。子进程永远拿不到上游凭据，也就不存在本地文件泄漏面。

**因此**：Capsule Cinema 的 `.env` 在桌面壳场景下**无需**配置 `CREW_*`；
只在本机脱离桌面壳直跑（开发调试）时才需要，且那是开发者本机的一次性配置，
不得进入任何交付物或仓库。

**后台侧前置条件（2026-12-25 已完成）**：客户端要拿到票据，后台必须
**登记该应用**并**按用户授权**。缺失时表现为
`RUNTIME_APP_NOT_CONFIGURED`（应用未登记）或 `APP_ACCESS_DENIED`（用户未授权）。
登记与授权的接口与步骤见 octop_blender 仓
[共用后台归一](design/video-production-workbench/shared-backend-merge.md) 与
`docs/runtime-model-access.md`。

### 3.5 多端入口
- Web 控制台、原生桌面客户端（**当前发布仅 Windows x64**，macOS / Linux 未发布）、CLI、
  HTTP/SSE/WebSocket API、远程桌面

### 3.6 补充优化：本地质检基础图库（2026-11-20）

> 状态：**已实现**。本节是对 §3.2「素材与视频」的补充，不改变
> 「目录导入 AI 识别由服务端调用远程模型」的推理职责边界——基础图库是**另一条入口**，
> 只做本地确定性质检，不调用任何模型。
>
> 素材落点：基础图库目前仍是**服务端**实现（Web 路径）；客户端本机路径的落点见 §3.7，
> 桌面本机素材库的实现见 [本机素材库与分步视频制作](./design/video-production-workbench/local-library-wizard.md)。

**要解决的问题**：目录导入把每一张上传的图都送远程多模态模型，坏图/差图/重复图同样烧调用；
用户缺少一个「挑过的、可直接批量出片」的干净图源。

**产品定义**：新增「基础图库」——由本地 PIL + numpy 质检筛出的高质量图片池，SQLite 索引，
按用户隔离；坏图/差图/重复图统一进入隔离区，用户处理后只保留干净图，未来可直接由此批量生成视频。

| # | 产品需求 | 用户可感知结果 | 实现状态 |
|---|---|---|---|
| **B1** | 上传即本地质检（解码/EXIF/尺寸/清晰度/曝光/纯色/哈希） | 垃圾图不再占用远程识别；无模型等待 | ✅ 已实现 `POST /product-library/base-library/ingest` |
| **B2** | 坏图/差图/重复图隔离到统一目录 | 一个 `quarantine/` 目录即可整体查看与清理，好图在 `base-library/` | ✅ 已实现（按 reason 分子目录） |
| **B3** | SQLite 记录质检元数据与状态 | 可按质量分/来源/状态筛选，重启不丢；按用户硬隔离 | ✅ 已实现（schema v29） |
| **B4** | 隔离图可复核恢复 / 定向清理 | 误判可回收；按原因批量清理 | ✅ 已实现 restore / purge 接口 |
| **B5** | 基础图库直接产出视频计划 | 选中干净图即可预览分镜，复用现有渲染/草稿链路 | ✅ 已实现 preview-video（桥接 `build_video_plan`） |

**能力边界（明确不做）**：本地质检只到 L4（确定性像素运算）——格式、归一化、近似去重、
质量过滤、主色/底层特征；**不做**产品名/品类/描述/语义标签与分组决策（L5/L6），这些仍归远程
多模态模型。重复判定要求 pHash 与 dHash **同时**命中，避免同一摄影棚背景被误判为重复。

**目录与数据约定**（当前为服务端 Web 路径；客户端本机路径见 §3.7）：
- 干净图：`product-library/<uid>/base-library/`
- 隔离图：`product-library/<uid>/quarantine/{corrupt,low_quality,duplicate}/`
- 元数据：`product_library_base_images` 表（状态 ready/quarantined + pHash/dHash/质量分/主色）

**与既有导入的关系**：两条入口并存——目录导入（AI 分组）服务「按产品归档」，基础图库
（本地质检）服务「攒干净图源」。基础图库的 clean 图片可作为未来批量视频生成的输入，
无需先创建产品或走远程识别。

---

### 3.7 素材与数据所有权：本地化设计变更（2026-11-22）

> 状态：**设计决策已确立（2026-11-22）**；**桌面端本机路径已实施（2026-11-24）**，
> Web 端服务端素材库的迁移仍待实施。本节是一次**方向性设计变更**，
> 确立「素材与业务数据归客户端本机、外部服务器仅用于 AI 识别」的边界。凡既有条目
> （§1.1、§2.1、§3.2、§3.6、§4.1 S2/S6、§5、§6）与本节冲突，以本节为准；相关条目
> 已改为指向本节。技术落点与改造路径见 [架构文档](./architecture.md) 后续补充章节。
>
> **实施现状（2026-11-24）**：桌面端「本机素材库 + 本机视频向导」已按本节边界落地，
> 落点与验收见 [桌面端本机素材库与分步视频制作](./design/video-production-workbench/local-library-wizard.md)；
> 识别仍由服务端调用远程多模态模型（推理位置不变），素材本体与分类结果留在本机。
> **Web 端产品素材库仍是服务端存储**（`OCTOP_HOME/product-library/` + `product_library_*` 三张表），
> 尚未迁移，两条路径并存。

> **桌面制作边界（2026-11-30）**：桌面侧栏提供本机素材库、视频制作和视频生成环境。
> 桌面向导从本机素材生成模板分镜并在本机批量渲染 MP4。已登录且素材和渲染组件就绪时，
> 当前会话在后台暂时不可达时仍可制作。业务数据仅在图片识别时经远端处理，素材与分析结果由本机保存。
> 验证记录：本机以两张图片完成横屏与竖屏 H.264 MP4 批量渲染，并用 `ffprobe` 核对实际尺寸。
> 后端定向测试验证识别业务不写入素材文件。生产反向代理和模型供应商的留存策略仍需在部署侧核验。

**要解决的问题（现状与冲突）**：当前实现中，产品图片与视频素材字节被上传到后端并落盘到
`OCTOP_HOME/product-library/`（`service.py:82-95`），数据库只存相对 `storage_path`；AI 识别由
服务端调用远程多模态模型完成、结果写回服务端 `product_library_asset_descriptions` 表
（`vision.py:320-331`）；视频生成时桌面壳再通过 `GET /product-library/projects/{id}/storyboard-package`
把整包素材从服务器下载到本地渲染（当时的 `desktop/src/video.go`，现为 `desktop/src/main/video/`）。由此产生两个产品问题：

1. **素材不是本机资产**：一旦服务端记录或文件缺失，本机既无法预览也无法出片——素材 ID
   `01M7XZ89B8972EYA1CM4HF7PPK` 于 2026-11-22 21:55 起连续 404 即为直接后果
   （前端 `productLibrary.ts:273-274` → `GET /product-library/assets/{id}/download`）。
2. **数据所有权错位**：用户的核心资产（商品图、分类结果）留在外部服务器，与 §1.1「数据留在
   自己的机器上」的定位相悖。

**新的所有权边界（决策）**：

| 资产 | 归属（新决策） | 外部服务器的角色 | 状态 |
|---|---|---|---|
| 图片/视频素材**本体**（字节） | **客户端本机目录** | 仅在**识别那一刻**临时接收图片字节，用完即弃、不作为素材源留存 | 桌面端已实施；Web 端待迁移 |
| 分类/描述信息（`description`/`tags`/分组） | **客户端本机数据库** | Identification 结果经接口回传本机写入；服务端不留业务副本 | 桌面端已实施；Web 端待迁移 |
| 产品/素材元数据（三张 `product_library_*` 表） | **客户端本机数据库** | 不再作为权威存储 | 桌面端已实施；Web 端待迁移 |
| 视频 **storyboard 包 / 素材读取** | **直接读本机目录**（`remotion/project.mjs:24-28` 本就只认本地 `assets/`） | 不再提供 `storyboard-package` 下载作为渲染前置 | 桌面端已实施；Web 端待迁移 |
| **AI 图像识别 / 分类** | 保持「远程模型推理」 | **保留**：上传字节仅为识别分类，推理仍走远程多模态模型（客户端不跑模型） | 既有能力延续 |

**明确「上传」的语义**：新设计下，「上传到外部服务器」**仅指为 AI 识别分类而临时传输图片字节**，
不构成「素材托管在服务器」。识别完成后，素材本体与分类结果都回到客户端本机；服务器不长期
持有、也不作为视频渲染的素材来源。这与 §3.6「客户端不跑模型」一致——改变的是**数据落点**，
不是推理位置。

**端到端数据流（目标态）**：

```
本机选图 →（仅识别需要）上传字节到外部服务器 → 远程多模态模型分类/描述
   → 分类结果回传 → 写入客户端本机数据库（产品/素材/描述）
素材本体：留在本机素材目录，从不因渲染再向服务器请求
视频生成：本机数据库读草稿 → 本机素材目录组装 assets/ → 本机 Remotion worker 出片
```

**对既有条目的修订清单**：

| 条目 | 原口径 | 本节修订 |
|---|---|---|
| §1.1 / §2.1 | 服务端调用远程多模态模型识别分组 | 推理位置不变；补明「识别字节仅临时上传、素材与结果归本机」 |
| §3.2 产品素材库 | 按用户隔离的素材管理 | 素材本体改为客户端本机目录存储 |
| §3.6 本地质检基础图库 | 服务端 `product-library/<uid>/` 目录 | 桌面本机路径的基础图库落点**尚未实施**；Web 路径维持服务端目录不变 |
| §4.1 S2 | 桌面壳固定连 `ocbot.aixifs.com` | 「固定后端」仍成立，但**业务数据不再以该服务器为权威存储**；其角色收敛为识别网关 + 登录 + 分发 |
| §4.1 S6 | 服务端 UI 功能正常使用、素材管理走服务端 UI | 素材/视频数据改为本机持久化；服务端 UI 仅作识别与远程能力入口 |
| §5 交付形态 | thin 内核绿色版为主推 | 交付形态不变（thin 壳 + 本机数据目录并存）；本机需具备数据目录读写能力 |
| §6 隐私 | 数据留在本地 + AI 识别走远程模型 | 强化为「素材与分类信息均在本机，仅识别字节临时出网」 |

> 实施状态：桌面端路径已落地（见上方「实施现状」）；下表各条对 **Web 端**仍属待迁移。

**与「目录导入 AI 识别架构」的关系**：[导入架构文档](./product-library-import-architecture.md) 中
「识别由服务端调远程多模态模型、客户端不跑模型」的**职责边界继续有效**；本节修订的是该文档
隐含的「素材字节持久留服务端」假设——改为「服务端仅临时持有以完成识别，结果回写本机库」。

**验收判据（改造完成后）**：
1. 断开与外部服务器的数据面连接（仅保留识别接口），本机素材库可正常列出、预览、出片。
2. 服务端删除任意素材记录/文件后，本机已缓存的素材仍可用；本机新增素材不依赖服务端留存。
3. 视频生成全链路中不出现 `storyboard-package` / `assets/{id}/download` 的素材下载请求。
4. 分类结果与产品元数据持久化在本机数据库，重启客户端不丢失。

---

### 3.8 用户额度与用量体系（积分体系复核结论，2026-12-01）

> 状态：**已核实的产品现状**（代码核对日期 2026-12-01，账号归属部分 2026-12-02 补充核对，工作区 `C:/Octop-electron`）。
> 本节只回答「有没有积分、现在靠什么限制 LLM 用量、要接积分还缺什么」；
> 技术实现细节以本节列出的代码落点为准，不在其他文档另立第二套判定。

**结论一句话**：**当前没有用户积分（points / credits）体系**；已有的是**「Token 配额（quota）+ 用量账本（usage_log）」**，
它已经与 LLM 调用关联，但属于「上限拦截 + 事后统计」，**不是**可充值、可扣减、可结转的积分账户。

| 能力 | 现状 | 用户可感知结果 |
|---|---|---|
| 积分 / 余额账户 | ❌ 不存在（无 credit / points / balance / recharge 表或字段，无收发流水） | 用户看不到「剩余积分」，也没有充值/赠送入口 |
| Token 配额 | ✅ 已有：按用户设置 `token_quota`，可选窗口 `all`（默认）/`today`/`last_7d`/`last_30d`/`month`/`day` | 达到上限后该账号的 agent 回合被拒绝，提示「已达到 token 配额上限」；窗口滚动后自动恢复 |
| 用量账本 | ✅ 已有：按回合记录 user / agent / thread / model / input+output tokens / source，并区分缓存命中与推理 token | 管理员可查汇总、按天/专家/模型/用户分组、导出 Excel；普通用户查本人用量 |
| 积分计价与扣减 | ❌ 不存在：没有 token→积分换算、按模型/缓存差异定价、预扣与结算 | 无法做「不同模型扣不同积分」或余额消费 |

**账号归属（额度绑在谁身上）**：**绑在后台 `users.id` 上**，不是绑在微信 openid、设备或会话上。
微信扫码登录只是取得这个 ID 的方式之一：`wechat_open` 扫码回调拿到 openid 作为 `subject`，
`resolve_or_create_sso_user()` 按 `(provider_id, subject)` 查不到就新建一条本地 `users` 记录并写
`user_sso_identities` 映射；同一 openid 再登录复用同一 `user.id`，「绑定已有账号」流程则直接沿用原 `user.id`。
登录后 JWT 的 `sub = user.id`，API 侧 `current_user` 解析回用户；LLM 回合把 `user=str(user_id)` 交给 harness，
由 `ChatRequest.to_runnable_config()` 注入 `configurable.user`，配额校验和 `usage_log.user_id` 都取这个值。
由此产生三条产品口径：**同一用户跨设备、跨会话共享额度**；**换一个微信 openid 登录就是另一个后台用户、额度独立**；
**本地建号 / 邀请 / LDAP / 其他 OIDC 用户同样受配额约束**（不是微信专属）。
首次 SSO 建号会按种子角色策略写入初始 `user_policies`（可能含 `token_quota`），没有配就是不限额。
取不到 `user_id` 的匿名或系统调用会跳过中间件检查，不属于闭环。

**与真正积分体系的关键差距（要做积分必须补齐）**：

1. **账户与流水**：需新增积分账户表 + 收支流水表（充值/赠送/消费/退款，带业务单号做幂等），不能用 `user_policies.value` 存余额；
2. **计价规则**：需定义 token→积分换算（区分模型、输入/输出、缓存命中/写入、推理 token）；
3. **预扣与结算**：当前是「回合开始前检查配额、回合结束后记用量」，单回合内多次模型调用只在开头校验一次，
   存在单回合超额与并发超额；积分必须改成**预扣 + 结算 + 幂等**；
4. **覆盖边界**：agent 会话与定时任务走 usage 链路；**直连模型的旁路**（如 `product_library/vision.py` 的 `model.invoke`）
   既不记 `usage_log` 也不过配额，接积分时需统一补上带 user_id 的上报；
5. **可见性与维度**：前端只暴露「配额数字」，**没有** `token_quota_window` 的 UI（窗口只能走 API/CLI）；
   统计只按 user 维度，没有按用户组 / 按专家的独立或共享积分池（用户组表已存在但未接入配额）。

**代码回查落点（复核时按此查，避免重复全库搜索）**：

| 主题 | 位置 |
|---|---|
| 用量表 | `src/octop/infra/db/migrations/001_initial.sql` 的 `usage_log`；后续迁移补 cache/reasoning 列 |
| 策略表 | `src/octop/infra/db/migrations/014_user_policy.sql` 的 `user_policies`（通用 KV，存 `token_quota` / `token_quota_window`） |
| 配额校验 | `src/octop/infra/users/resource_policy.py` 的 `assert_token_quota_available()`、`TOKEN_QUOTA_WINDOWS` |
| LLM 调用挂点 | `src/octop/infra/agents/middleware/token_quota.py`（`before_agent` / `abefore_agent`），挂载于 `src/octop/infra/agents/manager.py` |
| 用量采集 | `src/octop/infra/gateway/process/usage_record.py` 的 `UsageTracker` / `record_turn_usage()`；调用方为 gateway `processor.py` 与 `infra/cron/delivery.py` |
| 管理接口与界面 | `src/octop/api/routers/users.py`、`user_roles.py`、`usage.py`；`dashboard/src/pages/Admin/Users/UsersListPanel.tsx` |
| 错误文案 | `src/octop/i18n/{zh,en}.json` 的 `TOKEN_QUOTA_EXCEEDED` |
| 微信扫码建号/绑定 | `src/octop/infra/auth/sso/providers/wechat_open.py`；`src/octop/infra/auth/sso/service.py` 的 `resolve_or_create_sso_user()` / `bind_sso_identity()`；`src/octop/infra/users/manager.py` 的 `resolve_or_create_sso_user()`（建 `users` + `user_sso_identities`） |
| 身份贯穿到 LLM 链路 | `src/octop/api/deps.py` 的 `resolve_user_from_token()`（`sub=user.id`）；`src/octop/infra/gateway/process/harness_request.py` 的 `build_harness_request()`；octop-harness `request.py` 的 `ChatRequest.to_runnable_config()` |

**若要接入积分，建议挂点**：前置预扣放在 `TokenQuotaMiddleware` 旁的新中间件（复用 `configurable.user`），
结算放在 `record_turn_usage()` 之后按 usage 折算积分写流水；账户与流水独立建表，旁路模型调用统一补 usage 上报。

---

## 4. 当前迭代需求：桌面端「直接对话框」

> 状态：**R1–R4 已实现并通过相关测试**（2026-11-19）；**R6 口径已定·实现待做**
> （2026-11-25 登记，任务 [DSK-001](./eval/examples/desktop-shell-session.yaml)）；
> 需求全文与验收清单见
> [desktop-direct-chat-panel.md](./desktop-direct-chat-panel.md)，此处摘要产品侧需求与验收结论。

| 编号 | 产品需求 | 用户可感知结果 | 状态 |
|---|---|---|---|
| **R1** | SSO 登录自动创建默认助手 | 新用户扫码登录后即刻拥有可用助手 | ✅ 已实现 |
| **R2** | 老账号自愈 | 无助手的老账号下次登录自动补齐 | ✅ 已实现（幂等覆盖；JWT 续期窗口为已知开放问题 Q1） |
| **R3** | 桌面端隐藏控制台元素 | 不出现专家/团队/云端 Tab、创建按钮、空态创建引导 | ✅ 已实现 |
| **R4** | 桌面端不因「无专家」拦截输入 | 助手 `starting` 显示加载态；失败给可操作重试，不再撞「专家未运行」墙；浏览器端零改动 | ✅ 已实现 |
| R5 | 桌面端落地页直接是对话框 | 登录后首屏即输入框 | ✅ 已明确：见 §4.1 S1/S3，界面打开后直达可输入对话框/登录 |
| **R6** | 桌面端会话续期覆盖全部请求路径 | 桌面 local 账号的 token 过期时自动续期并重试，不会被丢到登录页 | ⏳ 口径已定·实现待做（[DSK-001](./eval/examples/desktop-shell-session.yaml)；执行规格见 [backlog.md B-005](./backlog.md)） |

**明确不做**（防止范围蔓延）：改浏览器端界面、删除「创建专家」功能本身、新造一套桌面身份判定、
在桌面端本地跑模型；**不在启动路径插入任何首启向导/环境安装页**（见 §4.1）。

**验证结论**：TypeScript 类型检查、Prettier、相关单文件测试（15 用例）全绿；
前端已部署（`index.CHp8F5BD.js` 远程版 / `index.CDwXqQhe.js` 内嵌版），后端 R1 已补丁部署。

桌面对话支持从拆解结果带入视频上下文，交互、文件版本和验收要求见 §3.2.3「对话修改拆解结果并渲染新版」。

### 4.1 桌面壳启动、登录、形态与功能的硬约束（红线）

> 状态：**产品硬约束，2026-11-20 补入（S1–S4 同日扩充 S5–S6；2026-11-30 补入 S7；2026-12-03 补入 S8）**。
> 这些是桌面客户端「打开即可用、免安装、功能完整」体验的最低标准，任何实现/构建路径都不得违反。
> 历史上多次「跑偏」均因未显式声明本节，故在此固化。判定一个桌面壳是否合格，逐条对照下表。

| 编号 | 硬约束 | 合格判定（可观测） | 不合格表现（禁止） |
|---|---|---|---|
| **S1** | **界面立即打开**：桌面壳进程启动后，窗口马上渲染可直接交互的界面（登录页或对话框），不得被任何前置任务阻塞 | 双击 exe 后在数秒内出现 UI；本地运行时解压、CDN 分片下载、健康检查等待等**全部在 UI 之后或后台**进行，不作为进界面的门槛 | 先显示「正在下载运行时…/正在解压内置环境」进度页、下载完才给界面；健康检查失败时窗口停在空白/状态栏 |
| **S2** | **固定后端 + 微信开放平台登录**：桌面壳固定连接 **`https://ocbot.aixifs.com/videogen`**，登录复用该后端**已实现的微信开放平台网站应用 SSO**（`wechat_open` provider，`open.weixin.qq.com/connect/qrconnect`，scope `snsapi_login`，回调域 `ocbot.aixifs.com`） | 打开即跳到微信官方授权页并签发 JWT；无需用户配置服务器地址、无需本地账号密码登录；**不新造登录**（主干已实现，见下方说明） | 让用户手填后端地址、弹本地注册/密码登录、连非 `ocbot.aixifs.com` 的实例、把后端地址做成可选项、**自绘二维码或另做一套本地登录 UI** |
| **S3** | **无首启引导/无 onboarding 界面**：从打开到进入对话，不出现任何用户引导、安装向导、初始化配置页 | 登录后直达可输入对话框（R5）；缺能力时给的是「功能内提示 + 主动触发入口」，不是全屏引导流程 | 首次启动弹「欢迎使用」多步向导、强制先装环境才能继续、把环境探测做成进界面的必经步骤 |
| **S4** | **依赖环境登录后按需探测/安装**：本机依赖环境（视频渲染 `video-runtime`、便携 Python、可选组件）的探测与安装，**发生在登录之后**，由用户在对应功能里**主动选择触发** | 未登录不探测、不下载；登录后用户点「检测环境/制作视频」等入口才触发探测；探测结果给出可操作的安装引导（如 `environment_install`），失败不阻塞其它功能 | 启动即后台下载 ~290MB 运行时/分片、首启强装 WebView2 之外的组件、缺环境时直接把用户挡在安装页、把下载器/进度面板作为启动第一屏 |
| **S5** | **绿色版交付、免安装、双击即跑**：桌面客户端的默认交付物是**绿色版目录/压缩包**——一个文件夹内含 `Octop.exe`，**双击 exe 直接运行**，不需要 NSIS/安装向导、不写 Program Files、不写注册表、不改系统 PATH | 解压/拷贝到任意可写目录（含 U 盘）后双击 `Octop.exe` 即可打开界面；应用管理的状态随目录搬移；新装渲染环境位于 `data/video-runtime/`，可兼容旧版 EXE 同级环境 | 产出 NSIS 安装器（`*-setup.exe` / `Octop-desktop-windows-*.exe`）、要求「下一步下一步」安装、装到 Program Files、写注册表卸载项；**把渲染引擎（Chromium + Remotion，约 550MB）打进绿色版**导致附件超限 |
| **S6** | **双击即跑 = 界面可开、登录可用；不要求功能完整**：绿色版的「即跑」底线是**能显示界面、能正常登录、其余依赖按需联网下载**。渲染引擎等重依赖**默认剥离**，不随包分发 | 双击 exe 后数秒内出现登录页并完成微信开放平台登录；进入产品库、素材库、方案编辑等**服务端 UI 功能**均可正常使用；「视频环境」页显示「需要安装」，点「一键安装」从 manifest URL 拉取渲染引擎到启动目录下 `data/video-runtime/` 后本机出片 | 把「双击即跑」误解为「全部功能离线可用」、为了「功能完整」把 550MB 渲染引擎塞进安装包导致超 Gitee 100MB 附件上限、或因渲染引擎缺失而让客户端启动即报错/挡住界面 |
| **S7** | **一律使用外部后台，禁用本机后台**：桌面壳**在任何形态下都不启动本机 Python 后台**（无论调试还是正式部署）。业务 API / WebSocket / 认证一律指向**外部已部署后台**（正式为 `https://ocbot.aixifs.com/videogen`）；本机只保留**渲染工作进程**这类与后台无关的本机依赖 | 进程列表里**没有** `python.exe`/`octop run`/sidecar；壳日志无 `starting sidecar on 127.0.0.1:<port>`；本机只监听回环端口给渲染 worker，不监听后台 API 端口 | 调试时用 `OCTOP_PORTABLE_DIR`/`.dev-runtime` 起本机 `octop run`（`run-dev.sh`、`package-dev.sh`）；壳内起 sidecar 并把 API 指向 `127.0.0.1:<port>`；把本机后台当数据/账号来源；**未配置外部后台时静默回落到本机后台** |
| **S8** | **只引用当前目录内的资源，不依赖机器环境**：绿色版运行时**只允许引用应用目录（`Octop.exe` 所在目录）内的资源**。外部工具（ffmpeg / ffprobe）、字体、组件、运行时、缓存、日志与临时文件**一律取自或落在应用目录内**；**不得**依赖系统 `PATH`、注册表、全局安装的工具、`%USERPROFILE%`/`%APPDATA%` 等用户目录或当前目录之外的任何绝对路径 | 把绿色包复制到**一台没装过 FFmpeg、没配过任何环境变量、换了用户名的机器**，解压双击即用：渲染功能能找到包内的 ffmpeg/ffprobe 与中文字体；日志、缓存、组件、临时文件全部落在 `data/`；`PATH` 上没有任何本项目依赖的工具时，行为与有工具时一致 | 从系统 `PATH` 找 ffmpeg/ffprobe、从 `C:\Windows\Fonts` 取字体、把组件/运行时装到 `%USERPROFILE%\.octop`、把日志写到用户目录、硬编码 `D:\xxx` 这类机器特定绝对路径——**这类引用在别的机器上必然失效**，且故障表现为「FFmpeg 不可用」这类难以定位的报错 |

> **S7 的边界（不要连本机渲染一起禁掉）**：S7 禁的是**本机后台（Python sidecar / `octop run`）**。
> **本机视频渲染 worker 不属于本机后台**——它是按需下载的渲染引擎（Node + Remotion + Chromium，
> 落在 `video-runtime/`），负责在本机把成片渲染出来，与后台 API 无关，仍然保留。
> 二者的判据是「是否提供 `/api/*`、WebSocket、认证与业务数据」：**是后台 → 必须外部；
> 是渲染执行 → 仍是本机按需安装**。

> **S8 的边界（三类东西不算「依赖系统环境」）**：
> 1. **操作系统自身**——Windows 的 `System32`（Worker 需要它调起系统工具）、系统字体的**兜底**分支、
>    `%TEMP%` 等 OS 提供的临时目录。绿色版会把 `TEMP`/`TMP` 重写到 `data/temp`（见
>    `main/index.ts` 的 `prepareWindowsGreenPaths`），但保留 `System32` 在 worker 的 PATH 里，
>    因为 Node/Chromium 启动离不开它。这不是「第三方依赖」，OS 换了整包自然也不成立。
> 2. **用户数据目录**——绿色版下**不使用** `%USERPROFILE%\.octop` / `%APPDATA%`；
>    只有当应用目录不可写时才回退（此时给出明确提示，见 `resolveAppDataDir`）。
> 3. **远程资源**——外部后台、组件 manifest、渲染引擎分片是**联网下载**（S4/S6），
>    落在应用目录内，不是「读取机器上已有的东西」。
>
> **S8 与 S6 的关系**：S6 规定「重依赖默认剥离出包、按需下载」，S8 规定「凡是用到的东西，
> 落地位置必须在应用目录内」。两者不冲突：**剥离的是体积，不是「可以在机器上找」这件事**——
> 被剥离的 Chromium + Remotion（550MB）按需下载到 `data/video-runtime/`，同样落在应用目录内；
> ffmpeg / ffprobe（约 320MB）同理，落到 `data/tools/`。二者都不许从系统 `PATH` 取。

#### 实现状态（2026-11-30 核实）

| 编号 | 状态 | 证据 / 待办 |
|---|---|---|
| S1 界面立即打开 | 已实现·已验证 | 桌面壳启动直接渲染界面；本地运行时解压与组件下载均为后台任务（见 [桌面 Windows 构建](./desktop-windows-build.md)） |
| S2 固定后端 + 微信开放平台登录 | 已实现·已验证 | 后端地址烘焙进壳；SSO 链路见 [微信开放平台登录](./wechat-open-login.md) |
| S3 无首启引导 | 已实现·已验证 | 登录后直达对话框（[desktop-direct-chat-panel.md](./desktop-direct-chat-panel.md) 的 R2/R3 方向） |
| S4 依赖登录后按需探测/安装 | 已实现·已验证 | 桥接动作 `environment_check` / `environment_install` 见 [桌面视频桥接契约](./design/desktop-video-bridge-contract.md) |
| S5 绿色版免安装 | 已实现·已验证 | 桌面客户端绿色包 = `desktop/src/release/Octop-desktop-<platform>-<version>.zip`（`desktop/package-release.sh` / `desktop/src/electron-builder.config.ts`）；Windows 交付形态收敛为应用目录 zip，不再产出 NSIS 安装器（2026-12-01） |
| S6 双击即跑只要求界面可开 + 登录可用 | 已实现·已验证 | 渲染引擎剥离出包，缺失时「视频环境」页按需从 manifest 安装（见 [桌面引导安装器设计](./desktop-bootstrap-installer.md)） |
| S7 一律外部后台、禁用本机后台 | **已实现·已验证**（2026-11-30 收口） | 壳内已无本机后台启动点：`main/index.ts` 删除 `startBackend()`/`SidecarSupervisor` 与 portable 解包起后台的整段流程，未配置外部后台地址时**报错退出**；`protocol/stream-proxy.ts` 的 `toBackendUrl()` 改为转发到外部后台（无配置则 fail-closed 503）；`protocol/ws-relay.ts` 改为转发到外部后台的 WS 上游（支持 TLS）；调试入口 `run-dev.sh` / `package-dev.sh` / `start-local.ps1 -Mode electron` 均改为指向外部后台。打包侧 `build-exe.ps1` 已剥离绿色包 Python runtime（详见 §4.1.1）。验证：desktop typecheck 0 错；282 测试 0 失败；`win-unpacked` 产物中无 `python.exe` / `launch.py` / `sidecar`，`resources/portable` 仅含静态前端，`BACKEND_URL` 已固化 |
| S8 只引用当前目录内的资源 | **部分实现·待真机验收**（2026-12-03 补入） | **已达标**：应用数据/会话/日志/缓存/临时文件/崩溃转储全部收在 `data/`（`main/storage/app-data-dir.ts` 的 `windowsGreenPaths`）；视频渲染引擎与 Node 取自 `data/video-runtime/` 或 EXE 同级（`main/video/environment.ts` 的 `resolveVideoRuntimeDir` 在 `strictGreen` 下忽略环境变量覆盖）；受管组件（rea-video / 胶囊影棚）落在 `data/components/<id>/<version>` + `data/runtime/python/`（`main/external-apps/managed-components.ts` 的 `resolveWithin` 强制在根内）；渲染 worker 的 PATH 被重写为 `[runtimeDir, System32]`（`main/video/worker-env.ts`）。**2026-12-03 修复**：ffmpeg / ffprobe 原先只走系统 `PATH`（`findOnPath`），正式绿色版只查找 `data/tools/`、`tools/` 和 `resources/tools/` 内的文件，中文字幕字体也采用这些目录；预设组件限定在应用目录（`preset-paths.ts` 的 `resolveInsideApplication`）；运行时分片安装根原会落到 `%USERPROFILE%\.octop`，现改为应用数据目录（`main/runtime/manager.ts` 的 `defaultOctopHome`）。**工具不随包分发**：完整版 ffmpeg + ffprobe 约 320MB，会撑破绿色包体积预算（违背 S6），正式包按 S4 走「登录后按需下载」落到 `data/tools/`；离线内网包可用 `build-exe.ps1 -WithMediaTools` 随包放一份。**待办**：真机验收——把绿色包复制到一台未装 FFmpeg 的机器，确认按需下载包含 FFmpeg、ffprobe 与字幕字体，并验证带字幕视频的渲染 |

> 状态词表见 [docs/README.md §文档维护规范](./README.md) 第 7 条；本表是 §4.1 八条红线在
> `AGENTS.md` §12.2 DoR 下的「实现状态」落点。

**S5/S6 的事实补充（防止把交付形态做偏）**：
- **绿色版以应用目录交付**：正式包的设置、日志、缓存与新装渲染组件使用 `Octop.exe` 同级的 `data/`。Electron 壳改走 `electron-builder.config.ts` 的 `win.target: ["zip"]`——打包整个应用目录成压缩包（`nsis` 配置块与 `installer.nsh` 已于 2026-12-01 删除），解压双击 `Octop.exe` 即用。
- **★「双击即跑」不等于「功能完整」**：绿色版的底线是**能显示界面、能正常登录**；渲染引擎（Remotion + Chromium + node_modules，约 550 MB）**默认剥离**，随包分发即违背 S6。用户未装渲染引擎时「视频环境」页显示「需要安装」，点「一键安装」即从 manifest URL 拉取——这是**正常状态**，不是缺陷，不得因此把渲染引擎塞回安装包。
- **★ manifest URL 指向 CNB 私有仓**：分发已统一到 `mengxa.com/octop-electron-deploy` 的单一 Release（`dist-2026-12-09`），三类产品（视频组件 / Remotion 渲染器 / Python runtime 分片）用**不同附件名**的清单区分（`manifest.json` / `manifest-remotion.json` / `manifest-runtime.json`）。客户端**按后端下发的完整 URL** 取清单（`/api/providers/component-download`），构建期烘焙值只作后端不可用时的兜底。私有仓附件**必须带 Bearer token**；CNB 附件走 CDN 且支持 Range（206），并行分块下载可用。⚠️ 换 tag 必须同步改三处：后端 settings、`electron.vite.config.ts` 兜底值、三份清单里的 `urls`。详见 [分发产物汇总到单一 CNB Release](./distribution-single-release.md)。
- **`VIDEO_COMPONENTS_URL` 必须是 manifest.json，不是安装包 exe**：该值交给 `bootstrap.LoadManifest` 解析 `parts[]` 逐块下载，填 `.exe` URL 会解析失败。旧格式链接见 [桌面 Windows 构建](./desktop-windows-build.md)，勿用。
- **素材管理与数据落点**：服务端 UI 仍是**识别与交互入口**（S2/S3），但素材本体与分类结果的**权威存储在客户端本机**（§3.7）；thin 壳需具备本机数据目录读写能力，服务端不再承担素材托管职责。
- **打包体积实测、节点清单与实机验证记录**：见 [桌面 Windows 构建](./desktop-windows-build.md) 与 [桌面引导安装器设计](./desktop-bootstrap-installer.md)，本文不复述。

**S2 的事实补充（防止把登录做偏）**：微信开放平台登录在主干**早已实现**，本次是「复用」不是「新造」。
- Octop 侧**只有一条入口**：登录按钮 → 开 SSO popup → 跳微信官方 `qrconnect` 授权页 → 微信带 `code` 回调 → 后端换 `openid` 签发 JWT。
- 所谓「扫码登录 / 直接登录」两种状态，是**微信官方授权页**按当前设备的微信登录态自行呈现的（本机微信已登录可快捷授权，否则手机微信扫码）。**Octop 不自绘二维码、不做两套登录 UI、不判断用户用哪种方式**——只消费回调 `code`。详见 [微信开放平台登录](./wechat-open-login.md)。

八条约束的优先级：**S1 > S2 > S3 > S4 > S7 > S8，且 S5、S6 为交付形态与「即跑底线」的强制基线**；
相互冲突时以上位约束为准。即「先能打开界面 → 再固定走指定后端登录 → 全程无引导 →
环境按需、登录后、用户主动 → **一律外部后台、不起本机后台** → **只用应用目录内的资源、
不依赖机器环境** → 以绿色版免安装交付 →
双击即跑只需界面可开+登录可用，重依赖（渲染引擎）剥离出包、登录后按需下载」。

**与 §5 形态的关系**：满足 S1–S8 的默认分发形态是 **thin 内核的绿色版**——UI 走 ocbot 服务端
（满足 S1/S2/S3/S7），壳以包含 `Octop.exe` 的应用目录 ZIP 交付（满足 S5），
烘焙 manifest URL 使环境下载安装可用（满足 S4/S6），全部资源取自应用目录（满足 S8）。
`full` 内嵌运行时、`slim` 首启下载分片，
二者若把解压/下载放到界面之前即违反 S1/S3/S4，只能作为**离线/内网备选**，且同样必须以绿色版
形态交付（S5）、不得走 NSIS 安装器；**但只要形态是「连外部后台」，S7 同样适用——
只有「完全离线自建后台」的内网私有部署才允许本机后台，且那是服务端部署，不是桌面壳的事**。

Windows 正式绿色包的目录隔离、按需组件位置及验收口径见 [Windows 绿色版目录隔离](./windows-green-directory.md)。新装组件以该文档规定的路径为准。

Windows 本机开发依赖、打包工具、缓存和安装临时文件必须落在仓库目录内。正式绿色版的运行时和按需组件必须落在应用目录内。启动与打包验收不得安装系统级工具、修改系统或用户 PATH、注册计划任务，或通过目录联接复用外部用户目录。见 [Windows 依赖安装与运行写入审计](./windows-green-directory.md#windows-依赖安装与运行写入审计2026-12-03)。

### 4.1.1 禁用本机后台（S7）的执行口径

> 本节把 S7 落成可判定的规则：**桌面壳只做客户端，不做服务端**。

**规则**：

1. **调试与正式部署同口径**。开发模式、预发验证、正式发版，桌面壳**一律不启动本机后台**，
   业务接口统一指向一个**外部后台地址**。差异只在于「界面来自本地 Vite 还是远端服务器」，
   **不在于「后台由谁启动」**。
2. **判据是「谁启动后台」**，不是「后台在哪台机器」：
   - **桌面壳启动后台 → 违规**（无论目标是 `127.0.0.1` 还是别的地址）；
   - **开发者手工在另一个终端起后台、桌面壳只把它当一个 API 地址** → 属**后端开发流程**，
     不算桌面壳「带本机后台」。这种用法仅限 develop 分支的调试登录（D7）等场景，
     生产交付形态一律指远端已部署后台。
3. **本机后台的合法归属是服务端部署**，不是桌面壳。`octop run` / `uv run octop run --reload`
   属于**后端开发与部署**流程（另开终端、另用 `OCTOP_HOME`），桌面壳不负责拉起它。
4. **桌面壳侧禁止的行为**：
   - 不 spawn `python.exe` / `octop run` sidecar，不解包本机后台运行时来起后台；
   - 不把壳自身拉起的进程暴露成后台服务；
   - 不把本机后台的数据库/账号当桌面端的真实数据来源。
5. **仍然留在本机的**：渲染 worker（Node + Remotion + Chromium，落 `video-runtime/`）、
   浏览器运行时、文件与素材目录——这些是**执行器**，不是后台（见 S7 边界说明）。

#### 4.1.1.1 MVP 口径：远程壳冻结，只推进绿色执行版（2026-11-30 拍板）

> **本节是当前 MVP 的唯一有效口径**，与 §5 交付形态、§3.2.1 视频制作范围联动。

**决策**：远程 thin 壳（`release-remote`）**版本冻结**，本轮**不再发版、不再维护**；
MVP 只推进**绿色执行版**（`octop://app` 内嵌页面 + 完整 preload 桥）。

**绿色执行版的形态定义**：

| 维度 | 绿色执行版（MVP 唯一形态） |
|---|---|
| 页面来源 | **内嵌** `octop://app`（随包分发，不依赖服务器提供界面） |
| 业务后台 | **外部后台**（`https://ocbot.aixifs.com/videogen`），壳**不 spawn** 本机 Python |
| 本机视频渲染 | **本机执行**（`video-runtime/` 渲染引擎，按需下载）——本轮**只做本机视频渲染** |
| 本机素材库 | 本机存储（§3.7），经 `octopDesktopLibrary` 桥 |
| 交付物 | 绿色目录 ZIP（包含 `Octop.exe`），免安装（S5） |

**为什么这样切**：S7 要求「壳只做客户端」，远程壳天然满足，但其 preload 按设计只注入视频桥，
本机素材库与本机出片不可用（§3.2.1）。绿色版注入**完整桥**（`octopDesktop` /
`octopDesktopVideo` / `octopDesktopLibrary` / `octopDesktopRuntime`），才具备本机出片能力；
而 S7 收口后绿色版**不再需要携带本机 Python 后台**——业务接口与远端同源，
本机只保留渲染引擎。**后台在远端、渲染在本机**，两者互不矛盾。

**本轮范围（MVP）**：
1. 绿色执行版**一律连外部后台**，壳内不再启动/托管 Python 后台（S7 收口）——**代码已完成**（2026-11-30）；
2. 本机视频渲染链路打通：素材 → 分镜 → **本机出片** → 预览/下载；
3. 远程 thin 壳**冻结**：保留代码与既有产物，不再发版、不修缺陷；
4. 远程壳的「本机视频制作仅在桌面客户端中可用」提示**按预期保留**，不补桥、不修复。

**绿色执行版的外部后台地址**：构建期由 `electron.vite.config.ts` 的 `BACKEND_URL` 固化进壳
（默认 `https://ocbot.aixifs.com/videogen`），运行期可用 `OCTOP_DESKTOP_BACKEND_URL` 覆盖
（开发时指向别的部署）。**壳不再有「不配置就回落本机后台」的分支**——未配置即报错退出。
生产后台须为非回环 HTTPS，未打包开发态可连接回环 HTTP。组件清单和分片经 HTTPS 下载，
按清单中的 SHA-256 校验后安装。

**明确不做（MVP 非目标）**：
- 不修远程壳的任何能力缺口（含本机成片回传 `octop://app/video/...` 在远程形态下取不到）；
- 不做本机后台自建能力（离线可用、内网私有部署），那是服务端部署的事；
- 不把 `video-runtime/` 打进安装包（违反 S5/S6），仍按需下载。

**冻结的处置方式**：远程壳的构建脚本（`build-remote-exe.ps1`）与产物保留在仓库，
但**不再纳入发版清单**；后续若要重启远程壳，须先做产品决策并同步本文与 §5。

**判定方法（两条，任一不满足即违反 S7）**：

```bash
# 1) 桌面壳运行期间，进程列表里不应有本机后台
#    Windows：应看不到 python.exe / octop run；只看渲染 worker 的 node.exe
tasklist | findstr /I "python.exe"
# 2) 壳日志里不应出现 sidecar 启动记录
#    日志位置：<OCTOP_HOME>/logs/  （开发机为 %USERPROFILE%\.octop\logs\）
grep -i "starting sidecar on" "$OCTOP_HOME/logs/"*.log
```

**收口状态（2026-11-30 已完成代码改造）**：

| 位置 | 收口前 | 收口后 |
|---|---|---|
| `desktop/src/main/index.ts` | 未设 `OCTOP_DESKTOP_URL` 时走本机 sidecar 分支（`startBackend()`） | **删除** `startBackend()` 与 `SidecarSupervisor`；未配置外部后台地址时**明确报错并退出**，不再静默起本机后台 |
| `desktop/src/main/protocol/stream-proxy.ts` | `toBackendUrl()` 硬编码 `http://127.0.0.1:<port>` | 改为转发到**外部后台地址**（`backendBase`）；无配置时 fail-closed 返回 503 |
| `desktop/src/main/protocol/ws-relay.ts` | 中继上游只连 `127.0.0.1:<port>` | 改为连**外部后台**的 WS 上游（新增 `parseWsUpstream()`，支持 TLS 与子路径前缀） |
| `desktop/src/main/dev/dashboard-dev-server.ts` | 开发服务器以 `VITE_API_PORT` 指向本机端口 | 改为 `VITE_API_TARGET` 指向外部后台 |
| `desktop/src/scripts/run-dev.sh` | 以 `OCTOP_PORTABLE_DIR=.dev-runtime` 起本机后台 | 改为 `OCTOP_DESKTOP_BACKEND_URL` 指向外部后台；不再需要 dev runtime |
| `desktop/package-dev.sh` | `uv run octop run --reload` 起本机后台 | 改为**要求后台已在运行**，只做连通性检查后启动壳 |
| `start-local.ps1 -Mode electron` | 依赖 `OCTOP_PORTABLE_DIR`（本机运行时） | 改为 `OCTOP_DESKTOP_BACKEND_URL`；`web` 模式仍起本机后台（那属服务端范畴） |
| `desktop/src/main/supervisor/sidecar.ts`、`random-port.ts` | —— | **已删除**（本次改造后无人引用） |

**S7 的架构含义（一句话）**：桌面壳从「客户端 + 后端宿主」收敛为**纯客户端**。
壳侧不再需要携带、解包、启动 Python 运行时（`portable/`、`OCTOP_HOME/portable`、
`startBackend()`、`SidecarSupervisor`）；**本机素材库/渲染桥等原生能力不受影响**——
它们是渲染器侧的本地能力，与后台位置无关。

排障与判定命令见 [桌面 Windows 构建 §7.4](./desktop-windows-build.md#74-桌面壳起了本机后台违反-s7)。

> **判定要点**：`desktop/src/main/protocol/stream-proxy.ts` 的 `toBackendUrl()` 是「壳内自建后台」的
> 最后一处结构性依赖，现已改为外部后台。内嵌页面与远程页面**共用同一个外部后台**，
> 壳只负责转发与本地原生能力。

#### 4.1.1.2 登录身份来源与设备会话边界（2026-11-30 补入）

> 本节把「绿色执行版怎么登录」落成可判定的规则，与 §4.1.1.1 的形态决策配套。
> 任务书：[`login-video-chain-alignment-task.md`](./login-video-chain-alignment-task.md)。

**登录身份来源（必须）**：绿色执行版复用外部后台已实现的微信开放平台网站应用 SSO（S2），
**不得**自造登录体系——不自绘二维码、不新增本地账号密码表单。
登录页从后台 `GET /api/auth/oauth/status` 读取可用 provider。桌面端首轮进入登录页且微信为唯一可用方式时，自动打开微信授权窗口。取消、失败或主动退出后的登录由用户再次发起。provider 列表为空时显示配置提示。

| 编号 | 必须成立的规则 |
|---|---|
| S2-L1 | `/login` 以后台返回且 `enabled` 的 provider 为准。桌面端唯一微信入口在当前窗口首次自动发起；等待授权时显示状态提示，取消、失败或主动退出后显示手动登录按钮。Web 端手动选择 provider。二维码由微信授权页提供 |
| S2-L2 | 桌面授权依次执行 `desktopSsoBridge().request(kind)`、`exchangeOidcCode(code)`、`setAuthToken()`，随后进入 `/chat`，授权码仅交换一次 |
| S2-L3 | `AuthGuard` 用 `/auth/me` 校验 token；普通 401 落 `/login`，滑动续期仍由响应头 `X-Octop-Access-Token` 承担 |

**设备会话 / `DeviceSessionClient`（必须收敛，不得当作远程自动登录）**：
`/api/auth/device/*` 三个端点要求**回环客户端 + `OCTOP_DESKTOP_SHELL=1`**
（`src/octop/api/routers/auth_device.py` → `_require_desktop_loopback`）。
绿色执行版连的是外部后台，这条链路**只会得到 403**，因此：

| 编号 | 必须成立的规则 |
|---|---|
| DS-L1 | `DeviceSessionClient` 在发请求前判定后端是否为 `http:` 回环地址；不是则 `register` / `renew` / `revoke` 直接返回失败/空，**不得**发出任何 `/api/auth/device/*` 请求 |
| DS-L2 | 保留 `uname === "local"` 资格语义；**不得**为让微信用户自动续期而放宽为任意用户 |
| DS-L3 | 微信用户 JWT 过期后走 SSO 或登录页，**不得**依赖设备会话冷启动自动登录 |
| DS-L4 | `revoke` 继续作为预留 IPC，不新增 UI 调用；不新增 `session.candidates/claim/createLocal` |
| DS-L5 | **不得**修改 `auth_device.py` 的 loopback / shell 标志 / SHA256 / 节流语义；要支持远程设备会话须另起需求并重设后端可信边界 |

**为什么冻结而不是删掉**：回环调试后端（D7 的测试实例）仍可用旧续期路径；
删掉代码等于把这条能力连同安全边界一起丢掉，而远程自动登录需要的是一次后端信任模型决策，不是一行 guard。

**实现落点（2026-11-30 核实）**：

| 位置 | 职责 |
|---|---|
| `desktop/src/main/session/device-session.ts` | `isLoopbackBackendUrl()` 判定 + 三个操作的前置 guard；非回环后端**一次**日志说明后静默返回，不产生 403 噪声 |
| `desktop/src/main/index.ts` | 构造 `DeviceSessionClient` 处标注 S7 口径（外部后台 → 不启用） |
| `dashboard/src/api/request.ts` | 401 续期仅对 `uname === "local"` 生效；微信用户 401 直接落 `/login` |
| `dashboard/src/api/desktopSession.ts` | 资格语义保持不变（`LOCAL_DESKTOP_USERNAME`） |

**本轮补的回归**：`desktop/src/main/session/device-session.test.ts`（外部后台零请求 / 回环后端行为不变 /
`baseUrl` 每次重新读取）、`dashboard/src/pages/Login/Login.sso.test.tsx`（provider 渲染 / 桥交换 /
无密码框与二维码）、`dashboard/src/components/AuthGuard.debugLogin.test.tsx`（D7 失败不回落 /
token 只进 sessionStorage）、`dashboard/src/test/devLoginConfig.test.ts`（Vite 侧 D7 安全闸门）、
`dashboard/src/api/request.desktopSession.test.ts`（微信用户 401 不发设备请求）。

**绿色包 Python runtime 剥离（2026-11-30 已完成）**：桌面壳产物已不再携带便携 Python runtime。
`build-exe.ps1` 改为只把 `src/octop/dashboard` 静态前端同步到 `resources/portable/packages/octop/dashboard`，
构建前清除旧的 `Octop-portable-*.zip`、`portable-version.json` 与 `resources/sidecar`；
`pack-green.ps1` 不再被调用（它产出的绿色服务端包仍含 runtime，属**服务端部署**范畴，合法）。
`electron-builder.config.ts` 的 `extraResources` 只带内嵌 Dashboard；NSIS 安装链整条下线
（`win.target` 固定为 `["zip"]`，`nsis` 配置块与 `installer.nsh` 已删除，2026-12-01），
Windows 只交付免安装绿色包，不再有安装向导与 sidecar 解压逻辑。
实测 `win-unpacked` 产物中无 `python.exe` / `launch.py` / `sidecar`，`resources/portable` 下仅
`packages/octop/dashboard`（50.1 MB 静态资源）。打包细节见
[桌面 Windows 构建 §7.4](./desktop-windows-build.md#74-桌面壳起了本机后台违反-s7)。

#### 4.1.1.3 双机开发任务的公共后台边界（T-008，2026-12-22 记录）

> 状态：**公共后台改动已回退；侧栏布局改为前端本机存储（`feature/t008-integration`，待合入 develop）**。
> T-008 任务全文见 [todo.md T-008](./todo.md#t-008-政务-ai-微短剧双机开发与验收)。

**原则（不因本次记录而改变）**：T-008 的两条开发分支（A `feature/t008-content`、B `feature/t008-production`）
原则上**不修改公共后台**（共同后台）`src/octop/`。公共后台归 `octop_blender`，远程后端只按已确认 API 调用，
本地绿色版只用已存在能力。前端与桌面侧改动不在此限；确需后台配合的，应先确认归属与接口，
不把「只加一行」当作默认可行的改动。

**曾发生的例外（PR #85，已处理）**：

| 项目 | 内容 |
|---|---|
| 合并记录 | PR #85（`feature/t008-content` → `develop`，合并提交 `076952b3`） |
| 当时后台改动 | `src/octop/infra/users/preferences.py`：`SIDEBAR_NAV_KEYS` 增加 `"micro-drama"` 一行（A1 提交 `9f7d4269`） |
| 当时改动原因 | 后端保存侧栏布局时按 `SIDEBAR_NAV_KEYS` 校验，不改会抛 `unknown sidebar nav item`；对应 [桌面端外部应用接入手册](./desktop-external-apps-mcp.md)「改侧栏必须同步的四处」第 4 条 |
| 当时改动范围 | 仅该一行白名单；无后端 API、数据库、依赖或业务逻辑改动 |
| 性质 | 该改动实际随 A 组 PR #85 合入，与「两个开发分支不改公共后台」的约定不一致，属**跨入公共后台的例外** |
| 处理结果 | `feature/t008-integration` 已将侧栏布局改为前端本机存储；后端白名单**保留** `"micro-drama"`，但冻结为旧版远程布局的兼容读，不再为新侧栏 key 增加条目 |

> **为何保留而不是删除该行**：老客户端可能已把含 `"micro-drama"` 的布局存进后台。
> `get_sidebar_nav_from_json()` 对校验失败是**吞异常返回 None**——一旦把该 key 从白名单移除，
> 这条历史布局读不出来，前端的一次性迁移拿不到旧值，老用户的自定义侧栏（隐藏项、分组顺序）
> 会被**静默重置为默认**。实测：移除后读取含 `micro-drama` 的历史布局返回 `None`；保留后正常读出。
> 保留它不违背「后台不再为侧栏负责」——布局的写入方已完全是前端，后端这份只是读兼容。

**与后台职责设计的关系**：按产品设计口径，后台只承担用户认证、LLM 转发与计费，不涉及前端功能。
侧栏布局（`sidebar_nav`）属于前端 UI 偏好，现改为前端本机持久化；后端 `preferences.py` 的 `sidebar_nav` /
`SIDEBAR_NAV_KEYS` 仅作为旧版远程偏好接口兼容保留，不再为新侧栏 key 维护白名单。

**本机存储落点与验证（2026-12-22）**：

- `dashboard/src/layouts/sidebarNavStorage.ts`：按用户 id 在 `localStorage` 存取 `SidebarNavLayout`（键 `octop:sidebar-nav-layout:v1:<userId>`），区分「尚无本机记录」与「显式使用默认布局」；
- `dashboard/src/layouts/Sidebar.tsx`：优先读本机布局；无本机记录时从 `GET /api/preferences` 读取一次旧 `sidebar_nav` 并写入本机，之后不再回写后台；
- `dashboard/src/layouts/SidebarNavCustomizer.tsx`：保存与重置改为写本机，不再调用 `PATCH /api/preferences` 的 `sidebar_nav`；
- `dashboard/src/pages/Admin/Users/UsersListPanel.tsx` 的 `PermissionCheckboxPicker`：改为读取本机布局；
- 验证：`dashboard` 下 `npx tsc -b --force` 退出码 0；`sidebarNavStorage` / `sidebarNav` / `sidebarNavLayout` / `PermissionCheckboxPicker` 共 4 个测试文件、22 项测试通过。

**后续约束**：

1. 后端 `SIDEBAR_NAV_KEYS` **冻结**：既有条目保留（供旧版远程布局读出并迁移），不再为新侧栏 key 增加条目；若重新引入远程侧栏布局或后端 key 校验，须重新与 `octop_blender` 确认，不得由 T-008 分支直接修改。
2. 同一微信账号的侧栏布局改为跟随设备本机存储，不再跨设备同步；旧远程保存的布局只做一次迁移读取。
3. 联调分支 `feature/t008-integration` 及后续 T-008 工作需要后台配合时，先确认归属并把改动单独列在进度与 PR 中。

### 4.2 桌面端开发模式（Developer Mode）

> 状态：**已实现**（2026-11-24）。需求面向**开发者/内部调试**，不改变 §4.1 S1–S8 面向
> 最终用户的交付形态。

**要解决的问题**：桌面壳平时对着**已部署的远程后台**跑（§4.1 S2 固定 `ocbot.aixifs.com`）。
但调试时需要「改一行前端立刻看到效果」，而线上后台的前端是构建产物；本机另起一套 Octop
又因为数据、账号、素材、渲染环境都与线上不一致而看到假象。调试于是退化成
「改代码 → 重新部署 → 再点客户端」，一轮几分钟。

**产品定义**：桌面壳增加一个**开发模式**——外壳直连远程后台（不启动本地 Python 运行时），
界面既可来自远程（调线上），也可来自本地 dashboard 源码（Vite 热更新），API 一律由远程后台
提供。「壳 + 前端 + 真实后台」因此能同时在一台机器上迭代。远端 API 管认证与远程接口；本机素材
和草稿仍遵守 §3.7 的本地边界。

> **S7 已在开发模式里生效**：开发模式**本身就是「禁用本机后台」的完整形态**——不下载/不解包
> 后台运行时、不起本地 Python、只连外部后台。调试与正式部署的差别**只在界面来源**
> （本地 Vite / 远端服务器），**不在后台位置**。因此 §4.2 的调试入口就是 S7 的标准形态；
> 反过来，任何「调试时起本机后台」的入口都属于违规，须收口（见 §4.1.1 待收口清单）。

| 编号 | 产品需求 | 用户可感知结果 | 实现状态 |
|---|---|---|---|
| **D1** | 开发模式直连远程后台，不启动本地运行时 | 客户端启动不下载/解压运行时、不起本地 Python，只连一个远程地址 | ✅ 已实现 `OCTOP_DESKTOP_DEV=1` |
| **D2** | 开发模式必须有远程目标，缺失时明确报错 | 不配置地址时启动页直接说明「需要远程 Octop 地址」，而不是悄悄退回本地运行时 | ✅ 已实现 |
| **D3** | 内置开发者工具 | 窗口带 WebView 开发者工具；`Ctrl+Shift+D` 唤起，右键「检查」可用 | ✅ 已实现（需非 production 构建） |
| **D4** | 详细日志 | 导航/请求/失败实时打到控制台，不必翻 `~/.octop/logs/` | ✅ 已实现 |
| **D5** | 本地前端热更新 + API 代理远程后台 | 改 dashboard 源码即时生效；API、WebSocket、微信开放平台 SSO 回调仍由远程后台处理 | ✅ 已实现（Vite `VITE_API_TARGET`；本机实测 API 健康检查 200、React Fast Refresh 保留交互状态） |
| **D6** | 一条命令启动 | 一条命令拉起 dev server + 代理 + 客户端 | ✅ 已实现 `desktop/package-dev-remote.sh` / `.ps1` |

**能力边界（明确不做）**：不把「服务器地址」做成设置页里的产品化输入框——目标地址只经环境
变量/脚本传入，避免与 §4.1 S2「固定后端」冲突；不在开发模式下引入远程业务数据的本地副本（认证与
远程接口以远端为准）；本机素材和草稿仍按 §3.7 保留在本机；不让开发模式成为发行包的行为（发行包带
`production` 标签，Wails 不带调试器）；**不因「调试方便」而起本机后台**（S7）。

**与 §4.1 的关系**：开发模式是**同一后端**（`https://ocbot.aixifs.com/videogen`）的调试形态，
不改变 S2 的「固定后端 + 微信开放平台 SSO」；S1（界面立即打开）在开发模式下更严格——本地
运行时这条路径整个不存在。

**开发反馈优先级与设计原因（2026-11-24）**：当前迭代先保证「本地界面 + 远程 API」链路稳定，
再考虑本地后端自动重启。原因是桌面端的真实登录依赖微信开放平台配置的回调域、应用凭据和已部署
服务，本机无法独立复现这条登录链路；本地后端即使能自动重启，也不能证明微信扫码、SSO 回调、
账号初始化和真实数据权限都可用。远程 API 让开发过程直接经过与最终用户相同的认证、WebSocket
和业务数据路径，同时保留 Vite 的毫秒级前端反馈。

因此本节的迭代顺序固定为：

1. **优先接通并验证远程 API**：开发模式启动时使用 `VITE_API_TARGET`（桌面脚本从 `-Remote`
   推导），真实微信开放平台登录、SSO 回调、API、WebSocket 和远程数据都以部署环境为准。
2. **继续使用本地 Vite 热更新**：界面改动直接由 `dashboard/` 源码提供，保存后即时反馈；这条路径
   不改变远程认证和数据边界。
3. **再评估本地后端自动重启**：仅用于不依赖微信开放平台的 Python 接口或领域逻辑开发，不能替代
   远程登录验收，也不能引入第二套本地数据作为开发模式的默认事实来源。

**当前验收口径**：2026-11-23 已记录开发模式启动、构建与 Go 侧检查；2026-11-24 已记录远程探活与
React 小组件热更新。扫码微信 → 远程回调 → 桌面会话恢复 → 授权只读业务 API 是单独验收项，当前状态为
“待真人复验”。本地 `octop run --reload` 是否完善，不阻塞 D1–D6，也不作为微信登录相关需求的验收条件。

**验收记录（2026-11-23）**：
- `OCTOP_DESKTOP_DEV=1` 且未配置 `OCTOP_DESKTOP_URL` → 启动页给出明确报错，不启动本地运行时；
- `desktop/package-dev-remote.ps1` → Vite dev server 起在 `http://127.0.0.1:5173/videogen/`；
- SPA 深链（`/videogen/product-library`、`?desktop=1`）正常回落；
- Go 侧 `go build ./...`、`go vet ./...` 通过，新增开发模式用例全绿。

**验收记录（2026-11-24）**：
- 本机 Vite 返回 `/videogen/` 与 `/videogen/@vite/client` HTTP 200；Vite 代理远端 `/videogen/api/health` 返回 JSON 200；React 探针实测 91ms 且保持交互状态；
- 待真人复验：隔离测试账号完成微信扫码、远程回调、桌面会话恢复，并调用授权只读业务 API；本轮文档修订不执行扫码，也不使用真实用户数据。待办登记见 [`docs/todo.md` T-002](./todo.md)。

**Electron 外壳开发热重载**：Windows 与 POSIX 的默认桌面开发入口必须监视外壳源码；保存后自动
构建并正常重启应用，无需开发者手动操作。构建失败时当前应用必须继续运行，监督器继续监视，
有效的后续保存必须可以恢复。Dashboard 源码继续通过 Vite HMR 生效；外壳重启时由 Electron 管理的
Dashboard Vite 服务随之退出并重启。此功能不得改变外部后台选择或正式打包行为。完整验收要求见
[桌面端开发热重载方案](./desktop-development-hot-reload.md)。

### 4.3 微信登录调试开关（D7）

> **本节为 2026-11-30 补回**。该节此前在上游 `C:\Octop\docs\PRD.md` 有完整原文，但本仓库
> （二开线）迁移时**未随迁**，导致 [`develop-desktop-debug-env.md`](./develop-desktop-debug-env.md)
> 与 [评测用例 DSK-003～DSK-006](./eval/examples/desktop-login-debug.yaml) 的 `requirement`
> 引用全部断链（锚点 `PRD.md#43-微信登录调试开关d7` 目标不存在）。本节按**本仓库代码事实**
> 补写，行为与上游一致，实现位置见文末「实现落点」。

**目标**：开发者反复启动桌面或刷新本地界面时，可以直接进入应用，使用普通测试账号和真实业务 API
验证功能，节省逐次微信扫码的时间。

**实现状态**：已实现（开发分支）。完整发布验收以
[DSK-003～DSK-006](./eval/examples/desktop-login-debug.yaml) 为准。

- **启用**：Windows PowerShell 与 Bash 桌面开发启动脚本使用**同一个**本地开关
  `OCTOP_DEV_SKIP_WECHAT_LOGIN`。只有值为 `1` **且**走本地 Vite 开发服务时才能启用，**默认关闭**。
  开发者必须显式指定本机回环地址的测试后端；该实例必须使用独立的 `OCTOP_HOME`、测试账号和测试数据；
  调试 API 与 WebSocket 都指向同一测试实例。**直接打开远程界面的模式及非回环目标必须拒绝启用。**
- **自动登录**：Vite 调试服务必须绑定回环地址，并使用与正常开发不同的**固定端口**（`127.0.0.1:5174`），
  以隔离浏览器会话。前端启动时通过**仅在该 Vite 开发服务注册**的同源接口（`/__octop_dev_login`）获取会话。
  该接口使用测试实例上的**普通非管理员账号**走现有 `POST /api/auth/login`；**仅在服务器成功签发 JWT 后**，
  前端才保存**仅当前窗口有效**的会话，并用现有鉴权守卫确认 `/api/auth/me` 后进入原请求页面。
  调试账号凭据**仅从 Vite 进程环境读取**。调试入口必须**拒绝跨来源请求**，登录响应**禁止缓存**。
  凭据不得进入浏览器、提交、构建产物或日志。
- **失败处理**：实例未就绪、缺少凭据、普通登录失败或返回 MFA 等额外验证要求时，
  必须**停止自动登录**、保留鉴权并给出可见错误：界面显示
  「调试账号登录失败，请检查本机测试服务和账号配置」/
  "Debug sign-in failed. Check the local test server and account configuration."。
  调试启动与失败均**不得自动回落到开发脚本的默认远程目标**。
- **关闭与发布**：测试通过后必须清除开关或设为 `0`，退出调试窗口并重启常规开发模式；
  未登录时须恢复微信开放平台登录，且常规模式**不得复用调试会话**。
  **生产构建、预览与正式桌面包必须排除调试登录入口**，传入同名环境变量**也不能**开启。
  D7 的通过记录仅用于开发调试验收，真实登录仍按 S2 与 [T-002](./todo.md) 核验。

**本地操作**：先在独立 `OCTOP_HOME` 初始化测试实例，用 `octop user create` 创建**普通账号**，
在回环地址启动服务。启动终端配置 `OCTOP_DEV_SKIP_WECHAT_LOGIN=1`、`OCTOP_DEV_LOGIN_USERNAME`、
`OCTOP_DEV_LOGIN_PASSWORD`（密码只经本机进程环境提供）。
Windows 跑 `desktop/package-dev-remote.ps1 -Remote http://127.0.0.1:8088`；
Bash 设 `OCTOP_DEV_REMOTE_URL=http://127.0.0.1:8088` 后跑 `desktop/package-dev-remote.sh`。
调试 Vite 固定 `127.0.0.1:5174`。完整步骤见
[桌面调试环境](./develop-desktop-debug-env.md)。

> **与 S7 的关系**：调试登录的**测试后端由开发者手工在另一个终端启动**，桌面壳只把它当作一个
> API 地址使用，壳自身不 spawn、不托管该进程——符合 [§4.1 S7](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)
> 「禁用本机后台」的定义（判据是**谁启动**后台，不是后台在哪台机器）。

**交付范围**：桌面开发启动脚本与 Dashboard 的 Vite 开发入口。生产 SSO、API 鉴权、数据库模型
和既有远程调试路径必须保持原有行为。

| 编号 | 必须通过的验收 |
|---|---|
| DSK-003 | Windows PowerShell 与 Bash 分别使用空会话、开关为 `1`、独立本机实例和普通测试账号启动。必须直接进入应用，`/api/auth/me` 返回测试账号，授权只读 API 返回 200，且没有微信授权请求。 |
| DSK-004 | 开关打开时，分别验证非回环目标、直连远程模式、跨来源请求和错误的测试凭据。无效启动必须被拒绝，无效登录必须无 JWT 且不进入保护页面，原有受保护 API 对无令牌请求仍返回 401。 |
| DSK-005 | 完成 DSK-003 后分别用 `0` 和未设置开关重启。常规模式必须保留微信登录入口、不沿用调试会话，且不提供 Vite 调试登录接口。 |
| DSK-006 | 使用 `release/*` 候选版本验证发布产物，强制传入 `1` 时调试接口仍不可用。然后在常规模式完成 S2 和 T-002 的真实微信链路，记录候选 SHA、结果及脱敏证据。 |

> **设备会话不参与 D7**：D7 取得的是普通账号 JWT，与微信 SSO 走同一条 `AuthGuard` → `/auth/me` 链路。
> 调试后端是**回环**实例，所以旧的设备会话续期在这条路径上仍然可用（`device-session.ts` 的
> `isLoopbackBackendUrl()` 只拦非回环后端）；外部后台的微信用户则一律落 `/login`。
> 见 §4.1.1.2。

**实现落点（本仓库代码事实，2026-11-30 核实）**：

| 位置 | 职责 |
|---|---|
| `dashboard/vite.config.ts` | 开关判定与**安全闸门**：`debugLogin` 仅在 `command === "serve"` 且非 preview 且 `mode === "development"` 且 `OCTOP_DEV_SKIP_WECHAT_LOGIN === "1"` 时为真；强制 `VITE_DEV_PORT=5174`、强制 `http:` 回环 `VITE_API_TARGET`、强制相对 `BASE_URL`，否则**启动即报错**。中间件 `octopDevLogin()` 注册 `/__octop_dev_login`：校验 `Origin`/`Host` 必须同为 `127.0.0.1:5174`（否则 403）、仅接受 POST、响应 `Cache-Control: no-store`、要求 `user.role === "user"` 且**非** `mfa_required`，凭据取自进程环境 |
| `dashboard/src/components/AuthGuard.tsx` | 消费侧：`OCTOP_DEV_SKIP_WECHAT_LOGIN` 经 define 注入；无 token 时调 `devLogin()` 换取 JWT，失败显示 `login.debugLoginFailed` 文案，**不回落**到登录页或远程目标 |
| `dashboard/src/api/devLogin.ts` | `POST /__octop_dev_login`（`cache: "no-store"`），仅在 Vite serve 调试构建可达 |
| `dashboard/src/locales/{zh,en}.json` | 失败文案：`login.debugLoginFailed` |
| `desktop/package-dev-remote.ps1` / `.sh` | 启动器：开关非 `1` 时**强制要求**显式 `-Remote` / `OCTOP_DEV_REMOTE_URL`；调试模式下校验回环目标；透传 `OCTOP_DEV_SKIP_WECHAT_LOGIN` / `OCTOP_DEV_LOGIN_USERNAME` / `OCTOP_DEV_LOGIN_PASSWORD` 给 Vite 进程 |

> **后端不新增端点**：`/__octop_dev_login` 只由 **Vite 开发服务器**注册（`apply: "serve"`），
> 后端 `src/octop/` 没有对应路由——这是「生产包不可启用」的结构性保证，而非仅靠环境变量把关。

**本地验证记录（2026-11-25，上游 develop 分支）**：Windows PowerShell 语法解析与 Bash `bash -n` 通过；
两种启动器均拒绝非回环目标和直连模式，Vite 在 `--host` 覆盖尝试下拒绝启动。独立 SQLite 实例上的
实际 Vite 联调确认跨来源登录返回 403、`/api/auth/me` 无令牌返回 401，普通账号取得会话后
`/api/auth/me` 与 `/api/agents` 返回 200；登录响应为 `no-store` 且没有微信授权请求。
PowerShell 与 Git Bash 启动器均实际构建并启动 Wails/WebView2，导航到 `127.0.0.1:5174`；
两次原生启动均完成同源调试登录，日志显示 `/api/auth/me` 与 `/api/agents` 200，且结束后 5174 关闭。
错误凭据浏览器走查显示指定失败文案且无 JWT。关闭开关后调试端点返回 404。
**发布候选及真实微信扫码属发版前必做项**（DSK-006 / T-002），不在 develop 分支判定为通过。

---

## 5. 交付形态（产品视角）

Octop 以多种形态交付，选择逻辑与渠道详见 [交付矩阵](./RELEASE-MATRIX.md)。产品侧要点：

| 形态 | 产物 | 面向 | 特点 |
|---|---|---|---|
| **服务端 / Web** | Python wheel + 内置 dashboard SPA | 自托管部署者 | `pip install` 单进程启动 |
| **桌面绿色版（thin 内核）** | **绿色目录/压缩包**：`Octop.exe`（+ 可选的轻量 `video-runtime/` 骨架） | **默认/唯一主推分发形态** | 双击即跑、免安装、不写系统；UI 走 `https://ocbot.aixifs.com/videogen`；渲染引擎剥离出包、登录后按需下载；满足 §4.1 S1–S6 |
| **桌面 full / slim** | 内嵌/首启下载运行时的绿色目录 | 离线 / 内网备选（非默认） | 完整运行时本地化；若解压/下载阻塞开界面则违反 S1/S3/S4；同样免安装（S5） |
| **CLI / API / ACP** | 命令行与接口 | 开发者 | 随 wheel 提供 |

> **不再提供 NSIS 安装器**：`electron-builder.config.ts` 的 `win.target` 固定为 `["zip"]`，
> `nsis` 配置块与 `installer.nsh` 已删除（2026-12-01），构建链不再产出 `*-setup.exe`。
> 绿色版压缩包解压即用，用户可整体拷贝/删除，无系统残留。

> 关键产品决策（2026-11-20 修正，以 §4.1 红线为准）：
> **默认/唯一主推分发形态是「thin 内核的绿色版」**——固定连 `https://ocbot.aixifs.com/videogen`，
> 登录走该后端已实现的微信开放平台 SSO，界面立即打开、无引导、依赖按需；
> 以「`Octop.exe` +（可选）同级 `video-runtime/`」目录/压缩包交付，双击即跑、免安装；
> **构建时烘焙 `VIDEO_COMPONENTS_URL`（manifest.json URL，多节点逗号分隔）**，
> 使登录后的「一键安装」能从 CDN 拉取渲染引擎——**重依赖不进包、不阻断启动**。
> slim/full 仅作离线/内网备选，**不得作为默认启动路径**，且一律以绿色版交付。

### 5.1 分发侧踩坑清单（发布教训）

> 只记**产品结论**：下次发版必须怎么做。根因、判据与代码位置见
> [桌面 Windows 构建 §七 常见坑](./desktop-windows-build.md#七常见坑)。

| # | 踩过的坑 | 用户看到的现象 | 现在的固定做法 |
|---|---|---|---|
| D1 | **发布复用了旧壳 exe**（壳编译于本机素材库桥接合入之前，却在正文声称"前端更新无需重打 exe"） | 桌面客户端里显示"本机素材库仅在桌面客户端可用"，素材库整块不可用 | 发版产物一律由 CI 从 tag 现打（`.github/workflows/octop-desktop.yml`），**不复用历史 exe**。**任何依赖壳侧原生能力的改动都必须重打壳**（"纯前端改动可复用壳"不成立） |
| D2 | **同一个 Release 挂两个同名产物**（裸 `Octop.exe` 与 zip 内的 `Octop.exe`） | 用户从两个入口下载后比对，得出"同一版本功能不一样"（一边有多平台输出、一边没有），实际比的是两个批次 | **只发绿色 zip 一个产物**，下载页只留一个下载入口（`scripts/cnb-release/REPO_README*.md`）；Release 里除 zip 与平台自动附带的源码归档外不允许有多余附件 |
| D3 | **靠记忆手工拼发版命令** | 产物与预期不符，且事后无法复现是哪套参数打出来的 | 发版参数（版本号、烘焙的 server URL、组件 manifest URL、组件并发数）**只写在脚本里**：`.github/workflows/octop-desktop.yml` / `desktop/src/electron-builder.config.ts` / `desktop/src/electron.vite.config.ts` / `scripts/pack_video_components.py` / `scripts/cnb-release/publish_release.sh`；需要变更时**先改脚本再发**，不临时拼命令 |
| D4 | **批量能力被静默关掉却当成客户端 bug**（组件目录里的 `runtime.json` 缺 `outputBatchVersion`） | 多平台面板整块不出现，界面不报错，只能出单视频 | 视频组件是**独立发布单元**：改运行时必须发**新版本目录**并重打客户端指向它；"本机修好不等于用户修好"（详见构建文档 §7.1） |
| D5 | **把远程 thin 壳的正常 Web 路径提示误判为「本机出片坏了」**，或**发错产物形态**（用户拿 `release-remote` 当本机出片客户端） | 桌面壳「制作视频」显示「本机视频制作仅在桌面客户端中可用。」——被当成缺陷上报 | 产品口径见 §3.2.1：远程 thin 壳显示该提示是**设计如此，不改壳、不补桥**；要本机出片就发**本地完整版**。改前端必须重新部署服务器 bundle（只重打 exe 无效）。判据见 [桌面 Windows 构建 §7.3](./desktop-windows-build.md#73-桌面客户端显示本机视频制作仅在桌面客户端中可用) |
| D6 | **改了前端却直接重打 exe**，而 `build-exe.ps1` **不构建前端**、只消费既有的 `src/octop/dashboard`；前置检查只验「产物存在」不验「新鲜度」 | 新加的侧栏入口在 exe 里**凭空消失**（功能代码、路由、权限全对，就是看不见）——被当成「功能没实现」反复排查源码 | **改 `dashboard/` 后必须先 `cd dashboard && npm run build` 再打包**；打包后**实检**：`grep -c "<新功能特征串>" <exe 内嵌 dashboard>/assets/*.js` 必须 >0。完整判定表见 [桌面端外部应用 MCP 接入手册](./desktop-external-apps-mcp.md)；同源纪律见 §3.2.2 |

原则一句话：**一个功能只有一个下载入口，一个发版只有一个脚本来源**——版本一致性靠机制保证，不靠发布时的人工比对。

---

## 6. 非功能需求

| 类别 | 要求 |
|---|---|
| **隐私** | 自托管优先，数据留在本地；素材本体与分类信息均归客户端本机，仅 AI 识别字节临时出网（服务端调远程模型，见 §3.7） |
| **安全** | JWT 多用户隔离、行级 agent 归属、工具审批、命令护栏、PII 脱敏 |
| **多语言** | 服务端与 dashboard 均支持中英（en/zh） |
| **可靠性** | 登录不被助手创建失败阻断；下载链路支持断点续传、SHA256 校验、多节点 failover |
| **可维护性** | 单一权威文档原则（架构结论固化、避免第二套判定/实现）；活文档随代码更新 |
| **体积** | 运行时分层下载（核心包 + 按需环境包），目标 246 MB → ≤190 MB（依赖瘦身 PR-0 后） |

### Octop-electron 常规版本发布

在已通过三组件全量检查的 `develop` 提交上冻结发布候选，按 [发布分支与验收流程](./release-readiness.md)
完成同一候选的测试、交付产物验证和 PR 检查，再经 `release/x.y.z → main` 发布。
发版时以 [发布矩阵](./RELEASE-MATRIX.md) 核对实际交付形态。现场链路的验收证据与自动测试报告分别记录。

### 后端全量测试验收口径

本节记录 Octop 服务端的产品验收门槛。夜间失败归因与候选修复见[后端修复手册](./backend-nightly-repair.md)。Octop-electron 的 00:30 三组件检查见[夜间作业说明](./nightly-jobs.md)，验收范围与运行证据要求见[夜间全量测试评估](./nightly-full-test-review.md)。日常功能分支合入、高风险候选全量测试与失败交接见[develop 集成与夜间测试流程](./develop-integration-and-nightly-test-workflow.md)。

后端无人值守全量测试沿用现有唯一的 systemd 计划：每天 **02:10（Asia/Shanghai）**
触发 `octop-backend-full-test.timer`。验收报告必须记录实际测试 checkout 的分支与完整
SHA；仅看到定时器成功、生产 checkout 的 SHA，或临时 `git-sync-latest.json` 记录，
都不能证明本轮测试验证了 `develop`。

需要验证 `develop` 时，服务端应把测试根目录/入口切到独立测试 checkout，并与生产
`/opt/Octop`、生产数据目录隔离；不得仅在生产目录上把 `TEST_TARGET_BRANCH` 改成
`develop`。测试报告中的 SHA、pytest 根目录和沙箱路径是验收证据。

验收必须同时满足两道门槛：

1. **测试门槛**：在独立 `develop` checkout 中，本轮纳入范围的**全部提交**都必须有明确决定
   （保留并合入 `develop` 验证 / 明确弃用并解除定时依赖）、有匹配的实际完整 SHA、
   `0` 退出码、完整 pytest 日志及 JSON/MD 产物，才可通过；有失败用例为 **fail**，
   证据或依赖缺失才为 **blocked**。每轮的真实基线 SHA 由运行手册规定，本文不固定某个提交。
2. **生产门槛**：生产只能验收正式 `main` `v*` tag 与实际进程 SHA；必须同时有进程/版本
   证据、`/videogen/api/health` 返回 200、微信登录链路与素材库抽查、适用发布 schema/数据
   安全检查和可执行回滚记录（生产切版待办见 [todo.md T-003](./todo.md)；执行前应更新
   其中旧目标和健康检查路径，本节当前口径为准）。仅 checkout
   成功或健康检查返回 200 不足以通过；任一项缺失即 **blocked**。

---

## 7. 产品路线图

> **本文不维护路线图。** 路线图的唯一落点是 [README「规划 / Roadmap」](../README.md#-roadmap)
> （见 [docs/README.md §文档维护规范](./README.md) 第 7 条）。

---

## 8. 开放问题（产品待决）

> 状态词表见 [docs/README.md §文档维护规范](./README.md) 第 7 条：**待决 / 已决·转 ADR-00X / 已关闭**。
> 未决问题在此登记；决定后写进 ADR 或对应需求文档，本表只留状态指针，不复述结论。
> 「跟踪」列是协作入口（CNB issue），**口径仍以本表为准**，issue 里不另立结论。

| # | 问题 | 影响 | 状态 | 去向 | 跟踪 |
|---|---|---|---|---|---|
| Q1 | JWT 长期有效、不重新扫码时，无助手老账号的自愈窗口 | 决定是否在会话恢复路径补引导（R2） | 待决 | 决定后转 ADR 或 §3.1 实现说明 | [CNB #25](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/25) |
| Q2 | 助手 `starting` → `running` 的时长与失败率 | 决定加载态呈现与失败文案 | 待决 | 决定后转 ADR 或 §3.1 实现说明 | [CNB #26](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/26) |
| Q3 | 远程专家市场不可达时的助手获取兜底 | 决定用户可见错误 | 待决 | 决定后转 ADR 或 §3.1 实现说明 | [CNB #27](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/27) |
| Q4 | 客户端本地分发曲库的合规边界 | 当前不随包分发，仅服务端曲库 | 待决 | 决定后转 ADR-00X（配乐合规） | [CNB #28](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/28) |
| Q5 | 配音 / 配乐在本轮产品范围内的口径 | 原为「三处表述不一致」：能力口径与**路径口径**未分 | **已关闭**（2026-11-26） | 结论已写入 §3.2：配音配乐是专用应用能力（Web 向导与桌面本机渲染路径已实现），**桌面本机向导（LocalVideoWizard）暂未接入**；「本轮不实现在线自动配音」仅指 Web 向导那次前端任务的范围 | [CNB #23](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/23) |

---

## 9. 版本基线

> **本文不维护版本号。** 版本口径（含仓库内版本号分叉表）的唯一落点是
> [交付矩阵 §4](./RELEASE-MATRIX.md)。

---

## 10. 相关文档

> **本文不维护文档索引。** 全部文档的索引只有一处：[docs/README.md](./README.md)。
