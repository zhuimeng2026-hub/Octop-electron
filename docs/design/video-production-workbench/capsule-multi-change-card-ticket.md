# 影棚多镜头改动卡 · 实施规格

> 类型：规范
> 状态：已实现
> 最新核实：2026-12-10
> **用途**：本仓库内的实施规格。把所有不可推断的决策、接口形状、禁止项都写死，
> 让实施者不必重新推断，也不需要翻会话历史。
>
> **上游口径**：`docs/PRD.md` §3.2.3；复刻项目那条已实现的对照物见
> `desktop/src/main/external-apps/remake-edit-planner.ts`（PR #55 合并）。
>
> 阶段 1（规划器核心）与阶段 2（契约 + 接线）已完成，见 §3.4；阶段 3（Dashboard 接入）
> 与阶段 4（文档与 PR）已完成，见 §5.6 与 §6.1。

---

## 0. 执行约束（先读，违反即返工）

| # | 约束 |
|---|---|
| 0.1 | 仓库 `zhuimeng2026-hub/Octop-electron`，从 `develop`（`fc7dc8dd` 或更新）拉分支 `feat/capsule-change-cards` |
| 0.2 | **禁止直推 `develop`**，**禁止自行合并 PR**。只开 PR，等人确认 |
| 0.3 | **禁止删除任何 git worktree** |
| 0.4 | **禁止修改** `desktop/src/main/external-apps/capsule-agent-llm.ts` 与 `capsule-agent.ts` 的任何导出 |
| 0.5 | **禁止修改** `desktop/src/main/external-apps/remake-edit-planner.ts`（复刻项目那条已上线） |
| 0.6 | **禁止**把 `assets[].path` 或任何本机绝对路径放进发给模型的请求体 |
| 0.7 | 阶段 1、2 完成后**必须停下等确认**，不得连续做完全部阶段 |

---

## 1. 背景

复刻项目已实现「一句话 → 逐镜头 before/after 改动卡」（`remake-edit-planner.ts`）。
本工单要把同类能力扩到**胶囊影棚编辑面板**（`CapsuleAgentPanel.tsx` 这条链）。

影棚与复刻的字段模型**不可调和**，不要试图复用 `remake-edit-planner.ts` 的代码：

| | 复刻项目 | 影棚 |
|---|---|---|
| 改什么 | `caption` / `dialogue` 两个纯文本字段 | 结构化 edit kind（`image_region` / `video` / `voice` / `voice_captions`） |
| 应用动作 | 写回本地草稿 + 本机 ffmpeg 渲染 | 走影棚 MCP `preview_edit`，可能**付费** |
| 字段 | 只有文本 | 含 `rect` / `mode` / `voice_id` / `burned_in` |

**可复用的只有**：`extractJsonObject`（直接 import）与「before 取自项目现状」「model 优先、rules 兜底」两条原则。

---

## 2. 现状事实（实现前已核实，勿凭猜测）

| 事实 | 位置 |
|---|---|
| 影棚规划器 prompt 写死单 edit | `capsule-agent-llm.ts:182` — `"Choose exactly one edit and describe it:"` |
| 输出是单个 JSON 对象 | `capsule-agent-llm.ts:190-192` |
| 归一化只产一个 proposal | `normalizeModelPlan()` at `:243`，返回 `{proposal?, ambiguous?}` |
| 可复用的 JSON 提取器 | `extractJsonObject(text: string): unknown` at `:98` |
| 模型请求方式 | `planCapsuleEditWithModel()` at `:335`：`POST {baseUrl}/chat/completions`，`Authorization: Bearer {apiKey}`，temperature 0.2，max_tokens 2048，默认超时 120000ms |
| 现有规划入口 | `IPC_CHANNELS.capsuleAgentPlan` → handler 在 `main/index.ts` |
| 面板渲染 | `dashboard/src/components/CapsuleAgentPanel.tsx` |

---

## 3. 阶段 1 · 规划器核心（纯逻辑，不碰 IPC/UI）

### 3.1 新建 `desktop/src/main/external-apps/capsule-change-cards.ts`

导出的类型：

```ts
export interface CapsuleChangeShot {
  id: string;        // 与 snapshot.shots[].id 对齐
  label: string;
  caption: string;   // 当前字幕文本
  dialogue: string;  // 当前对白文案
}

export interface CapsuleChangeField {
  field: "caption" | "dialogue" | "image_prompt";
  before: string;    // 必须取自 snapshot，不取模型
  after: string;
}

export interface CapsuleChangeCard {
  shotId: string;
  shotLabel: string;
  changes: CapsuleChangeField[];
  rationale: string;
}

export interface CapsuleChangeCardsResult {
  ok: boolean;
  cards: CapsuleChangeCard[];
  issues: string[];
  source: "model" | "rules";
}
```

导出的函数（四个）：

**`buildChangeCardsPrompt(input: { intent: string; shots: CapsuleChangeShot[] }): string`**

- 内容只允许含：镜头 `id`、`label`、`caption`、`dialogue`、用户 `intent`
- 明文要求模型输出：

```json
{"cards":[{"shot_id":"...","caption_after":"...","dialogue_after":"...","image_prompt_after":"...","rationale":"..."}]}
```

- 必须写明：可返回多条卡片；只改需要改的镜头；不需要改的字段留空

**`normalizeChangeCards(raw: unknown, shots: CapsuleChangeShot[]): CapsuleChangeCard[]`**

- `shot_id` 必须存在于 `shots`，否则**丢弃该卡**
- `before` 一律取自 `shots` 中对应字段当前值，**模型返回的 before 字段直接无视**
- 三个 `after` 全为空的卡**丢弃**
- 单字段长度上限：caption 300、dialogue 1000、image_prompt 1000

**`planChangeCardsWithModel(credentials, input, options?): Promise<CapsuleChangeCardsResult | null>`**

- 请求方式完全照抄 `planCapsuleEditWithModel`（见 §2 表格）
- 不可达、非 2xx、JSON 解析失败、归一化后为空 → 返回 `null`
- 成功 → `{ ok: true, cards, issues: [], source: "model" }`

**`planChangeCardsWithRules(input: { intent: string; shots: CapsuleChangeShot[] }): CapsuleChangeCardsResult`**

- 按序数定位：`第N个镜头` / `第 N 个镜头` / `shot N` / `scene N`（中文数字一二三四五六七八九十两 需支持）
- 无序数时按「intent 中引用了哪段的原文」定位
- 定位不到 → `{ ok: false, cards: [], issues: ["没能从这句话里看出要改哪几个镜头。"], source: "rules" }`
- 定位到 → 产出卡片，`after` 留空（规则不会改写文字），`issues` 说明需要模型

### 3.2 新建 `desktop/src/main/external-apps/capsule-change-cards.test.ts`

至少 8 条用例：

1. prompt 含镜头 id、caption、dialogue、intent
2. prompt **不含**本机路径：`assert.doesNotMatch(prompt, /[A-Za-z]:\\|\/home\/|\/Users\//)`
3. prompt **不含** `assets`
4. 多镜头多字段归一化正确
5. **before 取自 snapshot**：模型回假 before，结果里 before 仍是 snapshot 值
6. 模型返回不存在的 `shot_id` → 该卡被丢弃
7. 三字段 `after` 全空 → 该卡被丢弃
8. 模型不可达 → `planChangeCardsWithModel` 返回 `null`；`planChangeCardsWithRules` 仍按序数定位

### 3.3 阶段 1 验收

```bash
cd desktop/src
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test main/external-apps/capsule-change-cards.test.ts
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test main/external-apps/capsule-agent-llm.test.ts
```

两条均须 **pass 全部、fail 0**。第二条证明旧链路未被破坏（9 条断言一条不改）。

### 3.4 阶段 1 实施记录（2026-12-09 完成）

提交 `abc09c43`，分支 `feat/capsule-change-cards`（从 `develop` = `fc7dc8dd` 起）。

| 项 | 结果 |
|---|---|
| `tsc --noEmit`（`desktop/src`） | exit 0，无输出 |
| `capsule-change-cards.test.ts` | tests 12 / pass 12 / fail 0 |
| `capsule-agent-llm.test.ts` | tests 9 / pass 9 / fail 0（断言一条未改） |
| `capsule-agent.test.ts` | tests 8 / pass 8 / fail 0 |
| pre-commit 门禁 | ruff format/lint + mypy（771 files, no issues）+ pytest smoke（99 passed, 1 skipped）全绿 |
| 相对 `develop` 的改动 | **只新增**两个文件，无其他文件改动 |

与本规格的三处偏差（均已核实并记录）：

1. **§3.1 的类型形状已定稿实现** —— 一张卡 = 一个镜头 + `changes: CapsuleChangeField[]`，
   字段级 `caption` / `dialogue` / `image_prompt` 的 before/after。
2. **额外导出两个辅助函数**：`changeShotsFromSnapshot(snapshot)`（阶段 2 按
   `snapshot.shots[].id` 对齐 dialogue/captions 用它，避免组装逻辑散在 handler 里）与
   `matchChangeShots(intent, shots)`（规则兜底与测试共用）。四个必需函数的签名与
   §3.1 逐字一致。
3. **用例 12 条**（§3.2 要求「至少 8 条」，点名的 8 条全覆盖），另加：模型请求带
   model/token/prompt、规则按引文原文定位、请求指不出镜头 → 无卡。

实现细节备记：

- 规则兜底（§3.1「`after` 留空」）实现为 `after` 留空 + `issues` 与 `rationale`
  **如实说明没有改写文案**，不假装改写成功。
- 序数匹配拆成两个正则（`第N个镜头` 与 `第N个`）：「第一个和第三个镜头」只有后一个
  带「镜头」二字，合在一个正则里会漏掉第一个。

---

## 4. 阶段 2 · 契约 + 桌面接线

### 4.1 `desktop/src/shared/ipc-contract.ts`

- 新增通道：`capsuleAgentChangeCards: "octop:capsule-agent:change-cards"`
- 新增类型：`CapsuleChangeField` / `CapsuleChangeCard` / `CapsuleChangeCardsResult`
- **不改** `capsuleAgentPlan` 的通道名与返回类型

### 4.2 `desktop/src/main/index.ts`

- 新增 `ipcMain.handle(IPC_CHANNELS.capsuleAgentChangeCards, ...)`
- 入参：`{ appId: string; workspaceDir: string; intent: string; token?: string }`
- 校验链**必须与 `capsuleAgentPlan` handler 逐项一致**：
  1. `appId` / `intent` 非空、`workspaceDir` 是绝对路径
  2. entry 存在、启用、是 capsule 应用、`validation.ok`
  3. entry.kind === `"mcp"`
  4. workspace 在 `output` 根内且是目录
  5. `read_editable_project` 工具可用
- 取到 snapshot 后，按 `snapshot.shots[].id` 对齐 `dialogue` / `captions` 组装 `CapsuleChangeShot[]`
- 取凭据：沿用 `resolveAgentCredentials(token)`（与 `capsuleAgentPlan` 同一来源）
- 模型优先、失败回落规则，与 `capsuleAgentPlan` 同构
- **`snapshot.assets[].path` 不得进入任何传给模型的结构**

### 4.3 `desktop/src/preload/index.ts`

- 暴露 `capsuleAgentChangeCards(appId, workspaceDir, intent, token?)`

### 4.4 阶段 2 验收

```bash
cd desktop/src
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/capsule-agent-llm.test.ts
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/capsule-change-cards.test.ts
tsc --noEmit -p desktop/src
```

旧测试 9 条断言不改、全绿；类型检查 exit 0。

---

## 5. 阶段 3 · Dashboard 接入

### 5.1 `dashboard/src/utils/desktopBridge.ts`

- 新增类型镜像与 `capsuleAgentChangeCards?(): Promise<CapsuleChangeCardsResult>` 可选方法
- **不改** `capsuleAgentPlan()` 签名（5 参数：`appId, workspaceDir, intent, selectedShotId?, token?`）

### 5.2 新建 `dashboard/src/components/CapsuleChangeCardList.tsx`

- 每个镜头一张卡，卡内按字段展示「修改前（删除线）→ 修改后」
- 字段用中文标签：字幕 / 对白文案 / 画面提示词
- 底部「采纳」按钮
- **采纳必须逐张**，沿用现有 `CapsuleEditDialog` 预填路径
- **禁止**实现「批量一键执行」——影棚 `preview_edit` / `repair_scene` 可能触发付费调用

### 5.3 `dashboard/src/components/CapsuleAgentPanel.tsx`

- 新增「生成改动卡（只读）」入口 + 渲染 `CapsuleChangeCardList`
- **既有「生成提案」路径原样保留**
- **注意**：现有 `CapsuleAgentPanel.test.tsx:123` 有一条断言绑定 `capsuleAgentPlan` 的 **5 个参数**。若你改动了 `plan()` 的调用点，必须同步改该断言并在 PR 里说明；不改则不要动那处调用

### 5.4 `dashboard/src/locales/{zh,en}.json`

- 新增文案，**两语言 key 必须对齐**（`tests/unit/i18n/test_dashboard_locale_keys.py` 会校验）

### 5.5 阶段 3 验收

```bash
cd dashboard
npx vitest run src/components/CapsuleChangeCardList.test.tsx
npx vitest run src/components/CapsuleAgentPanel.test.tsx
npx tsc -b
```

### 5.6 阶段 3 实施记录（2026-12-10 完成）

提交 `f0576661`，分支 `feat/capsule-change-cards`。

| 项 | 结果 |
|---|---|
| `npx vitest run src/components/CapsuleChangeCardList.test.tsx` | tests 6 / pass 6 / fail 0 |
| `npx vitest run src/components/CapsuleAgentPanel.test.tsx` | tests 4 / pass 4 / fail 0（原 3 条**一条未改**，新增 1 条改动卡路径） |
| `npx tsc -b` | exit 0，无输出 |
| `npx eslint`（改动文件） | 0 errors；1 warning 是 `CapsuleAgentPanel.tsx` 既有的 `shots` useMemo 警告（改动前在第 150 行，改动后在第 180 行，同一处代码） |
| i18n key 对齐自检（zh/en leaf-key 集合） | parity: True，无单侧 key |

与本规格的偏差与补充：

1. **画面提示词的呈现按用户拍板执行**（§5.2 的补充决定）：`image_prompt` 栏**不画删除线**，
   标题写「新增画面描述」；字幕与对白仍是真实的删除线前后对照。数据层的 `before: ""` 不变。
   实现见 `CapsuleChangeCardList.tsx` 的 `ChangeRow`。
2. **一张卡可能产出两个采纳动作**：影棚一次只跑一种 edit kind，卡片若同时要求改文案和改画面，
   拆成「采纳文案改动」与「采纳画面改动」两个按钮（`draftsFromCard`）。这仍然是**逐张采纳**，
   没有批量执行入口。
3. **改动卡与提案互不干扰**：改动卡走 `capsuleAgentChangeCards` 新通道，测试断言
   `mocks.plan` **未被调用**；既有的 `capsuleAgentPlan` 5 参数调用点**未改动**。
4. **规则兜底在 UI 上如实标注**：卡片给出定位到的镜头但 `after` 留空，附「本地规则无法改写文案」
   的 issue，不假装改写成功。

---

## 6. 阶段 4 · 收尾

- 文档：`docs/desktop-external-apps-mcp.md` 补一节改动卡口径
- 提交信息用中文，说明「新增能力 / 未改动旧链路」
- 开 PR 到 `develop`，PR 描述含逐条验收判定
- **等待 CI 全绿 + 人确认后**才可合并
- **不得**删除 worktree

### 6.1 阶段 4 实施记录（2026-12-10 完成）

- `docs/desktop-external-apps-mcp.md` 新增 §4.6.3「胶囊影棚的改动卡（多镜头多字段）」：
  与复刻改动卡的差异对照、通道独立、共用校验链、数据边界、before 取自 snapshot、
  画面提示词按「新增」呈现、逐张采纳等不变量，以及实现落点表。
- PR 目标分支 `develop`，**由实施方开 PR、不自行合并**，等评估与 CI 全绿后由人合并。

### 6.2 后续补充 · 按关键词选片与模型失败可辨识（2026-12-10）

**问题**：用户在 Agent 编辑助手里输入「带天使的镜像统一加上"看看小天使"这样的字幕内容」→ 报
「没能从这句话里看出要改哪几个镜头。」。本规格的规则兜底只认序数与引用原句，按画面内容
选片的写法定位不到；而且「模型不可用」与「规则读不懂」被说成了同一句话。

**改法**（三条）：
1. **模型失败可辨识**：`planChangeCardsWithModel` 通过 `onFailure` 回报失败原因
   （`no_credentials` / `unreachable` / `bad_response` / `unreadable_answer` / `no_cards`），
   `capsuleAgentChangeCards` 处理器写日志，并把「模型规划不可用（原因），已回落到本地规则」
   放进 `issues`；单镜头提案路径同样区分「没有可用模型」与「模型没给出可用提案」。
2. **三级定位**：位置（第 N 个镜头）→ 关键词（「带天使的镜头」= 字幕/对白里带这个词的镜头）
   → 全量（每个／所有／统一）。关键词定位不到时报错**点名那个词**；选片用语不再被当成
   「改画面」的需求——选片短语会先从意图里剔除，再判断这次要改哪个字段。
   指单个镜头的说法（「这个镜头…」）不进全量分支；影棚给的描述若像本机路径则不带走。
3. **画面语义可判**：影棚快照若带每镜头的 `image_prompt`，它会进入改动卡 prompt 与匹配；
   模型认不出镜头时可以回一句 `note`，界面显示的是模型自己的话而不是规则的话。

**落点**：`desktop/src/main/external-apps/capsule-change-cards.ts`、
`desktop/src/main/external-apps/capsule-agent.ts`（快照的镜头形状）、
`desktop/src/main/index.ts`（两个 handler 的失败原因与日志）。

**验证**：改动卡单测 27 项（新增 6 条）；改动卡 + 影棚代理 + 影棚模型三个测试文件合计 47 项
全绿；`desktop/src` 的 `tsc --noEmit` 无错。

**仍未完成**：影棚当前的 `read_editable_project` 不返回每镜头的画面描述，所以「带天使的镜头」
今天仍靠**字幕/对白文字**判断；真正按画面选片需要影棚侧补字段，或另加一条视觉模型通道
（会把画面发到模型供应商，需另行授权）。

---

## 7. 验收总表

| # | 条目 | 判定方式 |
|---|---|---|
| A1 | prompt 只含分镜摘要，不含路径与 assets | 阶段 1 测试 2、3 ✅ |
| A2 | before 取自 snapshot，不取模型自述 | 阶段 1 测试 5 ✅ |
| A3 | 不存在的 shot_id 被丢弃 | 阶段 1 测试 6 ✅ |
| A4 | 模型不可达时规则兜底仍可用 | 阶段 1 测试 8 ✅ |
| A5 | 旧影棚单 edit 链路未被破坏 | `capsule-agent-llm.test.ts` 9 条断言不改、全绿 ✅ |
| A6 | 采纳逐张进行，无批量执行 | 代码审查 + 阶段 3 测试 ✅ |
| A7 | 两侧类型检查通过 | 阶段 2 `tsc --noEmit`、阶段 3 `tsc -b` ✅ |
| A8 | i18n 两语言 key 对齐 | zh/en leaf-key 集合自检 parity: True ✅ |
| A9 | 影棚工作区校验与单 edit 路径共用一份 | `readCapsuleProjectSnapshot()` 两个 handler 共用 ✅ |
| A10 | 画面提示词按「新增」呈现，不画删除线 | 阶段 3 `CapsuleChangeCardList.test.tsx` ✅ |

---

## 8. 汇报格式（每个阶段结束发一次）

```
阶段：<1|2|3|4>  状态：<完成|未完成>
新增文件：
修改文件：
执行命令与结果：
  <命令> -> <exit code / pass fail 数>
与计划偏差：<无 或 说明>
需要决策：<无 或 说明>
```
