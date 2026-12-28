# 影棚生视频通路 · HL2.3 经中转站（2026-12-10 核实）

> **⚠️ 2026-12-28 修订说明**：本文档写于 2026-12-10，其中**凭证注入路径**部分（§3 末、§5.4、§8 复核清单）
> 已被 commit `988ffa05`（2026-12-22）推翻：旧的 `studioGatewayEnv()` / `studioEnv()` + `index.ts:2757`
> 注入上游共享 key 的通路**已删除**，改为 loopback adaptor 注入回环地址 + 任务级随机票据。
> 本文已在原处就地标注修订。§2（影棚源码关系）、§4（能力边界与代价）、§5.1-5.3（适配层核实）、
> §6（与评审差异）、§7（能否用 HL2.3 测）的核心结论**仍然有效**——影棚子进程确实仍打 `/v1/videos`。
> 桌面端归属与最新通路全貌见 vault 笔记 `41.Octop视频链路专题/媒体中继按用户令牌-桌面端接入方案.md`。

> **一句话结论**：影棚源码就在本机下级子目录 `D:/Octop-electron/capsule-cinema`；影棚**自己直连中转站**发视频请求，**与 Octop 侧 harness 的生视频链路互不相干**。
> 所以「批量生成分镜视频用 HL2.3（Hailuo 2.3）测」在**影棚的批量分镜生成路径上可行**（网关计费 $0.28/条）；但**改动卡的「镜头运动」编辑路径今天仍是硬编码 Seedance 官方适配器**，暂时走不到 HL2.3。

本文只写**已核实**的事实，每条都带锚点（文件:行号）或可复现命令，供其他 LLM 复核。

---

## 1. 三个待核事实与结论

| # | 问题 | 结论 | 依据 |
|---|---|---|---|
| 1 | 影棚源码在哪？ | `D:/Octop-electron/capsule-cinema`，**独立 git 仓**（origin = GitHub `zhuimeng2026-hub/capsule-cinema`，另有 `cnb` 远端），`main` @ `55bf4b8`，工作树干净 | §5.1 |
| 2 | 桌面端用的是不是这份代码？ | **是**：受管清单把 capsule-cinema 钉在 `55bf4b848c174513d68aacae948955639526d8d4`（= 本机 checkout 的 HEAD，也 = 已构建好的分发包版本），而那个分发包里**已经带着 HL2.3 的网关适配层**。安装落点在**应用目录内**：`<应用数据目录>/components/<id>/<version>/`（绿色版 = `Octop.exe` 同级 `data/`），**不写系统目录、不写 `%APPDATA%`** | `managed-registry.ts:58-62`；[windows-green-directory.md](./windows-green-directory.md) |
| 3 | 影棚是不是自己直连中转站？ | **是**。影棚仓自带网关适配包 `lib/local_channels/`（合法 Python 包），自建 `BaseTool` 子类直接打 `/v1/videos`；Octop 侧只负责**注入凭证**，不参与发请求 | §3、§5.3 |

---

## 2. 影棚源码与运行时是什么关系

~~~
D:/Octop-electron/                       ← Octop-electron 主仓（develop）
├── .gitignore:211  /capsule-cinema/     ← 影棚 checkout 被 Octop 仓忽略，不进 Octop 的 git 历史
├── capsule-cinema/                      ← 影棚源码：独立 git 仓
│     remotes: origin → git@github.com:zhuimeng2026-hub/capsule-cinema.git
│               cnb    → https://cnb.cool/mengxa.com/capsule-cinema.git
│     HEAD: main @ 55bf4b848c174513d68aacae948955639526d8d4（工作树干净）
└── .workbuddy/wt-capsule/               ← 影棚的另一个工作树：feat/gateway-engine-default
                                          （别的会话在用，本轮不碰）
~~~

- 桌面端通过**受管组件**机制使用影棚：`managed-registry.ts:58-62` 的 `CAPSULE_CINEMA_COMPONENT_MANIFEST`
  把版本钉成 `55bf4b84…`，即上面这份 checkout 的 HEAD。改影棚代码 = 改这个仓 → 提交 → 重新安装组件。
- **安装落点在应用目录内，不是系统目录**：`<Octop 应用数据目录>/components/<id>/<version>/`；绿色版的应用数据目录 =
  `Octop.exe` 同级的 `data/`（`resolveAppDataDir()`：应用目录可写就用 `<exeDir>/data`，否则才回退 `<userData>/data`），
  组件路径由 `resolveManagedComponentPaths()` 的 `resolveWithin` 守卫限定在该根内。口径见
  [windows-green-directory.md](./windows-green-directory.md)。
- **开发期与打包期是两条路**：开发版可用 `OCTOP_DEV_CAPSULE_CINEMA_DIR` / `OCTOP_DEV_CAPSULE_CINEMA_PYTHON`
  直接指向本机源码 checkout（打包版忽略这两个变量）；打包版走分发清单下载到上面的 `components/` 目录
  （口径见 [design/portable-video-components/PRD.md §11](./design/portable-video-components/PRD.md)）。
- 影棚自己也有 `docs/` 目录（`minimax-video-setup.md` / `h3-max-gateway-handoff.md` / `gateway-video-setup.md`），
  那是**影棚侧**的文档；本仓 `docs/` 是 Octop 侧文档。两边不要混。

---

## 3. 两条生视频链路（互不相干）

| | **影棚链路**（本轮主角） | **Octop 侧链路** |
|---|---|---|
| 代码位置 | 影棚仓 `lib/local_channels/` + `lib/config/{tool_registry,video_engines}.yaml` | Octop 仓 `src/octop/infra/agents/settings/gateway_media_provider.py` |
| 谁发 HTTP | 影棚自己的 `BaseTool` 子类（`NewApiMinimaxHailuo23VideoGeneratorTool` 等 3 个） | Octop → octop-harness → 网关 |
| 协议 | `POST /v1/videos` → `GET /v1/videos/{id}` → `GET /v1/videos/{id}/content` | 同 |
| 可选模型 | 网关侧：`MiniMax-Hailuo-2.3` / `MiniMax-Hailuo-2.3-Fast`（另有 H3 家族、Seedance 2.0 的网关变体） | `MiniMax-Hailuo-2.3` / `MiniMax-Hailuo-2.3-Fast`（`media_generation.py:127`） |
| 凭证 | `NEW_API_BASE` + `NEW_API_TOKEN`：现为桌面端 loopback adaptor 注入的**回环地址 + 任务级随机票据**（`loopback-adaptor.ts:123-124`），非上游 key；旧版影棚 `.env` 自备的方式仍可用于开发 | `NEWAPI_API_KEY`（后台 harness 内部） |
| 谁在用 | 影棚的分镜批量生成、整片生成、concat、remake | Octop agent 自己的媒体生成 |

> **⚠️ 2026-12-28 修订**：原表「凭证」行写的是「影棚 `.env`，或桌面端注入」，桌面端注入的旧方式是
> `studioGatewayEnv()` 注入 `NEW_API_TOKEN = providers.newapi.api_key`（上游共享 key，记管理员账）。
> 该方式自 `988ffa05` 起删除。现在桌面端注入的是回环地址 + 任务票据，媒体调用经 adaptor 转发到后台
> `/api/llm/media/*`（带用户 JWT + app ticket），**归属落到登录用户自己的 `octop_<uid>` 账号**。

> **⚠️ 2026-12-28 修订**：下面这段「凭证注入」描述的是 **2026-12-22 之前的旧结构**
> （`studioGatewayEnv()` / `studioEnv()` + `index.ts:2757`），**该函数已被 commit `988ffa05` 删除**，
> `runtime-model.ts` 重写后只到 77 行、不再有 `studioGatewayEnv`/`api_key`。凭证注入改由
> **loopback adaptor**（`billing/loopback-adaptor.ts`）承担，下文「现行口径」已更新。§4/§5.1-5.3/§6
> 关于影棚能力边界与适配层的结论**仍有效**（影棚子进程确实仍打 `/v1/videos`）。

**耦合点是凭证注入 + 模型坐标**（不是调用链；2026-12-28 现行口径）：

- 桌面端起一个 **loopback adaptor**（本机 `127.0.0.1:{port}/v1/{taskTicket}`），把媒体/LLM 调用
  转发到后台 `/api/llm/*`。影棚子进程读的 `NEW_API_BASE` / `NEW_API_TOKEN` 是 adaptor 给的
  **回环地址 + 任务级随机票据**（`loopback-adaptor.ts:123-124`，注释明写 "never an upstream
  credential"），**不是上游共享 key**。模型坐标（`imageModel`/`videoModel`/`video.engine`）由后台
  `GET /api/llm/media/config` 下发，adaptor 映射成 `NEW_API_*`（`loopback-adaptor.ts:105-150`）。
- 注入入口：`index.ts:3259` 的 `envForEntry` 回调 → `loopback-adaptor.ts:105` 的 `adaptorEnv()`。
  影棚侧 `.env` 里的同名 `NEW_API_*` 不会覆盖注入值（dotenv `override=False`，
  见影棚 `docs/h3-max-gateway-handoff.md:19` 同一条纪律）；受管安装还会剥掉影棚 `.env`
  （`managed-installer.ts:28-42`）。
- **后台一个 key 都不下发**：`relay-client.ts:110,142` 对含 `api_key`/`token`/`base_url`/
  `new_api_token` 字段的响应**直接判无效**，防止共享凭据回流到桌面端。
- `CREW_*` / `REA_VLM_*` 与生视频无关：那是影棚 LLM 规划 / rea-video 视觉模型的配置，同样走任务票据。

> 旧版（已失效）对照，仅供理解历史：`runtime-model.ts` 原 `studioGatewayEnv()` 仅当
> `info.provider_name === "newapi"` 时注入 `NEW_API_BASE: info.base_url` / `NEW_API_TOKEN: info.api_key`
> （上游共享 key）；调用点在 `index.ts:2757`。这条通路自 `988ffa05` 起删除。

---

## 4. 影棚侧 HL2.3 的能力边界与代价

**注册与引擎**（影棚仓）：

| 位置 | 内容 |
|---|---|
| `lib/config/tool_registry.yaml:48-53` | `NewApiMinimaxHailuo23VideoGeneratorTool` → `module: local_channels.minimax_gateway_video`，`runtime_engine: gateway-minimax-hailuo-2.3`，`status: local_overlay` |
| `lib/config/video_engines.yaml:221-249` | 引擎 `gateway-minimax-hailuo-2.3`：`default_model: MiniMax-Hailuo-2.3`，`model_env: [NEW_API_MINIMAX_VIDEO_MODEL]` |
| `lib/local_channels/minimax_gateway_video.py:191-199` | `class NewApiMinimaxHailuo23VideoGeneratorTool(_GatewayVideoTool)`，`engine_key="gateway-minimax-hailuo-2.3"` |
| `lib/local_channels/new_api_videos.py` | 协议层：`gateway_config()`(:62)、`build_payload()`(:133)、`submit_video()`(:168)、`download_content()`(:218)、`GatewayConfigError`(:48) |

**能力边界**（`video_engines.yaml:229-248` 原样）：

| 维度 | HL2.3 经网关 | 对照：影棚默认 `seedance2.0` |
|---|---|---|
| 时长 | 6–10 秒（默认 6） | 4–15 秒（支持自动时长） |
| 分辨率 | 768P / 1080P | 480p / 720p / 1080p / 4k |
| 图生视频 | ✅ 首帧（`image_path` / `first_frame_path`） | ✅ |
| 首尾帧双图 | ❌ | ✅ |
| 参考图 / 参考视频 / 参考音频 | ❌（均为 0） | ✅ 多模态参考 |
| 原生音频 | ❌ | ✅ |
| 2K 直出 | ❌ | ❌（H3 才有） |

**代价**：

- 网关按**次**计费：`MiniMax-Hailuo-2.3` $0.28/条、`-Fast` $0.19/条
  （来源：影棚 `docs/minimax-video-setup.md:64-65` 的 ModelPrice 表，以及本仓 2026-12-04 评审
  `docs/minimax-capability-gap-review.md` §2.4；**本轮未做实时价格查询**）。
- **6 秒与 10 秒同价**：网关对 2.3 没有 `EstimateBilling`，时长/分辨率不产生倍率
  （`video_engines.yaml:248` 的 weaknesses 原话）。
- 例：10 个镜头 ≈ $2.80（用 -Fast ≈ $1.90）。
- **每日配额与规划影响（2026-12-26）**：上游每天最多 **3 个真实视频镜头**，且单镜最低 6 秒；
  因此 15 秒任务应规划为 `2 × 6s video + 1 × 3s still`，不能拆成多段 2–3 秒视频镜头。
  静帧镜头不消耗视频配额，详见 [PRD §3.2.4](./PRD.md#324-图生视频资源边界与静帧补齐2026-12-26补入)
  与 [对话式制作实现 §15.2](./capsule-conversation-implementation.md#152-分镜规划的资源能力边界2026-12-26)。

---

## 5. 核实过程（命令与实测输出）

### 5.1 定位影棚仓

~~~
git -C D:/Octop-electron/capsule-cinema remote -v
# origin  git@github.com:zhuimeng2026-hub/capsule-cinema.git
# cnb     https://cnb.cool/mengxa.com/capsule-cinema.git
git -C D:/Octop-electron/capsule-cinema branch --show-current   # main
git -C D:/Octop-electron/capsule-cinema status --short           # 空（工作树干净）
git -C D:/Octop-electron/capsule-cinema log --oneline -3
# 55bf4b8 fix: 打通无 capsule 的 storyboard_path 交接通道并协商 handoff schema
# f724405 docs(cnb): 补 capsule-cinema 侧派单正文（storyboard_path 可达性 / G3）
# ffbd278 docs: finalize merge progress with push and manifest records
git -C D:/Octop-electron/capsule-cinema worktree list
# D:/Octop-electron/capsule-cinema        55bf4b8 [main]
# D:/Octop-electron/.workbuddy/wt-capsule 9bc9395 [feat/gateway-engine-default]
~~~

### 5.2 确认受管清单钉的就是这个 commit

~~~
desktop/src/main/external-apps/managed-registry.ts:58-62
  CAPSULE_CINEMA_COMPONENT_MANIFEST = {
    id: "capsule-cinema",
    version: "55bf4b848c174513d68aacae948955639526d8d4",
    repository: "zhuimeng2026-hub/capsule-cinema",
    source: "https://github.com/zhuimeng2026-hub/capsule-cinema/commit/55bf4b84…",
  }
~~~

版本号 == 本机 checkout 的 `git rev-parse HEAD` → **清单要的版本就是这份代码**。
（另见本仓 `.gitignore:211` 的 `/capsule-cinema/`：影棚 checkout 不进 Octop 的 git 历史，两仓需各自提交。）

**安装位置在应用目录内（纯绿色）**：受管组件落点是 `<应用数据目录>/components/<id>/<version>/`；绿色版的应用数据
目录 = `Octop.exe` 同级的 `data/`（`resolveAppDataDir()`，`desktop/src/main/storage/app-data-dir.ts:169`；
严格绿色模式还会把 Electron 的 `userData` / `sessionData` / `temp` / `logs` 一并指向该目录，`index.ts:326-341`）。
**不写系统目录、不写 `%APPDATA%`**；路径由 `resolveManagedComponentPaths()` 的 `resolveWithin` 守卫限定在该根内。

本机实测（2026-12-10）：

| 位置 | 内容 |
|---|---|
| `desktop/src/release/Octop-desktop-windows-amd64-1.6.0/data/` | 绿色发布目录：有 `video-runtime/`、`logs/`、`temp/` 等，**没有 `components/`** → 受管 MCP 组件尚未装进这个目录 |
| `%APPDATA%/octop-desktop/` | 旧版用户目录：有 `video-runtime/`、`external-apps.json`，**也没有 `components/`** → 它同样不是组件安装位置（绿色布局下数据在 exe 同级 `data/`） |
| `desktop/src/release/video-components-dist/` | **分发包已构建**：`capsule-cinema-55bf4b84….zip`（476MB，sha256 `caff48e3…`，发布地址 `api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/components-v2/…`），清单 `target = components/capsule-cinema/55bf4b84…` |
| `…/video-components-dist/staging/components/capsule-cinema/55bf4b84…/` | 解包后的组件树：`lib/local_channels/` 四个文件齐全、`tool_registry.yaml` 三个 `NewApi*` 条目、`video_engines.yaml:221` 的 `gateway-minimax-hailuo-2.3`、`scripts/check_gateway_video_tools.py` 都在 |

→ **发布出去的分发包已经带上 HL2.3 的网关适配层**；缺的只是「装进绿色目录」这一步（组件按需下载/安装）。

### 5.3 确认影棚自建适配层 + 离线自检全过

~~~
& 'D:/Octop-electron/capsule-cinema/.venv/Scripts/python.exe' 'D:/Octop-electron/capsule-cinema/scripts/check_gateway_video_tools.py'
~~~

实测输出（exit 0，17 项全过）：

~~~
OK   gateway tools registered — NewApiMinimaxHailuo23VideoGeneratorTool, NewApiSeedance20VideoGeneratorTool, NewApiMinimaxH3GatewayVideoGeneratorTool
OK   public tools kept — 28 public
OK   NewApiMinimaxHailuo23VideoGeneratorTool import/instantiate — local_channels.minimax_gateway_video -> NewApiMinimaxHailuo23VideoGeneratorTool
OK   NewApiMinimaxHailuo23VideoGeneratorTool has args_schema
OK   NewApiSeedance20VideoGeneratorTool import/instantiate — local_channels.minimax_gateway_video -> NewApiSeedance20VideoGeneratorTool
OK   NewApiSeedance20VideoGeneratorTool has args_schema
OK   NewApiMinimaxH3GatewayVideoGeneratorTool import/instantiate — local_channels.minimax_h3_gateway_video -> NewApiMinimaxH3GatewayVideoGeneratorTool
OK   NewApiMinimaxH3GatewayVideoGeneratorTool has args_schema
OK   engine gateway-minimax-hailuo-2.3 bound — NewApiMinimaxHailuo23VideoGeneratorTool
OK   engine gateway-seedance2.0 bound — NewApiSeedance20VideoGeneratorTool
OK   engine gateway-minimax-h3 bound — NewApiMinimaxH3GatewayVideoGeneratorTool
OK   env overlay entries — 59 entries
OK   NEW_API_TOKEN registered as secret
OK   NEW_API_TOKEN has no inline value
OK   payload uses seconds/size — ['metadata', 'model', 'prompt', 'seconds', 'size']
OK   first frame in metadata
OK   no top-level images field
OK   missing config fails loudly — Missing required env var(s): NEW_API_BASE, NEW_API_TOKEN

all checks passed (3 gateway tools)
~~~

该脚本**不发网络请求、不产生付费任务**（脚本 docstring 明写 “No network … the paid submit/poll/download cycle is not run here”）。

### 5.4 确认凭证注入路径与注入条件

> **⚠️ 2026-12-28 修订**：本节的旧核实（`runtime-model.ts:163-172` 的 `studioGatewayEnv()`、
> `index.ts:2757` 的 `const studio = studioGatewayEnv(info)`）指向的代码**已被 commit `988ffa05` 删除**，
> `runtime-model.ts` 现仅 77 行、`index.ts:2757` 现为无关的窗口代码。以下为**现行口径**（2026-12-28 核实）。

现行注入路径（loopback adaptor）：

~~~text
index.ts:3259  envForEntry(entry, token, taskBudget)        ← MCP 子进程环境解析器（取代旧 index.ts:2757）
  ├─ isCapsuleCinemaEntry / isReaVideoEntry 判定
  ├─ isUsableAccessToken(token)         无用户会话 → undefined
  ├─ !taskBudget                        无用户确认累计额度 → undefined
  ├─ service.getConfig(token) → GET /api/llm/config
  ├─ if (app.isPackaged) return undefined   ← 打包版禁用整个 paid adaptor（见 vault 方案「真正的差距」）
  ├─ service.getMediaConfig(token) → GET /api/llm/media/config（仅 studio）
  └─ adaptors.openForEntry(...) → loopback-adaptor.ts:105 adaptorEnv(purpose, baseUrl, token, model, media)
       其中 baseUrl = http://127.0.0.1:{port}/v1/{taskTicket}，token = 任务级随机票据
~~~

→ **影棚子进程拿到的 `NEW_API_BASE`/`NEW_API_TOKEN` 是回环地址 + 任务票据**，由 adaptor 转发到后台
`/api/llm/media/*`（带用户 access JWT + `X-Octop-App-Session`）。**凭证注入无条件限 provider**——
不再有旧版「仅当 `provider_name === "newapi"` 才注入」的判断（那段随 `studioGatewayEnv` 一起删了）；
改用后台媒体 config 的 `imageEnabled && videoEnabled && imageModel && videoModel` 四条件
（`loopback-adaptor.ts:118`）。用官方 provider 的桌面端用户因后台无 newapi 媒体 config，媒体调用会被
adaptor 的媒体块缺失挡掉（不静默降级到旧共享 key）。

### 5.5 确认批量分镜生成的引擎解析链（可以命中 HL2.3）

~~~
lib/src/runtime/general_video_crew/video_generator.py:6
    from custom_tools.video_generation import GenerateAllVideosTool
lib/custom_tools/video_generation/video_generation_tool.py:212  class GenerateAllVideosTool(BaseTool)
lib/custom_tools/video_generation/video_generation_tool.py:96   def resolve_video_tool(engine) -> BaseTool
lib/custom_tools/video_generation/video_generation_tool.py:105      record = load_tool_registry()[class_name]
lib/custom_tools/video_generation/video_generation_tool.py:106      return getattr(import_module(record["module"]), class_name)()
~~~

批量工具 → `resolve_video_tool(engine)` → 读 `tool_registry.yaml`（含三个 `NewApi*` 工具）→
`getattr(import_module("local_channels.minimax_gateway_video"), "NewApiMinimaxHailuo23VideoGeneratorTool")()`。
即：**引擎一旦被选成 `gateway-minimax-hailuo-2.3`，批量分镜生成就会真的走中转站。**

引擎合法性校验同样认 overlay：`lib/src/video_generation_config.py:157-172` 的 `supported_video_engines()`
把 `registered_video_engines()`（含 `local_overlay`）并进白名单，`validate_video_engine()` 因此接受
`gateway-minimax-hailuo-2.3`；默认引擎仍是 `CONFIG.DEFAULT_VIDEO_ENGINE = "seedance2.0"`（同文件 :33）。

批量每镜只带一张关键帧：网关适配器只发 `model/prompt/seconds/size/metadata`，首帧走
`metadata.first_frame_image`（离线自检已验证），多余 kwarg 直接报错（`gateway route ignores: …`）——
与引擎目录里 `max_reference_images: 0` 的声明一致。

引擎选择入口：`scripts/run_video.py --video_engine`（透传到 `flow.py:409/594` 的 `manual_video_engine`），
或 `select_video_engine(forced_engine=…)`（`tasks.py:1841-1863`，显式指定时跳过 LLM 选引擎）。

### 5.6 确认改动卡「镜头运动」编辑路径仍锁死 Seedance

~~~
lib/src/editable_media.py:119-125
  def replace_video(image, edit, output, duration, ratio) -> None:
      from custom_tools.video_generation.volcengine_seedance_video_generator_tool import (
          VolcengineSeedanceVideoGeneratorTool,
      )
      tool = VolcengineSeedanceVideoGeneratorTool()
~~~

→ 改动卡新增的第四种编辑（镜头运动）走的是 `preview_edit` / `render_edit_version` 这条编辑链，
它的视频生成**硬编码官方 Seedance 适配器**，不走引擎注册表 → **今天用不了 HL2.3**。
（对照：`lib/src/remake_runner.py:143-160` 走 `UniversalVideoGenerationTool` + `normalize_video_engine`，是按名解析的，可以命中网关引擎。）

---

## 6. 与 2026-12-04 评审（G-7 / G-9 / G-10）的差异

评审文档：本仓 `docs/minimax-capability-gap-review.md`（2026-12-04）。三处结论**已被推翻**：

| ID | 旧结论 | 现状（2026-12-10 核实） | 依据 |
|---|---|---|---|
| **G-9** | capsule-cinema 的适配层「接不进运行时」（目录名 `local-channels` 非合法包、缺 `BaseTool` 子类、env overlay 键名写成 `envs`） | **已修**。适配层在 `lib/local_channels/`（下划线、合法包、带 `__init__.py`），三个类都是 `_GatewayVideoTool(BaseTool)` 子类且**类名 == 注册表键名**，env overlay 键名是 `env`（`load_registry("env_registry.json","env")` 返回 59 条） | §5.3 实测 17 项全过 |
| **G-10** | `local-channels/` 被 gitignore → bot 临时工作区必丢 | **不再成立**。适配层现在在 `lib/local_channels/`，**随仓库提交**，不受 gitignore 影响。`CAPSULE_CINEMA_LOCAL_CHANNELS_DIR` 这个出口仍保留（用于再叠加一层本机私有覆盖），但不再是必需品 | §5.1 / §5.3 |
| **G-7** | Octop 侧 harness 走私有 V2 协议、网关不认 | **已修**。Octop 侧 `gateway_media_provider.py` 已按网关的 `/v1/videos` 协议实现 `_submit_video` / `_poll_task`，预设 `newapi` 的 `video_models` 就是 `MiniMax-Hailuo-2.3` / `-Fast` | `src/octop/infra/agents/settings/{gateway_media_provider.py,media_generation.py:127}` |

**为什么会漂移**：12-04 那轮评审看的是 **bot 临时工作区**里的 `local-channels/` 副本（未提交的本地目录），
而影棚仓里真正的适配层是 `lib/local_channels/`——两者目录名不同，看起来像「另一份实现」。
评审当时把 bot 副本当成了影棚现状。

**仍然有效的结论**：

- **G-8（计费口径）**：网关对 2.3 无 `EstimateBilling`，10s 与 6s 同价 → 对外报价要按 6s 口径。
- **G-11（无积分/余额表）**：Octop 侧仍只有 `token_quota`（按 token，无金额）。
- **网关只路由 Hailuo 2.3 V1 家族**：功能上比 H3 少（无首尾帧、多参考、原生音频、2K）——这条对影棚与 Octop 两侧同样成立。

---

## 7. 批量生成分镜视频：现在能不能用 HL2.3 测

### 7.1 能的部分 —— 影棚批量分镜生成

- 引擎选择：`scripts/run_video.py --video_engine gateway-minimax-hailuo-2.3`
  （别名 `gateway-hailuo-2.3` / `gateway_hailuo_2_3`；`video_engines.yaml:226`）。
- 或换模型：环境变量 `NEW_API_MINIMAX_VIDEO_MODEL`（默认 `MiniMax-Hailuo-2.3`），换 `-Fast` 降本。
- 链路：`GenerateAllVideosTool` → `resolve_video_tool` → `NewApiMinimaxHailuo23VideoGeneratorTool`
  → `new_api_videos.submit_video / poll / download_content` → 中转站 `/v1/videos`。
- 前置条件（2026-12-28 现行）：桌面端 loopback adaptor 已开（非打包版 + 有用户会话 + 有确认的任务预算），
  且后台媒体 config `imageEnabled && videoEnabled` 双开、模型为 `gateway-minimax-hailuo-2.3`；
  或影棚 `.env` 自备 `NEW_API_*`（仅开发覆盖模式）。旧版「provider 必须是 newapi」的判断已随
  `studioGatewayEnv` 删除，改由媒体 config 驱动。
- 代价：$0.28/条（-Fast $0.19）；6s 与 10s 同价。

### 7.2 不能的部分 —— 改动卡的「镜头运动」

- `lib/src/editable_media.py:119-125` 硬编码官方 Seedance 适配器 → 走不到网关。
- 要打通需要改影棚仓（把 `replace_video` 改成按引擎注册表解析，并给改动卡加一个「用哪个引擎」的入参）。
- 这属于 M4 的设计范围，**本轮只记录、不动手**。

### 7.3 默认引擎还没切

- 影棚 `main` 的 `selection_rules.default` 仍是 `seedance2.0`（`video_engines.yaml:306-316`）。
- 想改成 HL2.3 的分支是 `feat/gateway-engine-default`（@ `9bc9395`），它把 default 改成
  `gateway-minimax-hailuo-2.3`，并新增 `.env.example` 与 `docs/gateway-video-setup.md`。
- **该分支状态**：比 `main` **领先 4 个提交、落后 7 个提交**（`main` 上有可编辑工作区、MCP 四项编辑工具、
  storyboard_path 交接等 7 个提交）；**只推到了 `cnb`，没推 GitHub**；且被 `.workbuddy/wt-capsule` 工作树占用。
- ⇒ **不要直接 merge 它**（会带回一堆已过时的基线冲突）。建议：把这 4 个提交 cherry-pick / rebase 到最新 `main` 再合，
  冲突点预计在 `lib/config/video_engines.yaml`（selection_rules）、`lib/src/video_engines.py`、
  `scripts/run_video.py`、`scripts/run_concat.py`。

### 7.4 建议的落地顺序（不含任何付费动作）

1. 先用 `--video_engine gateway-minimax-hailuo-2.3` **显式**跑 1 个镜头，验证端到端（提交 → 轮询 → 下载 → 落盘）。
2. 再跑一个小批量（例如 3–5 镜），确认串片（`scripts/run_concat.py`）与影棚编辑闭环不受影响。
3. 确认无误后，再决定要不要把 `feat/gateway-engine-default` 的 default 切换 cherry-pick 到 `main`。
4. 改动卡的「镜头运动」是否也允许走网关引擎，留到 M4 设计与付费口径一起定。

---

## 8. 给后续 LLM 的复核清单

- [ ] 影棚仓位置与清单一致性：
      `git -C D:/Octop-electron/capsule-cinema rev-parse HEAD` 应等于
      `desktop/src/main/external-apps/managed-registry.ts` 里 `CAPSULE_CINEMA_COMPONENT_MANIFEST.version`。
- [ ] 组件是否已装到绿色目录：看 `<Octop.exe 同级>/data/components/capsule-cinema/<version>/`
      （**不是** `%APPDATA%`）；口径见 [windows-green-directory.md](./windows-green-directory.md)。
- [ ] 影棚侧适配层可加载（离线，不花钱）：
      `python capsule-cinema/scripts/check_gateway_video_tools.py` → 17 项全过、exit 0。
- [ ] 凭证注入条件（2026-12-28 现行）：loopback adaptor 在 `index.ts:3259 envForEntry` 注入回环地址 +
      任务票据（非上游 key）；媒体块需后台媒体 config 双开。（旧 `studioGatewayEnv`「仅 provider===newapi」
      已随 `988ffa05` 删除，勿再照旧口径核对。）
- [ ] 批量路径确实命中引擎注册表：`GenerateAllVideosTool` → `resolve_video_tool` → `load_tool_registry()`。
- [ ] 改动卡编辑路径仍锁 Seedance：`lib/src/editable_media.py:119-125`。
- [ ] 计费口径：6s 与 10s 同价；对外报价按 6s。
- [ ] 未验证项：**本轮没有任何一次真实付费提交**（只做了离线自检与注册表/配置核对）。
- [ ] 本轮**未改动影棚仓任何文件**（只读核实）；Octop 仓只改了 docs。
