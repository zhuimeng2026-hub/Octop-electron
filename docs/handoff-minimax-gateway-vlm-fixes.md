---
类型: 交接文档
主题: MiniMax 中转站接入缺口修复（含桌面端 VLM 注入）
状态: 待派单
created: 2026-12-08
updated: 2026-12-08
涉及项目: [Octop-electron, rea-video]
涉及工具: [MiniMax, new-api 网关, rea-video MCP, Electron]
代码基线: D:/Octop-electron @ efd334f3 (develop)
证据日期: 2026-12-08
---

# MiniMax 中转站接入缺口修复交接（Octop ↔ new-api 网关 ↔ rea-video）

> [!warning] 后续修订（2026-12-08）
> 本文的 **G-15（Octop 侧运行时 patch harness 注册表，通过 `gateway_media_provider.py` /
> `register_gateway_provider` 注入网关媒体 provider）已回退，不再采用**。
> 原因：用户实际出片链路是「Octop 桌面端 → 影棚 MCP → 影棚自己出片」，完全不经过
> Octop Agent 内置媒体工具（`generate_image` / `generate_video`），G-15 属于用不到的功能；
> 且它依赖 harness 私有变量（`_MEDIA_PROVIDER_DEFAULTS` / `BUILTIN_MEDIA_PROVIDERS`），
> harness 发版频繁，长期脆弱。替代方案：桌面端在启动影棚 MCP 时直接注入网关凭据
> `NEW_API_BASE` / `NEW_API_TOKEN`（仅当激活 provider 为 `newapi` 时）。
> 权威决策记录见 [`docs/handoff-studio-gateway-injection.md`](handoff-studio-gateway-injection.md)。
> G-12 / G-13 / G-14 / G-16 不受影响，已实测通过并保留。

> [!abstract] 一句话
> 网关（`https://aikey4k.mengxa.com:8443`）**完全正常**（实测 `/health` 200、90 个模型、
> 图片输入可用）。**问题全在客户端**：① 桌面端只把模型凭据注入给影棚，**从不注入给
> rea-video**，导致视频拆解的「多模态模型」永远 ❌；② Octop 侧**没有任何 new-api 预设**，
> 且 harness 的 MiniMax 预设模型名缺 `-Preview`（连网关必 503）；③ TTS 白名单缺
> `speech-01-*`，用户选半价模型会被**静默换成贵的** `speech-02-hd`。
>
> **五个缺口全部已定位到具体文件与行号，全部有实测证据。**

---

## 0. 给 Bot 的执行须知（先读这段）

| 项 | 值 |
|---|---|
| 仓库 | `mengxa.com/Octop-electron`（CNB）、`zhuimeng2026-hub/Octop-electron`（GitHub，主干源） |
| 目标分支 | `develop`（**从 develop 切新分支**，不要直接改 develop） |
| 建议分支名 | `fix/minimax-gateway-vlm` |
| 认证 | Basic `base64("cnb:"+Token)`，令牌见 `~/.ssh/cnb.cool.txt` 的 `octop-electron-three-git-repo-npc-start` |
| 派单字段 | `npc: "@CodeBuddy"`、`workMode: true`（**必开**）、`branch`、`title`、`userPrompt`（正文） |
| ⚠️ 前置 | **派单前必须先把目标分支推到远端**，否则报 `400 MIDDLEWARE_SHA ... GetCommit: not found` |
| 查结果 | `GET /{repo}/-/build/logs?page=1&page_size=8` → 按 `sn` 匹配 `status` |
| 完成定义 | 改动在**远端分支可见**，回报 **commit hash + push 输出** |

### 本地验证规则（本项目强制）

> **本地不跑全量测试**，只证明**能编译通过**：
> - 后端：`make format` + `make lint` + `make typecheck`
> - dashboard：`cd dashboard && npx tsc -b`
> - 桌面端：`cd desktop/src && ./node_modules/.bin/tsc --noEmit`
>
> **不要**在本地跑 pytest / vitest / `node --test` 全量或大范围用例。
>
> 若确需跑单个 pytest 文件，先清空 base temp（否则 fixture setup 阶段会 SystemExit）：
> ```bash
> find .pytest-tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} +
> uv run pytest <one file> -q
> ```

---

## 1. 网关实测快照（2026-12-08，本机实跑）

```
BASE  = https://aikey4k.mengxa.com:8443
TOKEN = ~/.claude/settings.json → env.ANTHROPIC_AUTH_TOKEN
```

| 检查 | 结果 |
|---|---|
| `GET /health` | ✅ **200** |
| `GET /v1/models` | ✅ **200**，**90 个模型** |
| `POST /v1/messages` `MiniMax-M3.1-Flash-Preview` | ✅ **200**，返回 `thinking` + `text` |
| `POST /v1/messages` `MiniMax-M3.1-Flash` | ❌ `model_not_found` |
| `POST /v1/chat/completions` `MiniMax-M3.1-Flash-Preview` | ✅ **200** |
| `POST /v1/chat/completions` + **图片输入** | ✅ **200**，模型确实"看到"了图 |

### 1.1 模型名兼容性（`MiniMax-M3.1-Flash-Preview` vs `MiniMax-M3.1-Flash`）

```
POST /v1/messages  model=MiniMax-M3.1-Flash-Preview
→ 200 {"model":"MiniMax-M3.1-Flash", "content":[{"type":"thinking",...},{"type":"text",...}]}

POST /v1/messages  model=MiniMax-M3.1-Flash
→ 400/503 {"error":{"code":"model_not_found",
    "message":"Model MiniMax-M3.1-Flash is not configured for any group available to this request"}}
```

> ⚠️ **回显名会去掉 `-Preview`**（上游回显 `MiniMax-M3.1-Flash`）。
> 客户端若拿回显名做断言会误判 —— 断言要比对**请求时用的名字**。
>
> ⚠️ **对外只能用带 `-Preview` 的名字**，尽管上游两个都认。**中转站只认自己注册过的名字。**

### 1.2 网关的 MiniMax 模型清单（`/v1/models` 实跑抽样）

```
MiniMax-M3.1-Flash-Preview   MiniMax-M3            MiniMax-M2.7
MiniMax-M2.7-highspeed       MiniMax-M2.5          MiniMax-M2.5-highspeed
MiniMax/MiniMax-M1-80k
speech-02-hd   speech-02-turbo   speech-2.5-hd-preview   speech-2.5-turbo-preview
speech-01-hd   speech-01-turbo   speech-2.6-hd   speech-2.6-turbo
speech-2.8-hd  speech-2.8-turbo
image-01       image-01-live
MiniMax-Hailuo-2.3   MiniMax-Hailuo-2.3-Fast   MiniMax-Hailuo-02
```

> ⚠️ **修正旧结论**：`docs/minimax-capability-gap-review.md` §4 声称「网关未注册
> `speech-2.8-turbo`」—— **已过时**。实测 `speech-2.8-hd` / `speech-2.8-turbo` /
> `speech-2.6-hd` / `speech-2.6-turbo` **全部在册**。那条 ⚠️ 可以撤掉。

### 1.3 网关端点接受度（决定 G-5 / G-7 的修法）

| 端点 | harness 打的 | 网关响应 | 判定 |
|---|---|---|---|
| `POST /v1/image_generation`（私有） | ✅ harness 用这个 | **404** | ❌ 网关不认 |
| `POST /v1/images/generations`（标准） | — | **200** | ✅ 网关认这个 |
| `POST /v2/video_generation`（私有） | ✅ harness 用这个 | **400** | ❌ 网关不认 |
| `POST /v1/videos`（标准异步） | — | **200** | ✅ 网关认这个 |
| `POST /v1/audio/speech` | ✅ Octop TTS 用这个 | 400（**参数问题，非端点问题**） | ✅ 端点认 |

---

## 2. 缺口清单（全部有实测证据 + 精确落点）

| ID | 缺口 | 优先级 | 落点 | 证据 |
|---|---|---|---|---|
| **G-12** | **桌面端从不给 rea-video 注入模型凭据** → 视频拆解「多模态模型」永远 ❌ | **P0** | `desktop/src/main/index.ts:2477-2494` | §3.1 |
| **G-13** | Octop **无任何 new-api 预设**；harness 预设模型名缺 `-Preview` → 连网关必 503 | **P0** | `src/octop/infra/agents/providers/presets.py` | §3.2 |
| **G-14** | TTS 白名单缺 `speech-01-hd`/`speech-01-turbo`，选半价模型被**静默换成贵的** | **P0** | `src/octop/infra/voice/adapters.py:314-319` | §3.3 |
| **G-15** | harness 生图/生视频打私有端点，网关不认 → **配上网关也跑不通** | **P1** | harness `media/providers/minimax.py` + Octop `media_generation.py` | §3.4 |
| **G-16** | Octop 媒体预设 base_url 是 `api.minimax.cn`（国内），与手册/网关的 `api.minimaxi.com`（国际）**不同区域**，key 与区须匹配 | **P1** | `src/octop/infra/agents/settings/media_generation.py:115-121` | §3.5 |

> G-1 / G-2 / G-5 / G-6 / G-7 是 `docs/minimax-capability-gap-review.md`（2026-12-04）里的旧编号。
> 本文档用 G-12~G-16 避免与旧文档冲突，但**根因与旧文档 G-1/G-2/G-5/G-6/G-7 完全一致**。

---

## 3. 逐缺口根因与修法

### 3.1 G-12（P0，最要紧）：桌面端只喂影棚，不喂 rea-video

**这是「多模态模型 ❌」的唯一直接原因**，且**独立于 MiniMax** —— 即使配好 provider 也不会变 ✅。

**现状链路**：

```
desktop/src/main/index.ts:2477   envForEntry: async (entry, token) => {
  2478     if (!isCapsuleCinemaEntry(entry)) return undefined;   ← ❌ rea-video 在这里被跳过
  2479     const env = await fetchRuntimeModelEnv(backendBase, token);
  ...
  2490     return env;   // 只返回 CREW_MODEL_NAME / CREW_API_KEY / CREW_BASE_URL
```

而 rea-video 读的是**另一套变量名**：

```
rea-video/rea_video/vlm.py:52-56
    base = os.getenv("REA_VLM_BASE_URL")
    key  = os.getenv("REA_VLM_API_KEY")
    models = os.getenv("REA_VLM_MODEL")
    if not (base and key and models): return None    ← 三者全空 → vlm: false
```

`rea-video/rea_video/api.py:1091-1104` 的 `capabilities` 就靠这个判定：

```python
cfg = VLMConfig.from_env()
client = make_client()
report["vlm"] = client is not None
if cfg is not None: report["vlm_model"] = ",".join(cfg.models)
elif client is not None: report["vlm_model"] = getattr(client, "model", None)
else:
    report["vlm_model"] = None
    report["vlm_error"] = ("no VLM configured: set GEMINI_API_KEY, or REA_VLM_BASE_URL / "
                            "REA_VLM_API_KEY / REA_VLM_MODEL")
```

**佐证**：`desktop/src/main/index.ts:2478` 的守卫明确只放行影棚；
`rea-video/.env` 与仓库根 `.env` **都不存在**，`prefs.json` 也没有 →
`rea_video/api.py:1442-1467` 的 `load_env_once()` 无文件可读。

**修法（建议实现，Bot 可微调）**：

```ts
// desktop/src/main/index.ts:2477 附近
envForEntry: async (entry, token) => {
  const isStudio = isCapsuleCinemaEntry(entry);
  const isReaVideo = entry.id === "rea-video";     // ← 新增
  if (!isStudio && !isReaVideo) return undefined;
  const env = await fetchRuntimeModelEnv(backendBase, token);
  if (!env) { /* 保持现有日志 */ return undefined; }
  if (!isReaVideo) return env;                    // 影棚沿用 CREW_*
  // rea-video 用 REA_VLM_*
  return {
    REA_VLM_BASE_URL: env.CREW_BASE_URL,
    REA_VLM_API_KEY:  env.CREW_API_KEY,
    REA_VLM_MODEL:    env.CREW_MODEL_NAME,
  };
},
```

**⚠️ 三个必须处理的约束（Bot 务必注意）**：

1. **`REA_VLM_MODEL` 必须是真多模态模型。**
   `fetchRuntimeModelEnv` 取的是 `get_active_model()` 返回的**当前激活模型**，
   它**未必支持图片输入**。Octop 侧 `is_vision_model()`
   （`src/octop/infra/agents/providers/model_flags.py:175-190`）判定依据是
   ① 模型的 `input` 列表含 `"image"`，或 ② 名字命中视觉提示规则。
   → **建议**：在 `RuntimeModelConfig`（`src/octop/api/routers/providers.py:436-441`）
   增加一个字段（如 `input_modalities: list[str]`），
   由后端按 `is_vision_model()` 判定后返回，桌面端据此**挑选一个支持 image 的模型**；
   若只有一个激活模型且不支持 image，则**不要**注入 `REA_VLM_MODEL`（宁可 VLM 保持 ❌，
   也不要注入一个纯文本模型让 rea-video 反复失败）。

2. **模型名要带 `-Preview`（若走 MiniMax）。**
   见 G-13。后端挑选模型时必须用**网关注册的名字**。

3. **别让两个 entry 互相污染。**
   `envForEntry` 对不同 entry 返回不同变量集，**不要**给 rea-video 同时塞 `CREW_*`，
   也**不要**给影棚塞 `REA_VLM_*`（影棚的 `CREW_*` 语义已定型）。

### 3.2 G-13（P0）：无 new-api 预设 + 模型名缺 `-Preview`

**Octop 侧**：`src/octop/infra/agents/providers/presets.py` 里**没有任何 `newapi` 预设**
（`grep -c newapi` = 0）。harness 预设也是 0 命中。

**harness 预设现状**（`.venv/Lib/site-packages/octop_harness/providers/provider_template.json` 实读）：

```
PRESET minimax-cn    https://api.minimaxi.com/v1   protocol=openai
   model: MiniMax-M3.1-Flash        | input= ['text', 'image']   ← ❌ 缺 -Preview
   model: MiniMax-M3                | input= ['text', 'image']
   model: MiniMax-M2.5              | input= None
   model: MiniMax-M2.5-highspeed    | input= None
   model: MiniMax-M2.7              | input= None
   model: MiniMax-M2.7-highspeed    | input= None
PRESET minimax-intl  https://api.minimax.io/v1    protocol=openai   （同上）
```

**⚠️ 两个方案的取舍（Bot 只能选其一，理由见下）**：

| 方案 | 做法 | 代价 | 评价 |
|---|---|---|---|
| **G-13-a（推荐）** | 在 **Octop** `presets.py` 加一个 `newapi` 预设：base_url 指向网关、协议 `openai`、模型名手写 `-Preview` | 约 15 行，只动本仓库 | ✅ **符合 AGENTS.md §2** |
| G-13-b | 改 harness 的 `provider_template.json` | 上游库改动 | ❌ 越界（AGENTS.md §2：harness 行为留在库里） |

**为什么必须新增 `newapi` 预设，而不能改 `minimax-cn`**：
`minimax-cn` 的 base_url 是 **MiniMax 官方** `https://api.minimaxi.com/v1`，
改它会影响所有直连官方的用户。**新增独立预设是唯一不伤人的做法。**

**建议的预设形态**（Bot 可按项目风格微调）：

```python
# src/octop/infra/agents/providers/presets.py
{
    "id": "newapi",
    "name": "New API 网关",
    "base_url": "https://aikey4k.mengxa.com:8443/v1",
    "protocol": "openai",
    "api_key_prefix": "sk-",
    "purpose": "chat",
    "vendor": "newapi",
    "vendor_name": "New API",
    "variant": "gateway",
    "provider_group": "newapi",
    "provider_group_name": "New API",
    "provider_variant": "gateway",
    "models": [
        {"id": "MiniMax-M3.1-Flash-Preview", "name": "MiniMax-M3.1-Flash-Preview",
         "enabled": True, "input": ["text", "image"]},
        {"id": "MiniMax-M3", "name": "MiniMax-M3", "enabled": True, "input": ["text", "image"]},
        {"id": "MiniMax-M2.7", "name": "MiniMax-M2.7", "enabled": True},
        {"id": "MiniMax-M2.7-highspeed", "name": "MiniMax-M2.7-highspeed", "enabled": True},
        {"id": "MiniMax-M2.5", "name": "MiniMax-M2.5", "enabled": True},
        {"id": "MiniMax-M2.5-highspeed", "name": "MiniMax-M2.5-highspeed", "enabled": True},
    ],
}
```

> ⚠️ **base_url 必须是 `https://aikey4k.mengxa.com:8443/v1`**（网关根 + `/v1`）。
> Octop 的 provider 是 OpenAI 兼容协议，会打 `<base_url>/chat/completions`。
>
> ⚠️ **不要写 `https://aikey4k.mengxa.com:8443`（漏 `/v1`）**，会打成 `/chat/completions` → 404。
>
> ⚠️ **不要写 `.../v1/v1`** —— `_minimax_endpoint` 那类去 `/v1` 的逻辑只在 voice adapter 里，
> provider 侧没有。bot 落盘后请**实测一次** base_url 拼接结果。

**验收标准**：
1. 预设列表里出现 `newapi`，模型名**带 `-Preview`**；
2. 用网关令牌建一个 `newapi` provider，指定 `MiniMax-M3.1-Flash-Preview`，发一次对话 → **200**；
3. 同理指定 `MiniMax-M3` → 200。

### 3.3 G-14（P0，涉钱）：TTS 白名单缺 `speech-01-*`，静默换贵模型

**现状**（`src/octop/infra/voice/adapters.py:314-319`）：

```python
MINIMAX_TTS_MODELS = (
    "speech-02-hd",
    "speech-02-turbo",
    "speech-2.5-hd-preview",
    "speech-2.5-turbo-preview",
)
```

**回落逻辑**（`adapters.py:341-343`）：

```python
def _minimax_model(row: VoiceProviderRow) -> str:
    model = str(row.get_extra().get("model") or "").strip()
    return model if model in MINIMAX_TTS_MODELS else "speech-02-hd"   # ← 静默回落
```

**问题**：网关**已注册** `speech-01-hd` / `speech-01-turbo`（§1.2 实测在册），
且它们是**半价**（旧复核文档 §4 的 `/api/pricing` 快照：`speech-01-hd` ratio=25、
`speech-02-hd` ratio=50 —— **便宜一半**）。但 Octop 白名单里没有这两个名字，
→ 用户在设置里选了 `speech-01-hd`，**会被悄悄换成贵的 `speech-02-hd`**。

**修法**：

1. 把 `MINIMAX_TTS_MODELS` 补成与网关一致（建议**全量对齐网关在册的 10 个**，
   别只补 01 两个 —— 避免下次又漏）：

```python
MINIMAX_TTS_MODELS = (
    "speech-02-hd",
    "speech-02-turbo",
    "speech-2.5-hd-preview",
    "speech-2.5-turbo-preview",
    "speech-2.6-hd",
    "speech-2.6-turbo",
    "speech-01-hd",
    "speech-01-turbo",
    "speech-2.8-hd",
    "speech-2.8-turbo",
)
```

2. **把静默回落改成显式报错**（与 `_normalize_minimax_voice()` 已有的做法一致 —— 见 §5 参照）。
   未知模型名应抛 `VOICE_PRESET_UNSUPPORTED`（HTTP 400），而不是悄悄换成贵模型。
   > 这一条比补白名单更重要：**静默换贵模型是持续漏钱的口子**，补完白名单还会有下一个新模型。

3. ⚠️ **计费口径差异**（补白名单后必须在 UI 标注或文档写明）：
   `speech-01-hd` ratio=25 vs `speech-02-hd` ratio=50 —— **差价一倍**。
   建议在 voice 设置页按模型显示单价档位，或至少在文档里写清楚。

**验收标准**：
- 选 `speech-01-hd` → 实际请求的 model 就是 `speech-01-hd`（**不再被替换**）；
- 选一个不存在的模型名 → 返回 400 而不是静默回落。

### 3.4 G-15（P1）：harness 生图/生视频打私有端点，网关不认

**实测证据**（§1.3）：

| 端点 | 网关响应 |
|---|---|
| `POST /v1/image_generation`（harness 用） | **404** |
| `POST /v1/images/generations`（标准） | **200** |
| `POST /v2/video_generation`（harness 用） | **400** |
| `POST /v1/videos`（标准异步） | **200** |

**harness 端点位置**（`.venv/Lib/site-packages/octop_harness/media/providers/minimax.py`）：

```
:69   POST /v1/image_generation            ← 网关 404
:112  POST /v2/video_generation            ← 网关 400
:120  GET  /v2/query/video_generation/{id} ← 网关不认
```

**响应形状也不兼容**：

| 项 | harness 私有协议 | 网关标准协议 |
|---|---|---|
| 生图响应 | `{base_resp, data:{image_urls:[...]}}` | `{data:[{url}], metadata:{success_count}}` |
| 生视频响应 | `{task_id}` | 异步任务，轮询 + 下载内容 |
| `response_format` | harness 传 `"base64"` | 网关只认 `url` / `b64_json` → **会被原样透传，上游可能拒** |

**归属问题（AGENTS.md §2 的硬约束）**：端点与响应解析在 **harness**（上游库），
**不能拷进 `src/octop/`**。可选路径：

| 方案 | 说明 | 评价 |
|---|---|---|
| ① 在 Octop `media_generation.py` 加一层**网关专用 provider** | 只在本仓库实现，走标准 OpenAI 风格 | ✅ **本仓库可独立完成，推荐** |
| ② 推 harness 支持「同一 provider 双端点」 | 合上游规范 | 正确但周期长，且 Bot 无法推上游 |
| ③ 不做，生图/生视频直连官方 | 功能全但不走网关积分 | 需求方拍板 |

> **Bot 默认按 ① 做**（本仓库自足）。若发现 ① 与 harness 的接口抽象冲突太大，
> **停下来报告**，不要硬改 harness。

**同时要修**：`response_format` 必须改成 `"url"` 或 `"b64_json"`，
不能沿用 harness 的 `"base64"`。

### 3.5 G-16（P1）：媒体 base_url 区域不一致

| 位置 | base_url | 区域 |
|---|---|---|
| Octop `MEDIA_PROVIDER_PRESETS["minimax"]`（`media_generation.py:115-121`） | `https://api.minimax.cn` | 国内 |
| harness 预设 `minimax-cn` | `https://api.minimaxi.com/v1` | 国际 |
| ob-vault 手册 / 网关渠道 | `https://api.minimaxi.com` | 国际 |

`api.minimax.cn` 与 `api.minimaxi.com` 是**不同区域**，**key 与区必须匹配**。
（旧复核文档已实测两个域名 `/v1/models` 都返回 401，说明域名本身可达。）

**修法**：Octop 侧统一到 `https://api.minimaxi.com`（与手册、网关一致）。
若同时支持国内直连，应做成**两个独立预设**而不是改这一个。

---

## 4. 验收标准（逐条可验）

| # | 项 | 通过条件 |
|---|---|---|
| 1 | G-12 | 桌面端 `envForEntry` 对 `entry.id === "rea-video"` 返回 `REA_VLM_*` 三件套；影棚仍返回 `CREW_*`（**互不污染**） |
| 2 | G-12 | 后端 `RuntimeModelConfig` 能告知模型是否支持 image；桌面端**不把纯文本模型**注入 `REA_VLM_MODEL` |
| 3 | G-13 | `presets.py` 出现 `newapi` 预设，base_url = `https://aikey4k.mengxa.com:8443/v1`，模型名带 `-Preview` |
| 4 | G-13 | 用网关令牌实测：`MiniMax-M3.1-Flash-Preview` → **200** |
| 5 | G-14 | `MINIMAX_TTS_MODELS` 含 `speech-01-hd`/`speech-01-turbo`（建议全量对齐 10 个） |
| 6 | G-14 | 选 `speech-01-hd` → 实际请求 model **不被替换**；未知模型名 → **400 而非静默回落** |
| 7 | G-15 | 生图打 `/v1/images/generations`（200）；生视频打 `/v1/videos`（200）；`response_format` ∈ {`url`,`b64_json`} |
| 8 | G-16 | 媒体 base_url 统一到 `api.minimaxi.com` |
| 9 | 编译 | 后端 `make format && make lint && make typecheck` 通过 |
| 10 | 编译 | dashboard `cd dashboard && npx tsc -b` 通过 |
| 11 | 编译 | 桌面端 `cd desktop/src && ./node_modules/.bin/tsc --noEmit` 通过 |
| 12 | 提交 | 改动在**远端分支可见**，回报 **commit hash + push 输出** |

---

## 5. 参照实现（改 TTS 回落时照抄这个既有做法）

`src/octop/infra/voice/adapters.py` 里 `_normalize_minimax_voice()` **已经**做到了
「不静默回落」—— 空值走默认 `female-shaonv`，未知 ID 抛 `VOICE_PRESET_UNSUPPORTED`（HTTP 400），
`details` 带 `voice_id`。**G-14 的模型名回落应采用同样模式**，保持代码库内一致性。

---

## 6. 已知风险 / Bot 需注意的坑

| # | 坑 | 说明 |
|---|---|---|
| 1 | **模型回显名去 `-Preview`** | 网关返回的 `model` 字段是 `MiniMax-M3.1-Flash`，**断言要比对请求名** |
| 2 | **`/v1/responses` 不支持** | 报 `500 not implemented`；只能用 `/v1/messages` 或 `/v1/chat/completions` |
| 3 | **`/v1/messages/count_tokens` 404** | 不能预数 token |
| 4 | **`service_tier` 不透传** | 网关 `allow_service_tier: false`，传了也没用 |
| 5 | **缓存 token 按全价计费，占账单 94%** | 上游默认开被动缓存，网关 `CacheRatio` 默认 1（无折扣）。**成本认知问题**，不是代码缺口 |
| 6 | **Octop 的 `token_quota` 与网关积分双重限制** | 架构决策，未拍板。Bot **不要**擅自改 |
| 7 | **`MiniMax/MiniMax-M1-80k` 的 completionRatio=2** | 与 M3 系列（=1）不同，别照抄配价 |
| 8 | **父仓库不要 `git add .`** | `capsule-cinema/` 与 `rea-video/` 是**物理嵌套的独立仓库**，
已被 `.gitignore` 忽略；`git add .` 会记成 gitlink(160000)，等于半个坏 submodule |
| 9 | **本任务主要改 Octop 本仓库** | G-12 改 `desktop/`；G-13/14/16 改 `src/octop/`；G-15 主要改 `src/octop/`。
**不要**在 `rea-video/`、`capsule-cinema/` 子仓库里改（G-12 是**桌面端注入**，改的是 Octop 侧） |

---

## 7. 附录：本次核对用到的实测命令

```bash
# 网关可达性
curl -s -m 15 -o /dev/null -w "%{http_code}\n" "https://aikey4k.mengxa.com:8443/health"

# 凭证（token 从 ~/.claude/settings.json 取，不打印明文）
TOKEN=$(python -c "import json,os;print(json.load(open(os.path.expanduser('~/.claude/settings.json'),encoding='utf-8'))['env']['ANTHROPIC_AUTH_TOKEN'])")

# 模型名兼容性（G-13 的直接证据）
curl -s "$BASE/v1/messages" -H "x-api-key: $TOKEN" -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model":"MiniMax-M3.1-Flash","max_tokens":32,"messages":[{"role":"user","content":"hi"}]}'
# → model_not_found

curl -s "$BASE/v1/messages" -H "x-api-key: $TOKEN" -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{"model":"MiniMax-M3.1-Flash-Preview","max_tokens":32,"messages":[{"role":"user","content":"hi"}]}'
# → 200

# 端点接受度（G-15 的直接证据）
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$BASE/v1/image_generation" \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"model":"image-01","prompt":"t"}'
# → 404
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$BASE/v1/images/generations" \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"model":"image-01","prompt":"t"}'
# → 200

# harness 媒体端点位置
# .venv/Lib/site-packages/octop_harness/media/providers/minimax.py
#   :69   POST /v1/image_generation            ← 网关 404
#   :112  POST /v2/video_generation            ← 网关 400
#   :120  GET  /v2/query/video_generation/{id} ← 网关不认
```

```python
# harness 预设实读（确认模型名缺 -Preview）
import json, os, octop_harness
p = os.path.join(os.path.dirname(octop_harness.__file__), 'providers', 'provider_template.json')
for it in json.load(open(p, encoding='utf-8')):
    if 'minimax' in str(it.get('id', '')).lower():
        print(it['id'], it['base_url'])
        for m in it.get('models', []):
            print('   ', m.get('id'), '| input=', m.get('input'))
```

---

## 8. 相关文档

| 文档 | 位置 | 用途 |
|---|---|---|
| MiniMax 四通路调用手册（6 篇） | `D:\ob-vault\40.MiniMax专栏\` | 端点、请求体、计费、坑的**权威来源** |
| 旧能力缺口复核（2026-12-04） | `D:\Octop-electron\docs\minimax-capability-gap-review.md` | G-1/G-2/G-5/G-6/G-7 的原始分析；**部分结论已过时**（见 §1.2） |
| 视频工具链集成计划 | `D:\Octop-electron\docs\video-toolchain-integration-plan.md` | 媒体生成的集成上下文 |
| rea-video ↔ capsule-cinema 交接面 | `D:\Octop-electron\docs\rea-video-capsule-cinema-handoff.md` | R1/R2/R3 三条路线 |
| 网关交接规格 | `D:\capsule-cinema\docs\newapi-gateway-handoff.md` | capsule-cinema 侧已派单任务与验收标准 |
