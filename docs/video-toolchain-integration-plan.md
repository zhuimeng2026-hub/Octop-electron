> 类型：需求
> 状态：活文档（2026-12-03 建档，含已落地项与待实施项）
> 最新核实：2026-12-03
> 取代关系：无（新文档）

# 视频工具链集成：待实施清单（按类型分档）

> **这份文档要解决什么**：2026-12-03 排查「重新渲染视频」报「工作区必须在胶囊影棚的输出目录内」，
> 顺带查清了 rea-video（拆解）与 capsule-cinema（渲染）之间的**全部交接面**，
> 以及 Octop 作为**统筹层**应该连接哪些东西。
>
> 排查产出了三类结论：**已落地**（本次实现）、**Octop 侧待补**（本仓库可做）、
> **工具侧待补**（另两个仓库，要分别提 issue）。本文把三类分开列，
> 每项都写清**落点文件、判定标准、验收命令**，供逐步实施。
>
> **关联文档**：
> - [session-handoff-2026-12-03-video-toolchain.md](./session-handoff-2026-12-03-video-toolchain.md) —— 本轮排查的会话断点与未提交改动清单（接手先读）
> - [PRD.md §3.2.2](./PRD.md#322-侧栏动作行与外部应用-mcp-入口2026-12-01-补入) —— 产品预期
> - [rea-video-integration-parameters.md](./rea-video-integration-parameters.md) —— rea-video 全参数面（17 个操作）
> - [rea-video-feature-tasks.md](./rea-video-feature-tasks.md) —— rea-video 分步缓存 F1–F8（本文档的姊妹任务书）
> - [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) —— 外部应用接入手册（三段链路的权威）
> - [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md) —— **两工具交接面的细节展开**（三条路线 R1 复刻 / R2 胶囊草稿 / R3 分镜交接、文件契约、executor 三态、11 条坑位、6 项缺口）
> - [video-toolchain-call-placement-analysis.md](./video-toolchain-call-placement-analysis.md) —— 调用位置（各自仓库根）与协议选择（MCP/CLI 各管一段）的核实依据
> - [capsule-preview-checkpoints-progress.md](./capsule-preview-checkpoints-progress.md) —— 预览检查点（审阅分镜 / 单镜试做）的实施进度与落点
> - [design/video-production-workbench/rerender-result-preview.md](./design/video-production-workbench/rerender-result-preview.md) —— 成片预览与验收

---

## 0. 三十秒速查

### 0.1 三个仓库的分工

| 仓库 | 角色 | 管什么 |
|---|---|---|
| **Octop-electron**（本仓库） | **统筹层** | 连接后台与两个 MCP 服务；把后台的模型配置注入工具；把工具的产物呈现给用户 |
| **rea-video**（`D:\rea-video`） | 拆解工具 | 逐镜拆解、产出结论、复刻方案 |
| **capsule-cinema**（`D:\capsule-cinema`） | 渲染工具 | 分镜生成、配音字幕、出片 |

**Octop 的位置**：不自己出片，也不自己拆解。它**编排**——决定调谁、给什么参数、
把结果接回界面。

### 0.2 目录契约（最容易踩的一张表）

| 工具 | 产物 | 硬约束 |
|---|---|---|
| rea-video | `breakdown.json` / `VIDEO.md` / `shots/` / `stems/` | 在**自己的** `out/` 下 |
| capsule-cinema（出片路线） | `storyboard.json` + `work/` + `release/` | 必须在 **`output/` 下**，且**必须有 `storyboard.json`** |
| capsule-cinema（复刻路线） | `remake_brief.md` / `remake.mp4` | 不是可重渲染工作区 |

> **`storyboard.json` 是「可重渲染工作区」的唯一判据。**
> `run_concat.py` 从它读镜头顺序与配音路径；没有它就退不出成片。
> 桌面端 `isCapsuleWorkspace()` 按此判定。

### 0.3 三条交接路线的取舍（已核实，别再试错）

| 路线 | 入口 | 产出 | 能否作为重渲染工作区 |
|---|---|---|---|
| 复刻路线 | `remake_reference.py start` | `remake_brief.md` | ❌ 不产 `storyboard.json` |
| 胶囊草稿 | `to_capsule.py` / `capsule-draft` | `capsules/*.capsule` | ❌ 是配方不是工作区 |
| **分镜路线** | **`produce_video(storyboard_only=true)`** | **`general_video_*` + `storyboard.json`** | ✅ **唯一可用** |

`reference_analysis_path` / `video_analysis_brief` 在**两边都找不到产出方**，是半成品链路，不要指望。

### 0.4 本次已落地（2026-12-03，提交 `fd2a04a0`）

| 项 | 落点 |
|---|---|
| 工作区选择器（只列可重渲染的目录） | `desktop/src/main/video/capsule-workspaces.ts` |
| 拆解 → 渲染交接 | `dashboard/src/api/capHandoff.ts` |
| 模型配置走后台（统筹层注入） | `desktop/src/main/external-apps/runtime-model.ts` |
| 后台出密钥的唯一路由 | `src/octop/api/routers/providers.py` → `GET /api/providers/runtime-model` |

---

## 1. 类型 A：Octop 侧待补（本仓库可独立实施）

> 这些不依赖另外两个仓库的改动，**可以立刻排期**。

### A1（P0）交接的端到端验收

**现状**：交接链路已实现并单测覆盖，但**没有跑通真实 MCP 的完整闭环**——
「拆解 → `produce_video` → 产出工作区 → `reassemble_workspace` → 成片」。

**要做**：一条真机验收脚本，串起完整链路。

| 项 | 内容 |
|---|---|
| 落点 | 新增 `tests/integration/test_video_handoff_e2e.py` 或 `desktop/scripts/` 下的验收脚本 |
| 判定 | `produce_video(storyboard_only)` 产出含 `storyboard.json` 的目录 → 桌面端列举能发现它 → `reassemble_workspace` 返回 `ok: true` |
| 注意 | `reassemble_workspace` 只**重新合成**，不重新生成画面 —— 工作区必须已有 `work/videos/` 里的分镜视频，否则会报「没有找到可拼接的视频文件」 |

**依赖**：A2 完成，否则没有可渲染的工作区。

---

### A2（P0）工作区内容完整性

**现状**：`storyboard_only` 只出分镜，**没有画面**。`reassemble_workspace` 需要 `work/videos/*.mp4`。

**要做**：让交接能产出一个**可直接重渲染**的工作区。

| 候选 | 说明 | 代价 |
|---|---|---|
| 走 `produce_video` 完整出片 | 生成画面+配音+字幕，`release/` 直接有成片 | **付费**，且慢 |
| 补一步「按分镜生成画面」 | 只生成 `work/videos/`，不配音 | 仍付费 |
| 接受「只能重渲染已有工作区」 | 交接只用于**造分镜**，重渲染仍选旧工作区 | 零 |

> **需要拍板**：交接的定位是「造分镜供人改」还是「一条龙出片」。
> 这决定 A2 的做法，也决定 §3.3 要不要做。

> **⚠️ 2026-12-08 补充：这里有个前置问题，比「画面从哪来」更关键。**
> R3 现在只把拆解结论的**一句自然语言**传给影棚
> （`capHandoff.ts` 的 `requirements: input.verdict`），
> 影棚**要靠 LLM 重新猜**每镜几秒、什么景位、切点在哪。
> → **先做 C2（结构化交接），再做 A2**，否则生成出来的画面跟原片节奏对不上，
> 补画面只是把错的分镜填满。
> 详见 [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md) §4.2。

---

### A3（P1）交接失败的原因分类

**现状**：`capHandoff.ts` 会读影棚的 `error` 字段，但**没有分类**。

**实机已知的三种失败**：

| 失败 | 影棚返回 | 用户该看到什么 |
|---|---|---|
| 没配模型 | `规划任务 plan_video_production 未返回有效JSON；原始响应: Connection error.` | 「后台未配置可用模型」+ 去哪配 |
| 模型不可用 | 超时 / 4xx / 5xx | 「模型调用失败」+ 可重试 |
| 参数不合法 | `invalid_argument` 之类 | 「本次要求无法生成分镜」 |

**落点**：`dashboard/src/api/capHandoff.ts`（错误分类）、`zh.json` / `en.json`（文案）。

---

### A4（P1）模型配置缺失时的兜底

**现状**：后台没配 provider 时，`runtime-model` 返回 404，桌面端**静默**不注入，
影棚用自己的本地配置（或干脆失败）。用户看到的是影棚的原始报错。

**要做**：

| 项 | 内容 |
|---|---|
| 桌面端 | 注入失败时**记日志并可查**（现在有 `desktop.log`，但用户看不到） |
| 前端 | 交接失败时若原因是「没配模型」，直接提示去后台「模型」页配置 |

---

### A5（P2）拆解历史列表 — ✅ 已实施（2026-12-03）

**原现状**：`list_jobs` **只有 API 没有 UI**（见 `rea-video-feature-tasks.md` F5）。
用户只能看到「最近一次」。

**已落地**：拆解弹窗顶部加了「拆解历史（N）」折叠面板，列出工具记住的**全部**任务
（按视频名显示），点一条即切回该任务 —— 拉 `get_job` 补全状态、替换 `saved`、
重置结果面板与复刻按钮状态。

| 项 | 内容 |
|---|---|
| 落点 | `dashboard/src/components/VideoBreakdownModal.tsx`（`loadHistory` / `switchToJob` / 折叠面板） |
| 判定 | 弹窗打开即调 `list_jobs`；面板列出所有 job；点击后 `get_job` 被调用且结果面板跟着换 |
| 验收 | `dashboard/src/components/VideoDialogs.test.tsx` —— 6/6 通过 |

**为什么重要**：拆解在**命令行**跑的结果一直都在盘上、也能被工具认出来，但此前前端
只从浏览器本地存储读「最近一次」，所以那些旧任务**完全不可见**。修好后，手动拆解的
任务也能进入「编辑复刻项目」，整条链路才对得上「拆解 → 编辑 → 重渲染」的预期。

> **注意**：与 `rea-video-feature-tasks.md` 的 F5 是同一件事，**不要重复做**。

---

### A6（P2）`correct_shot` / `find_moments` 的入口

**现状**：这两个操作**有副作用**（纠错会写入 rea-video 的记忆，跨运行生效），
`find_moments` 没配 VLM 时要调两次。

**要做**：在拆解结论面板里给「这个镜头判错了」的纠错入口。

**落点**：`dashboard/src/api/reaVideo.ts`（已有 `correctReaVideoShot`？需确认）+
`VideoBreakdownResult.tsx`。

---

### A7（P2）文档状态同步（**低优先但别忘**）

**现状**：以下文档把未实现的链路描述为已完成 —— **文档与实现漂移**：

| 文档 | 漂移处 |
|---|---|
| `docs/PRD.md` §3.2.3「对话修改拆解结果并渲染新版」 | 整节描述的「改动卡 → 确认 → 出片」**尚未实现** |
| `docs/rea-video-integration-parameters.md` §6 | 「Octop 侧待补的调用」清单未随本次更新 |
| `docs/desktop-external-apps-mcp.md` §4.3 | 路径解析一节未提工作区选择器 |

**要做**：标注真实状态，或把这些能力写进本文档的分档清单。

---

### A8（可选）PRD 编号修正

**现状**：`docs/PRD.md` 原先有**两个 §3.2.2**（「侧栏动作行」与「对话修改拆解结果」）。

**状态**：✅ 已修正（2026-12-03）。后者顺延为 §3.2.3，§4 的引用同步更新。

---

## 2. 类型 B：capule-cinema 侧待补（另仓库，需提 issue）

> 落点是 `D:\capsule-cinema`。**先确认它的远端地址**（目前只在本地提交）。

### B1（P0）模型配置的权威来源

**现状**：影棚读 `CREW_MODEL_NAME` / `CREW_API_KEY` / `CREW_BASE_URL`
（`lib/video_workflows/general_video/agents.py` 的 `get_default_model()`），
这些由**桌面端注入**。

**已解决的部分**：Octop 侧注入已实现（`fd2a04a0`）。

**仍需影棚侧确认/改进的**：

| 项 | 现状 | 建议 |
|---|---|---|
| 环境变量名硬编码 | `CREW_*` 是 crewai 时代的名字，与 OpenAI 语义不符 | 影棚侧加别名支持（`OPENAI_BASE_URL` / `OPENAI_API_KEY`）更通用；Octop 侧可同时注入两套 |
| `.env` 覆盖顺序 | `dotenv` 默认不覆盖已有变量 → **注入优先**，符合预期 | 加注释说明这是刻意设计 |
| `env.txt` | 手工模板，**无代码引用**，不会被自动加载 | 影棚侧改名为 `.env.example`，避免被误当生效配置 |

---

### B2（P1）暴露「列举工作区」工具

**现状**：影棚 MCP 有 11 个工具，**没有**「列出 output 下有哪些工作区」。
Octop 侧是自己扫目录实现的（`capsule-workspaces.ts`）。

**要不要做**：Octop 侧扫描已经能用（且能读文件，壳本来就有这个权限）。
但**影棚侧更准** —— 它知道什么算工作区。

**建议**：影棚加 `list_workspaces` 工具，Octop 侧改为优先调它、扫描作为兜底。
好处是影棚改工作区契约时，Octop 不用跟着改。

---

### B3（P1）`reassemble_workspace` 的失败语义细分

**现状**：影棚失败时返回 `ok: false` + `error` 字符串，Octop 只能整句透出。

**建议**：影棚侧把错误分类（参考 rea-video 的 `error.code` 约定：
`invalid_argument` / `not_found` / `unsupported` / `failed` / `timeout` / `internal_error`）。

**收益**：Octop 的 A3 就能做准确的失败分类，不用匹配错误文字。

---

### B4（P2）工作区「可重渲染程度」的判定

**现状**：Octop 侧只判「有没有 `storyboard.json`」。但**有分镜不等于能出片** ——
`reassemble_workspace` 还要 `work/videos/` 里的分镜视频。

**建议**：影棚加一个「这个工作区现在能做什么」的判定（能否重渲染 / 能否仅重配音 / 能否仅重合成）。
Octop 选择器据此给不同的标记，而不是统一标「尚无成片」。

---

### B5（P2）`produce_video` 的分镜产物可被外部读取 —— ✅ 已实施（2026-12-06）

**原现状**：`storyboard.json` 写好了，但 Octop 侧**读不到内容**（只能判断文件在不在）。
交接完只有一个目录路径，用户不知道拿到了什么。

**已落地**：影studio 侧**不需要**加 `read_storyboard` 工具 —— Octop 侧的桌面端
本来就能读本机文件，直接读 `<workspace>/storyboard.json` 即可。

| 项 | 内容 |
|---|---|
| 落点 | `desktop/src/main/video/storyboard.ts`（读 + 解析）、`dashboard/src/components/CapsuleStoryboardPanel.tsx`（展示） |
| 判定 | 交接成功后，拆解弹窗里出现完整镜头表（序号 / 时长 / 内容 / 提示词 / 素材状态） |
| 验收 | `desktop/src/main/video/storyboard.test.ts`（8/8）、`dashboard/src/components/CapsuleStoryboardPanel.test.tsx`（5/5） |

**镜头编号规则**：影studio 的 `find_scene_by_id` 是「有 `index` 按 `index`，没有按
1-based 位置」。Octop 侧 `capsuleSceneId()` 完整复刻了这条规则，否则界面上显示的
编号与 `repair_scene` 认的对不上。

**进度详情**：见 [capsule-preview-checkpoints-progress.md](./capsule-preview-checkpoints-progress.md)。

---

## 3. 类型 C：rea-video 侧待补（另仓库，需提 issue）

> 落点是 `D:\rea-video`。**先确认它的远端地址**。
> 与 `rea-video-feature-tasks.md` 的 F1–F8 **并行**，不要重复。

### C1（P0）`extra_args` 的完整透传

**现状**：`start_breakdown` 已支持 `extra_args`（透传给 `decompose`），
Octop 侧**已在用**（`--no-ocr` / `--no-stems` / `--no-asr` / `--no-packaging` / `--ocr-lang` / `--vlm`）。

**仍缺的**：

| 项 | 说明 |
|---|---|
| `--no-whole` / `--no-survey` / `--no-moments` | 高级选项里没有对应的开关 |
| `--workers` | 并发度可调，机器差的用户需要 |
| `--max-vlm-shots` | 镜头多时优先看最拿不准的 |

---

### C2（P1）拆解结论的结构化交接

**现状**：Octop 交接给影棚时只传了 `summary` 文本（一句人类可读的结论）。

**问题**：影棚拿到的是自然语言，不是结构化的逐镜事实。

**建议**：rea-video 侧加一个「导出给影棚的分镜建议」输出（结构化 JSON：
每镜的时长、景别、节奏、字幕建议），让影棚的 `produce_video` 收到更准的要求。
这比传一句总结靠谱得多。

> **✅ 2026-12-08 补充：不用从零设计，函数已现成。**
> `rea_video/integrations/capsule_cinema.py` 的 `export_capsule_analysis()`
> 已经产出**影棚自己认得**的契约结构
> （`segments[]` / `capsule_recipe` / `content_scope` 等），
> R2 胶囊草稿路线正在用它。
> C2 应改为「**复用并扩展** `export_capsule_analysis()`」，
> 而不是新造一套 JSON。
> 详见 [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md) §4.2 / §7 G1。

---

### C3（P1）`plan_remake` 与影棚工作区的关系

**现状**：`plan_remake` 产出复刻方案，**不落影棚工作区**。
真正的交接在 `build_remake_jobs()`（`rea_video/integrations/capsule_cinema.py:233`）：

```python
run_dir = capsule_root / "output" / f"rea_remake_{slug}_{stamp}"
```

**结论**：复刻作业**本来就落在影棚的 `output/` 下**，天然满足守卫。
但它产出的是复刻产物（`remake.mp4`），**不是 `storyboard.json` 工作区**。

**要做的**：把这两条路线的关系写清楚 —— 是「复刻」还是「重渲染」？
产品上这是两种不同的事：**复刻** = 按原片重做（`remake.mp4`）；
**重渲染** = 改字幕配音后重新合成（`final_video.mp4`）。文档要分清。

> **✅ 2026-12-08 已澄清。**「复刻 vs 重渲染」的关系与三条交接路线
> （R1 复刻 / R2 胶囊草稿 / R3 分镜交接）已写进
> [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md) §0.1 / §0.3。
>
> 补充两点本文没记的：
> - R1 的 `handoff.json`（schema `rea_video.remake_handoff.v1`）确实是影棚的
>   `remake_assembly.load_handoff()` 读的（影棚侧 `lib/src/remake_assembly.py:42`）。
> - R1 的作业**确实落在影棚 `output/` 下**，且影棚 `remake_runner.select_jobs()`
>   会**再校验一遍**输出目录 —— 上面「天然满足守卫」的结论成立。
>
> 另记两处双份定义（改动时两边要同步）：
> `handoff.json` schema 常量在 rea-video `capsule_cinema.py:256` 与
> 影棚 `remake_assembly.py:27` 各写一份；
> `jobs.json` 的 runner 在 rea-video `integrations/run_remake.py` 与
> 影棚 `lib/src/remake_runner.py` 各有一套实现，能力有差异
> （影棚版支持 `task_id` 断点续跑，rea-video 版不支持）。

---

### C4（P2）`review_tasks` / `apply_review` 的看图闭环

**现状**：已接 API，无 UI。

**要做**：agent 读图写 `review_answers.json` → `apply_review` → 结论变准。
`apply_review` 带 `lang` 参数还能**只换报告语言不重跑拆解** —— 这是当前唯一
「不重跑就能换语言」的路径，值得单独暴露。

---

### C5（P2）`find_moments` 的两段式交互

**现状**：没配 VLM 时要**调两次**（第一次返回 `waiting` + 要看的图）。

**要做**：UI 上要能承载「看图 → 回答 → 再调一次」的两段式。
这条在 Octop 侧比 rea-video 侧更需要设计。

---

## 4. 类型 D：待拍板（需要人决定）

| # | 问题 | 候选 | 建议 | 影响 |
|---|---|---|---|---|
| **Q1** | 交接的定位是「造分镜」还是「一条龙出片」？ | (a) 只造分镜；(b) 完整出片 | **(a) 先做 (a)**。出片要付费且慢，先让分镜可改可复用 | A2 |
| **Q2** | 影棚的 `CREW_*` 要不要改名为 OpenAI 语义？ | (a) 保留；(b) 加别名 | **(b) 加别名**，不改原名，向后兼容 | B1 |
| **Q3** | 「列举工作区」归谁做？ | (a) Octop 扫目录；(b) 影棚出工具 | **(b)，(a) 兜底**。影棚知道什么算工作区 | B2 |
| **Q4** | 影棚模型配置是否需要「多模型按用途切换」？ | (a) 单个；(b) 规划/生成/配音分别配 | 先 (a)。用满之前不复杂化 | B1 |
| **Q5** | 密钥出后台的口子要不要限制来源？ | (a) 任何有 `providers` 权限的调用者；(b) 限桌面壳 | 先 (a)，但**记审计日志** | A4 |
| **Q6** | 复刻与重渲染在 UI 上分不分入口？ | (a) 合一个；(b) 分两个 | **(b)**。语义不同，成片位置不同 | C3 |

---

## 5. 实施顺序建议

```
第一批（互不依赖，立刻可做）
  ├─ A1 交接端到端验收      ← 需要 A2 先有可渲染工作区
  ├─ A3 交接失败分类
  ├─ A4 模型配置缺失兜底
  └─ A7 文档状态同步

第二批（需要 A2 的拍板结果）
  ├─ A2 工作区内容完整性   ← Q1 定了才好做
  └─ B4 工作区可重渲染程度判定

第三批（另仓库，需先确认远端）
  ├─ B1 影棚环境变量别名
  ├─ B2 影棚 list_workspaces 工具
  ├─ B3 影棚错误码细分
  └─ C2 rea-video 结构化交接

第四批（体验完善）
  ├─ A5 拆解历史列表
  ├─ A6 纠错入口
  ├─ C1 extra_args 补全
  ├─ C4 看图复核闭环
  └─ C5 find_moments 两段式
```

---

## 6. 已知坑位速查

| 症状 | 根因 | 处理 |
|---|---|---|
| 交接后拿到目录但渲染失败 | `storyboard_only` 只出分镜，**没有 `work/videos/`** | 见 A2 |
| 交接「成功」但目录里没有分镜 | 影棚失败时**仍返回 `workspace_dir`**，只读路径会误判 | 判 `success` 而非路径（已修） |
| 影棚报 `Connection error` | 没配模型 / 模型不可达 | 检查后台「模型」页 |
| 影棚报 `workspace_dir does not exist` | 绕过前端直调 MCP 时，相对路径要带 `output/` 前缀 | 见 `desktop-external-apps-mcp.md` §4.3 |
| 影棚报「没有找到可拼接的视频文件」 | 工作区没有 `storyboard.json`，或分镜视频不在 `work/videos/` | 用工作区选择器，别手填 |
| 选择器列表为空 | 现有 run 目录都是**旧结构**（`release/video.mp4` + `work/tmp/`），没有 `storyboard.json` | 先跑一次完整出片 |
| 改了后台模型，影棚没跟着变 | MCP 会话被复用，**env 在启动时注入** | 重启 MCP 会话（当前：关闭重开对话框不够，需重启壳或等会话重建） |
| `api.minimaxi.com` 与 `api.minimax.io` 混用 | 两个是**不同区域**，key 与区必须匹配 | 国内区用 `api.minimaxi.com` |

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-03 | 建档：2026-12-03 排查「重新渲染视频」工作区报错时查清的两个工具交接面，按「Octop 侧 / capsule-cinema 侧 / rea-video 侧 / 待拍板」分四类列出待实施项，附落点、判定标准与实施顺序 |
| 2026-12-03 | 关联会话断点文档：把本轮实机验证结论、已提交变更与「探针与侧栏导航」未提交改动的取舍/验收清单放到 [session-handoff-2026-12-03-video-toolchain.md](./session-handoff-2026-12-03-video-toolchain.md) |
| 2026-12-08 | 建 [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md)（交接面细节展开：三条路线、文件契约、executor 三态、11 条坑位、6 项缺口）；据此澄清 C3（复刻 vs 重渲染）、给 C2 找到现成函数 `export_capsule_analysis()`、给 A2 补前置条件（先 C2 再 A2） |
