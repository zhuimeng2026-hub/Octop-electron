# Capsule Cinema 接入 Agent 驱动 UI：可行性分析与设计方案

> 类型：方案
> 状态：活文档
> 最新核实：2026-12-07
> 分析对象：`C:\Octop-electron\capsule-cinema` @ `ffbd278`（`capsule-cinema` 本地仓）
> 实现目标仓库：`mengxa.com/Octop-electron`（CNB）

本文回答一个问题：**Capsule Cinema 这套「无自带界面的视频配方工厂」，能不能接进
Octop-electron，由 Agent 驱动用户发起修改——既能针对整条视频，也能针对某个具体片段？**

结论：**能，而且大部分底座已经建好了，缺的是中间那层「Agent 编排」。**

---

## 1. 结论摘要

### 1.1 三层能力盘点

| 层 | 现状 | 证据 |
|---|---|---|
| **L1 视频引擎** | ✅ 齐备。配方、生成、局部返工、版本化编辑都已实现 | `capsule-cinema/lib/src/editable_project.py`（703 行）、`lib/src/mcp_server/tools.py`（15 工具） |
| **L2 传输与调用** | ✅ 齐备。stdio MCP 服务 + Octop-electron 桌面端手写 MCP 客户端 | `capsule-cinema/lib/src/mcp_server/server.py`、`desktop/src/main/external-apps/mcp-client.ts`（474 行） |
| **L3 界面** | ⚠️ **半成品**。片段级编辑对话框已存在且能跑通，但它是**表单驱动**，不是 Agent 驱动 | `dashboard/src/components/CapsuleEditDialog.tsx`（593 行） |
| **L4 Agent 编排** | ❌ **缺失**。没有「自然语言 → 选工具 → 填参数 → 注入片段上下文」这一层 | 无 |

**所以真正要做的不是「接一个 UI」，而是「在已有的表单 UI 旁边，再加一条 Agent 驱动的入口」。**

### 1.2 为什么这个应用适合接 Agent UI

Capsule Cinema 的设计前提就是「没有界面，靠 Agent 驱动」——README 写明它
「不是网页式一键生成器」，所有能力通过 MCP / CLI / OpenClaw Skill 三条入口暴露。
这意味着**不存在「把已有 GUI 改造成 Agent UI」的包袱**，只需要补齐传输层与编排层。

更关键的是，它在 2026-12 前后补齐了**版本化、非破坏的编辑管线**
（`read_editable_project` → `preview_edit` → `get_edit_job` → `render_edit_version`），
这套管线天然满足「预览 / 确认 / 回滚」三要素：

- **预览**：`preview_edit` 生成候选，落在 `work/editable/previews/<hash>/`，**原片不动**
- **确认**：用户勾选候选后 `render_edit_version` 合成新版本，落在 `work/editable/versions/<hash>/`
- **回滚**：原 `release/` 从未被触碰，选旧版本重渲即可，天然安全

### 1.3 一句话结论

> **可行，且属于「补最后一公里」而非「从零建设」。**
> 底层引擎、MCP 通道、桌面端调用链、片段编辑 UI 全部就绪；
> 需要新增的是 **Agent 编排层**（意图解析 → 工具选择 → 上下文注入 → 付费确认门），
> 以及把编排结果渲染进现有 `CapsuleEditDialog` 的展示位。

---

## 2. 现状详细核实

### 2.1 Capsule Cinema 侧的 MCP 工具面（15 个）

`capsule-cinema/lib/src/mcp_server/server.py` 注册的工具分四类：

| 类别 | 工具 | 付费 | 改文件 |
|---|---|---|---|
| 只读探查 | `check_environment`、`list_capsules`、`show_capsule`、`doctor_capsule`、`list_providers`、`inspect_workspace` | 否 | 否 |
| 规划 | `plan_capsule` | 否 | 只写计划 |
| 生产 | `produce_capsule`、`produce_video`、`repair_scene` | **可能** | 是 |
| 版本化编辑 | `read_editable_project`、`preview_edit`、`get_edit_job`、`render_edit_version` | **preview 可能** | 是（写新目录，不改原片） |

所有工具返回统一信封 `{ok, status, data, issues}`（`tools.py` L36-69），
上层不需要为每个工具写一套解析。

### 2.2 片段定位信息已经齐全

`read_editable_project` 返回的 snapshot（`editable_project.py` L219-226）：

```jsonc
{
  "revision": "<sha256>",          // 工作区指纹，用于乐观锁
  "duration_ms": 24000,
  "shots": [{ "id": "scene_03", "start_ms": 4000, "end_ms": 6000,
              "label": "...", "image_asset": "scene_03_image" }],
  "dialogue": [{ "id": "scene_03", "start_ms": 4000, "end_ms": 6000, "text": "..." }],
  "captions": [{ "id": "...", "start_ms": ..., "end_ms": ..., "text": "..." }],
  "assets": [{ "id": "...", "kind": "image|video|audio", "path": "<相对路径>" }],
  "capabilities": { "image_region": { "enabled": true, "reason": "" } },
  "voices": [{ "id": "windows/zh-CN/...", "language": "zh" }]
}
```

**片段定位不需要新造**：shot id、时间码、对白、字幕、可选音色、可用能力
（`capabilities` 会告诉你 Seedream 区域重绘是否因缺 `ARK_API_KEY` 而禁用）
全部现成。这直接消灭了「Agent 怎么知道用户说的是哪个片段」这个通常最难的题目。

### 2.3 Octop-electron 侧已建成的链路

```
dashboard/src/components/CapsuleEditDialog.tsx   ← 表单式片段编辑 UI（已存在）
        │  IPC: octop:capsule-edit:request
        ▼
desktop/src/main/index.ts:694  ipcMain.handle(IPC_CHANNELS.capsuleEdit, …)
        │  校验：appId 可用 / entry.kind === "mcp" / workspace 在 output/ 内
        │  动作映射：read→read_editable_project, preview→preview_edit,
        │            status→get_edit_job, render→render_edit_version
        ▼
desktop/src/main/external-apps/mcp-client.ts   ← 手写 JSON-RPC 2.0 over stdio
        │  spawn(managed capsule-cinema 运行环境里的 scripts/mcp_server.py)
        ▼
capsule-cinema MCP server (15 tools)
```

这条链路**已经能完成一次完整的片段级修改**。现有 UI 需要用户手填：
编辑类型（image_region / video / voice / voice_captions）、prompt、矩形坐标、voice_id。

### 2.4 桌面端已做的安全校验（照搬，不要重造）

`desktop/src/main/index.ts` 的 `capsuleEdit` handler 已经做了：

| 校验 | 代码依据 | 作用 |
|---|---|---|
| `workspace_dir` 必须绝对路径 | `if (!appId \|\| !isAbsolute(workspaceDir))` | 拒绝相对路径 |
| workspace 必须 realpath 后在 `output/` 内 | `isPathInside(outputRoot, workspace)` | 防目录穿越 |
| 应用必须是 `mcp` 类型 | `entry.kind !== "mcp"` → `update-required` | 拒绝旧版 CLI 形态 |
| 工具必须真实存在 | `tools.some(item => item.name === tool)` | 版本不匹配时明确提示 |
| 资产路径必须在 workspace 内 | `isPathInside(workspace, resolved)` | 防止返回工作区外的路径 |
| rea-video 来源绑定 | `confirmReaVideoOutput` | 工作区须绑定到已确认的拆解任务 |

**Agent 编排层必须复用这些校验，不能绕过它们直接调 MCP。**

---

## 3. 缺口清单

| 分层 | 缺口 | 严重度 | 说明 |
|---|---|---|---|
| L4 | Agent 意图 → 工具与参数的映射 | **blocker** | 自然语言怎么变成 `edit.kind` + `shot_id` + `prompt` |
| L4 | 片段上下文注入 | **blocker** | Agent 必须拿到 revision + 选中 shot 的对白/字幕/画面 |
| L4 | 付费确认门 | **blocker** | 目前只有 MCP `instructions` 里的「提示词级」提醒，无机制强制 |
| L4 | 整体级意图的路由 | should-fix | 「整体改」→ plan/storyboard/repair 的分派策略 |
| L3 | Agent 提案的展示位 | should-fix | 现有 `CapsuleEditDialog` 是表单，没有「Agent 建议 + 采纳」区 |
| L2 | 长任务进度回传 | should-fix | `produce_*` 是阻塞 subprocess（timeout 3600s），UI 会干等 |
| L2 | 版本列表 / 提升接口 | should-fix | `render_edit_version` 产物在 `work/editable/versions/`，无 list / promote API |
| L1 | QA 结论摘要 | nice-to-have | `inspect_workspace` 只列文件名，不解析 qa 报告内容 |

---

## 4. 目标架构

```
┌──────────────────────────────────────────────────────────────┐
│ dashboard（React）                                            │
│  ├─ 新增 AgentVideoPanel：对话 + 提案卡片 + 片段高亮           │
│  └─ 复用 CapsuleEditDialog：采纳提案后填表 → 走原有链路        │
└───────────────┬──────────────────────────────────────────────┘
                │ desktopBridge.externalApps.capsuleEdit
                ▼
┌──────────────────────────────────────────────────────────────┐
│ desktop 主进程（Electron）                                    │
│  ├─ 新增 capsuleAgentPlan：意图 → 结构化提案（不进 MCP）        │
│  └─ 复用 capsuleEdit handler：所有落盘动作仍走 MCP             │
└───────────────┬──────────────────────────────────────────────┘
                │ MCP over stdio（既有 mcp-client.ts）
                ▼
┌──────────────────────────────────────────────────────────────┐
│ capsule-cinema MCP server（15 tools，零改动）                  │
└──────────────────────────────────────────────────────────────┘
```

### 4.1 关键设计原则

1. **不新建 MCP server，不改 capsule-cinema 仓库。**
   15 个工具已经覆盖全部需求；复用即零行为分叉风险。

2. **Agent 层只产出「提案」，不直接执行。**
   提案 = 结构化参数（`kind` / `shot_id` / `prompt` / `rect` / `voice_id` …），
   由用户点「采纳」后灌进现有 `CapsuleEditDialog` 的表单，走原有链路执行。
   → **Agent 无法绕过付费确认门，也无法绕过路径校验。**

3. **复用桌面端既有安全校验。**
   所有 workspace 校验、路径校验、工具存在性校验保持唯一实现在 desktop 主进程。

4. **只读优先。** Agent 编排阶段只用只读工具（`read_editable_project`），
   提案阶段不写任何文件；只有用户采纳后才进入写路径。

---

## 5. 分模块实现方案

### 5.1 新增：Agent 编排模块（主新增物）

**落点建议**：`desktop/src/main/external-apps/capsule-agent.ts`（主进程侧）

为什么放主进程而不是 renderer：
- 避免把 LLM 凭据、工具描述、付费清单暴露给渲染进程；
- renderer 只拿到结构化提案，攻击面最小。

| 函数 | 职责 | 输入 | 输出 |
|---|---|---|---|
| `planCapsuleEdit()` | 把自然语言意图变成一份结构化编辑提案 | `{intent, workspaceDir, appId, revision?}` | `{kind, shot_id?, prompt?, rect?, voice_id?, dialogue?, language?, rationale, cost}` |
| `matchShot()` | 把「第三个镜头」「橘猫端面那段」解析成 `shot_id` | `{intent, shots}` | `{shot_id, confidence}` |
| `estimateCost()` | 标注提案是否触发付费、预计调用次数 | `edit` | `{paid: bool, provider?: string, note}` |

**意图 → 提案的映射表（协议已定，照做不要自创）**：

| 用户说法 | 提案 kind | 关键参数 |
|---|---|---|
| 「把第 3 个镜头的角色变形修一下」 | `image_region` | `shot_id`=第3镜、`prompt`=修正描述、`rect`=默认整帧或用户框选 |
| 「这一段换种运镜」 | `video` | `shot_id`、`prompt`、可选 `mode`=text/image |
| 「这段配音太机械，换个温柔的女声」 | `voice` | `shot_id`、新 `voice_id`（须在 `voices` 内）、`language` |
| 「这段字幕烧录进去」 | `voice_captions` | `shot_id`、`voice_id`、`language`、`burned_in`=true |
| 「整条片子节奏太慢」 | **不生成 edit**，改为 `plan_capsule` / `produce_video(storyboard_only)` | 走整体级路径 |

**`matchShot` 的消歧规则（强制）**：
- 数字序数（「第三个」）→ 按 `shots` 数组下标；
- 文本片段（「橘猫端面」）→ 在 `label` + `dialogue.text` + `captions.text` 里做子串匹配；
- 命中 0 个或 >1 个 → **不猜**，返回 `needs_disambiguation` 并列出候选，让用户在 UI 里点选。

### 5.2 调整：桌面端 IPC 契约

**落点**：`desktop/src/shared/ipc-contract.ts`（L453 附近）+ `desktop/src/main/index.ts`

新增一个 channel：

```
octop:capsule-agent:plan
```

入参：
```jsonc
{
  "appId": "capsule-cinema",
  "workspaceDir": "<绝对路径>",
  "intent": "把第 3 个镜头的角色变形修一下"
}
```

出参（统一用现有 `{ok, status, data, issues}` 形状）：
```jsonc
{
  "ok": true,
  "status": "ready",
  "data": {
    "revision": "<sha256>",
    "proposal": {
      "kind": "image_region",
      "shot_id": "scene_03",
      "shot_label": "橘猫端面特写",
      "prompt": "修正橘猫左耳缺口，保留米色围裙",
      "rect": {"x":0.1,"y":0.1,"width":0.8,"height":0.8},
      "paid": true,
      "provider": "seedream",
      "rationale": "识别到「角色变形」→ 区域重绘；命中第 3 镜的对话「左耳有缺口」"
    },
    "candidates": []   // needs_disambiguation 时给出候选 shot 列表
  },
  "issues": []
}
```

**关键**：`plan` 只读，**不调用任何写工具**。它内部只用 `read_editable_project` + 本地 LLM。

### 5.3 新增：前端 Agent 面板

**落点建议**：`dashboard/src/components/CapsuleAgentPanel.tsx`

| 区域 | 内容 | 交互 |
|---|---|---|
| 对话区 | 用户自然语言输入 + Agent 回复 | 自由输入 |
| 片段上下文条 | 显示当前选中 shot 的时间码、缩略图、对白、字幕 | 点击时间线可切换，切换即重算上下文 |
| 提案卡片 | Agent 给出的结构化提案 + 理由 + 付费标注 | 「采纳」→ 填入 `CapsuleEditDialog`；「重新生成」；「换一个片段」 |
| 候选消歧 | `needs_disambiguation` 时列出候选镜头 | 点击即锁定 shot_id 并重试 |

**与现有 UI 的关系**：`CapsuleEditDialog` 保持不变，Agent 提案只是**预填它的表单**。
这样避免在两处重复实现 preview / render / 回滚的交互与文案。

### 5.4 调整：`inspect_workspace` 的 QA 摘要（可选）

在 `capsule-cinema/lib/src/mcp_server/tools.py` 的 `inspect_workspace` 里补充解析
`qa/` 下的报告与 `release/release_checkpoint.json`，把「有哪些 blocker」提到 `data` 里。
**注意**：这会改动 capsule-cinema 仓库，需单独评估是否接受跨仓改动（见 §9 风险 R3）。

---

## 6. 上下文与片段定位的传递

### 6.1 上下文包

Agent 每次规划时拿到的上下文（全部来自 `read_editable_project`，无需新造）：

```jsonc
{
  "workspace": "<绝对路径>",
  "revision": "<sha256>",              // 乐观锁：工作区变了必须重读
  "duration_ms": 24000,
  "shots": [ /* id / start_ms / end_ms / label / image_asset */ ],
  "dialogue": [ /* 逐镜对白 */ ],
  "captions": [ /* 逐镜字幕 */ ],
  "voices": [ /* 可用音色 id + language */ ],
  "capabilities": { "image_region": {"enabled": true, "reason": ""} }
}
```

**给 LLM 的裁剪原则**（避免上下文爆炸）：
- 传全部 `shots` 的 id / 时间码 / label（体量小）；
- **只传选中 shot 与其相邻 ±1 镜**的 `dialogue` / `captions` 全文；
- 资产只传 id 与相对路径，不传二进制。

### 6.2 片段定位的两条路径

| 路径 | 触发 | 机制 |
|---|---|---|
| **用户显式选中** | UI 上点击时间线某镜 | 前端直接把 `shot_id` 塞进意图上下文，Agent 无需消歧 |
| **Agent 自行推断** | 用户只说自然语言 | `matchShot()` 文本/序数匹配 → 唯一命中才用；否则 `needs_disambiguation` |

**永远不允许「猜一个最像的镜头」**。这是片段级编辑最容易出错的地方，
`matchShot` 的置信度不足时必须回问用户。

### 6.3 revision 乐观锁

`preview_edit` 与 `render_edit_version` 都要求传 `revision`，
不匹配会抛 `revision_conflict`（`editable_project.py` L229-235）。
Agent 提案阶段读到的 revision 与用户点「采纳」时可能已过期——
此时 desktop 端应把 `revision_conflict` 转成明确提示「工作区已变化，请重新读取」，而不是静默重试。

---

## 7. 预览 / 确认 / 回滚机制

### 7.1 完整链路（复用既有实现，Agent 只填参数）

```
用户自然语言
   ↓  planCapsuleEdit（只读，不写盘）
结构化提案 + 付费标注
   ↓  用户点「采纳」
填入 CapsuleEditDialog 表单
   ↓  preview_edit           ← 唯一可能付费的一步
候选落在 work/editable/previews/<sha256>/
   ↓  get_edit_job 轮询
UI 展示候选 vs 原片对比（playback_url 由 desktop 端签发）
   ↓  用户勾选候选
render_edit_version        ← 本地 FFmpeg，不付费
新版本落在 work/editable/versions/<sha256>/
   ↓  （新增）promote：QA 门通过才进 release/
```

### 7.2 三道保险（既有实现已经提供）

| 保险 | 机制 | 代码依据 |
|---|---|---|
| **幂等** | 同一 `request_id` + 同一 edit → 直接复用既有结果，不重复计费 | `start_preview` L505-508、L540-547 |
| **冲突检测** | 同一 `request_id` 换了 edit → 报 `request_id_conflict` | L506-507、L524-525 |
| **并发互斥** | `FileLock` + 64-hex job_id 正则 + 原子写（临时文件 + replace） | L244-275 |

### 7.3 回滚

- **候选级回滚**：不选该候选即可，原片未动。
- **版本级回滚**：新版本在 `work/editable/versions/<hash>/`，`release/` 原件未被触碰；
  回滚 = 选旧版本重渲，或直接继续用旧 `release/`。
- **缺口**：目前没有 `list_versions` / `promote_to_release` 工具，需补（见 §5.4 同批）。

---

## 8. 权限与安全边界

### 8.1 分层权限模型

| 层 | 权限 | 强制点 |
|---|---|---|
| Agent 规划 | 只读 | `plan` channel 只允许 `read_editable_project` |
| 采纳执行 | 桌面端既有校验 | `capsuleEdit` handler 已实现全部路径/应用/工具校验 |
| 付费动作 | 用户显式确认 | `preview_edit`（image/video）、`produce_*` 必须在 UI 上有确认动作 |

### 8.2 付费确认门（必须做成机制，不能只靠提示词）

Capsule Cinema 的 MCP `instructions` 里写了「confirm with the user first」，
但那是**给 Agent 的提示**，不是强制机制。UI 层必须补上硬门：

```
计划阶段 → 提案卡片上标「付费：seedream 区域重绘，预计 1 次调用」
用户点「采纳」→ 才进入 preview_edit
```

**不允许** Agent 在一次对话里自动串起「规划 → preview → render」而跳过用户点击。

### 8.3 凭据与数据边界

| 项 | 规矩 |
|---|---|
| API Key | 只留在 capsule-cinema 的 `.env`，桌面端与前端**永不接触** |
| MCP 调用 | 全部经桌面端 `mcp-client.ts` 统一发起，前端不直接 spawn 进程 |
| 路径 | 所有资产路径必须是 workspace 相对路径，绝对路径与 `..` 一律拒绝 |
| 输出目录 | 强制限定在 capsule-cinema 的 `output/` 之下（desktop 端 `isPathInside` 已实现） |
| 敏感值 | `check_environment` 只报「是否已配置」，不打印密钥内容——不要在 UI 上额外泄露 |

### 8.4 工作模式权限（CNB 侧）

若实现工作由 CNB bot 承接，必须按
[MyVault `13.相关网络资源/cnb.cool参数说明.md` §8](https://cnb.cool/mengxa.com/Octop-electron) 的铁律：
**bot 开工前自检 push 权限；改完必须 push 回目标分支；未推送视为未完成。**

---

## 9. 风险与已知问题

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | **README 与实际工具数不一致**：README 写 11 个工具，`docs/mcp.md` 与 `server.py` 是 15 个 | Agent 按旧文档理解工具面，选错工具 | 派单文档里明确写「以 `server.py` 注册的 15 个为准」，并顺手修 README |
| R2 | `capsule-cinema/` 在 Octop-electron 仓里被 `.gitignore` 排除（L210-211） | **CNB bot 克隆后拿不到 capsule-cinema 源码**，无法读 MCP 协议细节 | 见 §9.1 |
| R3 | 跨仓改动（改 capsule-cinema 仓库） | 两个仓的版本漂移 | 优先在 Octop-electron 侧实现；确需改 capsule-cinema 时走独立分支 + 单独评审 |
| R4 | `inspect_workspace` 不解析 QA 结论 | Agent 拿不到「哪里有 blocker」 | 优待在 Octop-electron 侧解析 `qa/` 文件，不动 capsule-cinema |
| R5 | 长任务（`produce_*`）阻塞 3600s | UI 干等，无进度 | 先不做整体级生产；片段级链路（preview/render）本身是后台 job + 轮询，天然适配 |

### 9.1 R2 的解法：MCP 契约以「文档 + 工具清单」形式前置

CNB bot 的工作区是**一次性克隆**，只能读仓库里已有的文件。
因此本设计文档 + 交接文档必须**先 commit + push 到目标分支**，bot 才能读到。

同时，交接文档里要**内联 capsule-cinema 的关键契约**（15 个工具的入参/出参、
snapshot 字段、edit kind 枚举、错误码），这样 bot 不需要 clone 第二个仓库就能开工。
需要逐字读代码的部分（如 `editable_project.py` 的 fingerprint 规则），
在交接文档里给出行号与函数名作为定位加速器。

---

## 10. 实施与验证步骤

### 10.1 分阶段（每阶段可独立验证）

| 阶段 | 内容 | 验证方式 |
|---|---|---|
| **P0** | 交接文档与本设计文档进仓并推 CNB | `git ls-remote cnb develop` 能看到新 SHA；bot 能读到文件 |
| **P1** | `planCapsuleEdit()` 纯函数部分：意图 → kind 映射 + `matchShot()` | 单测：数字序数命中、子串命中、0 命中与多命中均返回消歧 |
| **P2** | desktop 端 `octop:capsule-agent:plan` channel | 用现有工作区跑一次 plan，断言只读、不产生文件、`revision` 与 `read_editable_project` 一致 |
| **P3** | 前端 `CapsuleAgentPanel`：对话 + 提案卡片 + 消歧 | 手工：输入「第三个镜头」，断言提案带出正确 `shot_id` 与时间码 |
| **P4** | 端到端：采纳 → 现有 `CapsuleEditDialog` → preview → render | 用**免费**音色（`windows/...`）跑一次 voice 编辑，断言 `work/editable/versions/` 出现新文件且 `release/` 未变 |
| **P5** | 付费链路 | 需先配 `ARK_API_KEY`；断言未点「采纳」时不产生任何付费调用 |
| **P6** | 版本列表 / promote / 回滚 | 断言可列出旧版本并切回，`release/` 内容与初始一致 |

### 10.2 本地验证口径（遵循仓库规范）

按 `AGENTS.md` §1「本地验证是冒烟，不是全量」：

| 改动面 | 本地允许 | 禁止 |
|---|---|---|
| desktop | `pnpm run typecheck`（`desktop/src`）+ **改动相关**的 `node --test` 单文件 | `pnpm run test` 全量 |
| dashboard | `npx tsc -b` + 改动的那一个测试文件 | `npm test` 全量 |
| 全量门禁 | 交给 `.cnb.yml`（ruff / mypy / pytest） | 本机跑全量 |

### 10.3 验收表

| # | 用例 | 判定 |
|---|---|---|
| A1 | 「第三个镜头」→ 提案 `shot_id` 正确 | `shot_id` 等于 `shots[2].id`，时间码一致 |
| A2 | 「橘猫端面」→ 命中 0 个 | 返回 `needs_disambiguation` + 候选列表，**不猜** |
| A3 | plan 不写盘 | plan 前后 `output/` 下文件 mtime/数量无变化 |
| A4 | plan 只用只读工具 | MCP 调用记录里无 `preview_edit` / `render_edit_version` |
| A5 | 未点采纳不产生付费调用 | Seedream/Seedance 调用计数为 0 |
| A6 | 采纳后 preview 幂等 | 同 `request_id` 调两次，`preview_id` 相同，不重复计费 |
| A7 | 换 edit 复用 `request_id` | 返回 `request_id_conflict` |
| A8 | 工作区变更后提交旧 revision | 返回 `revision_conflict`，UI 提示重新读取 |
| A9 | render 后原 `release/` 不变 | `release/` 下文件 sha256 与初始一致 |
| A10 | 路径穿越 | `workspace_dir` 在 `output/` 外 → 拒绝 |
| A11 | 资产路径逃逸 | 返回含工作区外路径的资产 → 被过滤，不签发 `playback_url` |
| A12 | 版本回滚 | 切回旧版本后成片与旧版本一致 |

---

## 11. 关联文档

- [桌面端外部应用（MCP）接入手册](./desktop-external-apps-mcp.md) —— 现有三段链路的判定表
- [桌面视频桥接契约](./design/desktop-video-bridge-contract.md) —— 桌面端 action 清单
- [Concat 视频编辑器接入可行性结论](./concat-editor-integration.md) —— 同类问题的既有结论与体例
- [CNB Issue Bot 工作流](./cnb-issue-bot-workflow.md) —— 派单与验收规范
- `capsule-cinema/docs/mcp.md` —— 15 个工具的权威说明（在 capsule-cinema 仓内）
- `capsule-cinema/lib/src/editable_project.py` —— 版本化编辑管线实现
