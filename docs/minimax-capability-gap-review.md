---
类型: 复核报告
主题: MiniMax 四通路能力缺口复核（Octop ↔ capsule-cinema ↔ new-api 网关）
状态: 部分结论已被 2026-12-10 复核推翻（见文首更正块）
created: 2026-12-04
updated: 2026-12-10
涉及项目: [Octop-electron, capsule-cinema, new-api]
涉及工具: [MiniMax, new-api, MCP, ffmpeg]
tags: [MiniMax, 能力缺口, 协议差异, 网关接入, 复核, 决策待定]
代码基线: D:/Octop-electron @ bfa8b015, D:/capsule-cinema @ 2ea7d64, octop-harness 1.0.13
代码核对日期: 2026-12-04
复核基线: D:/Octop-electron @ b2b22f39, D:/Octop-electron/capsule-cinema @ 55bf4b8（影棚源码的实际位置，2026-12-10 核实）
---

# MiniMax 能力缺口复核（Octop ↔ capsule-cinema ↔ new-api 网关）

> [!abstract] 一句话
> **结论：不完整。** 四条通路里 **对话/TTS 两条基本齐备**；**生图与生视频两条在 Octop 侧
> 执行链路是通的（harness 内置 `generate_image`/`generate_video` 工具），但 harness 的 MiniMax
> 适配器打的是 MiniMax 私有端点，网关不认** —— 即「配上网关也跑不通」。capsule-cinema 侧
> 生图已改通，生视频的网关适配层**代码在工作区但接不进运行时**（三个已确认缺陷）。
> 另有一处**模型名不兼容**会让 Octop 的 MiniMax 对话预设直接 503。
>
> 建议**自己实现**：TASK-1/2 已落地（远端可见），TASK-3 的缺陷是设计问题不是工作量问题，
> 交给 bot 会重复踩临时工作区的坑。

> [!warning] 2026-12-10 复核更正（G-7 / G-9 / G-10 三条结论已被推翻）
> 影棚源码的**实际位置**是 `D:/Octop-electron/capsule-cinema`（独立 git 仓，Octop 仓 `.gitignore:211` 忽略它，
> 桌面端受管组件清单钉在同一 commit `55bf4b8`，即运行时用的就是这份）。
>
> - **G-9 已修**：适配层在 `lib/local_channels/`（下划线、合法包、带 `__init__.py`），三个类都是 `BaseTool`
>   子类且**类名 == 注册表键名**，`env_registry.json` 的键名就是 `env`。离线自检
>   `scripts/check_gateway_video_tools.py` **17 项全过、exit 0**（不发网络请求、不产生付费任务）。
> - **G-10 不再成立**：适配层随仓库提交，不受 gitignore 影响；`CAPSULE_CINEMA_LOCAL_CHANNELS_DIR`
>   这个出口仍保留，但不再是必需品。
> - **G-7 已修**：Octop 侧 `src/octop/infra/agents/settings/gateway_media_provider.py` 已按网关的
>   `/v1/videos` 协议实现 `_submit_video` / `_poll_task`。
>
> **漂移原因**：12-04 那轮看的是 bot 临时工作区里的 `local-channels/` 副本（未提交的本地目录），
> 而影棚仓里真正的适配层叫 `lib/local_channels/`——目录名不同，看起来像「另一份实现」，评审把 bot 副本当成了影棚现状。
>
> 完整核实过程、命令与实测输出：**[capsule-hailuo2.3-gateway-path.md](./capsule-hailuo2.3-gateway-path.md)**。
> 仍然有效的结论：G-8（10s 与 6s 同价）、G-11（无积分/余额表）、网关只路由 Hailuo 2.3 V1 家族（功能少于 H3）。

---

## 0. 三十秒速查

### 0.1 四通路对照表

| 通路 | 网关端点 | Octop 现状 | capsule-cinema 现状 | 缺口 |
|---|---|---|---|---|
| **对话 LLM** | `POST /v1/messages`（Anthropic 协议） | ⚠️ 预设模型名不兼容 | ✅ 走 `CREW_*` 注入 | **模型名须带 `-Preview`** |
| **语音合成 TTS** | `POST /v1/audio/speech` | ✅ 双协议已实现 | ✅ 网关分支已实现 | 小缺口：`response_format` 语义 |
| **生图** | `POST /v1/images/generations` | ⚠️ 有执行面，但**端点与网关不兼容** | ✅ 已改通（`MINIMAX_IMAGE_USE_GATEWAY`） | Octop 侧端点错 |
| **生视频** | `POST /v1/videos` + 轮询 + 下载 | ⚠️ 有执行面，但**走私有 V2 协议** | ❌ 适配层**接不进运行时** | 两边都错 |

### 0.2 三条硬事实（本次实测）

1. **凭证已找到且有效**：`~/.claude/settings.json` 的 `ANTHROPIC_AUTH_TOKEN` 正是 new-api 网关令牌
   （`https://aikey4k.mengxa.com:8443`）。实测 `/health` 200、`/v1/models` 200、
   `/api/pricing` 200，且返回完整 MiniMax 四通路计费（见 §4）。
2. **模型名不兼容**：Octop harness 预设写 `MiniMax-M3.1-Flash`（不带 `-Preview`），
   网关只注册了 `MiniMax-M3.1-Flash-Preview`。实测前者 **503 model_not_found**，后者 **200 正常返回**。
   → 用 Octop 预设连网关会直接失败。
3. **Octop 的媒体生成「执行面」是通的，但「走的协议」与网关不兼容**：
   Octop 通过 `manager.py:5270` 把媒体配置喂给 harness，harness 内置 `generate_image` /
   `generate_video` 工具（`octop_harness/builtin/tools/media_generation.py`）会真正发起生成。
   但 harness 的 MiniMax 适配器打的是**私有端点**（`/v1/image_generation`、`/v2/video_generation`），
   **网关不认** → 配上网关也跑不通。

---

## 1. 复核范围与依据

| 来源 | 路径 | 用途 |
|---|---|---|
| MiniMax 调用手册 | `D:\ob-vault\40.MiniMax专栏\`（6 篇） | 端点、请求体、计费、坑 |
| 网关配置实测 | `D:\capsule-cinema\docs\minimax-image-01-setup.md`、`minimax-video-setup.md` | 渠道/abilities/计费/调用方接入 |
| 网关交接规格 | `D:\capsule-cinema\docs\newapi-gateway-handoff.md` | 已派单任务与验收标准 |
| 影棚 MCP 手册 | `D:\capsule-cinema\docs\mcp.md` | 11 工具的能力边界 |
| 能力边界专题 | `D:\ob-vault\41.Octop视频链路专题\Octop-rea-video-capsule-cinema复合项目专题.md` | 三项目角色边界 |
| Octop 现状 | `D:\Octop-electron` @ `bfa8b015` | provider/voice/media 实现 |
| harness 实现 | `.venv\Lib\site-packages\octop_harness` 1.0.13 | 媒体适配器与 provider 预设 |
| 凭证 | `~/.claude/settings.json` | 网关令牌 |

---

## 2. 逐通路复核

### 2.1 对话 LLM —— 协议对，但模型名对不上

**Octop 侧现状**

- harness `provider_template.json` 有两个预设：`minimax-cn`（`https://api.minimaxi.com/v1`）、
  `minimax-intl`（`https://api.minimax.io/v1`），协议 `openai`，模型 6 个。
- Octop 自己只补了 reasoning profile（`presets.py:170-176`，`minimax-m2*` → `status_only`）。
- 走 OpenAI 兼容协议 → 打 `/v1/chat/completions`。网关支持该端点（中转站转成 Claude Messages 再发上游）。

**❌ 缺口 G-1：模型名少了 `-Preview`**

| 预设里的模型名 | 网关实测 | 结论 |
|---|---|---|
| `MiniMax-M3.1-Flash` | `503 model_not_found: No available channel for model MiniMax-M3.1-Flash under group vip` | ❌ 不可用 |
| `MiniMax-M3.1-Flash-Preview` | `200`，正常返回 thinking + text | ✅ 可用 |
| `MiniMax-M3` / `M2.7` / `M2.7-highspeed` / `M2.5` / `M2.5-highspeed` | 网关 `abilities` 已注册 | ✅ 可用 |

> 网关只认带 `-Preview` 的名字（`abilities` 表里注册的就是它）。
> 上游虽然两个名字都收，但**中转站只认自己注册过的名字**。

**修复方案（三选一）**

| 方案 | 做法 | 代价 | 评价 |
|---|---|---|---|
| **G-1-a** | 在 Octop 加一个 `newapi` provider 预设，模型名手写带 `-Preview` | 最小，5 行 | ✅ **推荐** |
| G-1-b | 在网关 `abilities` 表补 `MiniMax-M3.1-Flash`（不带 Preview） | 改网关 DB | ⚠️ 动共享网关，影响他人 |
| G-1-c | 改 harness 的 `provider_template.json` | 上游库改动 | ❌ 越界（AGENTS.md §2 规定 harness 行为留在库里） |

**附带能力缺口**

- **thinking 解析分叉**：`/v1/messages` 返回 `content[]` 里的 `type: "thinking"` 块；
  `/v1/chat/completions` 返回顶层 `reasoning_content` 字符串。Octop 走 OpenAI 兼容端点，
  拿到的是后者 —— 这与 harness 的 `status_only` profile（只标记有 thinking、不解析内容）**不冲突**，
  但若要展示思考过程需按 OpenAI 形状解析。
- **`service_tier` 不透传**：网关侧 `allow_service_tier: false`，传了也没用。
- **缓存计费 94%**：上游默认开被动缓存，网关 `CacheRatio` 默认 1（**全价无折扣**）。
  这不是代码缺口，是**成本认知**问题 —— 但会影响 Octop 是否该长期挂这个模型。

### 2.2 语音合成 TTS —— 最完整的一条

**Octop 侧现状（`infra/voice/adapters.py:348-470`）** —— 已实现**双协议**：

| 协议 | 端点 | 响应处理 |
|---|---|---|
| `minimax`（原生，默认） | `POST /v1/t2a_v2` | JSON，`data.audio` **hex 字符串** → `bytes.fromhex()`；时长取**顶层** `extra_info.audio_length`（毫秒） |
| `openai`（网关） | `POST /v1/audio/speech` | 响应体即音频字节；用 `mp3_duration()` 从文件反推时长 |

**✅ 已正确处理的三个坑**（与 ob-vault 手册逐条对上）：

1. `extra_info` 在**顶层**不在 `data` 里 —— 已正确取（`adapters.py:441`）。
2. `data.audio` 是 **hex 不是 base64** —— 已用 `bytes.fromhex`（`adapters.py:465`）。
3. 网关 `/v1/audio/speech` 只认 `output_format: "hex" | "url"` —— 已传 `"hex"`（`adapters.py:390`）。

**✅ G-2 已复核：网关侧 6 个都在，缺口只在 Octop 白名单**（2026-12-04）

Channel 9（MiniMax-TTS）实际注册 6 个：

```
speech-01-hd、speech-01-turbo、speech-02-hd、speech-02-turbo、
speech-2.5-hd-preview、speech-2.5-turbo-preview
```

原文「网关注册了 6 个，缺 `speech-01-hd` / `speech-01-turbo`」自相矛盾且与事实相反 ——
缺的是 `speech-2.6-*` / `speech-2.8-*`，`speech-01` 系列一直在。**网关侧不用动。**

剩下的真实缺口在 Octop 侧：`MINIMAX_TTS_MODELS`（`adapters.py:290`）只列 4 个，缺 01 两个；
`_minimax_model()` 对不在清单里的名字**静默回落到 `speech-02-hd`** —— 用户选官方半价的
speech-01，会被悄悄换成贵的 02。**是否补 01-hd/01-turbo 待拍板（本次未动模型清单）。**

**✅ G-3 已查清：不是「两套体系」，是同一份官方清单的两批命名**（2026-12-04）

`female-shaonv` 是 MiniMax 官方系统音色 **#5「少女音色」**（中文普通话），v1 时代的拼音命名；
`Chinese (Mandarin)_Warm_Girl` 是 **#47「温暖少女」**，v2 新增的语义化命名。两者是**两个不同的
发音人**，在同一份清单里共存，**不需要任何 ID 映射**。

| 来源 | 证据 |
|---|---|
| 官方文档 | `platform.minimaxi.com/docs/faq/system-voice-id`：#5 `female-shaonv` 少女音色、#47 `Chinese (Mandarin)_Warm_Girl` 温暖少女 |
| 官方 GitHub | `minimax-ai/skills` → `skills/frontend-dev/references/minimax-voice-catalog.md`：`female-shaonv` 收在 Youthful Voices |
| 第三方路由 | 0G `minimax-speech-2.6-turbo` 把 `female-shaonv` 与 `Chinese (Mandarin)_*` 同表列为「已验证」；concurred.ai 把 `speech-2.6-hd` 的默认 `voice_id` 设成 `female-shaonv` |

所以「`2054 voice id not exist`」和「静默回落」这两个担心对 `female-shaonv` **都不成立**；
原文把 Octop 的 ID 判断成「官方 voice_id 的另一版本」也不准确 —— **它们就是官方 ID**。

两个例外要记住：

- `presenter_male` / `presenter_female`：官方 v2 列表页与 GitHub catalog 都查不到，属 v1 主持人音色；
  2026-11 社区实测在 `speech-2.8-hd` 上仍可合成，apifox 镜像亦标为 v1。**表外但可用**，保留。
- 原来的 `female-yuexian` / `male-qingse` / `male-chengshu` 才是真错：官方无此 ID。已在 `5f696d5`（#18）修正。

**本次修复（Octop 侧）**：

1. `MINIMAX_VOICE_PRESETS` 由 8 个扩到 20 个（官方清单子集：v1 拼音 8 + 主持人 2 + v2 中文 8 +
   粤语 2），并补上原先漏掉的 `male-qn-jingying` / `male-qn-badao`。
2. `_normalize_minimax_voice()` **不再静默回落**：空值走默认 `female-shaonv`，未知 ID 抛
   `VOICE_PRESET_UNSUPPORTED`（HTTP 400），`details` 带 `voice_id`；四个 locale 文件已补文案。
3. `product_library.resolve_voice_preset()` 改为对照 adapter 的白名单，不再自己维护第二份清单。

**⚠️ 缺口 G-4：`response_format` 语义**

ob-vault 手册明确：走网关 `/v1/audio/speech` 时**必须整个省略** `response_format`，
传 `"mp3"` 会炸（`output_format only supports 'hex' and 'url'`）。
Octop 侧目前**没传** `response_format`，而是传了 `output_format: "hex"` —— 与手册一致 ✅。
但这属于**依赖上游宽容度**，建议在文档里标注清楚。

### 2.3 生图 —— Octop 侧执行面通，但端点与网关不兼容

**capsule-cinema 侧：✅ 已改通**

| 项 | 状态 |
|---|---|
| `MINIMAX_BASE_URL` 变量冲突 | ✅ 已解（TASK-1 `fb78ef8`，远端可见） |
| 网关路径切换 `/v1/images/generations` | ✅ 已实现（TASK-2 `1d78037`，远端可见） |
| 开关 `MINIMAX_IMAGE_USE_GATEWAY=1` | ✅ 显式开关，不靠 base_url 猜 |
| `/v1` 双拼防护 | ✅ `rstrip("/")` + 剥离尾部 `/v1` |
| HTTP 200 内嵌 error 检测 | ✅ `_gateway_error()` |
| `n>9` 上游拒绝但仍计费 | ✅ 入口校验 + `success_count` 比对 |
| 图片 URL 24h 过期 | ✅ 立即下载转存 |

**Octop 侧：⚠️ 执行面通，协议错**

执行链路（**已存在且完整**）：

```
Octop 媒体设置（provider/base_url/api_key/image_model）
  → MediaGenerationSettingsStore.harness_config()      media_generation.py:984
  → manager.py:5270  media_generation=... 注入 HarnessAgentConfig
  → harness agent.py:1868  挂载 generate_image / generate_video 工具
  → octop_harness/builtin/tools/media_generation.py:268  generate_image()
  → create_media_manager(config, workspace)  → MiniMaxMediaProvider.submit_image()
```

- `MEDIA_PROVIDER_PRESETS["minimax"]`（`media_generation.py:115-121`）配了
  `image_models=("image-01", "image-01-live")`、`base_url="https://api.minimax.cn"`。
- 也就是说：**用户在 Octop 设置里配好 MiniMax provider，Agent 就能调 `generate_image` 工具**。

**但它打的是私有端点**：`MiniMaxMediaProvider._submit_image()` 打 **`POST /v1/image_generation`**
（MiniMax 私有协议），**网关不认这个端点**（网关只暴露 `/v1/images/generations`）。

**❌ 缺口 G-5：Octop 生图执行面通、但端点与网关不兼容**

| 环节 | 现状 | 网关需要 |
|---|---|---|
| 端点 | `/v1/image_generation`（harness 硬编码） | `/v1/images/generations` |
| 鉴权头 | MiniMax 原生 `Authorization: Bearer` | 网关同样接受 ✅ |
| 响应形状 | `{base_resp, data:{image_urls:[...]}}` | `{data:[{url}], metadata:{success_count}}` |
| 参考图字段 | `subject_reference[].image_file` | 网关未处理，走 `Extra` 通道，字段名待定 |
| `aspect_ratio` | ✅ 私有字段，网关 `Extra` 支持 | ✅ |
| `prompt_optimizer` | ✅ 私有字段 | ✅ |
| `aigc_watermark` | ✅ | ✅ |
| `response_format` | harness 传 `"base64"` | 网关只认 `url` / `b64_json` → **会被原样透传，上游可能拒** |

**修复归属**：端点与响应解析在 **harness**（`media/providers/minimax.py`），属上游库。
按 AGENTS.md §2「运行时库拥有该行为」，**不能拷进 `src/octop/`**。
但 harness 是否支持「同一 provider 走两种端点」需查其最新版本 —— 若不支持，
Octop 侧只能在 `media_generation.py` 加一层**网关适配**，或推动 harness 加 provider。

**❌ 缺口 G-6：域名不一致**

| 位置 | base_url |
|---|---|
| Octop `MEDIA_PROVIDER_PRESETS["minimax"]` | `https://api.minimax.cn` |
| harness 预设 `minimax-cn` | `https://api.minimaxi.com/v1` |
| ob-vault 手册 / 网关渠道 | `https://api.minimaxi.com`（不带 `/anthropic`） |

`api.minimax.cn` 与 `api.minimaxi.com` 是**不同区域**（国内 vs 国际），key 与区必须匹配。
（实测两个域名 `/v1/models` 都返回 401，说明域名本身可达。）

### 2.4 生视频 —— 两边协议都错

**网关侧能力**：注册了 6 个视频模型，按次计费：

| 模型 | ModelPrice | 时长 | 分辨率 |
|---|---|---|---|
| `MiniMax-Hailuo-2.3` | $0.28 | 6 / 10s | 768P / 1080P |
| `MiniMax-Hailuo-2.3-Fast` | $0.19 | 6 / 10s | 768P / 1080P |
| `MiniMax-Hailuo-02` | $0.28 | 6 / 10s | 768P / 1080P（文生/图生共用名） |
| `T2V-01` | $0.43 | 6s | 720P |
| `I2V-01` | $0.43 | 6s | 720P / 1080P（必须传首帧） |
| `S2V-01` | $0.65 | 6s | 720P（必须传 `subject_reference`） |

端点：`POST /v1/videos` → `GET /v1/videos/{id}` → `GET /v1/videos/{id}/content`。

**capsule-cinema 侧：❌ 代码在，但接不进运行时**（⚠️ **本段结论已被 2026-12-10 复核推翻**：影棚的适配层实际在
`lib/local_channels/`（下划线、合法包、随仓库提交），三个类都是 `BaseTool` 子类且类名 == 注册表键名，
`env_registry.json` 的键名就是 `env`——离线自检 `scripts/check_gateway_video_tools.py` 17 项全过、exit 0。
详见 [capsule-hailuo2.3-gateway-path.md](./capsule-hailuo2.3-gateway-path.md) §5.3 / §6。原文保留供追溯。）

`local-channels/` 已有 4 个适配文件（`new_api_videos.py` / `minimax_gateway_video.py` /
`seedance_gateway_video.py` / `tool_registry.yaml` / `env_registry.json` / `smoke_check.py`），
自带 `smoke_check.py` **30 项全过**。但 **TASK-3 的三个缺陷一个都没修**：

| # | 缺陷 | 症状 | 正确做法 |
|---|---|---|---|
| **1** | `tool_registry.yaml` 写 `module: local_channels.minimax_gateway_video`，实际目录是 `local-channels`（连字符，非合法包名），且无 sys.path 映射 | `ModuleNotFoundError: No module named 'local_channels'` | 目录名合法化 或 加 `__init__.py` + sys.path 映射，或 `module` 写可导入路径 |
| **2** | 三个 .py **全是纯函数模块，没有 `BaseTool` 子类**（只有 `GatewayError` 一个 class） | `AttributeError` —— 注册表键名 `NewApiMiniMaxVideoGeneratorTool` 会被当类名 `getattr` | 补真正的 Tool 类，**类名 == 注册表键名** |
| **3** | `env_registry.json` overlay 用 `envs` 键 | `load_registry('env_registry.json','env')` 返回 0 条 | 键名是 **`env`** |

> 消费点在 `lib/custom_tools/video_generation/video_generation_tool.py:105-106`：
> `getattr(import_module(record["module"]), class_name)()`。

**另有一个已识别但未修的问题**：`local-channels/` 被 `.gitignore:30` 忽略 →
NPC bot 的临时工作区每次必丢这 7 个文件。代码留了出口：
`lib/src/config_registry.py:24-26` 的 `local_channels_dir()` 读 `CAPSULE_CINEMA_LOCAL_CHANNELS_DIR`
环境变量，可指向仓库外的持久目录。

**Octop 侧：⚠️ 执行面通，但走私有 V2 协议**（同 G-5 的链路）。（⚠️ **2026-12-10 复核：已修**——Octop 侧
`src/octop/infra/agents/settings/gateway_media_provider.py` 已按网关的 `/v1/videos` 协议实现 `_submit_video` /
`_poll_task`，预设 `newapi` 的 `video_models` 就是 `MiniMax-Hailuo-2.3` / `-Fast`。）

harness 的 `MiniMaxMediaProvider._submit_video()` 打 `POST /v2/video_generation`，
轮询 `GET /v2/query/video_generation/{task_id}` —— 网关**不认**（网关是 `/v1/videos` 异步任务协议）。
且 harness 默认模型是 `MiniMax-H3` / `MiniMax-H3-Max`，这两个是 **V2 协议模型**，
`local-channels/minimax_gateway_video.py` 明确**拒绝**它们（网关只路由 Hailuo 2.3 V1 模型）。

→ **两条路的取舍**：
- 走网关 → 只能用 `MiniMax-Hailuo-2.3` / `-Fast`，功能少（无 H3 的首尾帧/多参考/原生音频）
- 直连 MiniMax 官方 → H3 全功能，但不走积分计费

**❌ 缺口 G-7：Harness 的 MiniMax 视频走私有 V2 协议**

`MiniMaxMediaProvider._submit_video()` 打 `POST /v2/video_generation`，
轮询 `GET /v2/query/video_generation/{task_id}` —— 网关**不认**（网关是 `/v1/videos` 异步任务协议）。
且 harness 默认模型是 `MiniMax-H3` / `MiniMax-H3-Max`，这两个是 **V2 协议模型**，
`local-channels/minimax_gateway_video.py` 明确**拒绝**它们（网关只路由 Hailuo 2.3 V1 模型）。

→ **两条路的取舍**：
- 走网关 → 只能用 `MiniMax-Hailuo-2.3` / `-Fast`，功能少（无 H3 的首尾帧/多参考/原生音频）
- 直连 MiniMax 官方 → H3 全功能，但不走积分计费

**❌ 缺口 G-8：计费口径与实际不符**

`hailuo.TaskAdaptor` 无 `EstimateBilling` ⇒ **10 秒和 6 秒扣一样多**。
官方 `Hailuo-02` 768P 10s 是 $0.56，网关按 6s 的 $0.28 收，**差额由网关承担**。
→ 若 Octop 要对外报价格，必须知道这条。

---

## 3. 缺口汇总（按优先级）

| ID | 缺口 | 优先级 | 归属仓库 | 修复位置 |
|---|---|---|---|---|
| **G-1** | Octop 预设模型名 `MiniMax-M3.1-Flash` 缺 `-Preview`，连网关必 503 | **P0** | Octop | `providers/presets.py` 或新增 newapi 预设 |
| **G-2** | 网关已注册 `speech-01-hd`/`-turbo`；Octop `MINIMAX_TTS_MODELS` 仍缺这两个，选 01 被静默换成 02（**网关无需改动，是否补 Octop 白名单待拍板**） | **P0** | Octop | `infra/voice/adapters.py:290` |
| **G-3** | ~~`voice_id` 体系不一致~~ → 已查清：`female-shaonv` 就是官方 #5；白名单过窄 + 静默回落**本次已修** | ✅ 已修 | Octop | `adapters.py:277-345` |
| **G-4** | `response_format` 省略语义未文档化 | P2 | Octop | 注释/文档 |
| **G-5** | Octop 生图执行面**通**，但 harness 端点 `/v1/image_generation` 网关不认 | **P0** | Octop + harness | `media_generation.py` / harness |
| **G-6** | base_url 域名不一致（`.cn` vs `.minimaxi.com`），key 与区需匹配 | **P1** | Octop | `media_generation.py:118` |
| **G-7** | ~~Octop 生视频执行面通，但 harness 走私有 V2 协议，网关不认~~ → **已修**（2026-12-10 核实：`gateway_media_provider.py` 已按 `/v1/videos` 实现） | ✅ 已修 | Octop | `settings/gateway_media_provider.py` |
| **G-8** | 视频无时长/分辨率倍率，10s 与 6s 同价（认知项） | P2 | — | 文档 |
| **G-9** | ~~capsule-cinema TASK-3 三个缺陷未修，适配层接不进运行时~~ → **已修**（2026-12-10 核实：`lib/local_channels/` 是合法包，类是 `BaseTool` 子类，env 键名正确；离线自检 17 项全过） | ✅ 已修 | capsule-cinema | `lib/local_channels/` |
| **G-10** | ~~`local-channels/` 被 gitignore，bot 工作区必丢~~ → **不再成立**（2026-12-10 核实：适配层已随仓库提交在 `lib/local_channels/`，不受 gitignore 影响） | ✅ 不再成立 | capsule-cinema | — |
| **G-11** | Octop 无积分/余额表，只有 `token_quota`（按 token，无金额） | **P2** | Octop | 架构决策 |

---

## 4. 网关实测快照（2026-12-04，凭证来自 `~/.claude/settings.json`）

```
BASE  = https://aikey4k.mengxa.com:8443
TOKEN = ~/.claude/settings.json → env.ANTHROPIC_AUTH_TOKEN
```

| 检查 | 结果 |
|---|---|
| `GET /health` | ✅ **200** |
| `GET /v1/models` | ✅ **200**，返回完整模型清单 |
| `GET /api/pricing` | ✅ **200**，MiniMax 四通路计费齐全 |
| `POST /v1/messages` `MiniMax-M3.1-Flash` | ❌ **503 model_not_found**（缺 `-Preview`） |
| `POST /v1/messages` `MiniMax-M3.1-Flash-Preview` | ✅ **200**，返回 thinking + text |

> 🔁 2026-12-04 复核：无鉴权 `GET /api/pricing` 现在返回 404 `Invalid URL (GET /api/pricing)`，
> 下表快照需带 key 才能复现。但快照里的 `speech-01-hd` / `speech-01-turbo` 两行，
> 与 Channel 9（MiniMax-TTS）注册的 6 个模型互证 —— **01 系列确实在网关上**。

`/api/pricing` 抽样（确认计费与 ob-vault 手册完全一致）：

```
MiniMax-M3.1-Flash-Preview   ratio=0.05  price=0       type=0   ← 按量（token）
MiniMax-M3                   ratio=0.05  price=0       type=0
MiniMax-M2.7 / -highspeed    ratio=0.05  price=0       type=0
MiniMax/MiniMax-M1-80k       ratio=0.05  price=0       type=0
speech-02-hd                 ratio=50    price=0       type=0   ← 按量（字符）
speech-02-turbo              ratio=30    price=0       type=0
speech-2.5-hd-preview        ratio=50    price=0       type=0
speech-2.5-turbo-preview     ratio=30    price=0       type=0
speech-01-hd                 ratio=25    price=0       type=0   ← 一半价
speech-01-turbo              ratio=15    price=0       type=0
image-01                     ratio=0     price=0.0035  type=1   ← 按次
image-01-live                ratio=0     price=0.0035  type=1
MiniMax-Hailuo-2.3           ratio=0     price=0.28    type=1
MiniMax-Hailuo-2.3-Fast      ratio=0     price=0.19    type=1
MiniMax-Hailuo-02            ratio=0     price=0.28    type=1
T2V-01 / I2V-01              ratio=0     price=0.43    type=1
S2V-01                       ratio=0     price=0.65    type=1
```

> ⚠️ 网关**未注册** `speech-2.8-turbo`（capsule-cinema `.env` 里引用了它）——
> 需在网关后台配渠道映射，或改用已注册的 `speech-02-turbo`。

---

## 5. 两条路线对比：自己实现 vs 交 CNB bot

### 5.1 结论：**自己实现**

### 5.2 理由

| 维度 | 自己实现 | 交 CNB bot |
|---|---|---|
| **TASK-1/2 现状** | ✅ **已完成并推远端**（`fb78ef8` / `1d78037`），无需再做 | 已完成，重复派单无意义 |
| **TASK-3 缺陷性质** | **设计缺陷**（目录名、缺 Tool 类、JSON 键名），已定位到具体行，改动量小 | bot 上一轮就交付了「纯函数模块」，再派单大概率重复 |
| **bot 工作区不可靠** | — | ❌ 已踩坑两次：第一次「完成」但只在自己工作区 commit 没推远端；第二次工作区是临时 clone，成果**全丢** |
| **overlay 进不了 git** | 直接改本机 `local-channels/` | ⚠️ `.gitignore:30` 忽略 → 每轮必丢，得单列交付方式贴源码 |
| **验收成本** | 本地 `smoke_check.py` + 真实实例化，几分钟 | bot 的 smoke 全过 ≠ 影棚运行时能对接（已实测过这种假阳性） |
| **改动定位** | 已定位到 `video_generation_tool.py:105-106` 消费点 + 3 个具体缺陷 | bot 需重新调研，且已错过一次 |

### 5.3 但 bot 路线仍有一处价值

**网关侧配置变更**（不是代码）适合交 bot 或直接改：
- 注册 `speech-2.8-turbo` 渠道映射
- 补 `MiniMax-M3.1-Flash`（不带 Preview）的 `abilities`（若选 G-1-b）
- `ModelRatio` / `ModelPrice` 的任何调整

这类**纯 DB 操作** bot 做不了更好（它没 DB 访问权），**自己直接改更省事**。

### 5.4 推荐执行顺序（自实现）

```
阶段 A（Octop 侧，2 项，各 5-15 分钟）
  ├─ A-1  修 G-1：加 newapi provider 预设，模型名带 -Preview
  │       落点：src/octop/infra/agents/providers/presets.py
  │       验收：preset 里出现带 -Preview 的模型名
  └─ A-2  修 G-2：网关已有 speech-01-hd / speech-01-turbo，只需补 Octop 白名单（待拍板）
          落点：src/octop/infra/voice/adapters.py:290
          验收：单文件用例 + 用网关试合成一次

阶段 B（capsule-cinema 侧，TASK-3 三个缺陷）
  ├─ B-1  目录名合法化：local-channels → local_channels（或加 __init__.py + 路径映射）
  ├─ B-2  补 BaseTool 子类：类名 == 注册表键名
  └─ B-3  env_registry.json 键名 envs → env
          验收：影棚真实加载路径能实例化（见 newapi-gateway-handoff.md §3.1 验收 1/2）

阶段 C（Octop 侧，协议适配，较大）
  ├─ C-1  决定适配归属（见 Q-1）：Octop 加网关 provider / 推 harness / 不做
  ├─ C-2  网关适配：端点 + 响应解析 + 私有参数映射
  │       （参考 capsule-cinema 已改通的 minimax_image_generator_tool.py）
  └─ C-3  修 G-6 域名

阶段 D（网关侧，运维动作）
  ├─ D-1  注册 speech-2.8-turbo（或改用 speech-02-turbo）
  └─ D-2  确认 options.CacheRatio 是否给 MiniMax 配折扣（降本决策）
```

---

## 6. 待确认问题（需用户拍板或实测）

| # | 问题 | 影响 |
|---|---|---|
| Q-1 | **生图/生视频的网关适配落在哪？** ① 在 Octop 的 `media_generation.py` 加一层网关 provider（Octop 自己适配）；② 推 harness 加「同一 provider 双端点」能力（合上游规范）；③ 只靠 capsule-cinema 出片、Octop 不直连媒体 | 决定 C 阶段工作量与归属（方案 ③ 最小、方案 ② 最正确） |
| Q-2 | G-1 选 a（Octop 加预设）还是 b（网关补 abilities）？ | 影响是否动共享网关 |
| Q-3 | ~~`female-shaonv` 等 Octop 音色 ID 在当前网关渠道上真实存在吗？~~ **已解决（2026-12-04）**：是官方系统音色 #5，与 `Chinese (Mandarin)_*` 同表共存，无需映射；未知 ID 已改为直接报错 | 原判「换整套 ID」不成立 |
| Q-4 | 生视频走网关（Hailuo 2.3，功能少）还是直连官方（H3 全功能，不走积分）？ | 决定 G-7 的实现方向 |
| Q-5 | Octop 的 `token_quota` 要不要关掉，避免与网关积分**双重限制**？ | 计费口径 |

---

## 7. 附录：本次核对用到的实测命令

```bash
# 网关可达性
curl -s -m 15 -o /dev/null -w "%{http_code}\n" "https://aikey4k.mengxa.com:8443/health"

# 凭证（token 从 ~/.claude/settings.json 取，不打印明文）
TOKEN=$(python -c "import json,os;print(json.load(open(os.path.expanduser('~/.claude/settings.json'),encoding='utf-8'))['env']['ANTHROPIC_AUTH_TOKEN'])")

# 计费快照
curl -s "$BASE/api/pricing" -H "Authorization: Bearer $TOKEN" | python -c "
import sys,json
for m in json.load(sys.stdin)['data']:
    n=m.get('model_name','')
    if 'minimax' in n.lower() or 'hailuo' in n.lower() or 'image-01' in n or 'speech' in n:
        print(n, m.get('model_ratio'), m.get('model_price'), m.get('quota_type'))
"

# 模型名兼容性（G-1 的直接证据）
curl -s "$BASE/v1/messages" -H "x-api-key: $TOKEN" -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model":"MiniMax-M3.1-Flash","max_tokens":32,"messages":[{"role":"user","content":"hi"}]}'
# → 503 model_not_found

curl -s "$BASE/v1/messages" -H "x-api-key: $TOKEN" -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model":"MiniMax-M3.1-Flash-Preview","max_tokens":32,"messages":[{"role":"user","content":"hi"}]}'
# → 200
```

```python
# harness 媒体适配器端点确认
# .venv/Lib/site-packages/octop_harness/media/providers/minimax.py
#   :69  POST /v1/image_generation          ← 网关不认
#   :112 POST /v2/video_generation          ← 网关不认
#   :120 GET  /v2/query/video_generation/{id} ← 网关不认
```

---

## 8. 相关文档

| 文档 | 位置 |
|---|---|
| MiniMax 专栏主页（四通路速查 + 三条铁律） | `D:\ob-vault\40.MiniMax专栏\MiniMax专栏主页.md` |
| LLM 对话调用方法 | `D:\ob-vault\40.MiniMax专栏\MiniMax-LLM对话调用方法.md` |
| 语音合成调用方法 | `D:\ob-vault\40.MiniMax专栏\MiniMax-语音合成调用方法.md` |
| 生图调用方法 | `D:\ob-vault\40.MiniMax专栏\MiniMax-生图调用方法.md` |
| 生视频调用方法 | `D:\ob-vault\40.MiniMax专栏\MiniMax-生视频调用方法.md` |
| 模型总表与计费口径 | `D:\ob-vault\40.MiniMax专栏\MiniMax-模型总表与计费口径.md` |
| 复合项目专题（能力边界） | `D:\ob-vault\41.Octop视频链路专题\Octop-rea-video-capsule-cinema复合项目专题.md` |
| 网关交接规格（TASK-1/2/3） | `D:\Octop-electron\capsule-cinema\docs\newapi-gateway-handoff.md` |
| 网关生图实测 | `D:\Octop-electron\capsule-cinema\docs\minimax-image-01-setup.md` |
| 网关生视频实测（HL2.3 $0.28/条、渠道 #24） | `D:\Octop-electron\capsule-cinema\docs\minimax-video-setup.md` |
| 影棚 MCP 手册 | `D:\Octop-electron\capsule-cinema\docs\mcp.md` |
| **影棚生视频通路 · HL2.3 经中转站（本仓，2026-12-10 核实）** | [`docs/capsule-hailuo2.3-gateway-path.md`](./capsule-hailuo2.3-gateway-path.md) |
| Octop 视频工具链集成 | `D:\Octop-electron\docs\video-toolchain-integration-plan.md` |
