> 类型：需求
> 状态：部分落地（F3–F8 已合并；F1/F2 实施中）—— 见 §0.1
> 最新核实：2026-12-02
> 取代关系：无（新文档）

# 功能需求：rea-video 分步缓存 + Octop 侧调用补齐（交由 CNB 侧实施）

> **这份文档是干什么的**：把「当前会话中确认要做的功能」写成**可直接执行**的需求，
> 交给 CNB 侧（`mengxa.com/Octop-electron`）的智能体实施。
> 它是**执行规格**，不是想法罗列 —— 每一条都有明确的落点文件、验收命令和判定标准。
>
> **需求来源**：2026-12-01 的真机排障会话。用户反馈「同一条视频反复拆解，每次都要 80–120 秒」、
> 「加载旧文件后直接到 60%，又不动了」。排障过程查清了根因，也顺带发现了 Octop 侧 14 个
> rea-video 操作**完全没有入口**（拆解完只有一个成功 toast，用户看不到任何结论）。
>
> **关联文档**：
> - [rea-video-step-cache.md](./rea-video-step-cache.md) —— 分步缓存的**详细技术方案**（本文档是其执行摘要 + 上下文）
> - [rea-video-integration-parameters.md](./rea-video-integration-parameters.md) —— rea-video **全参数面**（本文档 §3 引用它）
> - [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) —— 外部应用接入手册
>
> **代码归属提醒**：
> 缓存能力落在 **rea-video 仓库**（`D:\rea-video`，本地仓库，CNB 侧需先确认它的远端地址）；
> Octop 侧的调用补齐落在 **本仓库**（`mengxa.com/Octop-electron`）。
> 两边都要改，**rea-video 是前置**（Octop 的 P2 功能依赖 rea-video 的 `extra_args` 透传，而那是既有能力）。

---

## 0. 需求总览

| # | 功能 | 仓库 | 优先级 | 规模 |
|---|---|---|---|---|
| **F1** | **分步缓存**：stems / ASR / OCR 各自落盘，重跑按指纹跳过 | rea-video | **P0** | 大（~900 行） |
| **F2** | **进度上报适配缓存**：命中时进度正确跳变，不卡 8% | rea-video | **P0**（F1 的一部分） | 中（~80 行） |
| **F3** | **Octop 展示拆解结论**：接 `get_breakdown` | Octop | **P0** | 小（~150 行） |
| **F4** | **Octop 起 job 前校验**：接 `probe_video` | Octop | **P1** | 小（~60 行） |
| **F5** | **Octop 任务管理**：接 `list_jobs` / `cancel_job` | Octop | **P1** | 中（~200 行） |
| **F6** | **Octop 结果详情页**：接 `list_pack` / `get_pack` | Octop | **P1** | 中（~200 行） |
| **F7** | **Octop 参数透传**：`start_breakdown.extra_args` 开放给用户 | Octop | **P2** | 小（~80 行） |
| **F8** | **Octop 环境体检**：接 `capabilities` 并提示「本机未装 ASR」 | Octop | **P2** | 小（~80 行） |

**建议顺序**：F1+F2（rea-video，一次拿 70% 收益）→ F3（Octop，让功能有可见价值）→ F4/F5/F6 → F7/F8。

### 0.1 落地状态（2026-12-02 核实）

| 项 | 状态 | 落点 |
|---|---|---|
| F1 / F2 | **未开始** | 交 `mengxa.com/rea-video` issue #2，NPC 实施中 |
| F3 | **已合并** | `dashboard/src/components/VideoBreakdownResult.tsx`（+420 行），`buildBreakdownView` 在 `dashboard/src/api/reaVideo.ts` |
| F4 | **已合并** | `probeReaVideo()`，选片即探测，`not_found` / `unsupported` 直接报错 |
| F5 | **部分完成** | `cancel_job` + 运行中「取消拆解」按钮已合并；**`list_jobs` 只有 API，没有历史列表 UI**（见下） |
| F6 | **已合并** | 结论面板内「按主题读拆片包」折叠区（`list_pack` / `get_pack`） |
| F7 | **已合并** | 高级选项：`--no-ocr` / `--no-stems` / `--no-asr` / `--no-packaging` / `--ocr-lang` / `--vlm` |
| F8 | **已合并** | 对话框底部环境状态行 + 「未装 asr、没配 VLM 不是故障」说明 |

合并形态：PR #18 → squash `e0b2a416` → `origin/develop`。

**与本文档的偏差（已确认可接受）**：

1. **主进程放行了 `cancelled`**：`desktop/src/main/index.ts` 的 `reaVideoResult.open` 原来只放行
   `status === "completed"`，取消后就再也打不开已产出的报告。改为 `completed || cancelled`；
   运行中的任务仍然拒绝，路径归属校验（MCP 确认 `out_dir` → `realpath` → 目录一致 → 报告必须等于
   `<out>/report.html`）未动。
2. **F5 的 `list_jobs` 只落到 API 层**：§3.4 的必需项是「运行中可取消」，历史列表属界面新增，
   未扩大范围。如需「历史拆解列表」页，另开一条任务。
3. **验证口径**：`tsc -b`、`desktop tsc --noEmit`、`vite build` 通过；
   `vitest run src/api/reaVideo.test.ts` **31 passed**（原 14 + 新增 17）；ESLint 0 error。
   本地未跑全量，按 §5.3 交 `.cnb.yml`。

**统一约束**：
- 本地**只做冒烟验证**（导入不报错、跑单个相关用例、起服务打一两个接口）；
  **全量测试一律交 CI 门禁**（`.cnb.yml`）。
- 所有改动**实现后立即 commit & push**。
- 不改动识别算法本身（UVR / SenseVoice / OCR 的调用参数一律不动）。

---

## 1. 背景：用户实际遇到了什么

### 1.1 现象与实测数据

从 `D:\rea-video\.mcp_jobs\*.log` 的时间戳还原（同一条 15.07 s 竖版视频、6 个镜头、本机 CPU、**未装 `.[asr]`**）：

| 次 | 总耗时 | 包装层/OCR 段 | 镜头分析段 |
|---|---|---|---|
| 第 1 次 | 116.3 s | 77 s | 37 s |
| 第 2 次 | 99.7 s | 70 s | 27 s |
| 第 3 次 | 81.8 s | 56 s | 23 s |

**三次全是全量重算，零复用。** OCR 段占 68%–69%，是单点最大项。
装了 `.[asr]` 的机器上，ASR + 说话人分离还会再叠 20–40 s。

### 1.2 为什么现在不能复用

rea-video 目前**只有两个已有缓存**，都不够：

| 已有机制 | 键 | 粒度 | 覆盖 |
|---|---|---|---|
| `out/survey/timeline.json` | `_source()`（文件名+时长+分辨率+fps）+ `survey.VERSION` | 整个 survey | 不含 OCR/ASR/stems |
| `out/vlm_cache/` | prompt + 图片内容哈希 | 单次 VLM 调用 | 只省 VLM 调用 |

`packaging.PACKAGING_VERSION = 2` 只是个**版本标记**，不参与任何复用判定。

### 1.3 一个必须一起修的坑

`api._job_progress()`（`rea_video/api.py:552`）的判据是：

```python
if p.is_file() and p.stat().st_mtime >= since - 1.0:
```

**缓存命中时，产物是上次写的（mtime 远早于本次 `started`）→ 这条判据会把进度按在 8% 不动。**
用户已经因为「进度卡住」困惑过一次（早期版本的固定 60%），不能再造第二次。
→ **F2 是 F1 的必做项，不是后续优化。**

---

## 2. F1 + F2：分步缓存（rea-video 仓库）

> 详细技术方案见 [rea-video-step-cache.md](./rea-video-step-cache.md) 的 §3–§7。
> 本节只给**执行要点与验收**。

### 2.1 要做什么（一句话）

把流水线里最贵的三步的**中间结果**落到输出目录下的 `<out>/.cache/steps/`，
重跑时按「视频指纹 + 参数指纹 + 代码版本」判定命中就跳过，未命中的照旧全量跑。

**不碰任何识别算法**，只在步骤边界加一层「查缓存 / 写缓存」。

### 2.2 缓存放哪

```
<out>/.cache/
├── video.json              视频指纹（含 sha256_head，避免每次重读 64 MB）
├── steps/
│   ├── stems.json          步骤条目
│   ├── asr.json            步骤条目 + 台词行
│   ├── asr.turns.json      说话人分离结果
│   ├── ocr.json            步骤条目 + 页索引
│   ├── ocr.chunk_0000.json OCR 分页结果
│   └── state.json          运行期状态（供 api 算进度）
└── README.txt              一行说明：可以安全删除
```

**为什么放输出目录而不是 AppData**：输出目录是已存在的「一次拆解 = 一个目录」单元，
随目录一起删、一起搬、一起备份。写 AppData 会造成「删了输出目录缓存还在」的幽灵命中。

### 2.3 三步各自的键与落盘内容

| 步骤 | 进键的参数 | 落盘 | 命中时跳过什么 |
|---|---|---|---|
| `stems` | UVR 模型名 + effects 模型名 | `stems.json` + 复用 `stems/*.wav` | `extract_stems()` |
| `asr` | `asr_lang`、`voice_src`（stem/mix）、ASR 模型目录名 | `asr.json`（台词行）+ `asr.turns.json`（说话人） | `speech.transcribe()` + `speakers.diarize()` |
| `ocr` | `ocr_lang`、`OCR_FPS`、`MIN_CONF`、`width`、`OCR_MAX` | `ocr.json` + `ocr.chunk_NNNN.json` | `ocr_pass()` |

**代码版本进键**：`STEMS_VERSION=1` / `ASR_VERSION=1` / `OCR_VERSION=1`。
**每次改对应算法必须 bump 版本号**，否则改了算法却拿到旧缓存 —— 这条要写进 `docs/decompose.md` 的纪律段。

### 2.4 OCR 分页：最需要小心的一处

OCR 是最大项，也是**最需要「上次跑到一半也能用」**的。

- 按**时间**切页，每页 30 s（`OCR_CHUNK_S = 30.0`），页号 `i = int(t // 30)`。
- 每页独立落盘 `ocr.chunk_{i:04d}.json`。
- **页边界状态机必须重置**：`ocr_pass` 内部有「与上一帧比对，未变则复用上次结果」的优化
  （`absdiff < 2.0`）。跨页复用时上一帧不可得 →
  **每页第一帧强制真正 OCR 一次**（成本 = 每 30 s 多一帧，可忽略），
  从页内第二帧起恢复比较链。
  ⚠️ **漏了这一条，命中页首会出现「字幕整段丢失」的诡异 bug。**
- `ocr_pass` 的签名要保持向后兼容（新增可选 `pages` / `on_page` 回调，默认行为不变）。
- **只缓存 `ocr_pass` 的 `items + step`**，不缓存整个 `packaging.analyze`：
  后者混着 `_ocr_items`（贵）与 `cues/stickers`（便宜且依赖 `speech.present`），整块缓存粒度太粗。

### 2.5 进度改造（F2，必做）

`decompose` 在每步开始/结束时**原子更新** `<out>/.cache/steps/state.json`：

```json
{"schema": 1, "job_started": 1764..., "phase": "ocr", "progress": 52,
 "steps": {"probe": "done", "stems": "hit", "ocr": "running", "shots": "wait", "asr": "wait", "report": "wait"},
 "detail": {"ocr": {"done": 7, "total": 12}}, "updated": 1764...}
```

`_job_progress()` **优先读 `state.json` 的 `progress`**；读不到（老目录 / 尚未写入）时
**回退**到现有 mtime 阶梯（保持向后兼容，不让老目录报错）。

**权重表**（按 §1.1 实测耗时定，命中时该步权重**立即计入**）：

| 阶段 | 权重 | 说明 |
|---|---|---|
| probe + 切镜 | 5 | 便宜，必跑 |
| 包装层 / OCR | 45 | 最大项；`partial` 时按 `pages_done/pages_expected` 线性折算 |
| 镜头循环 | 30 | 按 `已分析镜头/总镜头` 摊开 |
| stems | 8 | 后台并行，命中则立即 +8 |
| ASR + 说话人 | 7 | 命中则立即 +7 |
| 打包 / 报告 | 5 | 末段 |

> 现有 `_PROGRESS_LADDER` 保留为**兜底**，但以 `state.json` 为准，避免两套数字打架。

### 2.6 失效矩阵（必须写成表驱动单测）

| 变化 | stems | asr | ocr |
|---|---|---|---|
| 视频文件 size / mtime_ns / sha256_head 变 | miss | miss | miss |
| `--lang zh→en`（只影响报告） | **hit** | **hit** | **hit** |
| `--asr-lang zh→en` | hit | **miss** | hit |
| `--ocr-lang zh→en` | hit | hit | **miss** |
| `--no-stems` | skip | 键变 mix → **miss** | hit |
| 升级到 `OCR_VERSION=2` | hit | hit | miss |
| `.cache/` 被删 | miss | miss | miss |

### 2.7 失败语义（硬约束）

| 场景 | 要求 |
|---|---|
| 两个 job 同时跑同一 out_dir | 缓存不保证正确，但**不得损坏**：写用 `tmp + os.replace`（照抄 `vlm.py:256`） |
| 写缓存途中进程被杀 | 留下 `*.part`；下次启动清掉（`glob("*.part").unlink(missing_ok=True)`） |
| 缓存读写异常（磁盘满 / 权限） | **降级为全量运行**，`LOG.warning` 一行，**不得让本来能跑通的拆解失败** |
| 命中后产物不一致（用户手删 `vocals.wav`） | 产物校验失败 → miss → 重算 |
| 未装 `.[asr]` | **不查不写** ASR 缓存，也不写 `asr.json`（避免「没跑过」被误认为「跑过但为空」） |

### 2.8 文件级改动清单（rea-video）

| 文件 | 改动 |
|---|---|
| `rea_video/stepcache.py` | **新建**：`video_fp()`、`step_key()`、`read_step()`、`write_step()`、页读写、`state()`、`clear()` |
| `rea_video/pipeline.py` | 三处调用点包一层；`decompose()` 开头清 `*.part`；写 `breakdown["analysis"]["cache"]` |
| `rea_video/stems.py` | 拆出 `_extract_stems_uncached()`，保留 `extract_stems()` 对外签名不变 |
| `rea_video/speech.py` | `transcribe()` 加 `cache_key: str \| None = None`；命中时不 import sherpa_onnx |
| `rea_video/speakers.py` | `diarize()` 同上 |
| `rea_video/packaging.py` | `ocr_pass()` 加可选 `pages` / `on_page`；**默认行为不变** |
| `rea_video/api.py` | `op_get_job` 加 `cache` 字段；`_job_progress` 优先读 `state.json`；`op_start_breakdown` 支持 `no_cache` 并返回 `cache_dir` |
| `rea_video/cli.py` / `cli_en.py` | `--no-cache`、`cache info`、`cache clear` |
| `docs/decompose.md` / `docs/en/decompose.md` | 输出目录契约加 `.cache/`；写「改算法要 bump 版本号」的纪律 |

### 2.9 验收（rea-video 侧）

**功能用例**（数字对应 [详细方案 §7.1](./rea-video-step-cache.md)）：

| # | 场景 | 期望 |
|---|---|---|
| A1 | 空目录跑第 1 次 | 三步全 miss；三份 `steps/*.json` 生成 |
| A2 | 同参数跑第 2 次 | 三步全 **hit**；日志三行 `cache hit`；`stems/*.wav` mtime **不变** |
| A3 | `--lang en` | 三步全 hit；报告语言为英文 |
| A4 | `--ocr-lang en` | **仅 ocr miss** |
| A5 | `--asr-lang en` | **仅 asr miss** |
| A6 | 复制视频到新路径（内容不变） | 三步全 hit（键不含路径） |
| A7 | 覆盖原视频（size 变） | 三步全 miss |
| A8 | 删 `stems/vocals.wav` 后重跑 | stems miss 并重算；asr 因 stem 缺失也 miss；**ocr 仍 hit** |
| A9 | `--no-cache` | 三步全 miss；`.cache` 不被写入 |
| A10 | 跑到一半 kill 子进程后重跑 | ocr 状态 `partial`；只补剩余页；**命中拼装结果与全量结果的 `text_cues` 必须完全一致** |
| A11 | 未装 `.[asr]` 的机器 | asr 两次都不产生 `asr.json`；不报错 |
| A12 | `rea-video cache clear <out>` | 打印释放字节；`.cache/` 消失；`stems/`、`shots/`、`report.html` 完好 |

**性能目标**：

| 场景 | 基线 | 目标 |
|---|---|---|
| 同视频同参数重跑（15 s / 6 镜） | 82–116 s | **≤ 25 s** |
| 只换报告语言 | 82–116 s | **≤ 30 s** |
| 中途取消后重跑 | 全量 | **≤ 60 s** |
| 首次运行 | 82–116 s | 不得劣化 **> 5%** |

**进度正确性**：

| # | 场景 | 期望 |
|---|---|---|
| P1 | 全命中 | `get_job` 的 `progress` 在 **3 s 内** 从 8 跳到 ≥ 45，全程单调不回退 |
| P2 | OCR miss | OCR 段按 `7/12 → 12/12` 线性前进，不出现「长时间不动」 |
| P3 | 老目录（无 `.cache/`） | 回退 mtime 阶梯，行为与现在一致，不报错 |

**本地只跑冒烟**（全量交 CI）：

```bash
# 单文件用例
.venv/Scripts/python -m pytest tests/test_stepcache.py -q
# 端到端两跑（真实视频）
.venv/Scripts/python -m rea_video.cli decompose <video> -o out/smoke
.venv/Scripts/python -m rea_video.cli decompose <video> -o out/smoke
```

---

## 3. F3–F8：Octop 侧调用补齐（本仓库）

### 3.1 现状

`dashboard/src/api/reaVideo.ts` 只封装了 3 个工具：
`start_breakdown` / `get_job` / `capabilities`。
**其余 14 个操作在 Octop 侧完全没有入口。**

最直接的痛点：**拆解完成后只有一句「成功」toast，用户看不到任何结论。**
`get_breakdown` 返回的 `summary.verdict` + `shots[]` 就是拆解功能的价值本体。

参数细节见 [rea-video-integration-parameters.md](./rea-video-integration-parameters.md)。

### 3.2 F3（P0）拆解结论展示 —— 接 `get_breakdown`

**落点**

| 文件 | 改动 |
|---|---|
| `dashboard/src/api/reaVideo.ts` | 新增 `getReaVideoBreakdown(entry, outDir)`；新增类型 `ReaVideoBreakdown`、`ReaVideoBreakdownShot` |
| `dashboard/src/components/VideoBreakdownModal.tsx` | `completed` 时不直接 `onClose()`，先拉 `get_breakdown`，展示结论面板，再给「查看完整报告」按钮（打开 `artifacts["report.html"]`） |
| `dashboard/src/locales/{zh,en}.json` | 新增 `videoBreakdown.result.*` 系列 key |

**返回结构要点**（已核对 `api._breakdown_view`）：

```
summary.verdict        一句话结论（中文长句）
summary.confidence     整体置信度 0–1
summary.shots          镜头数
summary.production_mix 制作方式占比
shots[]                紧凑列表：id/index/start/end/duration/label/label_zh/
                       confidence/runner_up/decided_by/uncertain/material_origin/overlays[]
low_confidence_shots[] 置信度 < 0.6 的镜头 id
remake_plan            复刻方案（model/units/checks）
artifacts              report.html / VIDEO.md / video 的绝对路径
```

**验收**
- 拆解完成后弹出结论面板：一句 verdict + 逐镜表格（镜头号 / 时间 / 标签 / 置信度 / 叠加层）。
- `label_zh` 为空时回退显示 `label`。
- 置信度 < 0.6 的镜头高亮。
- 「打开报告」能定位到 `artifacts["report.html"]`（用 shell 的文件打开能力，不要在 renderer 里 fs）。
- `get_breakdown` 失败（目录里没 `breakdown.json`）**不能让整个弹窗失败**：降级为「拆解完成，但读不到结论」+ 报告路径。

### 3.3 F4（P1）起 job 前校验 —— 接 `probe_video`

**落点**：`dashboard/src/api/reaVideo.ts` 新增 `probeReaVideo(entry, videoPath)`；
`VideoBreakdownModal.tsx` 的 `handlePickFile` 之后立即探测。

**收益**：拦下「路径写错」「文件不存在」，避免起一个必然失败的 80 秒 job。
**注意**：路径解析基准是 **rea-video 仓库根**，不是 Octop 的 cwd → **一律传绝对路径**。

**验收**：选了不存在的文件时立刻报错，不启动 job。

### 3.4 F5（P1）任务管理 —— 接 `list_jobs` / `cancel_job`

**落点**：`dashboard/src/api/reaVideo.ts` 新增 `listReaVideoJobs(entry)`、`cancelReaVideoJob(entry, jobId)`；
`VideoBreakdownModal.tsx` 加「取消」按钮。

**坑**：`cancel_job` 杀的是子进程，**不保证中间文件完整** → 取消后重跑可能命中半成品。
F1 落地后这个坑自动缓解（部分命中），但 UI 文案要如实说「已取消，已完成的部分会保留」。

**注意**：`get_job` 返回的 `status` 还可能是 `cancelled`，
而 `ReaVideoJobStatus` 类型里**没有这个值** → 现在会落进 `unknown`。
要么补上 `cancelled` 状态，要么在类型里显式忽略。

### 3.5 F6（P1）结果详情页 —— 接 `list_pack` / `get_pack`

**落点**：新增 `listReaVideoPack(entry, outDir)`、`getReaVideoPackFile(entry, outDir, topic)`；
`VideoBreakdownModal.tsx` 或新组件里做「按主题读拆片包」。

**用途**：`breakdown.json` 几十万字不能整读；`list_pack` 给文件清单和大概 token 数，
`get_pack` 按 topic 读（如 `video/timeline.md`、`video/sound.md`）。

### 3.6 F7（P2）参数透传 —— 开放 `extra_args`

**落点**：`dashboard/src/api/reaVideo.ts` 的 `startReaVideoBreakdown` 加 `extraArgs?: string[]`；
`VideoBreakdownModal.tsx` 加一个「高级选项」折叠区。

**建议开放的参数**（完整面见 [参数手册 §4.1](./rea-video-integration-parameters.md)）：

| 参数 | 效果 |
|---|---|
| `--no-ocr` | **省 30–50 s/分钟**（最大项），但没有字幕/花字时间轴 |
| `--no-packaging` | 更粗：整个包装层都跳过 |
| `--no-stems` | 省 40 s（但 ASR 会退回用 mix，质量下降） |
| `--no-asr` | 装了 `.[asr]` 时省 20–40 s |
| `--ocr-lang` | zh/en/ja/ko |
| `--asr-lang` | auto/bn |
| `--workers` | 并发度 |
| `--vlm` / `--no-vlm` | 开 VLM 更准但更慢 |

**验收**：`extra_args` 能透传到 `decompose`；非法参数导致 job 失败时，
`get_job` 的 `error` 能显示出来（而不是只显示「任务失败」）。

### 3.7 F8（P2）环境体检 —— 接 `capabilities`

**落点**：`dashboard/src/api/reaVideo.ts` 的 `getReaVideoCapabilities` 已存在，
但**前端没有任何地方用它** → 在拆解对话框里展示一行环境状态。

**实测（本机 `D:\rea-video`）**：`ocr=true`、**`asr=false`**、`vlm=false`。
→ 本机**没装 `.[asr]`**，所以拆解结果里 `speech.ok=false`、`speakers.ok=false`，
日志里也**不会**出现 `transcribing speech`。**这不是 bug**，需要在 UI 上说清楚。

**验收**：对话框里显示「OCR ✅ / 语音识别 ❌（未安装）/ 多模态模型 ❌（未启用）」。
OCR 或语音识别未安装时，下方分别说明缺失影响，并给出可一键复制的安装命令
`pip install -e ".[ocr,asr]"`（在 rea-video 安装目录执行）；装完点「重新检测」即时刷新状态。
VLM ❌ 只提示配置缺失（上一轮确认的 `REA_VLM_*`），不提示安装。

### 3.8 Octop 侧验收

- 单元测试：`dashboard/src/api/reaVideo.test.ts` 补 F3–F8 的用例（该文件已有 4 个用例的骨架）。
- 冒烟：本地起 dashboard dev server，手动点一次「拆解」，确认结论面板出现。
- **全量测试交 CI**（`.cnb.yml`）。

---

## 4. 实施里程碑

| 里程碑 | 内容 | 仓库 | 验收锚点 |
|---|---|---|---|
| **M1** | `stepcache.py` 全套 + OCR 分页 + `state.json` + `_job_progress` 改造 + `--no-cache` | rea-video | A1/A2/A4/A9/A10、P1–P3 |
| **M2** | `stems.json` / `asr.json` / `asr.turns.json` + `cache info/clear` + `breakdown.analysis.cache` + `get_job.cache` | rea-video | A3/A5/A7/A8/A11/A12 |
| **M3** | Octop 接 `get_breakdown`，拆解完展示结论 | Octop | §3.2 验收 |
| **M4** | Octop 接 `probe_video` / `list_jobs` / `cancel_job` / `list_pack` / `get_pack` | Octop | §3.3–3.5 验收 |
| **M5** | Octop 开放 `extra_args` + 展示 `capabilities` | Octop | §3.6–3.7 验收 |

**工作量估计**：rea-video 约 900 行改动 + 3 份文档同步；Octop 约 850 行。
按「改 pipeline、工作量不小」的预期属实。**建议 M1/M2 两次提交，M1 落地即已拿到 70% 收益。**

---

## 5. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 页边界重置状态机导致字幕整段丢失 | 结果错误（比慢更糟） | 每页首帧强制真 OCR；A10 必须比对「命中拼装」与「全量」的 `text_cues` 完全一致 |
| 缓存键漏参数 | 换参数后拿到错结果 | 失效矩阵写成表驱动单测（§2.6 七行全覆盖） |
| `.cache/` 被打进 `videomd` 包 | 包变大、泄露中间文件 | `videomd` 用固定清单；验收检查 `video/` 与 `VIDEO.md` 不含 `.cache` |
| 缓存让「改了算法却没生效」难察觉 | 排查成本 | 改算法必须 bump `*_VERSION`；写进 `docs/decompose.md` 纪律段 |
| 输出目录共享 | 交叉污染 | `video.json` 含 `sha256_head`，视频一换三步全 miss，天然安全 |
| 缓存写失败 | 拆解整体失败 | §2.7 的降级语义：任何异常都降级为全量运行 |
| Octop 侧改动过大挤占主线 | 交付延后 | M3/M4/M5 各自独立可交付；M3 做完就已经有明显用户价值 |

---

## 6. 开放问题（需要人拍板）

| # | 问题 | 候选 | 建议 |
|---|---|---|---|
| Q1 | 缓存默认开还是默认关？ | (a) 默认开 + `--no-cache`；(b) 默认关 + `--cache` | **(a)**。缓存是纯优化、失败自动降级，默认关等于没人用 |
| Q2 | `.cache/` 还是 `cache/`？ | (a) `.cache/`；(b) `cache/` | **(a)**。Windows 资源管理器默认隐藏点目录，翻产物目录时不被中间文件干扰 |
| Q3 | `OCR_CHUNK_S = 30` 是否合适？ | 10 / 30 / 60 | **30**。10 s 太碎（10 分钟视频 60 个文件），60 s 取消时最多白跑 1 分钟 |
| Q4 | rea-video 仓库推到哪个远端？ | 本地已有 git；CNB 侧需确认 | **实施前先确认** —— 目前只在本地提交（`9c176cb` + `757f7de`），远端未推 |
| Q5 | Octop 要不要显示「复用上次结果」徽标？ | 是 / 否 | **是（P2）**。用户已经对「进度不动」产生过误解，明确告知「在读上次的结果」比沉默更省沟通成本 |
| Q6 | F3 的结论面板放在弹窗里还是独立页面？ | 弹窗内 / 新窗口 / 新路由 | **弹窗内可展开**。拆解是模态流程，独立页面会带来路由与状态同步的额外复杂度 |

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 初稿：把 2026-12-01 排障会话确认的功能拆成 F1–F8，附实测基线、失效矩阵、验收用例、里程碑与工作量估计；交 CNB 侧实施 |
