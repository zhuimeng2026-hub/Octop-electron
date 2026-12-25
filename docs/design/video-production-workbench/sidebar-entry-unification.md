# 视频功能入口统一到左侧边栏：设计思路与实施方案

> 类型：设计
> 状态：口径已定·实现待做
> 最新核实：2026-12-25
> 目标读者：前端 / 桌面端 / 后端 / 评审
> 适用范围：Octop-electron 桌面壳与 Web 控制台**左侧边栏**的导航项装配
> 不适用范围：视频生产工作台的**四阶段步骤模型**——那仍由
> [PRD.md](./PRD.md) 唯一权威，本方案**不新增、不改名、不替换**任何阶段
> 关联文档：文字对话与视频工作台一体化实施方案见
> [capsule-conversation-implementation.md](../../capsule-conversation-implementation.md)；
> 侧栏动作行与外部应用 MCP 接入手册见
> [desktop-external-apps-mcp.md](../../desktop-external-apps-mcp.md)；
> 桥接动作、状态与错误码见 [桌面视频桥接契约](../desktop-video-bridge-contract.md)；
> **共用后台契约见 octop_blender 仓 `docs/shared-backend-v1.md`（OCTOP-APP-1）**——
> 后端唯一维护源在 octop_blender，本方案的后端改动落在那边（见 §2.4）；
> **后台归一的整体方案见 octop_blender 仓 `docs/design/shared-backend-merge.md`**

---

## 1. 背景与问题

### 1.1 已核实的现状（2026-12-25 实测）

「双栏对话驱动生成新视频」这条产品线**已经实现并合入 `develop`**，代码在仓库里，
但**入口藏得太深**，用户在实际界面里找不到：

| 能力 | 实现位置 | 规模 | 当前入口位置 |
|---|---|---|---|
| 原创视频工作台（真实规划） | `dashboard/src/pages/CapsuleCreate/index.tsx` | 1465 行 | 本机视频向导页右上角按钮 |
| 对话式制作（模拟） | `dashboard/src/pages/CapsuleConversation/index.tsx` | 850 行 | 本机视频向导页右上角按钮 |

两个入口按钮当前在 `dashboard/src/pages/LocalVideoWizard/index.tsx:928-937`，
即**本机视频向导页面的 `actions` 区**，而不是左侧边栏。

### 1.2 问题定性

- **发现成本高**：侧边栏没有这两个入口，用户必须先知道「本机视频向导」的存在，
  再发现它右上角还有两个按钮。侧边栏是桌面壳的**一级导航**，一级能力藏在
  二级页面的页头按钮里，违反常规信息架构。
- **命名与能力脱节**：侧边栏已有「视频制作」（`video-wizard` → 本机视频向导）、
  「微短剧」（`micro-drama`）、三个动作行（重渲 / 拆解 / 改旁白），
  但**真正代表新一代生成方式的两个工作台完全不在侧边栏**。
- **四阶段模型被误读的风险**：用户看到侧边栏的「视频制作」会以为那就是全部，
  而实际上对话驱动的生成路径是**并列的另一种入口**。

### 1.3 用户的设计要求（原始口径）

> 「不要修改后端，那个是共用的，把我提到的功能入口统一安排在左侧边栏。」
>
> 后续放宽为：「可以动后台，但是要保证跟之前及其他前端应用的兼容。」

据此确定本方案的三条约束：

| # | 约束 | 落地方式 |
|---|---|---|
| C1 | 入口统一到左侧边栏 | 两个能力成为**一级侧边栏项**，与「视频制作」并列 |
| C2 | 后端改动**必须**保持向前兼容 | 后端只做**白名单增补**，不删改任何既有 key；旧前端连新后端必须照常工作 |
| C3 | 不破坏既有侧边栏行为 | 既有 29 个 key 的分组、排序、自定义、保存/回读语义全部不变 |
| C4 | **共用后台结构统一** | 后端白名单 = 两应用 key 的**并集**；本仓后端非线上后端，改动落在 octop_blender（§2.4） |
| C5 | **尽量少修改** | 后端净改动 = 2 行字符串；不新增迁移、不改 API 契约、不动权限逻辑 |

---

## 2. 方案选型

评估了三个候选方案。

### 2.1 方案 A：页面内子栏（不动后端）

不动侧边栏，在本机视频向导页内加一层页面内左侧栏承载两个入口。

**否决理由**：不满足 C1。用户要求入口出现在**左侧边栏**，方案 A 让入口比现状
更深的层级（侧边栏 → 视频向导 → 页内子栏），发现成本反而上升。

### 2.2 方案 C：复用 `NavAction` 动作行机制

`dashboard/src/layouts/sidebarNav.tsx:65-68` 定义了 `NavAction` 封闭联合类型
（`video-rerender` / `video-breakdown` / `video-narration`），动作行点击后执行任务
而不跳转路由。

**否决理由**（两条，各自独立成立）：

1. **语义不符**。动作行的语义是「执行一个任务」，两个工作台是「打开一个页面」。
   `sidebarNav.tsx:62-64` 的注释明确写道：动作行是「产品定义的能力，不是扩展点」，
   `NavAction` 是「封闭字面联合」——扩充它违背其设计意图。
2. **不解决 C2**。新增 `NavAction` 变体同样要求后端白名单增补该 key，
   成本与方案 B 相同，却换来了错误的语义。

### 2.3 方案 B：新增两个路由型侧边栏项（采纳）

新增两个**路由型**（`path`，非 `action`）侧边栏项：

| key | 路由 | 承载页面 | 图标 |
|---|---|---|---|
| `capsule-create` | `/capsule-create` | 原创视频工作台（真实规划） | `Sparkles` / `Clapperboard` |
| `capsule-conversation` | `/capsule-conversation` | 对话式制作（模拟） | `MessageSquareText` / `MessagesSquare` |

**方案 B 的关键优势**：它**正是 `AGENTS.md`「Touching the desktop sidebar」一节
规定的正规做法**——该节明确要求新增 sidebar key 同步四处
（`SIDEBAR_NAV_KEYS`、`SIDEBAR_GROUPED_NAV_KEYS`、`NEWLY_ADDED_NAV_KEYS`、
`preferences.py`）。方案 B 不发明新机制，只是照文档执行。

---

### 2.4 共用后台的归属核实（2026-12-25 实测，**本方案的落点纠正**）

初稿曾假定后端改动落在本仓 `src/octop/infra/users/preferences.py`。
经与 octop_blender 仓对比，**该假定不成立**，现纠正如下。

#### 2.4.1 两个仓库的关系（实测事实）

| 维度 | Octop-electron（本仓） | octop_blender | 关系 |
|---|---|---|---|
| Git remote | `zhuimeng2026-hub/Octop-electron` | `zhuimeng2026-hub/octop_blender` | 两个独立仓库 |
| 后端迁移编号 | 最大 `030_invite_redemptions` | 最大 `038_app_scoped_resources` | blender 领先 8 个迁移 |
| OCTOP-APP-1 端点 | 无 | 有 `/api/llm/config`、`/api/apps/activity`、`/api/admin/apps/access`、`/api/credits/calls/{call_id}` | blender 独有 |
| `preferences.py` 的 `SIDEBAR_NAV_KEYS` | 29 个，含 `video-wizard` / `video-rerender` / `micro-drama` 等**视频系** key | 25 个，含 `blender` / `blender-modeling` / `staged-render` / `runtime-center` 等**Blender 系** key | **两侧已分叉** |
| `dashboard/src/layouts/sidebarNav.tsx` | 有 `CapsuleCreate` / `CapsuleConversation` / `LocalVideoWizard` | 无任何 capsule/video 页面 | **前端各自分叉** |
| 共同祖先提交 | `4b52d0c6`（配音 MVP） | `4b52d0c6` | 之后各自演化 |

`octop_blender` 的 `fb037843`「refactor(blender): 收敛为 Blender 专用，移除产品视频链路」
**整体删除了**产品视频链路（`desktop/src/main/video/`、Capsule 组件、Remotion 等）。
其 `docs/design/blender-only-convergence/README.md` 明确记载：随包运行时只剩
`blender` + `media-tools` 两项，capsule-cinema / rea-video 的内置 manifest 一并删除。

#### 2.4.2 远程后端跑的是哪份代码（**决定性证据**）

`dev-watch.mjs:36` 把桌面壳的后端指向 `https://ocbot.aixifs.com/videogen`。
对该实例的 `/api/openapi.json` 实测：

```
总路由数: 559
/api/llm/config, /api/llm/v1/chat/completions, /api/credits/budget/quote,
/api/credits/balance, /api/credits/usage, /api/credits/calls/{call_id},
/api/apps/activity, /api/admin/apps/access, ... /api/admin/apps/activity
```

`/api/credits/calls/{call_id}`（`shared-backend-v1.md` §4.2）与
`/api/apps/activity`（§4.3）都只存在于 octop_blender 的代码里，
本仓 `src/octop/` **既无对应路由，也无 037/038 两个迁移**。

**结论：线上跑的后端是 octop_blender 的代码。** 这与
`shared-backend-v1.md:35`「公共后台唯一维护源暂为 octop_blender」、
`:221`「后台由 octop_blender 唯一维护」完全一致。

#### 2.4.3 因此，本方案的后端改动落在 octop_blender 仓

**修正后的落点**：

| 改动 | 仓库 | 文件 |
|---|---|---|
| 前端侧边栏、路由、i18n | **本仓** Octop-electron | `dashboard/src/**` |
| 后端白名单增补 | **octop_blender**（唯一维护源） | `src/octop/infra/users/preferences.py` |

本仓的 `src/octop/infra/users/preferences.py` 虽有同名常量，但**它不是线上后端**，
在本仓改它对线上**无效**——改了会造成两个仓库的同名常量继续分叉，
正是本方案要消除的问题。

#### 2.4.4 由此产生的「结构统一」要求

两仓 `SIDEBAR_NAV_KEYS` 各自维护同名同义的常量，是**当前分叉的根源**。
本方案要求：

1. **后端白名单必须是两侧 key 的并集**——后端要同时服务 `octop_electron`
   与 `octop_blender` 两个 app（`shared-backend-v1.md` §1），任一客户端保存
   侧边栏布局时，后端都必须认识该客户端的全部 key。
2. **两仓的 `SIDEBAR_NAV_KEYS` 注释互指**，并写明「本常量是两侧并集，
   增补需在两个仓库同步」——这与现有注释
   （`preferences.py:22`「Keep in sync with dashboard/src/layouts/sidebarNav.tsx」）
   是同一个道理，只是同步方向从「前端↔后端」扩展为「**前端A ↔ 前端B ↔ 后端**」。
3. **两侧前端各自保留自己的 key 子集**——侧边栏只显示本应用有的入口。
   blender 收敛为 Blender 专用，视频系 key 在其前端不存在，这是**正确的**，
   不应为了「结构统一」而把视频入口加进 blender 的侧边栏。

> **「结构统一」的准确含义**：统一的是**后端白名单的契约**（并集 + 同步规则），
> 而**不是**让两个应用的侧边栏长得一样。两个应用的产品功能本就不同
> （Blender 是建模，Octop-electron 是视频），侧边栏条目必然不同；
> 强行拉平会破坏 blender 已完成的收敛工作。

#### 2.4.5 最小改动量

后端侧的改动量是**两行字符串**（blender 仓 `preferences.py`）：

```python
SIDEBAR_NAV_KEYS = frozenset(
    {
        # ... 现有 25 个 key 不动 ...
        # Octop-electron (octop_electron app) 视频侧栏入口，与本仓
        # dashboard/src/layouts/sidebarNav.tsx 的 SIDEBAR_NAV_KEYS 对应。
        "capsule-create",
        "capsule-conversation",
    }
)
```

**不动**任何既有 key、任何迁移、任何 API 契约、任何权限逻辑。
这是「尽量少修改」原则下能达到目标的最小改动面。

---

## 3. 侧边栏机制的完整分析

### 3.1 装配链路

```
buildNavSections(user, opts)                    sidebarNav.tsx:227
  └─ 产出 NavSection[] = [{items:[...]} , {id:"video",...}, ...]
        │
        ├─ hideTempNavItems(...)                 sidebarNav.tsx:217  ← TEMP_HIDDEN_NAV_KEYS
        │
        ├─ sectionsFromLayout(catalog, saved)    sidebarNavLayout.ts:251
        │    └─ editorFromCatalog(catalog, layout)   sidebarNavLayout.ts:106
        │         └─ NEWLY_ADDED_NAV_KEYS 兜底      sidebarNavLayout.ts:157-174
        │
        └─ 渲染 <NavList> / <SidebarCollapsedIconNav>   Sidebar.tsx:522-586
```

### 3.2 关键事实一：后端白名单**只做校验**，不参与布局计算

后端 `src/octop/infra/users/preferences.py:23-53` 的 `SIDEBAR_NAV_KEYS`
是一个 `frozenset`，唯一用途是校验：

```python
# preferences.py:267
if key not in SIDEBAR_NAV_KEYS:
    raise OctopError(ErrorCode.SLASH_BAD_ARGS, "unknown sidebar nav item")
```

布局的组装、排序、分组**全部在前端完成**（`sectionsFromLayout` /
`editorFromCatalog` / `layoutFromEditor`）。后端存的是一份
`{groups, items}` 的纯数据。

**推论**：后端增补 key 是**纯白名单扩容**，不改变任何既有 key 的语义，
因此对「旧前端 + 新后端」和「新前端 + 旧后端」两个方向都是安全的（详见 §5）。

### 3.3 关键事实二：`NEWLY_ADDED_NAV_KEYS` 是**新 key 可见性**的唯一开关

`sidebarNavLayout.ts:157-174`：当用户**已存过布局**时，布局里没提到的 key
默认落入 `hidden`。这是为了尊重「用户主动删掉的项不要再冒出来」。

但新版本新增的 key 从未被用户摆放过，隐藏它就等于**新功能不可达**。
`NEWLY_ADDED_NAV_KEYS`（`sidebarNavLayout.ts:95-101`）就是为此存在：
列在其中的 key 走默认位置兜底，列在外面的走 hidden。

**这是本次改动的必要条件**——不加进 `NEWLY_ADDED_NAV_KEYS`，
两个新入口对**所有已存过布局的老用户**都是不可见的。

### 3.4 关键事实三：保存时机决定了后端白名单的必要性边界

保存路径：`SidebarNavCustomizer.tsx:112-135` → `preferencesApi.patch({sidebar_nav})`
→ `PATCH /preferences` → 后端 `_parse_sidebar_nav` 校验。

因此：

- 用户**从不打开自定义器** → 后端永远收不到新 key → 后端白名单**非必需**
- 用户**打开自定义器并保存** → payload 含新 key → 后端**必须**认识它

这个边界决定了本方案必须动后端（见 §5.3）。

---

## 4. 实施方案

### 4.1 改动清单（五处前端 + 一处后端）

#### ① `dashboard/src/layouts/sidebarNav.tsx`

**a) `SIDEBAR_NAV_KEYS`（L95-125）** — 增补两个 key：

```ts
export const SIDEBAR_NAV_KEYS = [
  "chat",
  // ...
  "micro-drama",
  "video-wizard",
  "capsule-create",          // 新增
  "capsule-conversation",    // 新增
  "video-rerender",
  // ...
] as const;
```

**b) `SIDEBAR_GROUPED_NAV_KEYS`（L169-194）** — 增补同样两个 key。
该数组是「设置/控制/管理分组下的导航项目录」，供分组辅助函数使用。

**c) `buildNavSections` 的 `videoItems`（L289-326）** — 在 `video-wizard`
之后插入两个路由项：

```ts
videoItems.push({
  key: "capsule-create",
  path: "/capsule-create",
  icon: <Sparkles size={iconSize} strokeWidth={iconStroke} />,
  labelKey: "nav.capsuleCreate",
});
videoItems.push({
  key: "capsule-conversation",
  path: "/capsule-conversation",
  icon: <MessagesSquare size={iconSize} strokeWidth={iconStroke} />,
  labelKey: "nav.capsuleConversation",
});
```

**d) 图标 import** — `lucide-react` 补 `Sparkles`（已存在，§L15 已有）
与 `MessagesSquare`（需新增）。`Sparkles` 当前被 `personalization` 占用，
可复用；`MessagesSquare` 需新增 import。若担心 `MessagesSquare` 在当前
`lucide-react` 版本中不存在，退化为已存在的 `MessageSquareText`
（`chat` 项在用）亦可。

#### ② `dashboard/src/layouts/sidebarNavLayout.ts`

`NEWLY_ADDED_NAV_KEYS`（L95-101）增补：

```ts
export const NEWLY_ADDED_NAV_KEYS = [
  "micro-drama",
  "video-wizard",
  "capsule-create",          // 新增
  "capsule-conversation",    // 新增
  "video-rerender",
  "video-breakdown",
  "video-narration",
] as const;
```

> **这一步是最容易漏、也最致命的一步**。漏了它，两个新入口对所有已存过
> 侧边栏布局的用户永久不可见（`sidebarNavLayout.ts:157-174` 的 hidden 逻辑）。

#### ③ `dashboard/src/routes/index.tsx`

**a) 路由定义** — 在 `routeConfigs`（L178+）中新增：

```tsx
{ path: "/capsule-create", element: <CapsuleCreatePage /> },
{ path: "/capsule-conversation", element: <CapsuleConversationPage /> },
```

**b) `pathToKey` 映射（L70-155）** — 增补两行：

```ts
"/capsule-create": "capsule-create",
"/capsule-conversation": "capsule-conversation",
```

**c) 懒加载** — 顶部 `lazy(() => import(...))` 引入两个页面。

> `pathToKey` 由 `resolveSelectedKey`（L169-176）消费，作用是**高亮当前
> 所在侧边栏项**。漏了它，进入这两个页面时侧边栏不会高亮任何项
> （`selectedKey` 落到 `""`）。

#### ④ 独立路由页面（新增两个薄壳组件）

现有两个工作台是**由向导页面内联渲染**的（`LocalVideoWizard/index.tsx:893-923`），
其 props 依赖向导的上下文：

```ts
// CapsuleCreateWorkbenchProps  (CapsuleCreate/index.tsx:53-60)
{ accountKey: string; projectKey: string; onExit: () => void }

// CapsuleConversationProps      (CapsuleConversation/index.tsx:64-73)
{ projectKey: string; onExit: () => void; productId?: string; assetIds?: string[] }
```

成为独立路由页需要解决三个入参：

| 入参 | 独立路由下的取值 | 说明 |
|---|---|---|
| `accountKey` | 当前登录用户 id | 由页面自行读取，与向导同源 |
| `projectKey` | 路由不携带时用稳定常量（如 `"capsule-create"`）；带查询参数时用参数值 | 保持「改 projectKey 即清空会话」的既有语义 |
| `onExit` | `navigate("/local-video-wizard")` | 返回原向导 |

**薄壳组件职责**：只做入参装配与容器渲染，**不复制**工作台内部的任何逻辑。
工作台组件本身**零改动**。

**同时**：原向导页内的两个按钮（`LocalVideoWizard/index.tsx:928-937`）
**保留还是移除**——见 §6 开放问题 O1。

#### ⑤ `dashboard/src/locales/{zh,en}.json`

新增两个 `nav.*` 键：

```jsonc
// zh.json
"capsuleCreate": "原创视频",
"capsuleConversation": "对话式制作",

// en.json
"capsuleCreate": "Original video",
"capsuleConversation": "Conversational creation",
```

> `capsuleCreate.*`（zh/en 各 108 键）与 `capsuleConversation.*`（zh/en 各 70 键）
> 两个命名空间**已存在**且内容完整，本次**不新增**这两个命名空间的键，只加 `nav.*` 两个。
> 两处 locale 的 `nav` 段必须**逐键对齐**（仓库既有惯例，见
> `docs/progress/capsule-dialog-b.md` 的验证记录）。

#### ⑥ 后端白名单增补 —— **落在 octop_blender 仓**（见 §2.4）

**仓库**：`zhuimeng2026-hub/octop_blender`（公共后台唯一维护源）
**文件**：`src/octop/infra/users/preferences.py`
**位置**：`SIDEBAR_NAV_KEYS`（L23-54）

```python
SIDEBAR_NAV_KEYS = frozenset(
    {
        # ... 现有 25 个 key 一律不动 ...
        # Octop-electron (app_id=octop_electron) 视频侧栏入口。
        # 与 Octop-electron 仓 dashboard/src/layouts/sidebarNav.tsx 的
        # SIDEBAR_NAV_KEYS 对应；本常量须保持为两个应用 key 的并集。
        "capsule-create",
        "capsule-conversation",
    }
)
```

**这是唯一的后端改动**，性质为**白名单扩容**：

- **不新增迁移**（`frozenset` 是代码常量，不落 schema，数据库零变更）
- **不改任何 API 契约**（`PATCH /api/preferences` 的请求/响应形状不变）
- **不动权限逻辑**（`preferences.py` 的校验只认白名单成员，不区分来源应用）
- **既有 25 个 key 一字不改** → blender 客户端行为完全不变

> ⚠️ **不要在本仓 `src/octop/infra/users/preferences.py` 改**。本仓后端
> 不是线上后端（§2.4.2 已实测确认），在此改动**对线上无效**，且会让
> 两个仓库的同名常量继续分叉。

---

## 5. 兼容性论证

### 5.1 兼容性矩阵

**前端维度**（electron 视频侧 / blender 建模侧）与**后端维度**（已含新 key / 未含）：

| 场景 | 前端 | 后端 | 结果 |
|---|---|---|---|
| ① 新 electron 前端 + 新后端 | 有新 key | 认识新 key | ✅ 全部正常 |
| ② 新 electron 前端 + **旧后端** | 有新 key | 不认识 | ⚠️ 见 §5.2 |
| ③ **旧 electron 前端** + 新后端 | 无新 key | 认识新 key | ✅ 全部正常（后端只多认两个字符串，不影响旧 key 分支） |
| ④ 旧 electron 前端 + 旧后端 | 无新 key | 不认识 | ✅ 原有行为 |
| ⑤ **blender 前端** + 新后端 | 无新 key（已收敛，无视频入口） | 认识新 key | ✅ **完全不受影响**（见下） |

**场景 ⑤ 是共用后台的关键论证**：

- blender 前端已删除全部视频链路（`fb037843`），其
  `SIDEBAR_NAV_KEYS` 只有 25 个 Blender 系 key，**永不产生** `capsule-create`
  / `capsule-conversation`，其保存的布局 payload 里不含新 key。
- 后端新增两个字符串到 `frozenset` **不改变**任何既有 key 的校验结果
  （集合成员判断是独立求值）。
- `_BUILTIN_SIDEBAR_GROUP_IDS`、`_CUSTOM_SIDEBAR_GROUP_ID`、分组数量/名称上限
  均不改动。
- blender 侧**不需要**任何前端改动——它的侧边栏不会出现视频入口，
  这是 `blender-only-convergence` 的既定口径，本方案不推翻它。

**场景 ③ 与 ⑤ 共同结论**：新后端对**两个旧前端**都完全透明，向后兼容。

> **后端白名单必须是并集这一要求，源于 `shared-backend-v1.md` §1**：
> 统一后台同时服务 `octop_electron` 与 `octop_blender` 两个 app，
> 任一客户端保存侧边栏布局时后端都必须认识该客户端的全部 key。
> 若后端只保留单一应用的 key，另一个应用的侧边栏自定义功能会直接失效——
> 这正是两仓常量分叉的潜在危害。

### 5.2 场景 ② 的实际影响面（新前端 + 旧后端）

这是唯一不兼容的组合，发生在**后端尚未部署本次增补**时：

| 用户行为 | 结果 |
|---|---|
| 从不打开侧边栏自定义器 | ✅ 无影响（不触发保存） |
| 打开自定义器但**不保存** | ✅ 无影响 |
| 打开自定义器并**保存** | ❌ 后端返回 `unknown sidebar nav item`，保存失败 |

**缓解措施（无需改后端）**：前端的保存 payload 由 `layoutFromEditor` 生成
（`sidebarNavLayout.ts:210-236`），它会把**编辑器状态里的所有 key** 写进去。
可在保存前过滤掉后端不认识的 key——但前端**无法知道**远端后端的白名单，
所以这个缓解**不可行**。

因此本方案**要求后端增补与前端发布同步进行**。这是 C2 的必然代价：
「可以动后台，但保证兼容」意味着**新后端必须先于或不晚于新前端上线**，
而不是「后端可以不动」。

> **部署顺序要求**：**先发后端（octop_blender 仓，含白名单增补），再发前端
> （Octop-electron 仓）**。两者是不同仓库、不同发布流程，但**同一套线上后端**，
> 因此顺序约束跨仓成立。
> 若必须前端先发，则该窗口内「保存侧边栏布局」功能会失败——
> 这是可接受的降级（保存失败不影响导航本身显示），但必须在发布说明中写明。
>
> 由于后端改动仅为**白名单扩容**（不新增迁移、不改 schema），
> 其部署风险极低，回退也只需回退该常量。

### 5.3 为什么不选「完全不动后端」

若完全不动后端（场景 ② 长期化），新前端一旦引导用户保存布局就会报错，
且**无法在前端侧修复**（前端不知道远端白名单）。这条路是死胡同。

因此：**动后端是唯一可持续的路径**，且如 §5.1 所证是**向后兼容**的。

---

## 6. 开放问题

| # | 问题 | 状态 | 决策去向 |
|---|---|---|---|
| O1 | 原向导页内的两个入口按钮**保留还是移除**？保留 = 双入口（侧边栏 + 向导页内），移除 = 单入口 | 待决 | 本文档 §7 待补 |
| O2 | 两个新入口是否**仅在桌面壳显示**，Web 控制台也显示？ | 待决 | 本文档 §7 待补 |
| O3 | 两个入口在侧边栏的**分组位置**：放 `video` 分组（与「视频制作」并列），还是放 `ungrouped` 顶部块 | 待决 | 本文档 §7 待补 |
| O4 | `capsule-conversation`（模拟）是否应默认对**所有用户**可见，还是需要能力门控？ | 待决 | 本文档 §7 待补 |

> 按 `AGENTS.md` §12.1，以上四项必须逐条收口为唯一动作，不接受「二选一」
> 或「看情况」的写法。收口后填入 §7，并同步更新 §8 的实现状态表。

---

## 7. 已决策事项

（待 §6 开放问题收口后填写。）

---

## 8. 实现状态

| 条目 | 状态 | 验收锚点 |
|---|---|---|
| 侧边栏新增两个路由项（`sidebarNav.tsx` 三处） | 口径已定·实现待做 | `npx tsc -b`；侧边栏渲染断言 |
| 新 key 加入 `NEWLY_ADDED_NAV_KEYS` | 口径已定·实现待做 | 老用户布局场景回归测试 |
| 路由与 `pathToKey` 增补（`routes/index.tsx`） | 口径已定·实现待做 | `npx tsc -b`；进入页面侧边栏高亮断言 |
| 两个独立路由薄壳组件 | 口径已定·实现待做 | `npx tsc -b` + 组件测试 |
| `nav.*` 双语键（zh/en 对齐） | 口径已定·实现待做 | locale 键对齐断言 |
| **后端白名单增补（octop_blender 仓）** | 口径已定·实现待做 | `uv run pytest tests/unit/users -q`（聚焦文件） |
| 旧 electron 前端 + 新后端向后兼容 | 口径已定·实现待做 | 后端单测：旧布局 payload 仍通过校验 |
| **blender 前端 + 新后端不受影响** | 口径已定·实现待做 | blender 仓 `dashboard` 类型检查；侧边栏无视频入口 |
| 端到端：侧边栏点击进入双栏工作台 | 口径已定·实现待做 | 手工：桌面壳点击两个新入口各走一遍 |
| 真实付费生成链路 | 未验证，不得宣称已实现 | 受打包版 `TASK_BUDGET_UNAVAILABLE` 阻塞 |

---

## 9. 验收用例

| # | 场景 | 判定 |
|---|---|---|
| A1 | 新用户（`sidebar_nav: null`）打开侧边栏 | 两个新入口**可见**，位于「视频」分组 |
| A2 | 老用户（已存布局、不含新 key）打开侧边栏 | 两个新入口**可见**（走 `NEWLY_ADDED_NAV_KEYS` 兜底） |
| A3 | 老用户在自定义器里保存布局 | 保存**成功**（后端已认识新 key） |
| A4 | 进入 `/capsule-create` | 侧边栏 `capsule-create` 项**高亮**；页面渲染双栏工作台 |
| A5 | 进入 `/capsule-conversation` | 侧边栏 `capsule-conversation` 项**高亮**；页面渲染双栏 |
| A6 | 从新入口点「返回」 | 回到 `/local-video-wizard` |
| A7 | 旧前端连新后端，保存旧布局 | **成功**（向后兼容） |
| A8 | 侧边栏自定义器里拖动新入口并保存 | 重载后位置**保持** |
| A9 | zh / en 切换 | 两个新入口文案**均已本地化**，无裸 key 显示 |
| A10 | 折叠态侧边栏（图标栏） | 两个新入口有**各自图标**，不共用 |
| A11 | **blender 客户端**保存侧边栏布局 | 保存**成功**；其侧边栏**不出现**视频入口（共用后端不误伤另一应用） |
| A12 | 新后端上线后，**旧版 blender 与旧版 electron** 客户端 | 各自侧边栏自定义保存**均成功**（向后兼容） |

---

## 10. 关联文档

- [文字对话与视频工作台一体化实施方案](../../capsule-conversation-implementation.md) —
  本次入口所指向的两个工作台的设计来源（§2.1 双栏工作台、§14 A3–A5 原创与复刻隔离）
- [桌面端外部应用（MCP）接入手册](../../desktop-external-apps-mcp.md) —
  侧栏动作行与外部应用 MCP 的判定表
- [桌面视频桥接契约](../desktop-video-bridge-contract.md) — 桥接动作、状态、错误码
- [视频生产工作台 PRD](./PRD.md) — 四阶段步骤模型的唯一权威（本方案不改动它）
- [Capsule Cinema 接入 Agent 驱动 UI：可行性与设计方案](../../capsule-cinema-agent-ui-design.md) —
  L3/L4 分层与「Agent 只产出提案」的设计原则
- **octop_blender 仓 `docs/shared-backend-v1.md`**（OCTOP-APP-1）—
  **共用后台的接口与数据隔离共同契约**；§1 确立两个 app 共用同一后台，
  §2 / §11 确立「后台由 octop_blender 唯一维护」——本方案后端改动归属的依据
- **octop_blender 仓 `docs/design/shared-backend-merge.md`** —
  **共用后台的功能级合并方案**（两仓后端**双向**分叉的实测事实、合并选型
  M5「在本仓做功能级并集」、产品库并入的**隐藏依赖**、**「未来少改后台」的实现机制**、
  部署后回填本仓的步骤）；本方案的 §4.1⑥ 后端白名单增补属于该方案的
  **P3（静态并集）/ P4（运行时注册）** 阶段
- **octop_blender 仓 `docs/design/blender-only-convergence/README.md`** —
  blender 收敛为 Blender 专用、移除产品视频链路的既定口径（本方案不推翻它）
- `dashboard/src/layouts/sidebarNav.tsx` — 侧边栏目录与分组装配
- `dashboard/src/layouts/sidebarNavLayout.ts` — 布局的编辑、默认值与新 key 兜底
- **octop_blender 仓 `src/octop/infra/users/preferences.py`** —
  后端白名单与布局校验（线上实体的所在）
