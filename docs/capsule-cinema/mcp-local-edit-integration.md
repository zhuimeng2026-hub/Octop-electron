# capsule-cinema 内置本地编辑能力 · MCP 直接调用对接记录（2026-12-10 实测）

> 状态：**已验证可对接**（2026-12-10，单镜实测通过）
> 用途：把「贴透明图 → 本地推拉 → 拼回成片」这条零额度链路接进桌面端 / 其他 MCP 客户端时，直接照本文复现。
> 边界：本文只记录**调用过程、真实返回值与证据**；行为口径以影棚仓 `docs/mcp.md` 和 `lib/src/editable_project.py` 为准。
> 配套脚本：[mcp-client-example.py](./mcp-client-example.py) —— 只发 MCP 协议请求，不含任何渲染命令。

---

## 0. 三十秒速查

| 项 | 结论 |
|---|---|
| 能力入口 | capsule-cinema 自己的 stdio MCP server（`scripts/mcp_server.py`） |
| 本次验证的能力 | `video` + `mode=local_kenburns`（静帧推拉），单镜 `shot_id="scene_07"` |
| 是否计费 | **否**。不调用任何图像/视频/TTS provider，不消耗 new-api 额度 |
| 调用链 | `read_editable_project` → `preview_edit` → `get_edit_job` → `render_edit_version` |
| 成片 | `work/editable/versions/<sha256>/video.mp4`，1280×720 / 3.05s / H.264+AAC |
| 关键前提 | 工作区必须在 `capsule-cinema/output/` **之下**，且带 `storyboard.json` |
| 本次代码落点 | 修复单镜空 prompt，commit `c0463af`，已 push `cnb main` |

---

## 1. 环境与前置条件

| 项 | 实际值 / 要求 |
|---|---|
| 影棚源码 | `D:/Octop-electron/capsule-cinema`，独立 git 仓（被 Octop 主仓 `.gitignore:211` 忽略） |
| 远端 | `cnb` → `https://cnb.cool/mengxa.com/capsule-cinema.git`；`origin` → GitHub（本轮只用 cnb） |
| 当前 HEAD | `c0463af`（`fix: allow empty prompt for single-shot local push-in`），前序 `8342921` / `ac5e001` |
| Python | `D:/Octop-electron/capsule-cinema/.venv/Scripts/python.exe`（3.12.16，已装 `mcp` SDK） |
| FFmpeg | **必须**是完整构建 `C:/tools/ffmpeg/ffmpeg.exe` + `ffprobe.exe`（见 §8.3 垫片坑） |
| 网关开关 | `CAPSULE_IMAGE_PROVIDER` / `CAPSULE_VIDEO_PROVIDER` 等写在影棚 `.env`；**本地能力不需要它们**，但 `.env` 改动后必须重启 MCP server 才生效 |
| 工作区边界 | `output_guard.require_workspace_under_output()`：工作区必须是 `capsule-cinema/output/` 下的**已存在子目录** |

启动命令（stdio，客户端负责 spawn）：

```text
command: D:/Octop-electron/capsule-cinema/.venv/Scripts/python.exe
args:    [D:/Octop-electron/capsule-cinema/scripts/mcp_server.py]
cwd:     D:/Octop-electron/capsule-cinema
env:     PATH 前置 C:/tools/ffmpeg；CAPSULE_CINEMA_MCP_LOG_LEVEL=ERROR（避免 INFO 噪声）
```

握手返回：`serverInfo.name = capsule-cinema`、`version = 1.30.0`（注意 `server.py` 里的 `SERVER_VERSION = "2.0.0"` 与握手值不一致，对接时以握手返回为准，不要拿它做版本门禁）。`tools/list` 共 15 个工具，编辑相关的是：

```text
read_editable_project / preview_edit / get_edit_job / render_edit_version
```

---

## 2. 工作区准备

影棚的可编辑流程不读 rea-video 的 `breakdown.json`，它读自己的 `storyboard.json`。本次为验证单独造了一个**单镜工作区**，结构如下：

```text
D:/Octop-electron/capsule-cinema/output/mcp-kenburns-verify-20261210/
├── storyboard.json
└── frames/
    └── shot_007.png          ← 1280×720，来自 rea-video 的中式场景小天使合成帧
```

`storyboard.json`：

```json
{
  "storyboard": [
    {
      "index": 7,
      "duration": 3,
      "image_path": "frames/shot_007.png",
      "narration": ""
    }
  ]
}
```

素材来源：

```text
D:/Octop-electron/rea-video/out/传奇园境 东方雅韵_一步一景 千年传承_——_晋徽水系园林 传世生活美学_#星河湾半岛五號_/subject-swap/shot_007_local_composite.png
```

要点：

- `image_path` 必须是**工作区内相对路径**；绝对路径、`..`、带盘符或 Windows 锚点的路径会被 `_validate_edit` / `_local_file` 拒绝。
- `index` 直接决定 `shot_id`：本次 `index=7` → `scene_07`（不是按数组顺序重编号）。
- `duration` 单位秒，决定推拉片段时长（本次 3 秒）。
- 工作区不需要预先有成片 mp4；`read_editable_project` 从 storyboard 生成 shots 与 assets。

---

## 3. 完整调用链（真实参数与返回节选）

客户端脚本：[mcp-client-example.py](./mcp-client-example.py)。它只做 `initialize` → `tools/list` → `tools/call`，**没有任何 ffmpeg 命令**。

### 3.1 `read_editable_project`

```json
{"workspace_dir": "D:/Octop-electron/capsule-cinema/output/mcp-kenburns-verify-20261210"}
```

返回节选（`ok: true`）：

```json
{
  "revision": "514833960cf633ac363eafa060f55caa96ed712f92ddd2a762a0f7cce4059426",
  "duration_ms": 3000,
  "shots": [{"id": "scene_07", "start_ms": 0, "end_ms": 3000, "label": "Scene 1", "image_asset": "scene_07_image"}],
  "assets": [{"id": "scene_07_image", "kind": "image", "path": "frames/shot_007.png"}],
  "capabilities": {
    "image_region":    {"enabled": true, "reason": ""},
    "local_composite": {"enabled": true, "reason": ""},
    "local_kenburns":  {"enabled": true, "reason": ""}
  }
}
```

**对接要点**：`revision` 是后续每个写操作的必填参数；`capabilities` 用来在 UI 上显示哪种编辑可做。 revision 由 storyboard 内容哈希决定，storyboard 一改，`revision` 就变，旧 revision 会拿到 `revision_conflict`。

### 3.2 `preview_edit`（提交编辑候选）

```json
{
  "workspace_dir": "D:/Octop-electron/capsule-cinema/output/mcp-kenburns-verify-20261210",
  "revision": "514833960cf633ac363eafa060f55caa96ed712f92ddd2a762a0f7cce4059426",
  "request_id": "kb-verify-preview-01",
  "edit": {
    "kind": "video",
    "shot_id": "scene_07",
    "mode": "local_kenburns",
    "prompt": ""
  }
}
```

返回（`ok: true`）：

```json
{"job_id": "70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420"}
```

**对接要点**：这是异步 job。同一 `request_id` 重复提交相同 edit 会复用结果；换成不同 edit 会报 `request_id_conflict`。`prompt` 在 `local_kenburns` 下被完全忽略，**可以留空**（本次修复点，见 §8.1）。

### 3.3 `get_edit_job`（轮询）

```json
{
  "workspace_dir": "D:/Octop-electron/capsule-cinema/output/mcp-kenburns-verify-20261210",
  "job_id": "70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420"
}
```

状态依次 `running` → `ready`；`ready` 时返回：

```json
{
  "state": "ready",
  "preview_id": "70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420",
  "assets": [{
    "id": "70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420",
    "kind": "video",
    "path": "work/editable/previews/70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420/media-lajv23ll/video.mp4"
  }]
}
```

**对接要点**：路径是**相对工作区**的，前端要拼 `workspace_dir + "/" + path`。本次轮询间隔 0.5s，约 2 秒完成；建议设 120 次上限（60s）并显示进度。失败时 `state=failed`，带 `code` / `message`。

### 3.4 `render_edit_version`（拼回成片）

```json
{
  "workspace_dir": "D:/Octop-electron/capsule-cinema/output/mcp-kenburns-verify-20261210",
  "revision": "514833960cf633ac363eafa060f55caa96ed712f92ddd2a762a0f7cce4059426",
  "request_id": "kb-verify-render-01",
  "preview_ids": ["70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420"]
}
```

返回（`ok: true`）：

```json
{
  "assets": [{
    "id": "ae3547ed6057a0f7608617c5c713d809ca3ae94a1aa03c9b53510b157db11362",
    "kind": "video",
    "path": "work/editable/versions/ae3547ed6057a0f7608617c5c713d809ca3ae94a1aa03c9b53510b157db11362/video.mp4"
  }]
}
```

**对接要点**：这一步纯本地 FFmpeg 拼装，保留原音轨，不花钱。同一个 `request_id` + 相同 `preview_ids` 会直接复用已渲染文件。

---

## 4. edit schema 速查

### 4.1 `video` + `mode=local_kenburns`（本地推拉，零额度）

| 字段 | 类型 | 说明 |
|---|---|---|
| `kind` | string | 固定 `"video"` |
| `shot_id` | string | 单个 shot ID，或 `"*"` 表示全部有关键帧的镜头 |
| `mode` | string | 固定 `"local_kenburns"` |
| `prompt` | string | **可省略 / 可空**（推拉不看提示词） |
| `image_preview_id` | string? | 可选，指向已完成的 `local_composite` / `image_region` 图片候选，用它而不是镜头原关键帧做推拉 |

单镜（本次实测）：

```json
{"kind":"video","shot_id":"scene_07","mode":"local_kenburns","prompt":""}
```

批量：

```json
{"kind":"video","shot_id":"*","mode":"local_kenburns","prompt":""}
```

### 4.2 `local_composite`（贴透明图，零额度）

| 字段 | 类型 | 说明 |
|---|---|---|
| `kind` | string | 固定 `"local_composite"` |
| `shot_id` | string | 单个 shot ID，或 `"*"` 批量 |
| `overlay` | string | 单镜模式：工作区内相对路径的 PNG/JPEG/WebP |
| `overlay_pool` | string[] | 批量模式：素材池，按镜头顺序轮换（**多备几张图就靠它**） |
| `placement` | object | `{x, y, height}`，归一化：`x` = 水平中心，`y` = 底边位置，`height` = 占画面高度比例 |
| `erase_rect` | object? | 可选，擦除原主体的矩形（FFmpeg delogo） |

单镜：

```json
{
  "kind":"local_composite","shot_id":"scene_07","overlay":"inputs/angel-01.png",
  "placement":{"x":0.55,"y":0.92,"height":0.55}
}
```

批量 + 素材池：

```json
{
  "kind":"local_composite","shot_id":"*",
  "overlay_pool":["inputs/angel-01.png","inputs/angel-02.png","inputs/angel-03.png"],
  "placement":{"x":0.55,"y":0.92,"height":0.55}
}
```

### 4.3 推荐的完整零额度流程

```text
read_editable_project
  → preview_edit(local_composite, shot_id="*", overlay_pool=[...])   # 贴素材，产出多张带 shot_id 的 image asset
  → get_edit_job(ready)
  → preview_edit(video, shot_id="*", mode=local_kenburns)            # 全部镜头推拉（批量模式无需 image_preview_id）
  → get_edit_job(ready)
  → render_edit_version(preview_ids=[两个 preview_id])               # 拼回成片，保留原音轨
```

单镜链路同理，只是把 `shot_id="*"` 换成具体 ID；若想用刚贴好的那张图推拉，第二步传 `image_preview_id` 指向第一步的 image preview。

---

## 5. 本次实测记录

| 项 | 值 |
|---|---|
| 工作区 | `output/mcp-kenburns-verify-20261210` |
| shot_id | `scene_07`（对应 rea-video `shot_007`，中式木窗小天使帧） |
| revision | `514833960cf633ac363eafa060f55caa96ed712f92ddd2a762a0f7cce4059426` |
| preview / job id | `70eff011d4cd855e3d4c1d1d0b2e148c938fac2456aab93b93907b82c3af7420` |
| render asset id | `ae3547ed6057a0f7608617c5c713d809ca3ae94a1aa03c9b53510b157db11362` |
| 成片路径 | `output/mcp-kenburns-verify-20261210/work/editable/versions/ae3547ed…/video.mp4` |
| ffprobe | H.264 1280×720，91 帧，30 fps；AAC 143 帧；时长 3.054667s；136,926 字节 |
| 推拉验证 | 首帧 vs 末帧平均绝对像素差 `[0.15, 0.12, 0.20]` —— 有真实变化，幅度轻柔 |
| 调用结果 | 四个工具全部 `isError=false` / `ok=true` |
| 单测 | `tests/test_editable_project.py` **6/6 通过**（含新增的零 provider 断言）；全量测试按约定交 CI |

零 provider 的证据：新单测 patch 了 `editable_media.run_provider` 为「一调用就抛错」，整个 preview + render 流程仍然成功；`_validate_edit` 在 `mode=local_kenburns` 分支直接返回，不进入 `require_video_provider()`。

---

## 6. 为什么可以确认是「应用内置能力」而不是外部脚本

1. 客户端脚本 [mcp-client-example.py](./mcp-client-example.py) 全文只有 MCP 协议调用，**没有 ffmpeg subprocess、没有 PIL 合成、没有写任何媒体文件**。
2. `tools/list` 列出了 `preview_edit` / `render_edit_version` 等 15 个由影棚 server 注册的工具；四次 `tools/call` 的返回值均由 server 生成。
3. 成片落在 server 自己管理的 job 目录 `work/editable/versions/<sha256>/video.mp4`，同级还有 server 写入的 `job.json` / `result.json` 记录；客户端从未接触该目录的创建。
4. 关闭 / 修改影棚代码会直接改变这个结果（本次即因 `_validate_edit` 的 prompt 校验失败，修完后同一请求成功），说明渲染逻辑确实在应用进程内。

---

## 7. 踩坑与修复（对接前必读）

### 7.1 单镜空 prompt 被误拒（本次已修）

现象：`preview_edit` 返回 `invalid_request: prompt must be a non-empty string`。
原因：`_validate_edit` 只对 `shot_id="*"` 的批量分支放行空 prompt，单镜仍走 `_text(edit.get("prompt"), "prompt")`。
修复：`lib/src/editable_project.py` 改为 `mode=local_kenburns` 一律免 prompt；新增
`test_local_kenburns_single_shot_empty_prompt_no_provider` 防止回归。commit `c0463af`，已 push `cnb main`。

### 7.2 工作区必须在 output/ 下

传 rea-video 的工作区（在 `D:/Octop-electron/rea-video/out/...`）会被 `require_workspace_under_output` 拒绝：`workspace_dir must name an existing run under output/`。
**对接方案**：先把素材复制进影棚 `output/<新工作区>`，再建 `storyboard.json`；或者由桌面端在影棚 output 下自动创建一个 staging 工作区。

### 7.3 FFmpeg PATH 垫片

本机 `C:/Users/huawei/bin/ffmpeg.BAT` 指向 Remotion 的裁剪版，缺 `rawvideo` 解复用器，报错信息完全指不到根因。Python 里 `shutil.which("ffmpeg")` 与 Bash 里的解析结果可能不同。
**对接方案**：启动 MCP server 前把 `C:/tools/ffmpeg` 放到 `PATH` 最前；或用绝对路径注入。

### 7.4 `.env` 改动需要重启 MCP server

provider 开关由 server 启动时 `load_env()` 读入。改完 `.env` 不重启会话，新变量不生效。
（本地能力不依赖这些开关，但同一 server 上还会跑付费预览，所以仍要遵守。）

### 7.5 单测环境污染

影棚部分 custom_tools 在 import 时调用 `dotenv.load_dotenv()`，把 `.env` 的网关开关灌进测试进程，导致单测误走真实网关。相关测试已用 `patch.dict` 清空 provider 环境变量隔离。

### 7.6 错误码速查

| code | 含义 | 处理 |
|---|---|---|
| `revision_conflict` | storyboard 已变，旧 revision 失效 | 重新 `read_editable_project` |
| `request_id_conflict` | 同一 request_id 用了不同参数 | 换 request_id，或恢复到原参数 |
| `invalid_request` | 字段缺失 / 路径越界 / 未知 shot_id | 检查 §2 与 §4 的约束 |
| `provider_unavailable` | 走了付费分支但 provider 没配 | 本地能力不应出现；出现说明 `mode` 传错 |
| `edit_failed` / `render_in_progress` | 媒体处理失败 / 同 request_id 正在渲染 | 看 message；稍后重试 |

---

## 8. 未来对接建议（Octop 桌面端 / 其他 MCP 客户端）

| 层 | 建议 |
|---|---|
| 客户端 | 桌面端已有手写 JSON-RPC stdio MCP 客户端（`desktop/src/main/external-apps/mcp-client.ts`），可直接注册影棚 server 调用这四个工具；长调用沿用 180s / 1h 超时预算 |
| UI 流程 | 读项目 → 按 capabilities 渲染可用编辑卡片 → 提交候选 → 轮询 job → 用户挑预览 → 渲染版本 → 满屏预览 |
| 幂等 | `request_id` 由「revision + edit 内容」推导（重试复用，不重复生成）；渲染 id 同理 |
| 显示口径 | 在采纳候选前显示 `mode`：本地贴图和推拉标注「免费 / 不调用供应商」；`image_region` / `video mode=image|text` 才标注付费 |
| 批量 | 素材池用 `overlay_pool` + `shot_id="*"`，一次覆盖全部镜头；零额度，适合「多备几张图轮换」场景 |
| 音轨 | `render_edit_version` 保留原音轨；如果业务要换配音，再叠加 `voice` / `voice_captions` 编辑 |
| 待办 | 可考虑把 `local_composite` / `local_kenburns` 提升为独立 MCP 工具（现在是 `preview_edit` 的 `edit.kind`/`mode`），降低客户端构造 dict 的心智负担；不是阻塞项 |

---

## 9. 相关文档与提交

- 影棚侧：`capsule-cinema/docs/mcp.md`（工具与 provider 切换口径）、`lib/src/editable_project.py`（实现）、`lib/src/editable_media.py`（`local_composite` / `local_kenburns`）
- Octop 侧：[capsule-edit-loop-2026-12-10.md](../capsule-edit-loop-2026-12-10.md)、[capsule-hailuo2.3-gateway-path.md](../capsule-hailuo2.3-gateway-path.md)、[mcp-extension-architecture-requirements.md](../mcp-extension-architecture-requirements.md)
- 提交：`ac5e001`（new-api 网关接入）→ `8342921`（本地贴图/推拉能力）→ `c0463af`（单镜空 prompt 修复 + 测试）
