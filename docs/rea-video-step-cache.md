> 类型：需求
> 状态：设计态
> 最新核实：2026-12-01
> 取代关系：无（新文档）；因它而变更的口径见「§9 与既有文档的关系」

# 需求：rea-video 分步缓存（stems / ASR / OCR 各自落盘，重跑按指纹跳过）

> **一句话**：把拆解流水线里最贵的三步（人声分离、语音转写、整片 OCR）的**中间结果落到输出目录**，
> 重跑同一视频时按「视频指纹 + 参数指纹 + 代码版本」判定命中，跳过已完成步骤；
> 未命中的步骤照旧全量跑，因此**不需要**改造既有算法，只需要在步骤边界加一层「查缓存 / 写缓存」。
>
> **这份文档要解决的问题**：用户对同一条视频反复拆解（换报告语言、换 OCR 语言、上一次中途失败、
> 只想重出报告）时，每次都要从零重跑 80–120 秒。当前 rea-video **没有任何跨运行的步骤级复用**，
> 只有 VLM 答案按 prompt+图片哈希缓存（`out/vlm_cache/`）。本需求把复用能力补齐到 stems / ASR / OCR。
>
> 关联：[desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)（外部应用接入手册）、
> [PRD §3.2.1](./PRD.md)、rea-video 仓库 `docs/decompose.md`（输出目录契约）。

---

## 0. 三十秒速查

| 项 | 结论 |
|---|---|
| 要改哪里 | **rea-video 仓库**（`rea_video/pipeline.py`、`stems.py`、`speech.py`、`speakers.py`、`packaging.py`、`api.py`、`cli.py`）；Octop 桌面端**零改动即可生效** |
| 缓存放哪 | 输出目录下的 `<out>/.cache/steps/`，与产物同目录，**不写用户 AppData** |
| 命中判据 | 视频指纹（size + 前 64 MB sha256 + 时长/分辨率/fps）+ 参数指纹（asr_lang / ocr_lang / 模型名）+ `CACHE_SCHEMA` 版本 |
| 最大收益 | 整片 OCR：实测占单次总耗时 **56–77 s**（全流程 82–116 s），命中后直接省掉 |
| 必须连带修的坑 | `api._job_progress` 现在**只认 mtime ≥ started 的产物**，缓存命中时产物是旧的 → 进度会卡在 8%。见 §5.6，**这是本需求的必做项，不是优化** |
| 目标 | 同视频同参数重跑：**≤ 25 s**（本机基线 81–116 s）；只改 `--lang`：≤ 30 s；只改视频：全失效 |
| 不做 | 断点续跑整个 job（进程被杀后从中间接着跑）、逐镜头分析结果缓存、跨机器/跨视频共享缓存 —— 见 §2.2 |

---

## 1. 背景与现状

### 1.1 用户遇到的三个现象

1. **同一条视频跑第二遍，耗时和第一遍一样**（用户原话：「是旧文件不能直接断点处理吗？加载旧文件后，直接到 60%，又不动了」）。
2. **中途失败后重跑，前 60 秒白干**：OCR 已经读完的 22 帧、已经分离好的 `stems/*.wav` 全被覆盖重算。
3. **只改一个参数（报告语言 zh→en）也要全量重跑**，因为报告层依赖 `breakdown.json`，而 `breakdown.json` 依赖全部步骤。

### 1.2 流水线现状（`pipeline.decompose`，1235 行）

```
build_track → detect_shots                    ← 便宜（1–3 s）
survey（可选，VLM）                            ← 已有缓存：out/survey/timeline.json（按 _same_source + VERSION 复用）
analyze_audio（信号级）                        ← 中等
stems（后台线程，与下面并行）                    ← 贵，40 s 量级，无缓存
packaging.analyze → ocr_pass（整片稀疏 OCR）    ← 最贵，实测 56–77 s，无缓存
  └→ build_cues / refine / classify / dense_pass / find_stickers
镜头循环 × N（features / faces / 逐镜 OCR / overlay）  ← 贵，视镜头数 20–40 s，无缓存
VLM pass（可选）                               ← 已有缓存：out/vlm_cache/（prompt+图片哈希）
speakers.diarize + speech.transcribe（ASR）    ← 贵（装了 `.[asr]` 时），无缓存
prosody.measure                                ← 中等
finalize → report.html / report.md / VIDEO.md  ← 便宜，但依赖全局
```

### 1.3 实测基线（同一 15.07 s 竖版视频、6 镜、本机 CPU、未装 `.[asr]`）

取自 `D:\rea-video\.mcp_jobs\*.log` 的时间戳：

| 次 | 总耗时 | packaging/OCR 段（`packaging layer` → `shot_001`） | 镜头分析（`shot_001` → 结束） |
|---|---|---|---|
| 第 1 次 | 116.3 s | 77 s | 37 s |
| 第 2 次 | 99.7 s | 70 s | 27 s |
| 第 3 次 | 81.8 s | 56 s | 23 s |

**结论**：三次全是全量重算（零复用），且 **OCR 是单点最大项**（占 68%–69%）。
装了 `.[asr]` 的机器上，ASR + 说话人分离还会再叠 20–40 s（`0–35 s`、`70 s 之后`各有一段无产物窗口）。

> 说明：上表是同机连续三次的波动，只用于确定收益排序与验收目标，**不作为性能承诺**。

### 1.4 已有缓存只能算半个范式

| 已有机制 | 键 | 粒度 | 可复用性 |
|---|---|---|---|
| `out/survey/timeline.json` | `_source()`（文件名+时长+分辨率+fps）+ `survey.VERSION` | 整个 survey | ✅ 可照抄这套判据 |
| `out/vlm_cache/` | prompt + 图片内容哈希 | 单次 VLM 调用 | ✅ 可照抄原子写（`tmp → replace`） |
| `packaging.PACKAGING_VERSION = 2` | — | 仅写进 `breakdown.packaging.version`，**不参与复用判定** | ⚠️ 只做了版本标记，没有失效动作 |

---

## 2. 目标与非目标

### 2.1 目标（按优先级）

| 编号 | 目标 | 可验证口径 |
|---|---|---|
| G1 | **OCR 结果可复用** | 同视频重跑，日志出现 `cache hit: ocr`，且 `shot_001` 在 15 s 内出现 |
| G2 | **stems 结果可复用** | 日志出现 `cache hit: stems`，且 `stems/*.wav` 的 mtime **不再变** |
| G3 | **ASR 结果可复用** | 日志出现 `cache hit: asr`，`breakdown.speech` 与上次逐字一致 |
| G4 | **参数变化精确失效** | 只改 `--ocr-lang` → 仅 `ocr` miss，`stems/asr` 仍 hit（反之亦然） |
| G5 | **可观测** | `breakdown.analysis.cache` 给出每步 `hit/miss/partial` 与「省下的秒数」；进度百分比在命中时**正确跳变**而不是卡住 |
| G6 | **可关闭** | `--no-cache` 全量跑；`REA_VIDEO_CACHE=off` 等价 |

### 2.2 非目标（本期明确不做）

| 不做的事 | 原因 | 归属 |
|---|---|---|
| **进程被杀后从中间接着跑**（真正的断点续跑） | 需要保存 Python 运行期状态（线程池、numpy 中间量），改造面远大于「分步结果落盘」。分步缓存已经覆盖 90% 的用户痛点：被杀后重跑只重做当前那一步 | 另立需求 |
| **逐镜头分析结果缓存**（`shots/shot_00N_*.jpg` + `features`） | 依赖剪点（survey）与 crop 区域，失效条件多；且与 OCR 命中后已成次大头。作为 P1 扩展 | §10 M4 |
| **跨视频 / 跨机器共享缓存** | 键里含视频 sha；共享需要内容寻址存储 + 清理策略 | 不做 |
| **`analyze_audio` 信号级分析缓存** | 单次 2–5 s，收益/风险比差 | 不做 |
| **改动任何识别算法或模型** | 本需求只加「查/写缓存」，**不碰** UVR / SenseVoice / PaddleOCR 的调用参数 | 硬约束 |

---

## 3. 术语

| 术语 | 定义 |
|---|---|
| **步骤（step）** | 流水线中一个有明确输入、明确落盘产物、可独立重算的单元。本期三个：`stems`、`asr`、`ocr` |
| **步骤指纹（step key）** | 判定「这份缓存还能不能用」的字符串。= hash(视频指纹 + 该步参数 + 该步代码版本) |
| **命中（hit）** | 步骤指纹一致 **且** 声明的落盘产物全部存在且大小 > 0 |
| **部分命中（partial）** | 仅 OCR 适用：分页文件中有一部分有效（上次跑到一半） |
| **视频指纹（video fp）** | `{size, sha256_head(前 64 MB), duration, width, height, fps}`，与 `pipeline._sha256_head` 一致 |

---

## 4. 需求详述

### 4.1 FR-1 缓存目录与布局

缓存**必须**落在输出目录内部（与 `stems/`、`shots/`、`vlm_cache/` 同级），理由：输出目录是已存在的「一次拆解 = 一个目录」单元，随目录一起删、一起搬、一起备份；写 AppData 会造成「删了输出目录缓存还在」的幽灵命中。

```
<out>/
├── stems/                     # 既有产物（original/vocals/music/effects.wav）
├── packaging/                 # 既有产物
├── shots/                     # 既有产物
├── breakdown.json / report.*  # 既有产物
├── vlm_cache/                 # 既有（VLM）
└── .cache/                    # 新增：本需求的全部内容
    ├── video.json             # 视频指纹（含 sha256_head 缓存，避免每次重读 64 MB）
    ├── steps/
    │   ├── stems.json         # 步骤条目：{key, made_at, seconds, model, artifacts[]}
    │   ├── asr.json
    │   ├── asr.turns.json     # 说话人分离结果（turns 数组，供 ASR 复用与 speakers 复用）
    │   ├── ocr.json           # 步骤条目 + 页索引
    │   ├── ocr.chunk_0000.json# OCR 分页结果（见 FR-4）
    │   ├── ocr.chunk_0001.json
    │   └── state.json         # 运行期状态：当前跑到哪一步、各步 hit/run/skip（供 api 算进度）
    └── README.txt             # 一行说明：这是可以安全删除的缓存
```

**硬约束**：

- `.cache/` **不得**被 `videomd` 打包逻辑、`report.html` 渲染、`_artifacts()` 枚举包含（现在 `_artifacts` 用固定名单，天然安全；实现时不要改成 `iterdir`）。
- `.cache/` 总大小需有上限：OCR 分页 JSON 对 10 分钟视频约 5–15 MB，可接受；若超过 `REA_VIDEO_CACHE_MAX_MB`（默认 512）则清理最旧条目并记日志。

### 4.2 FR-2 缓存键与失效

**统一键算法**（新增模块 `rea_video/stepcache.py`）：

```python
# 语义，非最终实现
def step_key(video_fp: dict, step: str, params: dict, schema: int) -> str:
    payload = {"fp": video_fp, "step": step, "params": params, "schema": schema}
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:16]
```

| 步骤 | 参数（进 key） | 代码版本（进 key） |
|---|---|---|
| `stems` | `stems.onnx` 模型名 + `effects` 模型名 | `STEMS_VERSION = 1` |
| `asr` | `asr_lang`（`auto`/`zh`/`en`/`bn`…）、`voice_src` 来源（`vocals_stem` \| `mix`）、SenseVoice/zipformer 模型目录名、`turns` 的 key | `ASR_VERSION = 1` |
| `ocr` | `ocr_lang`、`OCR_FPS`、`MIN_CONF`、`width`（720/1280 由分辨率决定，仍需进 key）、`OCR_MAX` 推出的 `fps` | `OCR_VERSION = 1` |

**失效规则**（全部要写成单测）：

| 变化 | stems | asr | ocr |
|---|---|---|---|
| 视频文件 size / mtime_ns / sha256_head 变 | miss | miss | miss |
| `--lang zh→en`（只影响报告） | **hit** | **hit** | **hit** |
| `--asr-lang zh→en` | hit | **miss** | hit |
| `--ocr-lang zh→en` | hit | hit | **miss** |
| `--no-stems`（本次不跑 stems） | skip（不查不写） | 键变 `mix` → **miss** | hit |
| 升级 rea-video 到 `OCR_VERSION=2` | hit | hit | miss |
| `.cache/` 被删 | miss（重跑并重建） | miss | miss |

**视频指纹的缓存**：`sha256_head` 需读 64 MB（约 0.2–1 s）。`video.json` 记 `{size, mtime_ns, sha256_head}`；若 `size` 与 `mtime_ns` 都没变，直接复用已算的 sha，不再读盘。

### 4.3 FR-3 stems 复用

**改动点**：`stems.extract_stems()` 的**调用方**（`pipeline.decompose` 里的 `run_stems()`），不改 `extract_stems` 本身。

```python
def run_stems() -> dict:
    got = stepcache.reuse(out, "stems", key) or extract_stems_with_write(video, out, key)
    if got.get("ok"):
        refine_with_stems(audio, got["vocals"])   # 永远重跑：便宜（< 0.5 s）且依赖 analyze_audio 的结果
    return got
```

- 命中时**必须**校验 `stems/original.wav`、`vocals.wav`、`music.wav` 存在且 size > 0；任一缺失 → 视为 miss 并重算（防止用户手删产物后拿到空值）。
- `effects.wav` 属可选产物：存在则一并校验，缺失不导致整体 miss（与 `extract_stems` 现有 `fx.get("ok")` 分支一致）。
- 命中时日志：`INFO cache hit: stems (made 3m ago, 41.2s saved)`。
- **`refine_with_stems` 不缓存**：它改写 `audio`（信号级分析的结果），是纯 CPU 的几十毫秒操作，缓存它反而引入「audio 与 stems 不一致」的风险。

### 4.4 FR-4 ASR 复用（含说话人 turns）

**改动点**：`pipeline.decompose` 中 `speakers.diarize` 与 `speech.transcribe` 两处调用。

| 子步骤 | 是否缓存 | 说明 |
|---|---|---|
| `spk.diarize(voice_src)` → `turns` | ✅ 缓存到 `asr.turns.json` | 30 秒级，且 `transcribe(turns=...)` 依赖它 |
| `spk.name_speakers(who, whole_narration)` | ❌ 不缓存 | 依赖 VLM 的 `whole` 文本，每次重算（毫秒级） |
| `spk.write_tracks(...)` | ❌ 不缓存 | 写 wav，秒级；且产物可能被用户删 |
| `speech.transcribe(voice_src, turns=...)` | ✅ 缓存到 `asr.json` | 最贵 |
| `speech.settle(...)` | ❌ 不缓存 | 会改写 `audio.voice`，依赖本次 `analyze_audio`，重算毫秒级 |
| `prosody.measure(...)` | ❌ 不缓存 | 需要 `extract_audio` 解码，但对短音频仅 1–3 s；若后续成为瓶颈再议 |

**关键约束**：

- 缓存的是 `heard` 原始字典（`{ok, engine, language, lines:[{start,end,text,speaker,emotion,event,lang}]}`），**不含** `prosody`（那是后续单独 measure 填的）。写入前把 `prosody` 字段剥掉，避免「旧 prosody 冒充新测量」。
- `speech.available()` 为 `False`（未装 `.[asr]`）时：**不查不写缓存**，也不写 `asr.json`，避免「没跑过」被误认为「跑过但结果为空」。
- `asr` 的 key 必须含 `voice_src` 来源：有 `vocals.wav` 时用 stem，没有时用 mix，两者结果不同。

### 4.5 FR-5 OCR 复用（分页 + 部分命中）

OCR 是最大单项，且**最需要「上次跑到一半也能用」**：用户中途取消，已读的 20 帧不该白读。

**分页设计**：

- 把 `ocr_pass` 的帧序列按**时间**切成页，每页 30 s（`OCR_CHUNK_S = 30.0`），页号 `i = int(t // 30)`。
- 每页独立落盘 `ocr.chunk_{i:04d}.json`，内容：`{page, t0, t1, fps, frames, items[]}`。
- **页边界状态机重置**：`ocr_pass` 内部有「与上一帧比对，未变则复用上次结果」的优化（`absdiff < 2.0`）。跨页复用时上一帧不可得 → **每页第一帧强制真正 OCR 一次**（成本 = 每 30 s 多一帧，可忽略），从页内第二帧起恢复比较链。此条必须写进实现注释，否则命中页首会出现「字幕整段丢失」的诡异 bug。
- 命中判据：页 JSON 的 `fps` 与本次计算出的 `fps` 一致（`fps = min(OCR_FPS, max(0.5, OCR_MAX/duration))`，与 `duration` 挂钩），且 `frames` 与理论帧数一致。
- **部分命中**：`ocr.json` 记 `{pages_expected, pages_done}`；`pages_done < pages_expected` 时状态为 `partial`，只跑缺失页，并**在本次运行中补齐**。
- 拼接：按页号顺序 `items += chunk.items`，与原 `ocr_pass` 返回的序列等价（原实现按帧序 append，页按时间切分后顺序一致）。

**不改的东西**：`ocr_pass` 的识别参数、`MIN_CONF`、`text_style` 测量全部保持原样；`build_cues` / `refine_cue` / `classify_cues` / `dense_pass` / `find_stickers` **每次重跑**（纯 CPU，1–3 s，且依赖 `info` 与 `cuts` 等易变输入）。

**为什么不是「缓存整个 packaging 结果」**：`packaging.analyze` 的产物里混着 `_ocr_items`（贵）与 `cues/stickers`（便宜且依赖 `speech.present`）。整块缓存会让「只改了 OCR 语言以外的参数」也失效，粒度太粗。只缓存 `ocr_pass` 的 `items + step` 是收益/复杂度最优解。

### 4.6 FR-6 可观测性

**日志**（`LOG.info`，供 `get_job` 的 `log_tail` 与排障用）：

```
cache: video fp=3f9a1c2b (reused)
cache hit: stems  (41.2s saved, made 2026-12-01T22:53)
cache miss: ocr   (key changed: ocr_lang zh->en)
cache partial: ocr (7/12 pages, resuming)
```

**`breakdown.analysis.cache`**（随 `breakdown.json` 一起落盘，随 `get_breakdown` 返回）：

```json
{
  "schema": 1,
  "video_fp": "3f9a1c2b",
  "steps": {
    "stems": {"state": "hit",    "key": "a1b2c3d4", "made_at": "2026-12-01T22:53:11", "seconds_saved": 41.2},
    "asr":   {"state": "miss",   "key": "9f8e7d6c", "seconds": 22.4, "reason": "asr_lang zh->en"},
    "ocr":   {"state": "partial","key": "11223344", "pages": [12, 12], "seconds_saved": 51.0}
  },
  "total_seconds_saved": 92.2
}
```

**`op_get_job` 增加 `cache` 字段**（供桌面端展示「已复用上次结果」）：

```json
{"progress": 62, "cache": {"stems": "hit", "asr": "miss", "ocr": "partial"}}
```

`op_start_breakdown` 的返回增加 `"cache_dir": "<out>/.cache"`，便于客户端「清缓存重跑」。

### 4.7 FR-7 进度上报必须适配缓存（**必做，非优化**）

`api._job_progress()` 现有实现（`api.py:552`）只认 `mtime >= started - 1.0` 的产物：

```python
if p.is_file() and p.stat().st_mtime >= since - 1.0:
    progress = max(progress, pct)
```

**缓存命中时产物是上次写的（mtime 远早于本次 started）→ 这条判据会把进度按在 8%，直到该步真正重跑。**
用户会看到「加载旧文件后直接到 60%，又不动了」的翻版：这次是「一直卡在 8%」。

**改造方案**（两者并存，步骤状态优先）：

1. `decompose` 在每步开始/结束时原子更新 `<out>/.cache/steps/state.json`：
   ```json
   {"schema": 1, "job_started": 1764..., "phase": "ocr", "progress": 52,
    "steps": {"probe": "done", "saws": "done", "stems": "hit", "ocr": "running(7/12)", "asr": "wait", "shots": "wait"},
    "updated": 1764...}
   ```
2. `_job_progress()` 优先读 `state.json` 的 `progress`；读不到（老目录 / 尚未写入）时**回退**到现有 mtime 阶梯。
3. 进度权重表（按 §1.3 实测耗时定，命中时该步权重**立即计入**）：

| 阶段 | 权重 | 说明 |
|---|---|---|
| probe + 切镜 | 5 | 便宜，必跑 |
| `packaging` / OCR | 45 | 最大项；`partial` 时按 `pages_done/pages_expected` 线性折算 |
| 镜头循环 | 30 | 按 `已分析镜头/总镜头` 摊开（沿用现有比例逻辑） |
| `stems` | 8 | 后台并行，命中则立即 +8 |
| ASR + 说话人 | 7 | 命中则立即 +7 |
| 打包 / 报告 | 5 | 末段 |

> 现有 `_PROGRESS_LADDER` 保留为兜底，但**权重表以 state.json 为准**，避免两套数字打架。

### 4.8 FR-8 并发、原子性与失败语义

| 场景 | 要求 |
|---|---|
| 同一输出目录被两个 job 同时跑 | 缓存**不保证**正确性，但**不得损坏**：所有写操作用 `tmp + os.replace`（照抄 `vlm.py:256`）；读取时 JSON 解析失败一律**当作 miss**（不抛异常、不让整个拆解失败） |
| 写缓存过程中进程被杀 | 留下 `*.part` 文件；下次启动清掉本目录下的 `*.part`（`glob("*.part").unlink(missing_ok=True)`） |
| 缓存读写异常（磁盘满、权限） | **降级为全量运行**，`LOG.warning` 一行，不改变拆解结果。缓存是纯优化，**任何情况下不得让本来能跑通的拆解失败** |
| 命中后发现产物不一致（用户手删了 `vocals.wav`） | 产物校验失败 → miss → 重算（见 FR-3） |

### 4.9 FR-9 开关与清理

| 接口 | 语义 |
|---|---|
| `decompose --no-cache` | 全程不读不写缓存（但仍更新 `state.json` 供进度用） |
| `REA_VIDEO_CACHE=off` | 同上（供 Octop 的 `external-apps.json` 里注入环境变量用） |
| `rea-video cache info <out_dir>` | 打印每步 `key / made_at / size / state`（中文/英文按 `--lang`） |
| `rea-video cache clear <out_dir>` | 删除 `.cache/`，打印释放字节数；**不动** `stems/`、`shots/` 等产物 |
| `rea-video cache clear <out_dir> --step ocr` | 只清某一步 |

`cache` 子命令必须进 `api.list_operations()` 之外（属 CLI 侧），但 Octop 若需要「清缓存重跑」，通过 `start_breakdown` 的 `no_cache=true` 参数实现（见 §6）。

### 4.10 FR-10 与报告层的关系

- `breakdown.json` **不是**缓存项，每次重写（它是产物，不是中间量）。
- 命中全部三步时的最短路径：probe → 切镜 → 读 stems 摘要 → 读 OCR 页 → 镜头循环（仍全量）→ 读 ASR → finalize。
  即**镜头循环仍是必跑**（本期不做逐镜头缓存，见 §2.2），这是「≤ 25 s」目标的剩余成本。

---

## 5. 数据结构（可直接照此实现）

### 5.1 `<out>/.cache/video.json`

```json
{"schema": 1, "path_name": "xxx.mp4", "size": 26580740, "mtime_ns": 1764560000123456789,
 "sha256_head": "9c1e...", "duration": 15.067, "width": 1080, "height": 1920, "fps": 30.0}
```

> 只存 `path.name`（不存全路径）：与 `survey._source()` 口径一致，输出目录可能被整体搬走。

### 5.2 `<out>/.cache/steps/stems.json`

```json
{"schema": 1, "step": "stems", "key": "a1b2c3d4", "made_at": "2026-12-01T22:53:11+08:00",
 "seconds": 41.2, "model": "UVR-MDX-NET-Inst_HQ_3.onnx", "effects_model": "bandit-v2-multi.onnx",
 "artifacts": ["stems/original.wav", "stems/vocals.wav", "stems/music.wav"],
 "summary": {"ok": true, "level_db": {"mix": -14.1, "vocals": -14.2, "music": -28.9, "effects": -35.1}}}
```

`summary` 存 `extract_stems` 返回值的**可序列化子集**（去掉绝对路径，改为相对路径），命中时直接返回它。

### 5.3 `<out>/.cache/steps/asr.json` / `asr.turns.json`

```json
{"schema": 1, "step": "asr", "key": "9f8e7d6c", "made_at": "...", "seconds": 22.4,
 "engine": "sensevoice-small-int8 (sherpa-onnx)", "language": "zh", "source": "vocals_stem",
 "turns_key": "5566aabb",
 "lines": [{"start": 0.42, "end": 1.88, "text": "我饿了", "lang": "zh", "emotion": "NEUTRAL", "event": null, "speaker": "S1"}]}
```

```json
{"schema": 1, "step": "asr.turns", "key": "5566aabb", "count": 2, "source": "vocals_stem",
 "turns": [{"start": 0.0, "end": 3.2, "speaker": "S1"}]}
```

### 5.4 `<out>/.cache/steps/ocr.json` + `ocr.chunk_NNNN.json`

```json
{"schema": 1, "step": "ocr", "key": "11223344", "made_at": "...", "seconds": 68.5,
 "fps": 1.8, "step_s": 0.5556, "chunk_s": 30.0, "pages_expected": 1, "pages_done": 1}
```

```json
{"schema": 1, "page": 0, "t0": 0.0, "t1": 15.067, "fps": 1.8, "frames": 22,
 "items": [{"t": 0.0, "text": "…", "conf": 0.93, "bbox": [0.1,0.8,0.6,0.06], "angle": 0.0, "style": {"fill_name": "white", "line_h": 0.041}}]}
```

### 5.5 `<out>/.cache/steps/state.json`

```json
{"schema": 1, "job_started": 1764560000.0, "phase": "ocr", "progress": 52,
 "steps": {"probe": "done", "stems": "hit", "ocr": "running", "shots": "wait", "asr": "wait", "report": "wait"},
 "detail": {"ocr": {"done": 7, "total": 12}}, "updated": 1764560030.0}
```

### 5.6 文件级改动清单

| 仓库 | 文件 | 改动 |
|---|---|---|
| rea-video | `rea_video/stepcache.py` | **新建**：`video_fp()`、`step_key()`、`read_step()`、`write_step()`、`page_*`、`state()`、`clear()` |
| rea-video | `rea_video/pipeline.py` | 三处调用点包一层；`decompose()` 开头清 `*.part`；`breakdown["analysis"]["cache"]` |
| rea-video | `rea_video/stems.py` | 拆出 `_extract_stems_uncached()`，保留 `extract_stems()` 对外签名不变（`cli stems` 仍能直接跑） |
| rea-video | `rea_video/speech.py` | `transcribe()` 加 `cache_key: str \| None = None` 参数；命中时直接返回、不 import sherpa_onnx |
| rea-video | `rea_video/speakers.py` | `diarize()` 同上（可选 `cache_key`） |
| rea-video | `rea_video/packaging.py` | `ocr_pass()` 加 `pages: dict[int, list[dict]] \| None` 与 `on_page` 回调，**默认行为不变** |
| rea-video | `rea_video/api.py` | `op_get_job` 加 `cache` 字段；`_job_progress` 优先读 `state.json`；`op_start_breakdown` 支持 `no_cache` 并返回 `cache_dir` |
| rea-video | `rea_video/cli.py` / `cli_en.py` | `--no-cache`、`cache info`、`cache clear` |
| rea-video | `docs/decompose.md` / `docs/en/decompose.md` | 输出目录契约加 `.cache/` |
| Octop | `dashboard/src/api/reaVideo.ts` | **可选**：`ReaVideoJob` 加 `cache?: Record<string,"hit"\|"miss"\|"partial">`；命中时进度条旁显示「复用上次结果」 |
| Octop | `dashboard/src/locales/{zh,en}.json` | 同上的两条 key |

> **Octop 侧不是前置条件**：rea-video 单独升级后桌面端即可获得性能收益，因为进度走的是服务端 `progress` 数字（`reaVideo.ts:374` 已以 `data.progress` 为准）。

---

## 6. MCP 接口契约（rea-video → Octop）

| 操作 | 变更 | 兼容性 |
|---|---|---|
| `start_breakdown` | 新增可选参数 `no_cache: bool = false`；返回新增 `cache_dir` | ✅ 向后兼容（老客户端不传） |
| `get_job` | 返回新增 `cache: {stems, asr, ocr}` | ✅ 新增字段 |
| `get_breakdown` | `breakdown.analysis.cache` 随 `breakdown.json` 透出 | ✅ 新增字段 |
| `cache_info` | **新增操作**（可选）：`{out_dir}` → 各步状态 | ✅ 纯新增 |

---

## 7. 验收标准

### 7.1 功能用例

| # | 前置 | 操作 | 期望 |
|---|---|---|---|
| A1 | 空目录，同视频同参数 | 跑第 1 次 | 三步全 miss；总耗时与基线相当（±10%）；`.cache/steps/{stems,asr,ocr}.json` 均生成 |
| A2 | A1 完成后 | 再跑同参数 | 三步全 **hit**；日志三行 `cache hit`；总耗时 ≤ 25 s；`stems/*.wav` mtime **不变** |
| A3 | A2 | `--lang en` | 三步全 hit；报告语言为英文；总耗时 ≤ 30 s |
| A4 | A2 | `--ocr-lang en` | 仅 `ocr` miss；总耗时介于 A2 与基线之间；`breakdown.analysis.cache.ocr.state == "miss"` |
| A5 | A2 | `--asr-lang en` | 仅 `asr` miss（`stems/ocr` hit） |
| A6 | A2 | 复制视频到新路径（内容不变，size 与 mtime 相同） | 三步全 hit（键不含路径）；`video.json.path_name` 更新 |
| A7 | A2 | 用真实剪辑后的视频覆盖原文件（size 变） | 三步全 miss |
| A8 | A2 | 删除 `stems/vocals.wav` 后重跑 | `stems` miss 并重算；`asr` 因 `vocals_stem` 缺失而 miss；`ocr` 仍 hit |
| A9 | A2 | `--no-cache` | 三步全 miss；`.cache` 不被写入（`stems.json` mtime 不变） |
| A10 | 跑到一半 `kill` 子进程（模拟用户取消） | 再跑同参数 | `ocr` 状态 `partial`（已完成页命中），只补剩余页；日志 `cache partial: ocr (7/12 pages, resuming)` |
| A11 | 未装 `.[asr]` 的机器 | 跑两次 | `asr` 两次都不产生 `asr.json`；不报错；`breakdown.analysis.cache.asr.state == "skipped"` |
| A12 | A2 后 | `rea-video cache clear <out>` | 打印释放字节；`.cache/` 不存在；`stems/`、`shots/`、`report.html` 完好 |

### 7.2 性能目标

| 场景 | 基线 | 目标 |
|---|---|---|
| 同视频同参数重跑（15 s 视频 / 6 镜） | 82–116 s | **≤ 25 s** |
| 同视频只换报告语言 | 82–116 s | **≤ 30 s** |
| 中途取消后重跑（OCR 已过半） | 全量 | **≤ 60 s**（只补剩余页 + 镜头循环） |
| 首次运行 | 82–116 s | **不得劣化超过 5%**（写缓存开销） |

> 数字取自 §1.3 的同机实测；若验收机配置明显不同，按比例换算并在验收记录中注明。

### 7.3 进度正确性

| # | 场景 | 期望 |
|---|---|---|
| P1 | A2（全命中） | `get_job` 的 `progress` 在 **3 s 内** 从 8 跳到 ≥ 45（命中项立即计入），全程单调不回退 |
| P2 | A4（OCR miss） | OCR 段按 `7/12 → 12/12` 线性前进，不出现「长时间不动」 |
| P3 | 老目录（无 `.cache/`） | 回退 mtime 阶梯，行为与现在一致（不报错） |
| P4 | 桌面端 | `VideoBreakdownModal` 进度条与阶段文案正常；无「卡在 8%」；30 分钟超时兜底不触发 |

### 7.4 回归（本地只跑冒烟，全量交 CI）

按项目铁律：**本地不跑全量 pytest**。本需求本地只做：

```bash
# 单文件用例（新增）
.venv/Scripts/python -m pytest tests/test_stepcache.py -q      # 键算法 / 失效矩阵 / 页拼装
# 端到端冒烟（真实视频，A1 → A2 两跑）
.venv/Scripts/python -m rea_video.cli decompose <video> -o out/smoke
.venv/Scripts/python -m rea_video.cli decompose <video> -o out/smoke
```

全量测试由 CI 门禁执行（`.cnb.yml`）。

---

## 8. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 页边界重置状态机导致字幕整段丢失 | 结果错误（比慢更糟） | 每页首帧强制真 OCR（§4.5）；用例 A10 必须比对「命中拼装结果」与「全量结果」的 `text_cues` 完全一致 |
| 缓存键漏参数（如 `width`、`OCR_FPS`） | 换参数后拿到错结果 | 失效矩阵写成表驱动单测（§4.2 的 7 行全覆盖） |
| `.cache/` 被当成产物打进 `videomd` 包 | 包变大、泄露中间文件 | `videomd` 用固定清单；验收用例检查 `video/` 与 `VIDEO.md` 中不含 `.cache` |
| 输出目录共享（同一 `out_dir` 被多个视频复用） | 交叉污染 | `video.json` 含 `sha256_head`，视频一换三步全 miss，天然安全 |
| 缓存让「改了算法却没生效」难以察觉 | 排查成本 | 每次改算法必须 bump 对应 `*_VERSION`；在 `docs/decompose.md` 写明这条纪律 |
| 磁盘占用 | 用户抱怨 | `.cache/` 单目录上限 512 MB + `cache clear` 子命令 |
| Windows 路径/长文件名 | 写失败 | 页文件名固定短名（`ocr.chunk_0000.json`），不含视频名 |

---

## 9. 与既有文档的关系

| 文档 | 关系 |
|---|---|
| rea-video `docs/decompose.md`（输出目录契约） | 本需求给目录新增 `.cache/`，需同步增补一行说明 |
| [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) | 无契约变更；`get_job` 仅新增字段 |
| [PRD.md](./PRD.md) §3.2.1 | 不改变能力范围，只改「重复使用同一素材」的体验；无需改 PRD 口径 |
| `backlog.md` | 实施时把 M1–M4 登记为 P1 条目（含验收命令） |

---

## 10. 实施计划

| 里程碑 | 内容 | 验收锚点 |
|---|---|---|
| **M1**（骨架 + OCR） | `stepcache.py` 全套；`ocr_pass` 分页 + `cache hit/miss/partial` 日志；`state.json` + `_job_progress` 改造 | A1、A2、A4、A10、P1–P3 |
| **M2**（stems + ASR） | `stems.json`、`asr.json`、`asr.turns.json`；`--no-cache` 开关 | A5、A8、A11 |
| **M3**（可观测 + 清理） | `breakdown.analysis.cache`、`get_job.cache`、`cache info/clear`、MCP `no_cache` | A9、A12、§7.3 |
| **M4**（P1 扩展，另立条目） | 逐镜头分析结果缓存（`shots/*_features.json`）；`dense_pass` 页缓存 | 另行定义 |

**工作量估计**（供排期，不含 M4）：`stepcache.py` 新建 ~300 行；pipeline 接入 ~80 行；`packaging.ocr_pass` 分页 ~120 行；`speech/speakers` 签名 ~30 行；`api.py` 进度与字段 ~80 行；CLI ~60 行；单测 ~250 行。**合计约 900 行改动 + 3 个仓库文档同步**，按「改 pipeline、工作量不小」的预期属**中等偏大**，建议分 M1/M2 两次提交，M1 落地即已拿到 70% 收益（OCR 是最大项）。

---

## 11. 开放问题

| # | 问题 | 候选 | 建议 |
|---|---|---|---|
| Q1 | 缓存默认开还是默认关？ | (a) 默认开 + `--no-cache`；(b) 默认关 + `--cache` | **(a)**。理由：缓存是纯优化、失败自动降级，默认关等于没人用；风险由 §4.8 的降级语义兜住 |
| Q2 | `.cache/` 还是 `cache/`（不带点）？ | (a) `.cache/`；(b) `cache/` | **(a)**。Windows 资源管理器默认隐藏点目录，用户手动翻产物目录时不会被中间文件干扰；`vlm_cache/` 沿用旧名为免破坏兼容 |
| Q3 | `OCR_CHUNK_S = 30` 是否合适？ | 10 / 30 / 60 | **30**。10 s 页太碎（10 分钟视频 60 个文件），60 s 页丢失粒度太大（取消时最多白跑 1 分钟） |
| Q4 | 是否同时把 `dense_pass` 一起缓存？ | 是 / 否 | **否（本期）**。`dense_pass` 只对 cues 时段跑，成本随字幕密度线性，实测 < 8 s；等 M4 一起做 |
| Q5 | Octop 桌面端要不要显示「复用上次结果」徽标？ | 是 / 否 | **是（P2）**。用户已经对「进度不动」产生过误解，明确告知「在读上次的结果」比沉默更省沟通成本 |

---

## 12. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-01 | 初稿：基于 rea-video 现有 pipeline 与三次实测日志（116.3 / 99.7 / 81.8 s）编写；确定三步缓存 + 分页 OCR + `state.json` 进度改造 |
