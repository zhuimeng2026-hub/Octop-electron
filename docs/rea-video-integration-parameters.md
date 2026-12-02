> 类型：参考
> 状态：活文档
> 最新核实：2026-12-02
> 取代关系：无（新文档）

# rea-video 调用参数完整手册（Octop ↔ rea-video）

> **面向对象**：要接 rea-video 的开发者（Octop 桌面端维护者、CI 侧执行者、以后要改 MCP 契约的人）。
>
> **这份文档要解决什么**：rea-video 对外暴露 **17 个 MCP 操作**，每个操作有各自的必填/可选参数、
> 枚举取值、返回结构与错误码。Octop 目前只用了其中 3 个（`start_breakdown` / `get_job` / `capabilities`），
> 其余 14 个（含复核、纠错、复刻方案、特殊时刻）**在 Octop 侧完全没有入口**。
> 本文档把整份参数面列全，标出**哪些已接、哪些没接、没接的该怎么接**，
> 以及**每一个参数实际影响流水线哪一段**（这是调参时最需要的：改错参数会白花几分钟）。
>
> 关联：[desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)（外部应用接入手册）、
> [rea-video-step-cache.md](./rea-video-step-cache.md)（分步缓存需求）、
> rea-video 仓库 `docs/api.md`（工具侧原始契约）。

---

## 0. 速查

| 项 | 结论 |
|---|---|
| 契约唯一来源 | rea-video `rea_video/api.py` 的 `OPERATIONS` 字典；CLI（`rea-video api`）与 MCP（`scripts/rea_video_mcp.py`）**共用同一份** |
| 操作总数 | 17 |
| Octop 已接 | 3：`start_breakdown`、`get_job`、`capabilities`（`dashboard/src/api/reaVideo.ts`） |
| Octop 未接 | 14：`probe_video`、`list_jobs`、`cancel_job`、`get_breakdown`、`list_pack`、`get_pack`、`review_tasks`、`apply_review`、`find_moments`、`correct_shot`、`plan_remake`、`list_models`、`get_prefs`、`set_pref` |
| MCP 启动方式 | stdio JSON-RPC；`command` = `.venv\Scripts\python.exe`，`args` = `["scripts/rea_video_mcp.py"]`，`cwd` = 仓库根 |
| 超时口径 | 桌面端 `REA_VIDEO_TIMEOUT_MS = 120_000`；长任务必须走 `start_breakdown` → 轮询 `get_job`，**不要**用长超时硬等 |
| 统一信封 | 成功 `{"ok":true,"op":...,"data":{...}}`；失败 `{"ok":false,"op":...,"error":{"code":...,"message":...}}` |
| 错误码 | `invalid_argument` / `not_found` / `unsupported` / `failed` / `timeout` / `internal_error` —— **按 code 分支，不要匹配 message 文字** |

---

## 1. 调用链：从按钮到拆解结果

```
dashboard/src/components/VideoBreakdownModal.tsx
  │  loadReaVideoEntry()  → 外部应用列表里找 path 含 "rea-video" 的 MCP 条目
  ▼
dashboard/src/api/reaVideo.ts
  │  invokeExternalApp(entry.id, {tool, payload, timeoutMs})
  ▼  preload IPC: octop:external-apps:invoke
desktop/src/main/external-apps/manager.ts
  │  sessionFor(entry)  → 复用同一个 MCP 子进程（会话池）
  ▼  stdio JSON-RPC: tools/call
D:\rea-video\.venv\Scripts\python.exe scripts/rea_video_mcp.py
  │  scripts/rea_video_mcp.py → rea_video.api.call(op, params)
  ▼
rea_video/api.py → op_start_breakdown → subprocess: python -m rea_video.cli decompose <video> -o <out>
  │                                       （stdout 重定向到 .mcp_jobs/<job_id>.log）
  ▼
rea_video/pipeline.py decompose()  ← 真正的流水线
```

**关键结构事实**：`start_breakdown` **不跑拆解**，它只 `subprocess.Popen` 起一个后台进程就立刻返回 `job_id`。
拆解在 `rea_video/cli.py` 的子进程里跑，进度靠 `get_job` 查。

---

## 2. 17 个操作全表

### 2.1 拆解主链路（Octop 已接 2/5）

| 操作 | 必填 | 可选 | 返回 `data` 关键字段 | Octop |
|---|---|---|---|---|
| `probe_video` | `video_path` | `tags`(bool, 默认 false) | `width/height/fps/duration/vcodec/aspect_ratio/provenance` | ❌ |
| `start_breakdown` | `video_path` | `out_dir`、`lang`("zh"/"en", 默认 zh)、`vlm`(bool, 默认 false)、`extra_args`(string[]) | `job_id/status/video/out_dir/started/log/next` | ✅ |
| `get_job` | `job_id` | — | `status/exit_code/summary/artifacts/log_tail/progress/out/error/started/finished` | ✅ |
| `list_jobs` | — | — | `jobs[]` | ❌ |
| `cancel_job` | `job_id` | — | `job_id/status` | ❌ |
| `get_breakdown` | `out_dir` | — | `summary/shots[]/low_confidence_shots/remake_plan/artifacts/source` | ❌ |
| `list_pack` | `out_dir` | — | `entry/files[]` | ❌ |
| `get_pack` | `out_dir` | `topic`(默认 `"VIDEO.md"`) | `path/content/chars` | ❌ |
| `capabilities` | — | `capsule_root` | `ffmpeg/ffprobe/media_tools/ocr/asr/vlm/vlm_model/capsule_cinema_root/python` | ✅ |

### 2.2 复核与纠错（Octop 全部未接）

| 操作 | 必填 | 可选 | 返回 `data` 关键字段 |
|---|---|---|---|
| `review_tasks` | `out_dir` | — | `tasks_file/answers_file/high_priority_shots` |
| `apply_review` | `out_dir` | `answers_file`(默认 `<out>/review_answers.json`)、`by`、`lang` | `summary/shots[]/low_confidence_shots` |
| `find_moments` | `out_dir` | `vlm`(bool)、`redo`(bool) | `status/count/items[]/waiting` |
| `correct_shot` | `out_dir`、`shots` | `label`、`real`("yes"/"no")、`start`、`end`、`note` | `summary/shots[]` |

### 2.3 复刻（Octop 全部未接）

| 操作 | 必填 | 可选 | 返回 `data` 关键字段 |
|---|---|---|---|
| `plan_remake` | `out_dir`、`model` | `mode`("match"/"ai"/"shoot")、`generate`("ai"/"all")、`strategy`("auto"/"edit"/"remix"/"keyframes"/"frames"/"text") | `remake_plan/checks/plan_output` |
| `list_models` | — | `category`("video"/"image"/"character") | `models[]` |

### 2.4 偏好（Octop 全部未接）

| 操作 | 必填 | 可选 | 返回 `data` 关键字段 |
|---|---|---|---|
| `get_prefs` | — | — | `prefs/memory[]` |
| `set_pref` | `key` | `value`（不传 = 清除） | `key/value/prefs` |

**`set_pref` 的 `key` 枚举**：`engine` / `vlm` / `env_file` / `stems` / `reviewer` / `ocr_lang` / `asr_lang` /
`capsule_root` / `lang`。`vlm` 与 `stems` 只收 `on`/`off`。

---

## 3. 逐操作参数详解

### 3.1 `probe_video` — 先确认文件能读

**参数**

| 名 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `video_path` | string | ✅ | — | 绝对路径最稳；相对路径按**项目根**解析（不是调用方 cwd） |
| `tags` | boolean | ❌ | false | 是否带上原始 metadata tags（来源线索） |

**返回**：`width/height/fps/duration/vcodec/aspect_ratio/provenance`

**用途**：秒级返回，用来判断「文件能不能读 / 是不是竖版 / 时长多少」。
**在 Octop 侧的价值**：点「拆解」前先探一次，能提前拦下「路径错了」「文件不存在」，
避免起一个必然失败的 80 秒 job。

**注意**：路径解析基准是 **rea-video 仓库根**，不是 Octop 的 cwd。
Windows 上建议一律传绝对路径（`D:\\...\\xxx.mp4`）。

### 3.2 `start_breakdown` — 起后台拆解（核心）

**参数**

| 名 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `video_path` | string | ✅ | — | 视频路径 |
| `out_dir` | string | ❌ | `out/<视频名>` | 输出目录。**目录名建议用视频 stem**，中文/emoji 都可以（实测可用） |
| `lang` | string | ❌ | `"zh"` | 报告语言，只影响 `zh`/`en` |
| `vlm` | boolean | ❌ | false | 是否启用多模态模型看画面逐镜判断 |
| `extra_args` | string[] | ❌ | `[]` | **透传给 `decompose` 的额外 CLI 参数**，如 `["--no-stems"]`、`["--ocr-lang","en"]` |

**返回**：`job_id`、`status`("running")、`video`、`out_dir`、`started`(**epoch 秒**)、`log`、`next`

**`extra_args` 能透传什么**（完整 `decompose` 参数面，见 §4）：
`--no-vlm` / `--no-whole` / `--no-ocr` / `--no-packaging` / `--no-asr` / `--no-speakers` /
`--no-survey` / `--no-stems` / `--no-moments` / `--ocr-lang` / `--asr-lang` / `--workers` /
`--max-vlm-shots` / `--engine` / `--meta`

**Octop 现状**：`dashboard/src/api/reaVideo.ts:301` 只传 `video_path` / `lang` / `vlm` / `out_dir`，
**`extra_args` 从未使用**。这就是为什么 Octop 起的拆解永远是「全默认参数」：
不能关 OCR、不能关 stems、不能改 OCR 语言。

**踩坑**：`out_dir` **共用**会把两次运行的产物混在一个目录里。
rea-video 的 `api._job_progress` 已经用「mtime ≥ started」过滤来避免进度虚高，
但缓存目录（见 [分步缓存需求](./rea-video-step-cache.md)）正是靠 `out_dir` 定位的 ——
**同一 out_dir 跑不同视频，缓存键会正确失效（视频指纹变了），但产物会互相覆盖**。

### 3.3 `get_job` — 轮询进度（核心）

**参数**

| 名 | 类型 | 必填 |
|---|---|---|
| `job_id` | string | ✅ |

**返回字段逐个说清**

| 字段 | 类型 | 说明 |
|---|---|---|
| `status` | string | `running` / `completed` / `failed`（另有 `cancelled`，但 Octop 的类型里没有，会落进 `unknown`） |
| `exit_code` | number\|null | 子进程退出码。`-1` = 进程意外消失（服务重启/被 kill） |
| `progress` | number | **0–100**（2026-12-01 新增）。基于「mtime ≥ started 的产物」推算 |
| `artifacts` | object | 已产出的文件：`report.html/report.md/breakdown.json/VIDEO.md/storyboard.jpg/video/stems/shots/frames/code/remake/moments/packaging` + `pack_files` + `pack_shot_files` |
| `log_tail` | string | 日志尾部（`.mcp_jobs/<job_id>.log`） |
| `out` | string | 输出目录（注意是 `out` 不是 `out_dir`；Octop 两个都兼容，`reaVideo.ts:360`） |
| `started` / `finished` | number | epoch 秒 |
| `summary` | object\|null | 完成时的结论摘要（日志里最后一段 JSON） |
| `error` | string | 失败原因（成功时不存在） |

**Octop 的消费方式**（`reaVideo.ts:371-384`）：
**`data.progress` 存在时以它为准**（服务端数字优先），否则回退到本地按 artifacts + log_tail 推断的
`stage`。`stageForProgress()` 把百分比映射回阶段文案。

**坑**：`progress` 的判据是「mtime ≥ started-1.0 的产物」。**缓存命中时产物是旧的 → 进度会卡在 8%**。
这正是 [分步缓存需求](./rea-video-step-cache.md) §FR-7 要修的必做项。

### 3.4 `cancel_job` — 停掉正在跑的任务

| 名 | 类型 | 必填 |
|---|---|---|
| `job_id` | string | ✅ |

**行为**：Windows 用 `taskkill /PID /F`；POSIX 用 `SIGTERM`。随后把 job 标 `cancelled`。
**注意**：杀的是 `python -m rea_video.cli decompose` 子进程，**不保证子进程自己写的中间文件是完整的**。
所以「取消后重跑」会命中「半成品产物」——这正是分步缓存要解决的场景。

### 3.5 `get_breakdown` — 读结论（**Octop 未接，但最有价值**）

| 名 | 类型 | 必填 |
|---|---|---|
| `out_dir` | string | ✅ |

**返回**

```jsonc
{
  "out_dir": "D:\\rea-video\\out\\xxx",
  "source": { "path": "...", "filename": "...", "sha256_head": "...", "duration": 15.067, "...": "..." },
  "summary": {
    "verdict": "混合制作：实拍还是 AI 待确认 81% + 3D 渲染 19%……",
    "confidence": 0.371,
    "shots": 6,
    "duration": 15.067,
    "production_mix": { "...": "..." },
    "overlay_kinds": { "...": "..." },
    "vlm": "未开 VLM；实拍/AI/3D 的区分只靠像素统计，可信度有限……",
    "production": { "...": "..." },
    "real_material": { "...": "..." },
    "references": { "...": "..." }
  },
  "shots": [
    { "id": "shot_001", "index": 1, "start": 0.0, "end": 2.4, "duration": 2.4,
      "label": "ai_video", "label_zh": "AI 生成", "confidence": 0.69,
      "runner_up": "cg_3d", "decided_by": "...", "uncertain": false,
      "material_origin": "...", "overlays": ["subtitle", "huazi"] }
  ],
  "low_confidence_shots": ["shot_004"],
  "remake_plan": { "model": "...", "model_name": "...", "summary": "...", "units": [ ... ], "checks": [ ... ] },
  "artifacts": { "report.html": "...", "VIDEO.md": "...", "video": "...", "...": "..." }
}
```

**为什么 Octop 要接**：现在拆解完只有一个「成功」toast，用户**看不到任何结论**。
`summary.verdict` + `shots[]` 就是「这条片子每镜怎么做的」，是拆解功能的价值本体。

### 3.6 `list_pack` / `get_pack` — 读拆片包（省 token）

| 操作 | 参数 | 说明 |
|---|---|---|
| `list_pack` | `out_dir` | 列出 `VIDEO.md` + `video/` 下的文件和大概 token 数，用来决定先读哪个 |
| `get_pack` | `out_dir`、`topic`（默认 `VIDEO.md`） | 读包内一个文件，返回 `path/content/chars` |

`topic` 形如 `video/timeline.md`、`video/sound.md`。
**约定**：不返回几十万字的 `breakdown.json` 全文；要细节按主题读包。

### 3.7 `review_tasks` / `apply_review` — 看图复核闭环

| 操作 | 参数 | 说明 |
|---|---|---|
| `review_tasks` | `out_dir` | 生成逐镜看图的任务与答案模板，返回 `tasks_file` / `answers_file` / `high_priority_shots` |
| `apply_review` | `out_dir`、`answers_file`、`by`、`lang` | 把看图答案并入结论，**重写 `breakdown.json` 和报告** |

**闭环流程**：`review_tasks` → agent 读图写 `review_answers.json` → `apply_review` → 结论变准。
`apply_review` 带 `lang` 参数可以**只换报告语言**而不重跑拆解 —— 这是当前唯一「不重跑就能换语言」的路径。

### 3.8 `find_moments` — 找特殊时刻（**必须调两次**）

| 名 | 类型 | 必填 | 默认 |
|---|---|---|---|
| `out_dir` | string | ✅ | — |
| `vlm` | boolean | ❌ | false |
| `redo` | boolean | ❌ | false |

**没配 VLM 时的两段式**：第一次返回 `status: "waiting"` + 要看的图 →
agent 看完把答案写进 waiting 文件 → **再调一次同样的操作**（不换参数）才出结果。

### 3.9 `correct_shot` — 用户纠错（**唯一有副作用的读类操作**）

| 名 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `out_dir` | string | ✅ | |
| `shots` | string | ✅ | 镜头编号：`"3,5"` 或 `shot_003`；`all` = 整条 |
| `label` | string | ❌ | 正确的底层类别（见 §4.4 标签表） |
| `real` | "yes"/"no" | ❌ | 是否用了用户真实素材 |
| `start` / `end` | number | ❌ | 时间段（秒），与 `shots` 二选一 |
| `note` | string | ❌ | 用户原话或理由 |

**副作用**：写入记忆（`rea_video/memory.py`），以后同类镜头会提示复核。
`memory.reapply` 在下次 `decompose` 时会把历史纠正**自动并回**新结果。
→ 这意味着**用户的纠错会跨运行生效**，这也让「重跑」更有价值。

### 3.10 `plan_remake` / `list_models` — 复刻方案

| 操作 | 参数 | 枚举 |
|---|---|---|
| `plan_remake` | `out_dir`、`model`（必填） | `mode`: match/ai/shoot；`generate`: ai/all；`strategy`: auto/edit/remix/keyframes/frames/text |
| `list_models` | `category`（可选） | video/image/character |

`model` 的取值来自 `list_models`（能力地图 `~/.rea-video/capabilities/models/`）。
**Octop 侧已有「重新渲染」走 capsule-cinema**，与 `plan_remake` 是两条不同链路，暂不合并。

### 3.11 `get_prefs` / `set_pref` — 偏好

`set_pref` 的 `key` 与取值规则见 §2.4。
**注意 `env_file`**：它让 rea-video 每次启动都读一个 `.env`（VLM 配置）。
桌面端配了 rea-video 后，**VLM 是否可用取决于这个 prefs 或环境变量**，不是 Octop 能控的。

### 3.12 `capabilities` — 环境体检

| 字段 | 含义 |
|---|---|
| `ffmpeg` / `ffprobe` | 是否在 PATH |
| `media_tools` | `require_tools()` 是否通过（比 ffmpeg 更严格的检查） |
| `ocr` | `rapidocr_onnxruntime` 或 `rapidocr` 是否可导入 |
| `asr` | `sherpa_onnx` 是否可导入 |
| `vlm` / `vlm_model` | VLM 是否配置好 |
| `capsule_cinema_root` | capsule-cinema 仓库路径 |
| `python` | Python 版本 |

**实测（本机 `D:\rea-video`）**：`ocr=true`、**`asr=false`**、`vlm=false`。
→ 本机**没装 `.[asr]`**，所以 `breakdown.speech.ok=false`、`speakers.ok=false`，
日志里也**不会**出现 `transcribing speech`。这不是 bug。

---

## 4. `decompose` 的完整参数面（`extra_args` 的取值空间）

### 4.1 全量参数

| 参数 | 类型 | 默认 | 影响流水线哪一段 | 省时效果 |
|---|---|---|---|---|
| `--vlm` / `--no-vlm` | flag | 由 `prefs vlm` 决定 | VLM 逐镜判断 + 整片分析 | 开 VLM 会**更慢**但结论更准 |
| `--no-whole` | flag | 关 | 跳过整片 VLM 分析 | 省 1 次长视频调用 |
| `--no-ocr` | flag | 开 OCR | 跳过**整片 OCR + 字幕/花字时间轴** | 省 30–50 s/分钟（最大项） |
| `--no-packaging` | flag | 开 | 跳过整个包装层（字幕时间轴、花字、贴纸、音效卡点） | 同上，**比 `--no-ocr` 更粗** |
| `--ocr-lang` | zh/en/ja/ko | zh（中文+英文） | OCR 识别模型 | 换语言要重下模型（8–14 MB） |
| `--no-asr` | flag | 开 ASR | 跳过语音转写 | 装了 `.[asr]` 时省 20–40 s |
| `--asr-lang` | auto/bn | auto | ASR 模型 | `bn` 换孟加拉语模型（90 MB） |
| `--no-speakers` | flag | 开说话人分离 | 跳过 pyannote 分段 + 音色向量 | 省 5–15 s |
| `--no-survey` | flag | 开 survey（仅 VLM 时有意义） | 跳过总览+局部细看 | 省 VLM 调用 |
| `--no-stems` | flag | 开 stems | **跳过人声/配乐分离** | 省 40 s（后台并行，不一定缩短总时长） |
| `--no-moments` | flag | 开 | 跳过特殊时刻搜索 | 省 3–5 次 VLM 调用 |
| `--workers` | int | 3 | 并发度（survey/VLM/解码） | 调高可能更快，机器吃不消会变慢 |
| `--max-vlm-shots` | int | 60 | 最多发给 VLM 的调用数 | 镜头多时优先看最拿不准的 |
| `--engine` | str | `prefs engine` 或 `minimax-h3` | 复刻方案按哪个模型规划 | 不影响分析速度 |
| `--meta` | JSON str | — | 平台元数据（音乐作者等） | 不影响速度 |
| `--lang` | zh/en | zh | 报告语言 | **只影响报告文本**，不影响识别结果 |

### 4.2 全局参数（所有子命令都能带）

| 参数 | 说明 |
|---|---|
| `-v` / `--verbose` | 调试日志 + 完整 traceback |
| `--env-file` | 额外的 `.env`（VLM 配置） |
| `--lang`（根级） | CLI 帮助与提示的语言 |

### 4.3 拆解结果落盘契约（`out_dir` 里有什么）

```
<out_dir>/
├── breakdown.json          完整结论（几十万字，勿整读）
├── report.html / report.md 给人看的报告
├── VIDEO.md + video/       拆片包（给模型逐层读，videomd 规范）
├── shots/                  逐镜首尾帧、接触表、元素图、strip
├── frames/                 代码渲染镜头的原尺寸帧与场景（scenes.json）
├── stems/                  original.wav / vocals.wav / music.wav / effects.wav
├── packaging/              subtitles.srt / overlays.ass / timeline.json / 贴纸图
├── sfx/                    音效切片
├── clips/  vlm_cache/      VLM 输入片段与缓存
├── remake/                 复刻方案（intent.yaml / prompts.json / jobs.json …）
└── .cache/                 ← 分步缓存（**待实现**，见 rea-video-step-cache.md）
```

### 4.4 底层类别标签表（`correct_shot.label` 取值）

`live_action`（实拍）、`ai_video`（AI 生成）、`avatar`（数字人）、`cg_3d`（3D 渲染）、
`code_render`（代码渲染）、`screen_capture`（录屏）、`still_motion`（定格动画）、
`static_hold`（静帧）、`anim_2d`（2D 动画）、`stop_motion`（逐格动画）、
`film_footage`（影视素材）、`mixed`（混合）。

---

## 5. 环境变量与配置

### 5.1 环境变量（rea-video 读的全部）

| 变量 | 作用 |
|---|---|
| `REA_VIDEO_HOME` | 数据根（默认 `~/.rea-video`） |
| `REA_VIDEO_MODELS` | 模型缓存目录（默认 `~/.cache/rea-video/models`） |
| `REA_OCR_LANG` | OCR 语言（由 `--ocr-lang` 写入） |
| `REA_ASR_LANG` | ASR 语言（由 `--asr-lang` 写入） |
| `REA_OCR_REC_MODEL` | OCR 识别模型路径（自动下载） |
| `REA_VLM_BASE_URL` / `REA_VLM_API_KEY` / `REA_VLM_MODEL` | 通用 VLM 三件套 |
| `REA_VLM_MEDIA` | VLM 传图还是传视频 |
| `REA_VLM_TIMEOUT` / `REA_VLM_VIDEO_PART` / `REA_VLM_REASONING_EFFORT` | VLM 行为 |
| `GEMINI_API_KEY` | Gemini 直连（不配 REA_VLM_* 时用） |
| `REA_GEMINI_MODEL` | Gemini 模型名 |
| `REA_VIDEO_THREADS` | 模型线程数 |
| `REA_VIDEO_ENGINE_ROUTES` | 引擎路由配置 |
| `CAPSULE_CINEMA_ROOT` / `CAPSULE_CINEMA_PYTHON` | capsule-cinema 仓库与解释器 |
| `REA_CHROME` | `pdf` 子命令用的 Chrome 路径 |

**`.env` 加载顺序**：`--env-file` 指定的文件 → `prefs env_file` → 仓库根 `.env`。
**不读当前目录的 `.env`**（避免在别人的仓库里运行时被劫持配置）。

### 5.2 Octop 侧的外部应用配置

配置落在 **exe 同级 `data/external-apps.json`**（绿色版口径，`strictWindowsGreen`），
不是 `%APPDATA%`。当前机器上的内容：

```json
[
  {
    "id": "preset-rea-video",
    "name": "rea-video",
    "kind": "mcp",
    "path": "D:\\rea-video",
    "command": "D:\\rea-video\\.venv\\Scripts\\python.exe",
    "args": ["scripts/rea_video_mcp.py"],
    "cwd": "D:\\rea-video",
    "description": "逐镜头视频拆解（MCP）",
    "enabled": true
  }
]
```

**预置探测**（`desktop/src/main/external-apps/preset-paths.ts`）：
候选目录 `D:\rea-video` → `C:\rea-video`，解释器只认 `.venv\Scripts\python.exe`。
**探测在 shell 侧做**（renderer 不能碰文件系统），Octop 侧已修过这个坑
（原来配置写 `C:\rea-video`，实际在 D 盘 → 报 `NOT_FOUND`）。

**MCP 会话池**：`manager.sessionFor(entry)` 复用同一个子进程。
**这个修复是必需的** —— 原来每次调用都新起并杀 MCP 进程，
导致 `start_breakdown` 起的后台 job 的监视线程被杀，`exit_code=-1`、进度卡 60%。
修完后 `exit_code=0`、轮询稳定。

---

## 6. Octop 侧待补的调用（建议顺序）

| 优先级 | 操作 | 用途 | 依赖 |
|---|---|---|---|
| **P0** | `get_breakdown` | 拆解完展示结论（现在只有 toast） | 无 |
| **P0** | `probe_video` | 起 job 前校验路径 | 无 |
| **P1** | `list_jobs` / `cancel_job` | 拆解列表 + 取消按钮 | 无 |
| **P1** | `get_pack` / `list_pack` | 结果详情页按主题读 | 无 |
| **P2** | `extra_args` 透传 | 让用户能关 OCR / 改 OCR 语言 / 关 stems | `start_breakdown` 改造 |
| **P2** | `capabilities` 展示 | 「本机未装 ASR」这类提示，避免用户误判 | 无 |
| **P3** | `review_tasks` / `apply_review` | 看图复核闭环（需要能看图的 agent） | UI 工作量大 |
| **P3** | `find_moments` / `correct_shot` / `plan_remake` / `list_models` | 特殊时刻、纠错、复刻方案 | UI 工作量大 |

**注意**：`get_breakdown` 返回的 `shots[]` 是**紧凑列表**（不含几十万字全文），
直接展示没问题，不需要再走 `get_pack`。

---

## 7. 已知坑位速查

| 症状 | 根因 | 处理 |
|---|---|---|
| `NOT_FOUND` 拒绝调用 | 配置路径与实际不符（`C:\` vs `D:\`） | 用 `preset-paths.ts` 的 shell 侧探测；确认 `.venv\Scripts\python.exe` 存在 |
| `progress` 一直 8% | 产物 mtime 早于 `started`（**缓存命中时的必然现象**） | 见 [分步缓存需求 §FR-7](./rea-video-step-cache.md) |
| `exit_code = -1` | MCP 进程被换掉，监视线程死了 | 已修：会话池复用（`sessionFor`） |
| 日志在「separating stems」后停十几秒 | Python stdout **缓冲**，不是卡死 | 看产物 mtime；或用 `python -u` |
| 进度停在 60% 后不动 | 早期版本的固定值 | 已修：真实进度 + 每秒跳动的计时器 |
| `speech.ok=false` / 无 ASR 日志 | **本机没装 `.[asr]`** | `pip install ".[asr]"`（首次下 160 MB） |
| 同一 out_dir 两次跑互相覆盖 | 输出目录按视频名共用 | 换 out_dir，或等分步缓存落地后靠指纹区分 |
| `find_moments` 一直 waiting | 没配 VLM 时要调两次 | 两次都传同样的参数 |
| `apply_review` 没生效 | 答案文件路径不对 | 默认 `<out_dir>/review_answers.json` |

---

## 8. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 初稿：梳理 rea-video 17 个 MCP 操作的全参数面、Octop 已接/未接清单、`decompose` 完整参数与影响范围、已知坑位 |
