# 交接文档：Capsule Cinema Agent 驱动 UI（Octop-electron）

> 派给 CNB bot（`@CodeBuddy`）的实现说明。
> 本文档自包含：**即使你无法访问 `capsule-cinema` 仓库，也足以完成本任务。**
> 配套的设计论证见 [capsule-cinema-agent-ui-design.md](./capsule-cinema-agent-ui-design.md)。

---

## 0. 你的任务（一句话）

在 Octop-electron 桌面端增加一层 **Agent 编排**，让用户用自然语言驱动对
Capsule Cinema 视频工作区的修改——既能针对整条视频，也能针对某个具体片段，
产出结构化编辑提案，交由已有的 `CapsuleEditDialog` 执行。

**你要做的不是重写视频引擎，也不是重写 MCP 客户端。两者都已存在且能跑通。**
你要补的是中间那层「意图 → 工具 → 参数」的翻译，以及它的前端展示。

---

## 1. 背景：你面对的现状

### 1.1 已有链路（**已验证可跑通，不要重写**）

```
dashboard/src/components/CapsuleEditDialog.tsx     ← 表单式片段编辑 UI（已存在，593 行）
        │  IPC channel: octop:capsule-edit:request
        ▼
desktop/src/main/index.ts:694
        ipcMain.handle(IPC_CHANNELS.capsuleEdit, …)
        │  已实现的校验：appId / entry.kind==="mcp" / workspace 在 output/ 内
        │               / 工具存在性 / 资产路径在 workspace 内 / rea-video 来源绑定
        │  动作映射：read→read_editable_project, preview→preview_edit,
        │            status→get_edit_job, render→render_edit_version
        ▼
desktop/src/main/external-apps/mcp-client.ts        ← 手写 JSON-RPC 2.0 over stdio（474 行）
        │  spawn(managed capsule-cinema 运行环境里的 scripts/mcp_server.py)
        ▼
capsule-cinema MCP server（15 个工具，**在本仓之外，不要改它**）
```

`CapsuleEditDialog` 现在要求用户**手填**：编辑类型、`shot_id`、prompt、矩形坐标、`voice_id`。
你的工作是把这些参数的**填写权从用户交给 Agent**。

### 1.2 关键事实（照做，不要自创）

| 事实 | 含义 |
|---|---|
| Capsule Cinema 仓库**不在本仓内**，且被 `.gitignore` 排除（L210-211） | 你读不到它的源码；所有契约见本文 §3 |
| MCP server 暴露 **15 个**工具 | README 写 11 个是**过时的**，以本文为准 |
| `capsule-cinema/` 的 MCP server 是 **stdio** 传输 | 已由 `mcp-client.ts` 处理，你不碰 |
| 所有工具返回 `{ok, status, data, issues}` | 统一形状，照此解析 |
| `preview_edit` / `produce_*` **可能产生真实付费调用** | 必须在 UI 上有显式确认，Agent 不得自动串联 |

---

## 2. 交付范围

### A. Agent 编排模块（主新增物）

**落点**：`desktop/src/main/external-apps/capsule-agent.ts`（新建）

放主进程的理由：不让渲染进程接触 LLM 凭据、工具描述与付费清单。

| 函数 | 职责 |
|---|---|
| `planCapsuleEdit(input)` | 自然语言意图 → 结构化编辑提案 |
| `matchShot(intent, shots)` | 意图 → `shot_id`（含消歧） |
| `estimateCost(edit)` | 标注提案是否触发付费、调用哪个供应商 |

**建议导出类型**：

```ts
export type CapsuleAgentIntent = {
  appId: string;
  workspaceDir: string;
  intent: string;
  /** 用户在 UI 上显式选中的镜头；给了就跳过消歧 */
  selectedShotId?: string;
};

export type CapsuleEditProposal = {
  kind: "image_region" | "video" | "voice" | "voice_captions";
  shot_id?: string;
  shot_label?: string;
  prompt?: string;
  rect?: { x: number; y: number; width: number; height: number };
  voice_id?: string;
  language?: "en" | "zh";
  dialogue?: Record<string, string>;
  burned_in?: boolean;
  mode?: "image" | "text";
  paid: boolean;
  provider?: string;
  rationale: string;
};

export type CapsuleAgentPlanResult = {
  ok: boolean;
  status: "ready" | "needs_disambiguation" | "invalid_request" | "failed";
  data?: {
    revision: string;
    proposal?: CapsuleEditProposal;
    candidates?: { shot_id: string; label: string; start_ms: number; end_ms: number }[];
  };
  issues: string[];
};
```

### B. 桌面端 IPC 通道（新增 1 个）

**落点**：`desktop/src/shared/ipc-contract.ts`（在 `capsuleEdit` 附近，约 L453）+ `desktop/src/main/index.ts`

```ts
// ipc-contract.ts
capsuleAgentPlan: "octop:capsule-agent:plan",
```

```ts
// main/index.ts —— 新增 handler
ipcMain.handle(IPC_CHANNELS.capsuleAgentPlan, async (event, args: unknown) => {
  const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
  const appId = typeof input.appId === "string" ? input.appId : "";
  const workspaceDir = typeof input.workspaceDir === "string" ? input.workspaceDir.trim() : "";
  const intent = typeof input.intent === "string" ? input.intent.trim() : "";
  const selectedShotId = typeof input.selectedShotId === "string" ? input.selectedShotId.trim() : "";
  if (!appId || !intent) return { ok: false, status: "invalid_request", data: {}, issues: ["appId and intent are required"] };

  // 复用与 capsuleEdit 相同的应用校验
  const entry = resolveExternalApp(appId);
  if (!entry || !entry.enabled || !isCapsuleApp(entry)) {
    return { ok: false, status: "unavailable", data: {}, issues: ["Capsule Cinema is not available"] };
  }
  // workspace 必须 realpath 后位于注册应用的 output/ 之内 —— 与 capsuleEdit 保持一致
  const outputRoot = await fs.realpath(join(entry.path, "output")).catch(() => null);
  const workspace = await fs.realpath(workspaceDir).catch(() => null);
  if (!outputRoot || !workspace || !isPathInside(outputRoot, workspace)) {
    return { ok: false, status: "invalid_workspace", data: {}, issues: ["Workspace is outside the registered Capsule output directory"] };
  }
  // 只读：只允许 read_editable_project
  const invoked = await externalApps.invoke(appId, { tool: "read_editable_project", payload: { workspace_dir: workspace }, timeoutMs: 120_000 });
  if (!invoked.ok) return { ok: false, status: invoked.code || "failed", data: {}, issues: [invoked.message] };
  const snapshot = extractSnapshot(invoked.data);
  const plan = planCapsuleEdit({ intent, selectedShotId, snapshot });
  return { ok: plan.ok, status: plan.status, data: plan.data, issues: plan.issues };
});
```

**硬性要求**：
- 这个 handler **只能调用 `read_editable_project`**。不得调用 `preview_edit`、`render_edit_version`、`produce_*`。
- workspace 校验逻辑**必须与 `capsuleEdit` handler 一致**（复用同一批 helper，别复制一份改过的）。

### C. 前端 Agent 面板（新增）

**落点**：`dashboard/src/components/CapsuleAgentPanel.tsx`（新建）

| 区域 | 内容 | 交互 |
|---|---|---|
| 对话区 | 自然语言输入框 + Agent 回复 | 自由输入 |
| 片段上下文条 | 当前选中 shot 的时间码、缩略图、对白、字幕 | 点击时间线切换，切换即重算上下文 |
| 提案卡片 | 结构化提案 + `rationale` + 付费标注 | 「采纳」/「重新生成」/「换一个片段」 |
| 消歧列表 | `needs_disambiguation` 时的候选镜头 | 点击锁定 `shot_id` 后重试 |

**关键约束**：
- **不要重写 preview / render / 候选对比 / 回滚的交互**——`CapsuleEditDialog` 已经实现了。
- 「采纳」= 把提案字段**预填进 `CapsuleEditDialog` 的表单**，然后走原有链路。
- **Agent 不得自动触发 `preview_edit`。** 付费调用必须由用户点「采纳」后、在既有对话框里显式发起。

### D. 顺带修一处文档不一致（可选，低风险）

`capsule-cinema/README.md` 写「暴露 11 个工具」，实际是 15 个。
**该文件不在本仓**（被 gitignore），所以这一项**跳过**——不要为此跨仓改动。

---

## 3. Capsule Cinema MCP 契约（自包含，照此实现）

### 3.1 15 个工具

| 工具 | 作用 | 付费 | 改文件 |
|---|---|---|---|
| `check_environment` | 报告 Python/FFmpeg/浏览器/供应商密钥是否就绪 | 否 | 否 |
| `list_capsules` | 列出全部 active 配方 | 否 | 否 |
| `show_capsule` | 单个配方的完整契约 | 否 | 否 |
| `doctor_capsule` | 诊断配方在本机能否跑 | 否 | 否 |
| `list_providers` | 供应商与各自解锁的能力 | 否 | 否 |
| `plan_capsule` | 校验请求并预览生产计划 | 否 | 只写计划 |
| `produce_capsule` | 按配方生产视频 | **可能** | 是 |
| `produce_video` | 按自然语言需求生产视频 | **可能** | 是 |
| `repair_scene` | 定向重生成单个分镜 | **可能** | 是 |
| `reassemble_workspace` | 修完后重新合成成片 | 否 | 是 |
| `inspect_workspace` | 查看既有运行的产物/QA/发布检查点 | 否 | 否 |
| `read_editable_project` | **读可编辑工程快照** | 否 | 否 |
| `preview_edit` | 生成编辑候选预览 | **可能** | 是（写新目录） |
| `get_edit_job` | 轮询候选预览任务 | 否 | 否 |
| `render_edit_version` | 把选中候选合成为新成片 | 否 | 是（写新目录） |

### 3.2 `read_editable_project` 的出参

```jsonc
{
  "ok": true,
  "status": "ok",
  "data": {
    "revision": "<sha256 hex>",         // 工作区指纹，乐观锁用
    "duration_ms": 24000,
    "shots": [
      { "id": "scene_01", "start_ms": 0,    "end_ms": 4000, "label": "开场远景",
        "image_asset": "scene_01_image" }
    ],
    "dialogue": [
      { "id": "scene_01", "start_ms": 0, "end_ms": 4000, "text": "深夜的巷口只有一盏灯。" }
    ],
    "captions": [
      { "id": "cap_01", "start_ms": 0, "end_ms": 4000, "text": "深夜的巷口只有一盏灯。" }
    ],
    "assets": [
      { "id": "scene_01_image", "kind": "image", "path": "work/images/scene_01.png" }
    ],
    "capabilities": {
      "image_region": { "enabled": true, "reason": "" }   // reason 非空即该能力不可用
    },
    "voices": [
      { "id": "windows/zh-CN/Xiaoxiao", "language": "zh" }
    ]
  },
  "issues": []
}
```

> **资产路径是相对于工作区目录的相对路径**，不是绝对路径。

### 3.3 `edit` 对象的字段（`preview_edit` 的入参核心）

四种 `kind`，字段各不相同：

```jsonc
// kind = "image_region" —— 局部重绘（需 ARK_API_KEY，Seedream）
{
  "kind": "image_region",
  "shot_id": "scene_03",
  "prompt": "修正橘猫左耳缺口，保留米色围裙",
  "rect": { "x": 0.1, "y": 0.1, "width": 0.8, "height": 0.8 },
  "reference_path": "edits/source/xxx.png"   // 可选；相对工作区；png/jpeg/webp
}

// kind = "video" —— 换镜头视频（需 ARK_API_KEY，Seedance）
{
  "kind": "video",
  "shot_id": "scene_03",
  "prompt": "缓慢推近，突出热气",
  "mode": "text",                          // "text" | "image"
  "image_preview_id": "<可选，同镜头的 image_region 候选 id>"
}

// kind = "voice" —— 替换某镜配音
{
  "kind": "voice",
  "language": "zh",
  "voice_id": "windows/zh-CN/Xiaoxiao",
  "dialogue": { "scene_03": "替换后的台词" }   // 空字符串 = 静音该镜
}

// kind = "voice_captions" —— 替换配音 + 字幕
{
  "kind": "voice_captions",
  "language": "zh",
  "voice_id": "windows/zh-CN/Xiaoxiao",
  "dialogue": { "scene_03": "替换后的台词" },
  "burned_in": false,                        // true = 烧录进画面
  "erase_rect": { "x": 0, "y": 0.8, "width": 1, "height": 0.15 }  // 可选，擦除源画面已烧录字幕
}
```

**强制校验（服务端会拒，你也要提前拦）**：
- `rect` 四个坐标都必须在 `0..1`，且 `x+width <= 1`、`y+height <= 1`、面积 > 0。
- `voice_id` 必须出现在 `voices` 列表里且 `language` 匹配，否则报 `provider_unavailable`。
- `image_preview_id` 必须属于**同一个 `shot_id`** 的 `image_region` 候选。
- `dialogue` 的 key 必须是真实 `shot_id`，且不重复。
- `reference_path` 必须是相对路径——绝对路径、盘符、`..` 一律拒绝。

### 3.4 `preview_edit` / `get_edit_job` / `render_edit_version` 的调用序列

```
preview_edit(workspace_dir, revision, request_id, edit)
   → 立即返回 { job_id }（或已有结果时直接返回 { preview_id, assets }）

get_edit_job(workspace_dir, job_id)
   → { state: "queued" | "running" | "ready" | "failed",
       preview_id?, assets?, code?, message? }
   → ready 时 assets[0].path 是候选资产相对路径

render_edit_version(workspace_dir, revision, request_id, preview_ids[])
   → { assets: [{ id, kind: "video", path }] }   // 新成片在 work/editable/versions/<hash>/video.mp4
```

**幂等规则（重要，别重复计费）**：
- 同一个 `request_id` + 同一个 `edit` → 直接返回既有结果，**不重复调用付费供应商**。
- 同一个 `request_id` + 不同的 `edit` → 报 `request_id_conflict`。
- 失败后要重做，**必须换新的 `request_id`**。

**错误码**：`revision_conflict`（工作区变了）、`request_id_conflict`、`provider_unavailable`、
`edit_failed`、`edit_interrupted`、`edit_asset_missing`、`render_in_progress`、`invalid_request`、
`ffmpeg_unavailable`。

### 3.5 工作区目录结构

```
output/<run>/
  artifact_manifest.json
  storyboard.json                 # 分镜（片段顺序、时长、旁白的权威来源）
  release/                        # ★ 交付物。原片在这里，编辑流程**从不修改它**
    final.mp4
    release_checkpoint.json
  qa/                             # 质检报告
  work/
    images/  videos/  audios/
    decision_log.json             # 决策日志
    editable/
      previews/<sha256>/          # 候选预览
        job.json  result.json  running.json  image.png|video.mp4|voice.m4a
      versions/<sha256>/          # 渲染出的新版本
        job.json  video.mp4
```

**`release/` 是回滚的锚点**——编辑管线永远只往 `work/editable/` 写。

---

## 4. 意图 → 提案 映射协议（**已定，照做不要自创**）

### 4.1 映射表

| 用户说法 | `kind` | 必填参数 | 默认值 |
|---|---|---|---|
| 「把第 3 个镜头的角色变形修一下」 | `image_region` | `shot_id`、`prompt` | `rect` = 整帧 `{0,0,1,1}` |
| 「这一段换种运镜」 | `video` | `shot_id`、`prompt` | `mode` = `"text"` |
| 「这段配音太机械，换个温柔的女声」 | `voice` | `shot_id`、`voice_id`、`language` | `dialogue[shot_id]` = 原有对白 |
| 「这段字幕烧录进去」 | `voice_captions` | `shot_id`、`voice_id`、`language` | `burned_in` = `true` |
| 「整条片子节奏太慢」 | **不生成 edit** | — | 改走整体级路径（§4.4） |

### 4.2 `matchShot` 消歧规则（强制）

优先级从高到低：

1. **显式选中**：调用方传了 `selectedShotId` 且该 id 存在于 `shots` → 直接用，不做匹配。
2. **数字序数**：「第三个」「第 3 镜」「镜头3」→ 按 `shots` 数组下标（**从 1 开始**）。
3. **文本匹配**：在 `label` + 该镜 `dialogue.text` + 该镜 `captions.text` 里做**子串**匹配。
4. **都不中或命中多个** → 返回 `status: "needs_disambiguation"`，`data.candidates` 列出候选
   （含 `shot_id` / `label` / `start_ms` / `end_ms`），**不要猜**。

> 「永远不要猜一个最像的镜头」——这是片段级编辑最容易出错的地方。
> 消歧时 `issues` 里给一句中文说明，例如「没听清是哪个镜头，请点选」。

### 4.3 付费标注（`estimateCost`）

| `kind` | `paid` | `provider` | 备注 |
|---|---|---|---|
| `image_region` | `true` | `seedream` | 需 `ARK_API_KEY`；若 `capabilities.image_region.enabled === false`，提案标 `paid: false` 并在 `rationale` 说明不可用 |
| `video` | `true` | `seedance` | 同上 |
| `voice` | `false` | — | `voice_id` 以 `windows/` 开头时是系统音色，**免费** |
| `voice_captions` | `false` | — | 同上 |

**`paid: false` 的 voice 提案是 P4 端到端验证的主路径**——它不花钱，能跑通全链路。

### 4.4 整体级意图怎么处理

「整条」「全部」「这条视频」这类表述**不生成 `edit`**，而是返回
`status: "ready"` + 一个**整体级建议**（`proposal.kind` 为空或标 `scope: "workspace"`），
由前端引导用户走既有的整体级入口（`plan_capsule` / `produce_video(storyboard_only)` /
`repair_scene`）。**不要在 Agent 层自己调这些工具。**

---

## 5. 上下文打包规则（避免上下文爆炸）

给 LLM 的上下文：

| 内容 | 范围 |
|---|---|
| `shots` 的 `id` / `start_ms` / `end_ms` / `label` | **全部**（体量小） |
| `dialogue` / `captions` 全文 | **仅选中镜 ± 1 镜** |
| `assets` | 只传 `id` / `kind` / 相对 `path`，**不传二进制** |
| `voices` | 全部（数量少） |
| `capabilities` | 全部 |

---

## 6. ⚠️ 请开好权限（必读）

**你需要能把代码推到本仓的功能分支。**

开工前请确认：

```bash
git fetch origin && git merge origin/develop   # 从最新 develop 起
git push --dry-run origin HEAD:refs/heads/<你的分支>   # 验证写权限
```

- 你的工作分支 **从 `develop` 起**，先 `git fetch origin && git merge origin/develop`。
- **不要直接推 `develop`**，开一个功能分支（例如 `feature/capsule-agent-ui`）。
- 推新分支时确保具备该分支写权限。
- 推送后在本 issue 下回帖说明**分支名与提交号**。

> **若 `git push --dry-run` 失败：先自行确认/申请权限（读代码 `repo-code:r`、写 `repo-code:w`、
> 评论 `repo-notes:rw`、推分支）。确实无法自行开通时，在 issue 里明确回报
> 「缺哪项权限、需要谁开通」并停止——不要假装完成，也不要只做一半。**

### 🚨 完成定义（必须遵守）

> **完成的定义 = 改动在远端分支可见。**
>
> - 本地 commit / 工作区改动 **不算完成**。
> - 每个任务 commit 后**立即 push**（不要攒到最后）。
> - 回帖必须给出：**分支名 + 提交号 + `git push` 的完整输出 + `git log origin/<你的分支>`**。
> - 未推送一律视为未完成，不得用「已 commit / 冒烟通过 / 已执行完」宣称完成。
> - 若有文件因 `.gitignore` 无法入库，必须单独说明交付方式，并明确这部分不在远端分支。

---

## 7. 验收表

| # | 用例 | 判定 |
|---|---|---|
| A1 | 「第三个镜头」→ 提案 `shot_id` 正确 | 等于 `shots[2].id`，时间码一致 |
| A2 | 「橘猫端面」命中 0 个 | 返回 `needs_disambiguation` + 候选列表，**不猜** |
| A3 | 「橘猫」命中 2 个 | 返回 `needs_disambiguation`，**不猜** |
| A4 | 显式传 `selectedShotId` | 直接命中，跳过消歧 |
| A5 | plan **不写盘** | 调用前后 `output/` 下文件数量与 mtime 无变化 |
| A6 | plan **只调只读工具** | MCP 调用里无 `preview_edit` / `render_edit_version` / `produce_*` |
| A7 | 未点「采纳」不产生付费调用 | 供应商调用计数为 0 |
| A8 | 采纳后 preview 幂等 | 同 `request_id` 调两次，`preview_id` 相同，不重复计费 |
| A9 | 同 `request_id` 换 edit | 返回 `request_id_conflict` |
| A10 | 工作区变更后提交旧 `revision` | 返回 `revision_conflict`，UI 提示重新读取 |
| A11 | render 后 `release/` 不变 | `release/` 下文件 sha256 与初始一致 |
| A12 | `workspace_dir` 在 `output/` 外 | 拒绝（`invalid_workspace`） |
| A13 | 资产路径逃逸工作区 | 被过滤，不签发 `playback_url` |
| A14 | 「整条片子…」 | 不生成 `edit`，走整体级引导 |

---

## 8. 本地验证口径（遵循本仓 `AGENTS.md`）

**本地只做冒烟，不跑全量。** 全量门禁交给 `.cnb.yml`。

| 改动面 | 本地允许 | 禁止 |
|---|---|---|
| desktop | `pnpm run typecheck`（在 `desktop/src`）+ **改动相关**的 `node --test` 单文件 | `pnpm run test` 全量 |
| dashboard | `npx tsc -b` + 改动的那一个测试文件 | `npm test` 全量 |

回帖时请给出**你实际跑过的命令与真实输出**，并声明「没跑全量」。

---

## 9. 参考资料

- [capsule-cinema-agent-ui-design.md](./capsule-cinema-agent-ui-design.md) —— 完整设计论证、现状核实、风险清单
- [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) —— 现有三段链路的故障判定表
- [design/desktop-video-bridge-contract.md](./design/desktop-video-bridge-contract.md) —— 桌面端 action 契约
- `desktop/src/main/external-apps/mcp-client.ts` —— 你要复用的 MCP 客户端
- `desktop/src/main/index.ts:694` —— 你要参考的 `capsuleEdit` handler（校验逻辑照它抄）
- `dashboard/src/components/CapsuleEditDialog.tsx` —— 你要预填的表单
