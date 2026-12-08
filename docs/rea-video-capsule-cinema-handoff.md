> 类型：参考
> 状态：活文档
> 最新核实：2026-12-08
> 取代关系：无（新文档）

# rea-video → capsule-cinema 交接面：拆解结果怎么传给重渲染

> **这份文档要解决什么**：本仓库有两个下级嵌套应用 —— `rea-video`（逐镜拆解）
> 与 `capsule-cinema`（胶囊影 studio，分镜生成 / 配音 / 字幕 / 出片）。
> 典型诉求是：**用 rea-video 拆解一条视频之后，怎么把结论交给 capsule-cinema
> 重新渲染**。
>
> 这个问题实测下来**答案不是一条链路，而是三条**，且三者产物的**语义完全不同**
> —— 选错路线会得到「能跑但不是你要的东西」的结果。
> 本文把三条路线、文件契约、命令序列、Octop 侧接线位置与已知缺口一次写清。
>
> **关联**：
> - [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md) —— 三仓库分工与待实施清单（本文是它的**交接面细节展开**）
> - [rea-video-integration-parameters.md](./rea-video-integration-parameters.md) —— rea-video 17 个 MCP 操作全参数面
> - [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) —— 外部应用接入手册
> - [capsule-cinema-agent-ui-design.md](./capsule-cinema-agent-ui-design.md) —— Agent 驱动 UI 设计（**另一条独立路线**，不覆盖本文交接面）
> - rea-video 仓库 `docs/capsule-cinema.md` / `docs/replicate.md` —— 工具侧的原始对接说明

---

## 0. 三十秒速查

### 0.1 三条路线

| # | 路线 | 入口 | 交接物 | 产出语义 | 可否作「重渲染工作区」 |
|---|---|---|---|---|---|
| **R1** | **复刻（remake）** | `rea-video remake-plan` → `remake-run` → `assemble` | `remake/jobs.json` + `remake/handoff.json` | 按原片**逐镜重做** → `remake.mp4` | ❌ 不是 `storyboard.json` 工作区 |
| **R2** | **胶囊草稿（capsule draft）** | `rea-video capsule-draft` | `capsules/*.capsule` | 把原片**逆向成可复用配方** | ❌ 是配方，不是工作区 |
| **R3** | **分镜交接（storyboard handoff）** | Octop 侧 `handoffBreakdown()` → `produce_video(storyboard_only)` | 影 studio 的 `output/<run>/` 工作区 | **照原片节奏重写一个新分镜** | ✅ **唯一可用** |

### 0.2 一句话回答「怎么传递」

**不是复制文件，而是「让影 studio 按拆解结论重新规划」。**
拆解结论（`breakdown.json`）与渲染契约（`storyboard.json`）是两种语言，
真正的桥是**影 studio 自己的规划器**：

```
rea-video 拆解 ──> breakdown.json（逐镜事实：时长/景别/机位/字幕/转场）
                        │
                        │  ① R1：结构化交接（jobs.json + handoff.json）→ 影 studio 直接执行
                        │  ② R2：逆向成配方（capsule_draft）→ 影 studio 按配方出片
                        │  ③ R3：传一句人类可读结论（verdict）→ 影 studio 重新规划分镜
                        ▼
capsule-cinema output/ 下落地工作区 → 出片
```

### 0.3 三条路线的选用

| 诉求 | 选 |
|---|---|
| 「照这条视频的**结构**做一条新视频」（内容可以换） | **R3** |
| 「照这条视频**逐镜复刻**」（同样的镜头、同样的提示词） | **R1** |
| 「把这条视频变成**可复用模板**，以后每期照它做」 | **R2** |
| 「改字幕/配音后**重新合成**已有工作区」 | 跟拆解无关，用影 studio 的 `reassemble_workspace` |

---

## 1. 三仓库的目录契约（最容易踩的一张表）

| 工具 | 产物 | 硬约束 |
|---|---|---|
| rea-video | `breakdown.json` / `VIDEO.md` / `shots/` / `stems/` / `remake/` | 在**自己的** `out/` 下 |
| capsule-cinema（出片路线） | `storyboard.json` + `work/` + `release/` | 必须在**影 studio 的 `output/` 下**，且**必须有 `storyboard.json`** |
| capsule-cinema（复刻路线） | `remake_brief.md` / `remake.mp4` | 不是可重渲染工作区 |

> **`storyboard.json` 是「可重渲染工作区」的唯一判据。**
> `run_concat.py` 从它读镜头顺序与配音路径；没有它就退不出成片。
> 桌面端 `isCapsuleWorkspace()` 按此判定
> （`desktop/src/main/video/capsule-workspaces.ts`）。

> **影 studio 的输出目录守卫**：影 studio 只肯在自己 `output/` 下写东西。
> R1 因此把作业目录设计成
> `run_dir = capsule_root / "output" / f"rea_remake_{slug}_{stamp}"`
> （`rea_video/integrations/capsule_cinema.py:233`），天然满足守卫；
> 影 studio 侧 `remake_runner.select_jobs()` 会**再校验一遍**，
> 路径不对直接 `JobsError`。

---

## 2. R1 复刻路线（逐镜重做）

### 2.1 命令序列

```bash
CC=/d/Octop-electron/capsule-cinema     # 影 studio 仓库
REA=/d/Octop-electron/rea-video          # 拆解工具仓库

# 1) 拆解（建议开 VLM）
rea-video --env-file $CC/.env decompose ref.mp4 -o out/ref --vlm

# 2) 定复刻方案：选模型、定要换什么 → 产出 intent.yaml + prompts.json
rea-video plan out/ref --model seedance-2.5

# 3) 方案 → 影 studio 任务（写 jobs.json + handoff.json，不调付费模型）
rea-video remake-plan out/ref/breakdown.json --capsule-root $CC

# 4) 先看任务（免费）
rea-video remake-run out/ref/remake/jobs.json --dry-run

# 5) 真正生成（付费）
rea-video remake-run out/ref/remake/jobs.json

# 6) 按原时间线拼回 + 出对比片
rea-video assemble out/ref/breakdown.json out/ref/remake/results.json
```

### 2.2 关键文件契约

| 文件 | 谁写 | 谁读 | 内容 |
|---|---|---|---|
| `<out>/remake/jobs.json` | rea-video `build_remake_jobs()` | 影 studio `remake_runner.run_jobs()` | 生成任务表：每个生成单元一次调用一个任务 |
| `<out>/remake/handoff.json` | rea-video `write_handoff()` | 影 studio `remake_assembly.load_handoff()` | **时间线真相**：逐镜时长、executor、字幕 ASS、贴纸、code 视频 |
| `<out>/remake/results.json` | 影 studio `remake_runner` | rea-video `assemble` | 生成结果：每个单元的产出视频路径 |
| `<out>/remake/refs/` | rea-video `ref_clips()` | 生成时 | 参考片段 / 关键帧（**字幕与画面文字已擦除**） |
| `<out>/remake/overlays_all.ass` | rea-video `write_handoff()` | 影 studio `remake_assembly` | 字幕/花字时间轴 |

`handoff.json` 的 schema 标识是 `rea_video.remake_handoff.v1`
（rea-video 侧 `capsule_cinema.py:256`，影 studio 侧 `remake_assembly.py:27` **双份定义**）。

`handoff.json` 的字段：

```jsonc
{
  "schema": "rea_video.remake_handoff.v1",
  "width": 1080, "height": 1920, "fps": 30, "duration": 15.07,
  "has_audio": true, "engine": "seedance-2.5",
  "shots": [ { "index": 1, "start": 0.0, "end": 2.4, "label": "ai_video",
               "first_frame": "shots/shot_001_first.jpg",
               "local": { "zoom_per_s": 0.02, "pan_px_per_s": 0 },
               "executor": "capsule_cinema",   // 或 keep_original / local_ffmpeg
               "next": "...", "needs": [...] } ],
  "overlays": { "ass": "remake/overlays_all.ass", "stickers": [...] },
  "code_video": "code/remake.mp4"            // 代码渲染镜头，可为 null
}
```

### 2.3 executor 三态

`jobs.json` 里每个镜头/单元都带一个 `executor`：

| executor | 含义 | 谁做 |
|---|---|---|
| `capsule_cinema` | 调视频模型生成 | 影 studio（**付费**） |
| `local_ffmpeg` | 静帧推拉 / 定格，**本地重建** | rea-video 本地 ffmpeg |
| `keep_original` | 保留原片（代码渲染、录屏等） | 不生成，直接用原片 |

> **静态图推拉、静帧不调模型**，`assemble` 用测得的缩放/平移参数在本地重建。

### 2.4 只跑一部分

```bash
rea-video remake-run out/ref/remake/jobs.json --only G2        # 只跑生成单元 G2
rea-video remake-run out/ref/remake/jobs.json --only 2,5      # 只跑含 2、5 镜头的单元
rea-video remake-run out/ref/remake/jobs.json --only shot_002
```

有镜头没生成出视频时，命令**以非 0 退出**，失败详情在 `results.json`。

### 2.5 影 studio 侧的等价入口

影 studio 自带 `scripts/remake_reference.py`，把上面 2–6 步包成一个子命令：

```bash
python $CC/scripts/remake_reference.py prepare <PKG> [--engine E] [--generate ai|all]
python $CC/scripts/remake_reference.py run <PKG>/remake/jobs.json [--dry-run] [--only 2,G3]
python $CC/scripts/remake_reference.py assemble <PKG>
python $CC/scripts/remake_reference.py compare <REF_PKG> <REMAKE>
```

`prepare` 内部就是 `rea-video plan` + `rea-video remake-plan`（**需要 rea-video 在 PATH 上**）。

### 2.6 ⚠️ 已知缺口

| 缺口 | 现状 | 影响 |
|---|---|---|
| **R1 在 Octop 侧没有入口** | Octop 只实现了 R3（`capHandoff.ts`）；R1 只能走命令行 | 用户在 UI 里点不出「复刻」 |
| **handoff schema 双份定义** | rea-video 与影 studio 各写一份字符串常量 | 改版本号要改两个仓库，漏一边就 `AssemblyError` |
| **`jobs.json` 是双实现** | rea-video `integrations/run_remake.py` 与影 studio `lib/src/remake_runner.py` 各有一套 runner | 行为有差异（影 studio 版支持 `task_id` 断点续跑，rea-video 版**不支持**） |

---

## 3. R2 胶囊草稿路线（逆向成配方）

### 3.1 命令

```bash
rea-video capsule-draft out/ref/breakdown.json \
    --capsule-root $CC --capsule-name my_ref_remake
# 加 --write-capsule 才落盘到 capsules/
```

### 3.2 做法

`rea-video capsule-draft` 会用 **capsule-cinema 自己的 Python 环境**运行
`rea_video/integrations/to_capsule.py`（读它的 `.env`），并**不改影 studio 一行代码**：
用 `tool_factory` 钩子把 rea-video 的分析结果注入影 studio 自己的
`run_video_to_capsule()`。

解释器查找顺序：`--python` > `$CAPSULE_CINEMA_PYTHON` > `<capsule-root>/.venv/bin/python`。

产出 `capsule_analysis.json`（`export_capsule_analysis()` 写的中间产物），
结构是影 studio 分析器认得的契约：

```
summary / source_profile / segments[] /
capsule_recipe{structure_rules, copy_rules, visual_rules, audio_rules, motion_rules, quality_rules} /
execution_strategy / content_scope / warnings
```

### 3.3 ⚠️ 脱敏是默认行为（重要）

`export_capsule_analysis()` 默认 `keep_source_text=False`，
因为**胶囊是可复用配方**，不该带原片的口播文案、画面描述或文件路径 ——
这些会指向品牌、人或授权。

| 默认（脱敏） | 加 `--keep-source-text` |
|---|---|
| 画面描述换成「按原片的景别和机位重新设计内容」 | 保留原片描述 |
| `copy` 置空 | 保留字幕文案 |
| `source.path` 不写入 | 写入 |

文案会进 `content_scope.forbidden_reusable_literals`（默认最多 80 条，去重、大小写不敏感）。

### 3.4 语义边界

胶囊是**配方**，不是工作区：
- ❌ 没有 `storyboard.json` → **不能**被「重新渲染」对话框选中
- ✅ 适合「以后每期照这个配方做」

---

## 4. R3 分镜交接路线（Octop 侧已实现，唯一可重渲染）

### 4.1 做法

Octop 作为**统筹层**，不自己出片也不自己拆解，只**编排**：

```
dashboard/src/components/VideoBreakdownModal.tsx
  │  handoffToStudio()  → 传 breakdown 的 verdict 文本
  ▼
dashboard/src/api/capHandoff.ts
  │  handoffBreakdown() → invokeExternalApp(entry.id, {tool: "produce_video", payload})
  ▼
desktop/src/main/external-apps/manager.ts  (MCP 会话池复用)
  ▼ stdio JSON-RPC: tools/call
capsule-cinema MCP server → produce_video(storyboard_only=true)
  ▼
capsule-cinema/output/<run>/  ← 带 storyboard.json 的工作区
  ▼
桌面端工作区选择器发现它 → 重新渲染对话框能选中 → reassemble_workspace
```

关键调用（`dashboard/src/api/capHandoff.ts:160`）：

```ts
invokeExternalApp(entry.id, {
  tool: "produce_video",
  payload: {
    requirements: input.verdict,      // 拆解结论文本
    storyboard_only: true,             // 只出分镜与工作区，零付费
    target_duration: ..., aspect_ratio: ...,
  },
  timeoutMs: 900_000,
});
```

### 4.2 ⚠️ R3 的致命短板：只传一句自然语言

**这是当前整条链路最大的信息损耗点。**

`capHandoff.ts` 传给影 studio 的 `requirements` 只有拆解结论的
**一句人类可读文本**（`saved.job.summary`）。
影 studio 拿到的**不是逐镜结构化事实**，而是「这条视频是混合制作，实拍还是 AI 待确认 81%……」这种概述。

后果：影 studio **要重新规划一遍分镜**，只能靠 LLM 从这句话里猜：
- 每镜几秒 → 猜
- 什么景别、什么机位 → 猜
- 切点在哪 → 猜
- 字幕在哪 → 猜

→ 分镜**不一定跟得上原片节奏**。

这正是 [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md) **C2** 记的待实施项：
「rea-video 侧加一个『导出给影楼的分镜建议』输出（结构化 JSON）」。

> **好消息**：`rea_video/integrations/capsule_cinema.py` 里
> **已经有现成的结构化导出函数** `export_capsule_analysis()`（R2 在用），
> 产出的是影 studio **自己认得**的契约结构。
> C2 不需要从零设计 —— 可以直接复用/扩展它。

### 4.3 ⚠️ R3 的第二个短板：`storyboard_only` 不生成画面

`produce_video(storyboard_only=true)` 只写分镜与工作区，**没有 `work/videos/`**。
而 `reassemble_workspace`（重新合成）需要 `work/videos/*.mp4`，
否则报「没有找到可拼接的视频文件」。

三种解法（对应集成计划的 **A2 / Q1**）：

| 候选 | 说明 | 代价 |
|---|---|---|
| 走 `produce_video` 完整出片 | 生成画面+配音+字幕，`release/` 直接有成片 | **付费**，且慢 |
| 补一步「按分镜生成画面」 | 只生成 `work/videos/`，不配音 | 仍付费 |
| 接受「只能重渲染已有工作区」 | 交接只用于**造分镜**，重渲染仍选旧工作区 | 零 |

> **拍板建议（现状）**：仍按 Q1 的 (a)「先造分镜」。
> 分镜可改可复用，付费出片另走 `produce_video` 完整流程。

### 4.4 判定工作区可用的两处检查

| 位置 | 检查 | 作用 |
|---|---|---|
| `capHandoff.ts:196` | 桌面壳 `bridge.capsuleWorkspaces.check()` | 目录里没有 `storyboard.json` → 报 `WORKSPACE_INCOMPLETE` |
| `capHandoff.ts:186` | `readHandoffOk()` | 影 studio 失败时**仍返回 `workspace_dir`**，只读路径会误判成功 → 必须同时看 `success` |

---

## 5. Octop 侧接线位置速查

| 关注点 | 文件 |
|---|---|
| 交接调用（统筹层） | `dashboard/src/api/capHandoff.ts` |
| 交接 UI 入口 | `dashboard/src/components/VideoBreakdownModal.tsx:583`（`handoffToStudio`） |
| 影 studio MCP 客户端 | `dashboard/src/api/capsuleCinema.ts`（`reassemble_workspace` / `repair_scene`） |
| 桌面壳：工作区发现 | `desktop/src/main/video/capsule-workspaces.ts` |
| 桌面壳：分镜读取 | `desktop/src/main/video/storyboard.ts` |
| 桌面壳：影 studio 客户端 | `desktop/src/main/external-apps/capsule-cinema-client.ts` |
| 桌面壳：复刻项目（走影 studio `remake_reference.py start`） | `desktop/src/main/external-apps/capsule-remake-project.ts` |
| 组件版本锁定 | `desktop/src/main/external-apps/managed-registry.ts`（manifest SHA） |

---

## 6. 已知坑位速查

| 症状 | 根因 | 处理 |
|---|---|---|
| 影 studio 报「工作区必须在胶囊影楼的输出目录内」 | 绕过前端直调 MCP 时，相对路径要带 `output/` 前缀 | 见 `desktop-external-apps-mcp.md` §4.3 |
| 交接「成功」但目录里没有分镜 | 影 studio 失败时**仍返回 `workspace_dir`** | 判 `success` 而非路径（已修，`readHandoffOk`） |
| 影 studio 报「没有找到可拼接的视频文件」 | `storyboard_only` 只出分镜，没有 `work/videos/` | 见 §4.3 / 集成计划 A2 |
| 工作区选择器列表为空 | 现有 run 目录都是**旧结构**（`release/video.mp4` + `work/tmp/`），没有 `storyboard.json` | 先跑一次完整出片 |
| `remake-run` 报「jobs.json 的 capsule_root 与 --capsule-root 不一致」 | `remake-plan` 与 `remake-run` 用了不同的 `--capsule-root` | 两者必须一致 |
| `remake-run` 报「output_dir 不在 …/output 下，拒绝执行」 | jobs.json 里的输出目录跑出了影 studio 的 `output/` | 正常守卫；重新 `remake-plan` |
| 影 studio 报 `Connection error` | 没配模型 / 模型不可达 | 检查后台「模型」页；桌面端会注入 `runtime-model` |
| 改了后台模型，影 studio 没跟着变 | MCP 会话被复用，**env 在启动时注入** | 重启影 studio MCP 会话（需重启壳或等会话重建） |
| 找不到 capsule-cinema 仓库 | `capsule_root` 未设 | `rea-video prefs capsule_root <路径>` 或每次带 `--capsule-root` |
| 影 studio 找不到 rea-video | `remake_reference.py prepare` 依赖 PATH 上的 `rea-video` | 把 rea-video 装到 PATH 或用 `rea-video remake-plan` 直接调 |
| 复刻中断后重跑会重复付费 | rea-video 版 runner **不支持** `task_id` 续跑 | 用影 studio 的 `remake_reference.py run`（支持断点续跑） |

---

## 7. 已知缺口汇总（按优先级）

| # | 缺口 | 类型 | 落点 | 判定标准 |
|---|---|---|---|---|
| **G1** | R3 只传一句自然语言，影 studio 靠猜重排分镜 | Octop | `capHandoff.ts` + rea-video 结构化导出 | 交接产出的 `storyboard.json` 镜头时长与原片逐镜时长**对得上**（可用现有 `compare` 逻辑做差） |
| **G2** | R1（复刻路线）在 Octop 侧无 UI 入口 | Octop | 拆解弹窗 + `capsule-remake-project.ts` | 拆解完成后能一键进入复刻项目 |
| **G3** | `handoff.json` schema 双份定义 | 两侧 | rea-video `capsule_cinema.py:256` + 影 studio `remake_assembly.py:27` | 只改一处不会导致 `AssemblyError` |
| **G4** | `jobs.json` runner 双实现，能力不对齐 | 两侧 | rea-video `run_remake.py` vs 影 studio `remake_runner.py` | 两边行为一致（或明确标注差异） |
| **G5** | R3 产出的工作区无画面，不能直接重渲染 | Octop/影 studio | 集成计划 A2 | 见 §4.3 三选一 |
| **G6** | R2 胶囊草稿在 Octop 侧无入口 | Octop | — | 拆解结果能一键存成胶囊 |

---

## 8. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-08 | 建档：核实 rea-video 与 capsule-cinema 的**全部交接面**，写清三条路线（R1 复刻 / R2 胶囊草稿 / R3 分镜交接）的命令序列、文件契约、executor 三态、Octop 接线位置与 11 条坑位；指出 R3「只传一句自然语言」是当前最大信息损耗点（G1），并登记 6 项缺口 |
