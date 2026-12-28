# 胶囊影棚编辑闭环 · 实施与复核记录（2026-12-10）

> 状态：**实施记录**（一次性记录，2026-12-10）
> 用途：把本轮处理的每件事、落点与验证方式写清楚，供**其他 LLM 复核**。
> 边界：本文只记录**过程与结果**，**行为口径**仍以
> [capsule-editing.md](./design/video-production-workbench/capsule-editing.md)、
> [workspace-inventory.md](./workspace-inventory.md)、[backlog.md](./backlog.md)、
> [todo.md](./todo.md) 为准（docs/README.md §文档维护规范第 1 条：单一权威来源）。

---

## 1. 本轮处理的事（按提出顺序）

| # | 事情 | 结论 | 落点 |
|---|---|---|---|
| 1 | 拆解产物能否被重新渲染模块读取**并直接执行** | 能：交接改递**复刻项目**，带源视频，直接进本地编辑器渲染成片 | PR #59 |
| 2 | PR #59 合并后的 CI | 16/16 全过，无失败项 | — |
| 3 | 影棚 Agent 全能力（方案 B-015 阶段 A–F） | 全部落地 | PR #60 / #61 |
| 4 | docs 目录未完成任务复核 | 4 条待人 + 8 条工程待办 + 若干需求缺口；T-005 已关闭 | PR #62 / #63 |
| 5 | 工作树与分支整理 | 无未合并分支；已合并的 5 棵工作树 + 7 个分支清理完毕 | PR #62 |
| 6 | 截图页面「不像 Agent 驱动、不像影棚完整能力」 | 截图是**本地复刻编辑器**（Agent 只改字幕/配音文案）；已补影棚 Agent 入口 | 本 PR |
| 7 | 影棚的「预览」要明显，必要时满屏；成片要能反复改/重渲/预览 | 满屏预览面板 + 版本列表 + 再渲染一版 | 本 PR |

## 2. 逐条过程与结果

### 2.1 拆解 → 重新渲染：从「能读不能跑」到「能读也能直接执行」

**问题**：交接递的是影棚 `produce_video` 的 `storyboard_only` 工作区——只有分镜表、没有任何分镜视频。
重新渲染的预检按「至少存在一个分镜视频」判定，于是返回 `missingClips` 直接拒绝；而交接提示写着
「可直接开始渲染」。用户照提示走只会撞墙。

**改法**：交接优先递**复刻项目**（`remake-<hash>`，带源视频），它落在影棚 `output/` 树下，
重新渲染弹窗能选到它、预检判 `planningOnly`、主按钮变「编辑复刻项目」、直接进本地编辑器渲染，
**不产生任何付费调用**。影棚分镜表降为兜底。

**落点**：`dashboard/src/api/capHandoff.ts`（`pickBreakdownHandoff`）、
`dashboard/src/components/VideoBreakdownModal.tsx`、`dashboard/src/locales/{zh,en}.json`。
**验证**：PR #59，CI 16/16 通过。

### 2.2 影棚 Agent 全能力（B-015 阶段 A–F）

| 阶段 | 做了什么 | 落点 |
|---|---|---|
| A 能力对齐 | 能力表与音色进两条规划器的提示词；模型提了被关掉的能力时回缺项而不是死提案；改动卡落地前过滤执行不了的改动并写明缺什么 | `desktop/src/main/external-apps/capsule-agent.ts`、`capsule-agent-llm.ts`、`capsule-change-cards.ts` |
| B 覆盖第四种编辑 | 改动卡新增 `video` 字段（镜头运动），采纳后是 `video` 编辑：从该镜头自己的静帧出发重生成片段 | 同上 + `dashboard/src/components/CapsuleChangeCardList.tsx` |
| C 候选/版本/恢复 | 渲染请求 id 由「修订 + 已确认候选」推导（重试复用同一版本，不重新生成）；已确认候选按修订存取；工作区已确认的候选进提示词 | `dashboard/src/components/CapsuleEditDialog.tsx`、`desktop/src/main/external-apps/*` |
| D 逐句校对与区域 | 烧录字幕可标注并指定要擦除的区域（`burned_in` + `erase_rect`）；逐句校对超时段提示；两种整片配音模式互斥 | `dashboard/src/components/CapsuleEditDialog.tsx`、`desktop/src/shared/ipc-contract.ts` |
| E 付费口径 | 卡片带 `paid`/`provider`，界面在**采纳前**显示这一步会调用哪个付费供应商 | `capsule-change-cards.ts` + `CapsuleChangeCardList.tsx` |
| F 评测任务集 | CAP 域 12 条（10 条自动化 + 2 条真机 `live`、`status: planned`） | `docs/eval/tasks/capsule-agent-editing.yaml` |

**验证**：桌面端 40 项、前端 32 项全绿；`desktop tsc --noEmit`、`dashboard tsc -b`、`vite build`、
中英 key 对齐、`run_eval_nightly.py --dry-run --domain CAP` 收集 12 条。

### 2.3 截图页面的身份与补的桥

**核实结论**：截图是 `LocalRemakeEditor`（本地复刻编辑器）。它**是** Agent 驱动的——顶部输入框走
`submit({action:"plan"})` → 本地复刻自己的规划器（`remake-edit-planner.ts`），但它的范围被
PRD §3.2.3 的 v1 切片钉死：**只改字幕与配音文案**（页面上那行蓝框就是这条边界声明）。

**改法**：复刻编辑器在有影棚项目时给出「用影棚的 Agent 编辑这个项目」——打开**同一个项目**的影棚
Agent 编辑页（影棚优先读 `inputs/reference_sheet.json`，复刻项目就在影棚 `output/` 树下，
影棚可以直接编辑它）。影棚未配置时给明确提示，不静默失败。

**落点**：`dashboard/src/components/LocalRemakeEditor.tsx`、`VideoBreakdownModal.tsx`、
`VideoReRenderModal.tsx`、`dashboard/src/components/CapsuleEditDialog.tsx`（复用既有弹窗）。

### 2.4 预览：做成满屏面板，并接上「改 → 渲染 → 预览」闭环

**核实结论**：文档里的「预览」是编辑页的**主预览**（`capsule-editing.md` §编辑页）：
显示原片、关键帧、操作前后图、候选，**浏览源关键帧和候选是不同状态**，存在成片时可切回成片；
生成必须由明确的「生成预览」触发；以前的成片仍可预览。
实现上只有两处零散的预览（复刻编辑器的成片区、影棚弹窗的候选列），成片还落在网格之外，
**没有满屏预览，也没有「再改一版」的入口**。

**改法**（本 PR）：
- 新增 `dashboard/src/components/VideoPreviewOverlay.tsx`：满屏预览面板，黑底、媒体铺满，
  底部是继续这个循环的动作。
- 复刻编辑器的成片区升级为预览面板：满屏预览 / 再渲染一版 / 打开成片，并列出该项目的**版本历史**
  （每轮修改都留一版，用户看得见）。
- 满屏面板里同样能「再渲染一版」和「打开成片」——**看 → 改 → 渲 → 再看**在同一个界面里闭环。

**落点**：`dashboard/src/components/VideoPreviewOverlay.tsx`（新）、
`LocalRemakeEditor.tsx`、`dashboard/src/locales/{zh,en}.json`。
**验证**：前端 vitest 32 项全绿（新增 4 项：满屏预览、再渲染、版本列表、影棚入口）。

### 2.5 docs 未完成任务复核（结论摘要）

**需要人 / 特定环境**（`docs/todo.md`）：T-001 路线 C 实测、T-002 真实微信扫码复验、
T-007 后端 Docker 与 COS 分发（冻结）。**T-005 已关闭**：secret 已更换，`Mirror to CNB` 连续四次
success，GitHub 与 cnb.cool 的 `develop` 同为 `08fb25de`（`git ls-remote` 实测）。

**工程待办**（`docs/backlog.md`，未完成项）：B-001 进行中（缺前端回归用例）、B-003 待实施
（任务集校验 + PR 门禁，CAP 任务集也缺这道校验）、B-004 待实施（rubric 量表 + live 配额，
CAP-011/012 正卡在这里）、B-005 待实施（桌面端会话续期 = PRD R6）、B-006 待实施、B-007 待实施、
B-008 待实施、B-009 待实施、B-010 进行中（new-api 契约仍是占位）、B-012 待实施、B-013 待实施。

**需求文档的实现缺口**：PRD §3.2.3 的「尚未实现」清单（素材库选图 / 本机短片替换 / 后台图生视频 /
镜头重排 / `/chat` 承载形态）、PRD R6、PRD §3.6 本地质检基础图库、eval 的 VPW 域任务集、
README 索引里的 `projects.md` 与 `product-image-batch-import.md` M2、`todo-electron-port.md` 的 P1 组。

**本轮回写**：`capsule-editing.md` 的 E1–E4 改为「部分实现·待真机验证 / 未实现」、
`video-toolchain-integration-plan.md` A7 漂移表、`PRD.md` §3.2.3 状态与影棚侧追加说明、
`todo.md` T-005 关闭、`cnb-openapi.md` 踩坑第 0 条复核结论。

### 2.6 工作树与分支整理

审计（`git cherry` 判内容是否已并入，不靠祖先关系）：7 个本地分支**全部已并入** develop，
无需再合并。清理：5 棵工作树、5 个本地分支、4 个远端分支。台账见
[`workspace-inventory.md`](./workspace-inventory.md)（含清理判据与 junction 踩坑）。

**保留两处**：主工作树上有**不属于本会话**的未提交改动（cnb 发布与 issue bot 那条线）；
另一 Claude 会话仍在用 `.worktrees/octop-video`（其功能分支已合入，等会话关闭再删）。

### 2.7 Agent 编辑助手的用法，与本轮补上的口径

**用户反馈**：在「Agent 编辑助手」里输入「把每个字幕都添加"新系统测试式样"」→ 报
「没能从这句话里看出要改哪几个镜头。」

**核实结论**：面板里是两条**要求不同**的路径。
- **生成提案（只读）**：只针对**一个**镜头。先点选上方的镜头标签（默认第一个），意图针对它说；
  产出**一条**提案 → 「采纳并填写编辑表单」→ 表单补参数 → 「生成预览」→ 勾选候选 → 「应用 N 项已确认修改并渲染」。
- **生成改动卡（只读）**：针对**多个**镜头。意图必须点出镜头（「第二个镜头」「shot 3」）或引用该镜头的原句；
  产出**逐张卡片**，每张单独采纳（影棚的 `preview_edit` 可能付费，因此不提供批量执行入口）。
- 两条路径的**改写文案**都依赖影棚的**规划模型**（中转站）。模型不可用时本地规则只能定位镜头、
  不能改写文案——面板里的「胶囊影棚能力」会显示规划模型是否就绪。

**本轮补的三处**：
1. **「每个／所有／全部／整条」= 全部镜头**：新增 `namesEveryShot()`
   （`desktop/src/main/external-apps/capsule-agent.ts`），影棚改动卡与本地复刻规划器两个匹配器
   都认这类说法（此前只认序数与引用原句，所以「每个字幕」被判为"看不出要改哪几个镜头"）。
2. **报错可操作**：定位不到镜头时给出支持的写法，而不是只说"看不出来"。
3. **面板自述用法**：输入框下方加一行说明两条路径各自的要求（`capsuleAgent.intentHint`）。

**验证**：桌面端 41 项（新增 1 条「每个镜头」用例）、前端 33 项（新增 1 条用法提示用例）。

---

### 2.8 影棚主预览：满屏四态切换

**缺口**：文档的「主预览」要求显示原片、关键帧、操作前后图与候选，**浏览源关键帧和候选是不同状态**，
存在成片时可切回成片；实现上影棚编辑弹窗里只有一列候选，候选与成片分处两处，且没有满屏预览。

**改法**：
- 新增 `dashboard/src/components/CapsulePreviewStage.tsx`：满屏预览台，媒体铺满，顶部是四态切换，
  **没有内容的那一态置灰而不是隐藏**（用户能看出这一格还空着），候选态下可在候选之间切换。
- `CapsuleEditDialog.tsx` 补齐四个数据源：原片（工作区的视频素材）、关键帧（选中镜头的 `image_asset`）、
  候选（该镜头已生成的候选素材）、成片（渲染结果），并在预览列加「满屏预览」进入。

**验证**：新增 `CapsulePreviewStage.test.tsx` 4 条（四态呈现、切换回调、空态置灰、候选列表）；
前端 vitest 5 个文件 37 项全绿；`tsc -b` 我的文件零错误；`vite build` 通过；中英 key 对齐通过。

---

### 2.9 影棚生视频通路核实：HL2.3 经中转站（与 harness 的生视频无关）

**问题**：批量生成分镜视频能不能用 HL2.3（Hailuo 2.3）测？

**核实结论**（完整过程、命令与实测输出见 [capsule-hailuo2.3-gateway-path.md](./capsule-hailuo2.3-gateway-path.md)）：

- 影棚源码在本机下级子目录 `D:/Octop-electron/capsule-cinema`（独立 git 仓；桌面端受管组件清单钉在同一 commit
  `55bf4b8`，即运行时用的就是这份）。Octop 仓 `.gitignore:211` 忽略该目录，两仓各自提交。
- 影棚**自己直连中转站**发视频请求（`lib/local_channels/` 自建 `BaseTool` 子类打 `/v1/videos`），
  **与 Octop 侧 harness 的生视频链路互不相干**；两侧唯一耦合是**凭证注入**
  （`NEW_API_BASE` / `NEW_API_TOKEN`）。
  ⚠️ **2026-12-28 修订**：原「仅当 Octop 当前 provider 为 `newapi` 时注入」已随 commit `988ffa05`
  删除。现为 loopback adaptor 注入回环地址 + 任务级随机票据（`loopback-adaptor.ts:123-124`），
  经后台 `/api/llm/media/*` 转发、归属落到登录用户 `octop_<uid>`。详见
  [capsule-hailuo2.3-gateway-path.md §5.4](./capsule-hailuo2.3-gateway-path.md)。
- **批量分镜生成可以用 HL2.3**：`--video_engine gateway-minimax-hailuo-2.3`，$0.28/条（`-Fast` $0.19），6s 与 10s 同价。
- **改动卡的「镜头运动」今天不行**：`lib/src/editable_media.py:119-125` 硬编码官方 Seedance 适配器，走不到网关。
- 顺带更正 2026-12-04 评审里的 **G-7 / G-9 / G-10**：影棚的适配层在 `lib/local_channels/`（合法包、随仓库提交），
  离线自检 `scripts/check_gateway_video_tools.py` 17 项全过、exit 0；那轮评审看的是 bot 临时工作区里的 `local-channels/` 副本。

**本轮未做任何付费提交**（只做离线自检与配置核对），也未改动影棚仓任何文件。

---

## 3. 复核指引（给其他 LLM）

```bash
# 1. 前端：预览闭环 + 影棚 Agent 入口
cd dashboard && node node_modules/vitest/vitest.mjs run \
  src/components/LocalRemakeEditor.test.tsx src/components/CapsuleEditDialog.test.tsx \
  src/components/CapsuleAgentPanel.test.tsx src/components/CapsuleChangeCardList.test.tsx
# 期望：4 files / 32 tests passed

# 2. 桌面端：能力对齐、代价、候选过滤
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test \
  main/external-apps/capsule-change-cards.test.ts main/external-apps/capsule-agent-llm.test.ts \
  main/external-apps/capsule-agent.test.ts
# 期望：40 tests passed

# 3. 类型与打包
node node_modules/typescript/bin/tsc --noEmit -p desktop/src
cd ../../dashboard && node node_modules/typescript/bin/tsc -b
cd ../../dashboard && node node_modules/vite/bin/vite.js build

# 4. 中英 key 对齐（两侧必须同增同减）
python -m pytest tests/unit/i18n/test_dashboard_locale_keys.py -q

# 5. 评测任务集能被收集
python scripts/run_eval_nightly.py --dry-run --domain CAP   # 期望 12 条
```

**人工复核点（自动测不到）**：
1. 满屏预览面板在真实窗口里的观感（黑底铺满、媒体居中、底部动作可达）。
2. 「再渲染一版」是否真的产生**新版本号**而不是覆盖旧版（桌面端版本模型）。
3. 复刻编辑器 → 影棚 Agent 编辑页的入口，用的是**同一个项目目录**。
4. 影棚未配置时的提示文案是否可行动。

## 4. 已知未完成（下一轮）

- 影棚编辑页的四态满屏预览已补齐（§2.8）；剩下的缺口是**影棚弹窗内联的预览列仍是候选列表**，
  没有把四态也放进弹窗本身（满屏面板已覆盖切换需求）。
- 影棚侧缺 **试听**（v1 MCP 无对应工具）、**擦除效果预览**、**成片与候选并排核对**、
  **时间轴编排**。
- CAP-011 / CAP-012 两条真机任务要人给素材与授权（B-004 的 live 配额口径）。
- E1–E4 的桌面集成验收与两份真实成片未做（需真实影棚与 MiniMax）。
- 影棚分镜表那条路要可一键重渲，仍缺批量生成分镜视频的付费动作（涉及扣费，未替用户决定）。
