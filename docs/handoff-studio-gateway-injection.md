# CNB Bot 交接：影棚出片链路收口 —— 回退 G-15，改用桌面端注入网关凭据

> 类型：任务交接（bot 派单正文载体）
> 分支：`fix/minimax-gateway-vlm`（在 `983f5b83` 基础上继续）
> 决策时间：2026-12-08 17:40
> 本文件是权威任务定义；派单正文只是摘要，**以本文为准**。

---

## 0. 一句话背景

上一轮已修好 G-12~G-16 并实测跑通。但**架构复核后发现 G-15 走错了路**：
用户的实际出片场景是「Octop 桌面端 → 影棚 MCP → 影棚自己出片」，**完全不经过**
Octop 的 Agent 内置媒体工具（`generate_image`/`generate_video`）。因此 G-15 那套
"Octop 侧运行时 patch harness 注册表"是**用不到的功能**，且依赖 harness 私有变量，
harness 每 3~4 天发一版，长期脆弱。本任务**回退 G-15，改走正路**：桌面端注入网关凭据给影棚。

---

## 1. 决策依据（已核实，不要重复调研）

### 1.1 两条链路不是一回事

| 链路 | 谁执行 | 服务场景 | 用户用不用 |
|---|---|---|---|
| **视频出片**（本任务主线） | capsule-cinema 经 MCP | 描述分镜 → 图生视频修改 → 最终效果 | ✅ 这就是用户的实际场景 |
| **Octop 媒体工具**（G-15 修的） | harness media provider | 聊天里让 AI 直接生图/生视频，推到 IM | ❌ 用户不用 |

证据：
- `docs/video-toolchain-call-placement-analysis.md:210`：Octop-electron 是统筹层，「不自己出片，也不自己拆解」。
- 影棚 MCP 工具面（`capsule-cinema/lib/src/mcp_server/server.py`）：
  `:174 produce_video`、`:257 read_editable_project`、`:268 preview_edit`、
  `:282 get_edit_job`、`:293 render_edit_version` —— 正好覆盖"描述分镜 + 修改 + 出最终效果"。
- Octop 内置媒体工具：`src/octop/infra/agents/settings/tool_catalog.py:33` 的 `_MEDIA_TOOLS`，
  产物由 `infra/gateway/media/tool_media.py:50-60` 推到聊天。视频出片不调用它。
- Octop 后端/桌面端 grep 影棚 MCP 注册 → 零命中（说明出片走的是桌面端 external-app，不是 Agent 内置工具）。

### 1.2 影棚网关适配已经做完且可用（不要重做）

- 提交 `5d9c6d3`，`capsule-cinema/lib/local_channels/` 下三个 `NewApi*` 工具。
- 本机跑 `python scripts/check_gateway_video_tools.py` → **18 项全过**：工具注册/实例化、
  引擎绑定、payload 形状、缺配置明确报错。
- 凭据读取点：`lib/local_channels/new_api_videos.py:62-73` `gateway_config()`，
  只读环境变量 `NEW_API_BASE` / `NEW_API_TOKEN`，**不关心值从哪来**。
- 加载机制：`scripts/env_loader.py:32-47` `load_dotenv(env_path)`，**默认 `override=False`**
  → 进程已有环境变量（注入的）**优先于** `.env` 文件。天然支持"注入为主 + .env 兜底"。

### 1.3 影棚网关适配的三个断点

| # | 断点 | 本任务是否处理 |
|---|---|---|
| 1 | `capsule-cinema/.env` 不存在 → `NEW_API_*` 没配 | ✅ 由桌面端注入解决（主路径） |
| 2 | `NEW_API_*` 从未被 Octop 注入（grep 桌面端零命中） | ✅ 本任务要修 |
| 3 | 默认引擎 `seedance2.0`（官方），非 `gateway-*` | ⚠️ **不在本任务范围** —— 见 §5 |

### 1.4 凭据从哪来（关键）

- `GET /api/providers/runtime-model`（`src/octop/api/routers/providers.py:435-500`）返回
  `provider_name` / `model` / `base_url` / `api_key` / `vision_models`。
- 用户一旦在 Settings → Models 里激活 `newapi` provider（G-13 预设，
  `src/octop/infra/agents/providers/presets.py:291-309`），该端点返回的 `base_url` + `api_key`
  **就是网关地址与令牌**。
- ⚠️ 对比：`GET /api/media-generation` 明确 "Stored API keys are never returned"（write-only），
  **不能**作为注入数据源。只能复用 `runtime-model`。
- 所以：**同一份凭据同时注入 `CREW_*`（影棚 LLM 规划）和 `NEW_API_*`（影棚媒体出片）**，
  二者指向同一个 provider，无需新增后端端点。

---

## 2. 硬性约束（用户明确要求）

1. **禁用硬编码**：凭据一律从环境变量读取，代码里不得出现任何令牌字面量。
2. **不进 Git**：`.env` / `.env.*` 已在 `capsule-cinema/.gitignore:282-284` 忽略；
   注入值只在进程内存里，不落盘。**绝对不要 `git add -f .env`**。
3. **参数走环境变量、可灵活变更**：改配置不重新编译。
4. **只改 Octop-electron 本仓库**。**不要**在 `capsule-cinema/` / `rea-video/` 子仓库里改任何文件
   （它们是物理嵌套的独立 Git 仓库，父仓库 .gitignore 已忽略）。
5. 父仓库**绝对不要** `git add .` / `git add -A` —— 会把子仓库记成 gitlink(160000)。
   commit 前用 `git -c core.quotepath=false diff --cached --name-status` 核对暂存区。
6. **本地验证只证明能编译**（本项目强制）：
   - 后端：`make format` + `make lint` + `make typecheck`
   - dashboard：`cd dashboard && npx tsc -b`
   - 桌面端：`cd desktop/src && ./node_modules/.bin/tsc --noEmit`
   - **不要**跑 pytest / vitest / `node --test` 全量或大范围用例。
7. 完成后把改动推回 `fix/minimax-gateway-vlm`，并在回复里**明确给出 commit hash 与 push 完整输出**。
   完成定义 = 远端分支可见，不能只在本地工作区。

---

## 3. 任务清单

### TASK-1（P0）回退 G-15：删除 Octop 侧运行时 patch 媒体 provider

**为什么**：用户不用 Octop 聊天里的生图/生视频；这套 patch 依赖 harness 私有变量，是纯负担。

**要做**：
1. 删除文件 `src/octop/infra/agents/settings/gateway_media_provider.py`（195 行，G-15 新增）。
2. `src/octop/infra/agents/settings/media_generation.py`：
   - 删除 `:641-645` 的 `register_gateway_provider` 导入与调用（异步路径）
   - 删除 `:1012-1016` 的 `register_gateway_provider` 导入与调用（同步路径）
   - **保留** `MediaProviderName` 里的 `"newapi"`（`:27`）与 `newapi` 预设（`:122-125`）——
     那是 G-13 的产物，与本任务无关，删了会伤到别的配置。
3. 删除 G-15 新增的、只服务于 gateway_media_provider 的单测（若有；用 grep 确认引用）。
4. 确认 `src/octop/i18n/{zh,en}.json` 里若有 G-15 专属文案一并清理（若有）。

**验收**：
- `grep -r "gateway_media_provider\|register_gateway_provider" src/ tests/` → 零命中。
- `make typecheck` / `make lint` 通过。

### TASK-2（P0）桌面端注入 `NEW_API_BASE` / `NEW_API_TOKEN` 给影棚

**落点**：`desktop/src/main/external-apps/runtime-model.ts` + `desktop/src/main/index.ts`

**要做**：
1. `runtime-model.ts:24-28` 的 `RuntimeModelEnv` 接口增加两个字段：
   ```ts
   NEW_API_BASE?: string;   // 只给影棚，条件注入
   NEW_API_TOKEN?: string;
   ```
   （用可选字段，避免影响其它 env 消费者的类型契约）
2. 新增一个专门给影棚的函数（**不要**直接改 `studioEnv()`，因为 `studioEnv` 也被
   rea-video 之外的其它调用点复用，改了会污染）：
   ```ts
   export function studioGatewayEnv(info: RuntimeModelConfigInfo): RuntimeModelEnv {
     const base: RuntimeModelEnv = studioEnv(info);
     // 只在激活的 provider 确实是网关时注入，避免用户激活 OpenAI 官方
     // provider 时把官方地址当网关用（影棚网关适配器会打 /v1/images/generations）
     if (info.provider_name === "newapi") {
       base.NEW_API_BASE = info.base_url;
       base.NEW_API_TOKEN = info.api_key;
     }
     return base;
   }
   ```
   ⚠️ 但注意：`RuntimeModelConfigInfo` 接口（`:63-68`）**当前没有 `provider_name` 字段**，
   而后端 `RuntimeModelConfig`（`providers.py:435`）**有**。所以：
   - 在 `RuntimeModelConfigInfo` 加 `provider_name: string`
   - 在 `fetchRuntimeModelInfo` 解析响应的地方把 `provider_name` 填进去
   - 后端无需改动（字段已返回）
3. `desktop/src/main/index.ts:2484-2511` 的 `envForEntry`：
   - `isStudio` 分支（`:2511` 的 `return studioEnv(info)`）改为 `return studioGatewayEnv(info)`
   - `isReaVideo` 分支**保持不动**（它走 `reaVideoVlmEnv`，绝不注入 `NEW_API_*`）
4. 日志：注入成功时打一行 `desktop ${appVersion} gateway env for ${entry.id}`（**不要**打印 token 值）。

**为什么用 `provider_name === "newapi"` 做条件**：影棚的 `NewApi*` 工具走标准网关端点
（`/v1/images/generations`、`/v1/videos`）。如果用户激活的是官方 MiniMax provider
（base_url = `api.minimaxi.com`），注入后影棚会对官方端点打网关路径 → 404。
条件注入可避免这个静默错误。

**验收**：
- `desktop/src/.../tsc --noEmit` 通过。
- 若仓库有 `runtime-model` 相关的单测文件，补一个断言：`studioGatewayEnv` 在
  `provider_name="newapi"` 时返回两个 `NEW_API_*`，在其它 provider 时不返回。
  （本地只跑这一个文件；如无现成测试文件则新增一个最小测试，不跑全套。）

### TASK-3（P1）文档同步

1. `docs/handoff-minimax-gateway-vlm-fixes.md`：在开头加一段"后续修订"说明，
   指向本文件，明确 **G-15 已回退**，原因与替代方案。
2. `docs/minimax-capability-gap-review.md`：若有 G-15 相关状态描述，标注已废弃。
3. 本文件 `docs/handoff-studio-gateway-injection.md` 保持在仓库里作为决策记录。

---

## 4. 用户使用方式（写进文档，方便后续排查）

1. 在 Octop Settings → Models 里添加一个 provider，选 `newapi` 预设
   （`base_url = https://aikey4k.mengxa.com:8443/v1`，填网关令牌），并**设为激活模型**。
2. 桌面端启动影棚 MCP 时，`envForEntry` 会自动注入：
   ```
   CREW_MODEL_NAME / CREW_API_KEY / CREW_BASE_URL   ← 原有，LLM 规划用
   NEW_API_BASE / NEW_API_TOKEN                     ← 本任务新增，媒体出片用
   ```
3. 影棚 `load_dotenv(override=False)` → 注入值优先于本地 `.env`。
4. 调试时可在 `capsule-cinema/.env` 里手写同名变量兜底（该文件已 gitignore，令牌不进 Git）。

---

## 5. 明确不做（本次范围外）

- **不改 `capsule-cinema/` 子仓库**：影棚的网关适配已做完；默认引擎 `seedance2.0` → `gateway-*`
  的切换属影棚侧配置，若要改请另立派单给 capsule-cinema 仓库的 bot。
- 不做真实付费出片验证（会消耗积分，由用户自己做）。
- 不改 `token_quota` / 积分口径（未拍板的架构决策）。
- 不动 G-12（VLM 注入 rea-video）、G-13（newapi 预设）、G-14（TTS 白名单）、G-16（媒体 base_url）——
  这四项已实测通过，保留。

---

## 6. 已知坑（别踩）

1. `REA_VLM_*` 和 `NEW_API_*` 是**两套不同的变量**：前者给 rea-video（视频拆解 VLM），
   后者给影棚（媒体出片）。**不要**混注：rea-video 分支的 `envForEntry` 必须原样返回
   `reaVideoVlmEnv(info)`，不得夹带 `NEW_API_*`。
2. `RuntimeModelEnv extends Record<string, string>` —— 加字段时用可选，避免破坏现有调用点。
3. `fetchRuntimeModelEnv` 是向后兼容包装，内部调 `studioEnv`。如果改 `studioEnv` 会波及它；
   所以本任务要求**新增 `studioGatewayEnv`**，只在 `envForEntry` 的 studio 分支调用。
4. 影棚的 `.env` 用 `override=False`：进程里已有变量时 `.env` 不生效 —— 这是**期望行为**
   （注入优先），不要改成 `override=True`。
5. harness 是 PyPI 包（不是 git 依赖），`uv.lock` 里 version 1.0.13，PyPI 已发到 1.0.14。
   **不要**为了 G-15 去 fork / 改 harness —— 本任务正是要移除对 harness 私有变量的依赖。
