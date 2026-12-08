> 类型：需求
> 状态：待实施（派给 CNB bot）
> 最新核实：2026-12-08
> 取代关系：无（新文档）

# 派单规格：rea-video → capsule-cinema 结构化交接（G1）与契约收敛（G3/G4）

> **这份文档要解决什么**：2026-12-08 核实 rea-video（拆解）与 capsule-cinema（渲染）
> 之间的交接面后，确认了两个必须处理的问题：
>
> - **G1（最大缺口）**：Octop 侧交接只把拆解结论的**一句自然语言**传给影棚
>   （`requirements: input.verdict`），影棚要靠 LLM **重新猜**每镜几秒、什么景位、
>   切点在哪 → **分镜跟不上原片节奏**。
> - **G3/G4（契约双份定义）**：`handoff.json` 的 schema 常量与 `jobs.json` 的 runner
>   在两个仓库各有一份实现，能力不对齐（影棚版支持 `task_id` 断点续跑，
>   rea-video 版不支持）→ 付费任务中断后重跑会**重复付费**。
>
> **关联**：
> - [rea-video-capsule-cinema-handoff.md](./rea-video-capsule-cinema-handoff.md) —— 交接面全貌（三条路线、文件契约、坑位）
> - [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md) —— 分档清单（C2 / C3 / A2）
>
> **落点分属三个仓库**，本规格按仓库分节，各节独立可执行。

---

## 0. 三条路线的既有结论（不要重新设计）

| 路线 | 入口 | 交接物 | 产出 | 可否作重渲染工作区 |
|---|---|---|---|---|
| R1 复刻 | `rea-video remake-plan` → `remake-run` → `assemble` | `remake/jobs.json` + `remake/handoff.json` | `remake.mp4` | ❌ |
| R2 胶囊草稿 | `rea-video capsule-draft` | `capsules/*.capsule` | 可复用配方 | ❌ 是配方 |
| R3 分镜交接 | Octop `capHandoff.ts` → `produce_video(storyboard_only)` | 影棚 `output/<run>/` | 新分镜 | ✅ **唯一可用** |

**目录硬约束**：影棚只肯在自己 `output/` 下写东西；
**`storyboard.json` 是「可重渲染工作区」的唯一判据**
（桌面端 `desktop/src/main/video/capsule-workspaces.ts` 按此判定）。

---

## 1. G1：结构化交接（核心）

### 1.1 问题定位（已核实，附代码位置）

Octop 侧 `dashboard/src/api/capHandoff.ts:160` 的 `handoffBreakdownToStudio()`：

```ts
payload: {
  requirements: input.verdict,      // ← 只有一句自然语言
  storyboard_only: true,
  ...
}
```

影棚 `produce_video` 把 `requirements` 原样传给 `run_video.py` 的 `--user_requirements`，
最终进入 `run_general_video_flow(user_requirements=...)`（`lib/video_workflows/general_video/flow.py:1577`），
由 Agno 规划器（LLM）**从零规划分镜**。

→ 影棚拿到的是「混合制作，实拍还是 AI 待确认 81% + 3D 渲染 19%」这类**概述**，
不是逐镜事实。**每镜几秒、景别、机位、切点全靠猜。**

### 1.2 ★ 关键发现：影棚已有「锁定分镜」机制，不用新造

`lib/video_workflows/general_video/flow.py` 里已有一套 **locked storyboard** 机制：

| 位置 | 事实 |
|---|---|
| `flow.py:465-471` | `locked_storyboard_path` 存在时 → `🔒 读取服务器锁定分镜，跳过 Agno 规划器` |
| `flow.py:258-275` | `_load_locked_storyboard()` 校验：必须是存在的 `.json` 文件、≤ 5 MiB（`MAX_LOCKED_STORYBOARD_BYTES`） |
| `flow.py:434` | `'locked_storyboard_path': kwargs.get('storyboard_path') or ''` |
| `run_video.py:533-534` | `if capsule_params.get("storyboard_path"): kwargs["storyboard_path"] = ...` |

**这就是 G1 的现成落点** —— 让 rea-video 产出一份**结构化分镜 JSON**，
经 `storyboard_path` 通道送进影棚，影棚**跳过 LLM 重排**，直接用原片的逐镜事实。

> ⚠️ **当前可达性缺陷（实测）**：`run_video.py` 里 `capsule_params` 的解析
> （`run_video.py:399`）在 `if args.capsule:` 分支**内部**（缩进 8 空格，
> 外层 `if args.capsule:` 缩进 4 空格）。
> → **无 capsule 时 `storyboard_path` 根本进不了 kwargs**。
> 而 R3 走的正是**无 capsule** 的通用路线。
> **所以必须先修这条可达性**，否则结构化交接传不进去。

### 1.3 任务范围

#### A. rea-video 仓：产出结构化分镜 JSON

| # | 内容 | 落点 |
|---|---|---|
| A1 | 新增「导出给影棚的分镜建议」输出：把 `breakdown.json` 的逐镜事实（时长、景别、机位、切点、字幕、音频）导出成**影棚认得的 `storyboard.json` 结构** | 新文件 `rea_video/integrations/storyboard.py` |
| A2 | **复用而不是重造**：影棚的分镜结构契约在 `lib/src/runtime/general_video_crew/` 与 `lib/video_workflows/general_video/flow.py` 的 `_load_locked_storyboard()` 里；先读它，按它的字段产出 | 读 `flow.py:258-360` |
| A3 | CLI 子命令 `rea-video storyboard-export <breakdown.json> -o <out.json>`，落盘到 `<breakdown 同级>/storyboard.json` | `rea_video/cli.py` |
| A4 | 复用既有能力，**不要新写一套转换**：`export_capsule_analysis()`（`rea_video/integrations/capsule_cinema.py:59`）已经产出影棚认得的契约结构（`segments[]` / `capsule_recipe` / `content_scope`），R2 正在用它 | 见 `capsule_cinema.py:59-213` |

> **A4 是本任务最重要的一条**：集成计划的 C2 原本写的是「rea-video 侧加一个导出输出」，
> 但 `export_capsule_analysis()` **已经是**这样的函数，且**影棚自己认得**。
> → 正确做法是**复用并扩展**它，而不是新造一套 JSON 契约。

#### B. capsule-cinema 仓：打通 `storyboard_path` 的无 capsule 可达性

| # | 内容 | 落点 |
|---|---|---|
| B1 | 把 `capsule_params` 的解析与 `storyboard_path` 透传**移到 `if args.capsule:` 之外**，让无 capsule 的通用路线也能收 `storyboard_path` | `scripts/run_video.py:389-407`、`533-534` |
| B2 | 保持向后兼容：有 capsule 时的现有行为**一字不变** | 同上 |
| B3 | `produce_video` MCP 工具新增可选入参 `storyboard_path`，直接透传给 `run_video.py` | `lib/src/mcp_server/tools.py:307`（`produce_video`） |
| B4 | 校验：`storyboard_path` 指向的文件不存在 / 非 `.json` / 超 5 MiB 时，返回**可读的 `invalid_argument`**，不要让流程中途炸 | `lib/src/mcp_server/tools.py` 的 `_invalid_request` 路径 |

#### C. Octop 仓：交接时传结构化分镜而不是一句话

| # | 内容 | 落点 |
|---|---|---|
| C1 | `handoffBreakdownToStudio()` 新增可选入参 `storyboardPath`；有则传 `storyboard_path`，无则保持现状（`requirements` 文本） | `dashboard/src/api/capHandoff.ts:160` |
| C2 | 交接前调 rea-video 的 `storyboard-export` 拿分镜 JSON，落到**影棚能读到的位置** | `dashboard/src/api/reaVideo.ts`（已有 rea-video MCP 调用封装） |
| C3 | ⚠️ **路径必须落在影棚的 `output/` 下**（影棚的输出目录守卫），且是影棚能读到的**绝对路径** | 见 `capsule-remake-project.ts` 的 `output` 处理方式 |
| C4 | 错误处理：分镜导出失败时**降级为现状**（只传文本），不要让整个交接失败 | `capHandoff.ts` |

### 1.4 验收

| # | 用例 | 判定 |
|---|---|---|
| 1 | `rea-video storyboard-export` 对一份真实 `breakdown.json` 执行 | 产出 `storyboard.json`，每镜的 `duration` 与 `breakdown.json` 的 `shots[].duration` **逐条相等** |
| 2 | 影棚 `produce_video(storyboard_path=...)`（**无 capsule**） | 产出工作区的 `storyboard.json` 镜头数与时长与传入的一致，**不是 LLM 重排的结果** |
| 3 | 同上，**有 capsule** | 行为与改动前完全一致（回归） |
| 4 | `storyboard_path` 指向不存在的文件 | 返回 `invalid_argument`，错误文案可读，不抛栈 |
| 5 | Octop 交接（带分镜） | 影棚产出的工作区镜头时长与原片逐镜时长一致 |
| 6 | Octop 交接（分镜导出失败） | 降级为只传文本，交接仍成功 |

---

## 2. G3：handoff schema 双份定义

### 2.1 问题（已核实）

`rea_video.remake_handoff.v1` 这个标识在**两个仓库各写一份**：

| 仓库 | 位置 |
|---|---|
| rea-video | `rea_video/integrations/capsule_cinema.py:256`（`HANDOFF_SCHEMA = "rea_video.remake_handoff.v1"`） |
| capsule-cinema | `lib/src/remake_assembly.py:27`（`HANDOFF_SCHEMA = "rea_video.remake_handoff.v1"`） |

影棚 `lib/src/remake_assembly.py:42` 的 `load_handoff()` 会校验：

```python
raise AssemblyError(f"{path}: unknown handoff schema {data.get('schema')!r}; update rea-video and Capsule Cinema")
```

→ **改版本号漏改一边，跨仓调用直接 `AssemblyError`。**

### 2.2 任务范围

| # | 内容 | 落点 |
|---|---|---|
| D1 | 定一个**版本协商规则**并写进两边代码注释：新增版本时**影棚先兼容旧版本**（接受 `v1` + `v2`），rea-video 后发新版本 | 两边 `HANDOFF_SCHEMA` 附近 |
| D2 | 影棚侧 `load_handoff()` 改成**接受已知版本集合**，未知版本才报错；错误文案里**同时打印两侧的版本常量来源** | `lib/src/remake_assembly.py:42-48` |
| D3 | rea-video 侧写 handoff 时，**把支持的版本写进文件**（如 `schema` 保留 + 新增 `schema_compat`），让消费方能自省 | `rea_video/integrations/capsule_cinema.py:296` |
| D4 | 在两边各加**一个最小单测**：用对方的 schema 串校验，确认不会因版本漂移而误报 | 两边各自的测试目录 |

> ⚠️ **不要试图让两边共享一个 Python 包** —— 两个仓库是独立发行物，
> 跨仓装依赖会破坏「组件可独立更新」的约定。

---

## 3. G4：jobs.json runner 双实现

### 3.1 问题（已核实）

同一份 `remake/jobs.json` 有**两个 runner**：

| 实现 | 位置 | 能力 |
|---|---|---|
| rea-video 版 | `rea_video/integrations/run_remake.py` | ❌ **不支持 `task_id` 断点续跑** |
| 影棚版 | `lib/src/remake_runner.py` | ✅ 支持 `task_id` 断点续跑（`task_fingerprint()` + `resume_task_id`，见 `remake_runner.py:83-86`、`178-182`） |

→ 付费任务中断后用 rea-video 版重跑 → **重复付费**。

### 3.2 任务范围

| # | 内容 | 落点 |
|---|---|---|
| E1 | rea-video 版 runner **补上断点续跑**，与影棚版对齐：`task_fingerprint()` 同算法（引擎 + 参数的 sha256）、`results.json` 里存 `task_id` 与 `task_fingerprint`、命中则传 `resume_task_id` | `rea_video/integrations/run_remake.py` |
| E2 | 引擎工具支持 `on_task_id` 回调时，**任务创建即落盘** `task_id`（影棚版 `keep_task()` 的做法，`remake_runner.py:166-168`），避免崩溃丢失付费结果 | 同上 |
| E3 | 在 rea-video 的 `docs/capsule-cinema.md` 里**明确写出「付费任务请优先用影棚版 runner」**，或改写为「两版能力已对齐」 | `rea-video/docs/capsule-cinema.md` |
| E4 | 两边各加一个**断点续跑一致性测试**：同一份 jobs.json，两个 runner 产出的 `results.json` 键名与 `task_id` 落盘时机一致 | 两边各自测试目录 |

> **E3 是最低成本的止血**：哪怕 E1/E2 暂不做，也必须让文档说清「付费任务用影棚版 runner」。

---

## 4. 执行顺序建议

```
第一批（互不依赖）
  ├─ A1–A4  rea-video：产出结构化分镜 JSON
  ├─ B1–B4  影棚：打通 storyboard_path 无 capsule 可达性
  └─ D1–D4  G3 schema 版本协商

第二批（依赖第一批）
  ├─ C1–C4  Octop：交接传结构化分镜（依赖 A 与 B 都落地）
  └─ E1–E4  G4 runner 对齐

第三批（依赖第二批）
  └─ 端到端验收：拆解 → 结构化分镜 → 影棚工作区 → 分镜时长与原片逐条相等
```

---

## 5. ⚠️ 请开好权限

**需要 bot 具备向目标分支推送代码的权限。**

请确认以下状态：

- 你的工作分支 `<目标分支>` 已合入 develop（合并提交 `<sha>`），
  **新工作请从这个分支起**，并先执行 `git fetch origin && git merge origin/develop`
- 若推新分支，确保具备该分支写权限；**不要直接推 `develop`**
- 推送后在本 issue 下回帖说明**分支名与提交号**，便于复核

---

## 6. 验收总表

| # | 用例 | 判定 |
|---|---|---|
| 1 | `rea-video storyboard-export` | 产出 `storyboard.json`，每镜 `duration` 与 `breakdown.json` 逐条相等 |
| 2 | 影棚 `produce_video(storyboard_path=…)`（无 capsule） | 工作区分镜与传入一致，**非 LLM 重排** |
| 3 | 影棚 `produce_video(storyboard_path=…)`（有 capsule） | 与改动前完全一致（回归） |
| 4 | `storyboard_path` 非法 | 返回 `invalid_argument`，文案可读 |
| 5 | Octop 交接（带分镜） | 工作区镜头时长与原片逐镜一致 |
| 6 | Octop 交接（分镜导出失败） | 降级为只传文本，交接仍成功 |
| 7 | G3：影棚接受已知版本集合 | 未知版本才报错；两边各一个单测 |
| 8 | G4：两个 runner 断点续跑 | `results.json` 键名一致、`task_id` 落盘时机一致 |

**本地只做冒烟**：`tsc --noEmit` / `npx tsc -b`、相关单文件用例、
改动仓库的 lint + typecheck。**全量测试交 `.cnb.yml`，不要在本地跑全量。**

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-08 | 建档：把 G1（结构化交接）与 G3/G4（契约双份定义）拆成三个仓库可独立执行的派单规格；附「锁定分镜」机制的代码定位与「`storyboard_path` 无 capsule 不可达」的实测缺陷 |
