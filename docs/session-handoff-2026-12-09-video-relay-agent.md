> 类型：会话交接 / 断点续接
> 状态：活文档（2026-12-09 建档）
> 最新核实：2026-12-09 10:45
> 取代关系：无（新文档）
> 适用对象：下一次接手本仓库的 LLM 或开发者

# 2026-12-09 会话断点：中转站 LLM 打通 rea-video 拆解与影棚 agent 驱动重渲染

## 0. 先读这里（30 秒接力）

| 项 | 当前状态 |
|---|---|
| 主检出 | `D:\Octop-electron`，分支 `develop` = `2ac1a652`，**已 push 到 `github/develop`**（本地与远端一致） |
| 已提交 | `1f089121 feat(video): 让拆解与重渲染真正走中转站 LLM`（17 个文件），**已合并进 develop 并 push** |
| 断点位置 | 三处缺口已实现、已提交、已合并、已 push；编译与定向用例全绿；**真机 E2E 未跑完**，接力清单见 §5 |
| 全量测试 | 用户明确指示：凌晨统一跑。本会话只保证「编译通过 + 定向用例通过」，没有跑全量 |
| 未动的仓库 | `capsule-cinema/`、`rea-video/` 是父仓库忽略的**独立 Git 仓库**，本会话一行未改 |
| 接力第一件事 | 跑 §5 的真机 E2E（stage B 交接 + stage C 规划器打真中转站），脚本在 `C:\Users\huawei\AppData\Local\Temp\octop-e2e\` |

**一句话定位**：把「拆解 → 中转站 LLM → 影棚 → agent 驱动重渲染」这条链路上三处
**「看着接上了、其实没走 LLM」**的地方补成真的走 LLM。

> **最容易犯的错**：以为 `desktop/src/main/index.ts` 里 `envForEntry` 注入 `CREW_*` 之后，
> 影棚在交接时就会调 LLM。不会——见 §2.3，锁定分镜那条路会主动跳过影棚自己的规划器。

---

## 1. 会话脉络（用户问了什么 → 得到什么结论）

| # | 用户的话（原话要点） | 结论 / 动作 |
|---|---|---|
| 1 | 「rea-video 能接受 Octop 主界面传递过来的视频文件信息，然后自己调用 new-api 中转的、有相关能力的 LLM 来实现视频拆解」 | 传输链本来就在（`VideoBreakdownModal` → `start_breakdown`）。**真断点在别处**：VLM 默认关着，拆解从不调模型。见 §2.2 缺口① |
| 2 | 「拆解结果能传给 capsule-cinema，它也能调用同样的中转站 LLM 来实现重新渲染」 | 交接链在（`capHandoff.ts` → `produce_video`）。**但锁定分镜时影棚主动跳过自己的规划器**（`agno_planner_skipped: True`），重渲染本身（`run_concat.py`）是纯 ffmpeg。见 §2.3 |
| 3 | 「在重新渲染的功能界面，要体现用 agent 驱动的、原应用的特点」 | 界面上的「Agent 编辑助手」背后是**纯正则**（`KIND_PATTERNS` + 中文序数匹配），从不调模型；而影棚真正的 agent 能力（配方目录 / 能力自检 / provider 清单）在 `dashboard/src` 里**一个调用点都没有**。见 §2.4 |
| 4 | 「要审计还是实现？」→ 选「实现并验证」 | 落地 §3 的三处改动 |
| 5 | 「Agent 规划由哪一侧发起？」→ 选「Octop 侧发起」 | 桌面壳用中转站凭据调 LLM 出提案，影棚只负责执行预览 / 渲染；**不动两个子仓库** |
| 6 | 「当前是在 worktree 上处理吧，有其他会话在处理功能模块，需要隔离」 | 建 `feat/video-relay-agent` 工作树，把本会话改动搬过去，主检出恢复原状 |
| 7 | 「当前不用执行全量测试，凌晨统一处理；只做代码能编译通过、正常运行即可」 | 只跑编译 + 定向用例，见 §4 |

---

## 2. 已确证的机制（不要从头验证）

### 2.1 链路全貌

```
Octop 主界面（dashboard）
  │
  ├─ 视频拆解 → MCP `start_breakdown` → rea-video `api.py:op_start_breakdown`
  │      └─ 后台跑 `decompose`；模型判断走 REA_VLM_* → `vlm.py` POST `{base}/chat/completions`
  │
  └─ 交接 → MCP `produce_video` → 影棚产出 `output/<run>/storyboard.json` → 可重渲染工作区
         └─ 重新渲染 → MCP `reassemble_workspace` → `run_concat.py`（ffmpeg + TTS）
```

**凭据是唯一来源**：`GET /api/providers/runtime-model`（`src/octop/api/routers/providers.py`）
是唯一会交出已存密钥的路由。桌面壳在 `desktop/src/main/index.ts:2544` 的 `envForEntry`
里取它，然后按入口分发：

| 变量 | 注入给谁 | 用途 |
|---|---|---|
| `REA_VLM_BASE_URL` / `REA_VLM_API_KEY` / `REA_VLM_MODEL` | rea-video | 逐镜看图判断（VLM） |
| `CREW_MODEL_NAME` / `CREW_API_KEY` / `CREW_BASE_URL` | 影棚 | 影棚自己的规划器（Agno `OpenAIChat`） |
| `NEW_API_BASE` / `NEW_API_TOKEN` | 影棚 | 影棚的**媒体**通道 ⚠️ 2026-12-28 修订：原「仅 `provider_name === "newapi"` 时注入」已随 `988ffa05` 删除；现为 loopback adaptor 注入回环地址 + 任务级随机票据（`loopback-adaptor.ts:123-124`），经后台 `/api/llm/media/*` 转发、归属到登录用户 `octop_<uid>` |

**中转站是怎么被用上的**：用户在「设置 → 模型」里加一个 `newapi` 预设的 provider
（`base_url = https://aikey4k.mengxa.com:8443/v1`）并**设为激活模型**。
此时三组变量全部指向中转站，两个应用用的是**同一份中转站凭据、同一批模型**。
（`newapi` 预设由后端 `src/octop/infra/agents/providers/presets.py` 的
`_newapi_gateway_preset()` 直接提供，无需用户手填。）

### 2.2 缺口①：VLM 默认关着，拆解从不调中转站模型

- `dashboard/src/components/VideoBreakdownModal.tsx` 的 `useVlm` 初值是 `false`，
  开关藏在「高级选项」里；`dashboard/src/api/reaVideo.ts` 的 `vlm: options?.vlm ?? false`
  于是永远发 `false`。
- 后果：拆解只出像素级结论，**从不问模型**「这镜是实拍 / 生成 / 合成」——
  而这正是 rea-video 存在的意义。
- 凭据侧没问题：`REA_VLM_*` 用的是激活 provider 的 `base_url` + `api_key` + 第一个
  视觉模型，激活中转站时就是中转站。**刻意不加 `newapi` 门禁**：影棚的 `NEW_API_*`
  必须门禁是因为那些工具打的是网关专属路径；rea-video 走标准 `/chat/completions`，
  任何 OpenAI 兼容端点都能服务，强行门禁会打断直连用户的用法。

### 2.3 缺口②：锁定分镜时，影棚自己的规划器被主动跳过

- 交接链 `dashboard/src/api/capHandoff.ts` 会优先用 rea-video 导出的锁定分镜
  （`storyboard_export`），作为 `storyboard_path` 传给 `produce_video`。
- 影棚收到锁定分镜后走 `capsule-cinema/lib/video_workflows/general_video/flow.py`
  的 `_load_locked_storyboard`，写死 `agno_planner_skipped: True`，**不构造 Agno crew**。
  → 影棚在这条路上不调 `CREW_*`，中转站模型没被叫醒。
- **这是设计而非 bug**：`docs/video-toolchain-integration-plan.md` 的 C2 明确要求
  「先用 rea-video 的结构化分镜，别让 LLM 重新猜每镜几秒」。本次**没有改这个行为**。
- 另外 `reassemble_workspace` → `run_concat.py` 只做 ffmpeg 拼接 + TTS，**不含 LLM**；
  重渲染本身不需要模型。

### 2.4 缺口③：界面上的「Agent」是假的

- `desktop/src/main/external-apps/capsule-agent.ts` 的 `planCapsuleEdit` 是**纯本地正则**：
  `KIND_PATTERNS` 关键词表 + 中文序数（第一/第三/镜头 3）匹配。**从不调模型**。
- 影棚真正的 agent 能力——`list_capsules`（配方目录）、`show_capsule`（契约）、
  `list_providers`（能力矩阵）、`check_environment`（本机自检）——在 `dashboard/src`
  里**一个调用点都没有**（grep 零命中）。所以「原应用的特点」在界面上完全看不见。

---

## 3. 本次改动清单

只改 `Octop-electron` 本仓库；`capsule-cinema/` 与 `rea-video/` 一行未动。

### 3.1 桌面壳（新增：Octop 侧中转站 LLM 规划器）

| 文件 | 作用 |
|---|---|
| `desktop/src/main/external-apps/capsule-agent-llm.ts`（新） | 把「自然语言意图 + 影棚快照」变成影棚能执行的编辑提案。调中转站 `{base}/chat/completions`，从可能带散文/代码围栏的回复里抠出 JSON，逐项校验（镜头必须存在、音色必须真的装了、矩形必须落在画面内），不通过就返回 null |
| `desktop/src/main/external-apps/capsule-profile.ts`（新） | 问影棚「你能做什么」：`check_environment` / `list_providers` / `list_capsules` 三个**只读免费**工具 → 配方目录、能力矩阵、规划模型就绪状态、FFmpeg 是否就绪 |
| `desktop/src/main/index.ts:879` | `capsuleAgentPlan` 先走模型规划，失败才回落规则；`data.source` 标记「model」还是「rules」 |
| `desktop/src/main/index.ts:901` | 新增 `capsuleStudioProfile` IPC |
| `desktop/src/main/index.ts:1483` | `resolveAgentCredentials`：用与注入 `CREW_*` 同一份来源（激活模型）取凭据，取不到就返回 null → 回落规则 |
| `desktop/src/preload/index.ts`、`desktop/src/shared/ipc-contract.ts` | `capsuleAgentPlan` 多带一个 token；新增 `capsuleStudioProfile` 通道与类型 |

### 3.2 界面（dashboard）

| 文件 | 作用 |
|---|---|
| `dashboard/src/components/VideoBreakdownModal.tsx:238,497` | **缺口①的修复**：VLM 默认跟随本机能力——`capabilities.vlm` 为真就默认打开（用户手动改过则以用户为准）；提示里显示实际用的模型名 |
| `dashboard/src/components/CapsuleStudioProfilePanel.tsx`（新） | **缺口③的修复**：重渲染弹窗里显示影棚的 agent 能力（规划模型是否就绪、FFmpeg、可用/待配置能力、配方目录） |
| `dashboard/src/components/CapsuleAgentPanel.tsx:283` | 提案卡上标出是「Agent 模型规划」还是「规则匹配」 |
| `dashboard/src/components/VideoReRenderModal.tsx` | 挂上能力面板 |
| `dashboard/src/utils/desktopBridge.ts` | 补 `CapsuleStudioProfile` / `CapsuleRecipe` / `CapsuleProviderCapability` 类型 |
| `dashboard/src/locales/zh.json` / `en.json` | `capsuleProfile.*`、`capsuleAgent.sourceModel/sourceRules`、`videoBreakdown.advanced.vlmModel` |

### 3.3 新增测试

- `desktop/src/main/external-apps/capsule-agent-llm.test.ts`（9 例）
- `desktop/src/main/external-apps/capsule-profile.test.ts`（3 例）
- `dashboard/src/components/CapsuleStudioProfilePanel.test.tsx`（4 例）

---

## 4. 验证结果（本会话实跑）

> ⚠️ **Node 不在 PATH 上**，见 §6.1。

```bash
# 桌面壳编译
cd <worktree>/desktop/src && node_modules/.bin/tsc.cmd --noEmit          # → 0

# 前端编译
cd <worktree>/dashboard && node_modules/.bin/tsc.cmd -b                    # → 0

# 桌面壳定向用例（12 例全过）
cd <worktree>/desktop/src && node --experimental-strip-types \
  --import './scripts/register-extensionless-ts.mjs' --test \
  'main/external-apps/capsule-agent-llm.test.ts' \
  'main/external-apps/capsule-profile.test.ts'

# 前端定向用例（4 例全过）
cd <worktree>/dashboard && node_modules/.bin/vitest.cmd run \
  'src/components/CapsuleStudioProfilePanel.test.tsx'

# 前后端文案 key 对齐
<主检出>/.venv/Scripts/python.exe -m pytest tests/unit/i18n/test_dashboard_locale_keys.py -q   # → 1 passed

# 改动文件 lint（0 error；5 个 warning 与基线逐条相同，是既有代码的 hooks 告警）
cd <worktree>/dashboard && node_modules/.bin/eslint.cmd <改动文件>
```

**没有跑的**：全量 pytest / vitest、`make all`。

### 4.1 真机证据（已拿到，跑了一半）

真机验收脚本在 `C:\Users\huawei\AppData\Local\Temp\octop-e2e\`（stage A/B/C 三段，
代码写完了）。**它被会话中断过两次**，所以只拿到前半段证据：

```
[A] capabilities.vlm        : True
[A] capabilities.vlm_model  : MiniMax-M3.1-Flash-Preview    ← rea-video 真的看到了中转站模型
[A] probe                  : 480x854 19.04s 9:16
09:32:01 INFO detected 10 shots
09:32:51 WARNING VLM MiniMax-M3.1-Flash-Preview answer cut off at max_tokens=2048; asking again with 4096
```

另一轮（salted_egg.mp4）的日志里，**逐镜判断带置信度**，说明模型真的在判镜头：

```
09:23:48 INFO shot_018 00:30.625-00:38.042 det=cg_3d(66%) dynamic
```

> **为什么中断**：rea-video 的拆解是 MCP 服务派生的**后台子进程**，会话一断，
> 父进程被杀、子进程跟着死（实测 pid 36676 / 1320 均已死，日志停在中途）。
> **要跑完必须让进程脱离会话**（`Start-Process` 独立起），或者放到凌晨批次。
> 20s 视频的拆解约 10–15 分钟（逐镜问模型，思考模型会烧 token）。

**没跑到**：拆解未完成 → 没有 `breakdown.json` → 所以 storyboard 导出、
stage B（影棚交接 + 重渲染）、stage C（规划器打真中转站）**都还没验证**。

---

## 5. 未完成 / 接力清单

1. ~~**提交与推送**~~ → ✅ **已完成**：提交 `1f089121`，快进合并进 `develop`
   （`8b34433e` → `1f089121`），并已 `git push github develop`
   （本地 `develop` = `2ac1a652` = `github/develop`，已复核一致）。
   提交时只 add 了本次这 17 个文件（`git add -A` 会把 `capsule-cinema/`、`rea-video/`
   记成 gitlink(160000)）。
2. **全量测试**：按用户指示留给凌晨那批。
3. **影棚自己的规划器仍不在交接路上跑**（§2.3）。若要让「影棚自己的 Agent 重新规划」
   参与交接，得让交接**不传** `storyboard_path`——这是产品取舍
   （`docs/video-toolchain-integration-plan.md` 的 Q1 / A2 还没拍板），本次没动。
4. **重渲染本身仍不含 LLM**（`run_concat.py` 纯 ffmpeg），这是对的：重渲染是确定性合成。
5. **中转站真机验证（进行中，见 §4.1）**：relay VLM 已被证实在线并在逐镜判断；
   但拆解没跑完，**交接与重渲染这两段还没在真机上验证过**。脚本在
   `C:\Users\huawei\AppData\Local\Temp\octop-e2e\`，用脱离会话的方式跑即可接上。
   注意：本机的 Octop DB 里 **providers 表是空的**，没有激活模型；
   真机跑之前要么在「设置 → 模型」里激活 `newapi` 预设，要么像脚本那样直接读
   `capsule-cinema/.env` 的 `CREW_*` / `NEW_API_*`（脚本走的就是后者）。

---

## 6. 环境备注（下一棒必读）

### 6.1 Node 不在 PATH

```powershell
$env:PATH = 'D:\dev\node-v24.18.0-win-x64;' + $env:PATH   # node v24.18.0
```

`D:\dev\node-v24.18.0-win-x64\node.exe` 是本机 node。
另有 `C:\Users\huawei\AppData\Roaming\octop-desktop\video-runtime\node.exe`（桌面端自带）。

### 6.2 工作树的 node_modules 是 junction

工作树是新 checkout，没有 `node_modules`。本会话建了 junction 指向主检出：

```
<worktree>/dashboard/node_modules    -> D:\Octop-electron\dashboard\node_modules
<worktree>/desktop/src/node_modules  -> D:\Octop-electron\desktop\src\node_modules
```

`node_modules/` 已被父仓库忽略，junction 不会进 git。

### 6.3 Python / uv

- `uv` 在 `D:\Octop-electron\.tools\uv\uv.exe`。
- **主检出的 `.venv` 是装好的**，工作树的 `uv run` 会新建一个空的 `.venv`（无 pytest）。
  跑后端 pytest 时直接用主检出的解释器：
  `D:\Octop-electron\.venv\Scripts\python.exe -m pytest ...`。
- 工作树里已有一个空的 `.venv`（被忽略，不进 git）。

### 6.4 两个子仓库是独立仓库

`.gitignore:211` `/capsule-cinema/`、`.gitignore:213` `/rea-video/` —— 父仓库**完全忽略**它们，
且两者各自有 `.git`。本会话一行未改。改动它们需要各自仓库内的 commit + push。

### 6.5 编辑工具与行尾

- `.gitattributes`：`*.md` 固定 LF，其余文件随 `core.autocrlf`（工作区 CRLF、索引 LF）。
- `edit` 工具做精确匹配时**必须带上 `\r\n`**（CRLF 文件），否则匹配不到。
- 用 `edit` 写多行字符串时避免把 `\n` 写成字面量 `n`——本会话踩过一次，
  `desktopBridge.ts` 出现 `nexport interface`，已修。
- PowerShell 是 5.1：**不支持 `&&` / `||`**；`Remove-Item` 被安全策略拦，
  删除请用 `C:\Users\huawei\.minimax\bin\mavis-trash-a2f24c6b6dc0.cmd`。

### 6.6 工作树并行会话约定

本会话全程在 `D:\Octop-electron\.worktrees\video-relay-agent` 里干活，主检出
`D:\Octop-electron` 上有别的会话在改东西。**别碰它们。**

合并时确认过：本次那 17 个文件与那些未提交改动**零交集**，所以 `develop` 是直接
快进过去的，没有覆盖任何人的在途修改。下一个接手的人如果也要往 develop 合，
先跑一遍同样的交集检查：

```powershell
$dirty = (git -C $main status --porcelain | ForEach-Object { $_.Substring(3) })
$mine  = (git -C $wt show --name-only --format='' <branch>)
$dirty | Where-Object { $mine -contains $_ }
```

> ⚠️ **删 worktree 前必须先查有没有别的会话在用**：
> `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '<worktree名>' }`
> → 本机常有**并行 claude/CodeBuddy 会话**在同一 worktree 干活。