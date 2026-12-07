> 类型：实施进度
> 状态：活文档（A、B 均已完成，待实机验证）
> 最新核实：2026-12-06
> 取代关系：无（新文档）

# 胶囊影棚预览检查点：实施进度

> **这份文档要解决什么**：把 Capsule Cinema 的「先看效果、再决定是否实际渲染」
> 这套分阶段确认机制，在 Octop GUI 里补齐。
>
> **背景**：Capsule Cinema 本身没有「渲染预览页面」，它靠三个检查点控成本：
> 文字分镜审阅（零成本）→ 单镜试做（一份钱）→ 命令行 dry-run（零成本）。
> Octop 作为统筹层只接了其中一小半，且接的那部分只显示一个目录路径。
>
> **关联文档**：
> - [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md) —— 两个工具的交接面全貌（本文档的上下文）
> - [design/video-production-workbench/rerender-result-preview.md](./design/video-production-workbench/rerender-result-preview.md) —— 成片预览与验收

---

## 0. 三十秒速查

### 0.1 补齐前的状态

| 检查点 | Capsule Cinema 有 | Octop GUI 补齐前 | 判定 |
|---|---|---|---|
| ① 审阅分镜 | `produce_video(storyboard_only=true)` | 调了，但**只显示目录路径** | 半成品 |
| ② 单镜试做 | `repair_scene(scene_id)` | `repairScene()` 函数写好了，**零调用点** | 死代码 |
| ③ dry-run | `remake_reference.py --dry-run` | 无（MCP 无该变体） | 未接入 |
| ④ 本地模板 `--preview` | `render_vibe_template.py --preview` | 无（GUI 只走 MCP） | 未接入 |

### 0.2 本轮范围

**只做 ①②**。③④ 属于命令行/本地模板路径，GUI 不走那两条链路，
接进来需要影studio 侧先加 MCP 工具，属于跨仓库议题（见 §5）。

---

## 1. A 阶段：分镜审阅面板（✅ 已完成）

### 1.1 做了什么

把「交接成功 → 只给一个目录路径」改成「交接成功 → 给出完整镜头表」。

用户现在能在拆解弹窗里直接看到影studio 规划出的每一个镜头：
序号、时长、内容描述、送给模型的提示词、该镜头是否已经有画面/视频。

### 1.2 落点

| 文件 | 改动 |
|---|---|
| `desktop/src/main/video/storyboard.ts` | **新建**。读 `<workspace>/storyboard.json`，解析成结构化镜头表 |
| `desktop/src/main/video/storyboard.test.ts` | **新建**。8 个用例，覆盖编号规则、缺失文件、越权路径 |
| `desktop/src/shared/ipc-contract.ts` | 新增 `CapsuleSceneInfo` / `CapsuleStoryboardInfo` 类型 + `capsuleStoryboardRead` 通道 |
| `desktop/src/main/index.ts` | 注册 IPC handler；新增 `capsuleStudioRoot()` 解析影studio 根目录 |
| `desktop/src/preload/index.ts` | 暴露 `capsuleWorkspaces.readStoryboard()` |
| `dashboard/src/utils/desktopBridge.ts` | 新增两个类型 + `readStoryboard?` 可选方法 |
| `dashboard/src/components/CapsuleStoryboardPanel.tsx` | **新建**。镜头表格组件 |
| `dashboard/src/components/CapsuleStoryboardPanel.test.tsx` | **新建**。5 个用例 |
| `dashboard/src/components/VideoBreakdownModal.tsx` | 交接成功后挂载面板；新增 `handoffAppId` state |
| `dashboard/src/api/capHandoff.ts` | `CapsuleHandoffResult` 增加 `appId`（读回分镜要用） |
| `dashboard/src/locales/zh.json` / `en.json` | 新增 `videoStoryboard` 文案块 |

### 1.3 关键设计决策

**镜头编号必须与影studio 的规则一致。**
影studio 的 `find_scene_by_id`（`lib/src/contracts/storyboard_contract.py`）规则是：
场景**有 `index` 字段就按 index 寻址，没有就按 1-based 位置寻址**。
桌面端 `capsuleSceneId()` 完整复刻了这条规则 —— 否则界面上显示的编号
和 `repair_scene` 认的编号对不上，B 阶段会重生成错镜头。

**媒体路径要按影studio 的根目录解析。**
影studio 往 storyboard 里写的是相对路径，相对于它自己的根目录。
所以桌面端同时拿 `output/` 根和影studio 根，依次尝试解析，
才能分辨「这个镜头已经生成过画面」和「只是规划过」。

**权限边界沿用既有守卫。**
工作区必须在影studio 的 `output/` 树内，否则返回 null ——
复用 `isPathInside`（`desktop/src/main/video/rerender-result.ts`），不另造一套。

### 1.4 验收结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 桌面端单测 | `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/video/storyboard.test.ts` | ✅ 8/8 |
| 桌面端类型 | `desktop/src` 下 `./node_modules/.bin/tsc --noEmit` | ✅ 无输出 |
| 前端单测 | `npx vitest run src/components/CapsuleStoryboardPanel.test.tsx` | ✅ 5/5 |
| 前端类型 | `dashboard` 下 `npx tsc -b` | ✅ 无输出 |
| 交接回归 | `npx vitest run src/api/capHandoff.test.ts` | ✅ 6/6 |

> **未做实机验证**：Windows + 真实胶囊影studio MCP 的完整闭环
> （拆解 → 交接 → 读到分镜表）仍需人工过一遍。

---

## 2. B 阶段：单镜试做入口（✅ 已完成）

### 2.1 做了什么

用户在镜头表里点任一行的「试做此镜」，弹出一个对话框：预填该镜头的画面/视频
提示词，可现场改，点「生成这一个镜头」——影studio 只重生成这一个场景。

生成结果直接显示在对话框里（画面用 `<img>`，片段用 `<video>`），用户当场判断
画风对不对。满意就关掉去整片渲染；不满意就改提示词再来一次，每次成本一样。

**成本闸门由此成立**：从「一次性付整片的钱」变成「先付一个镜头的钱」。

### 2.2 落点

| 文件 | 改动 |
|---|---|
| `dashboard/src/components/CapsuleSceneTryPanel.tsx` | **新建**。试做对话框：提示词编辑、生成、结果展示 |
| `dashboard/src/components/CapsuleSceneTryPanel.test.tsx` | **新建**。4 个用例 |
| `dashboard/src/api/capsuleCinema.ts` | `repairScene()` 的 `sceneId` 改为 `number`；新增 `skipImage`；新增 `readSceneMediaPaths()` |
| `dashboard/src/api/capsuleSceneRepair.test.ts` | **新建**。5 个用例 |
| `desktop/src/main/video/scene-media.ts` | **新建**。解析单个分镜的媒体文件（区分图片/视频，守卫在 output 树内） |
| `desktop/src/main/video/scene-media.test.ts` | **新建**。5 个用例 |
| `desktop/src/shared/ipc-contract.ts` | 新增 `CapsuleSceneMediaInfo` + `capsuleSceneMediaRead` 通道 |
| `desktop/src/main/index.ts` | 新增 `sceneMediaCapabilities` 表、`issueSceneMediaPlayback()`、IPC handler、`/video/scene/<cap>` 协议路由 |
| `desktop/src/preload/index.ts` | 暴露 `capsuleWorkspaces.readSceneMedia()` |
| `dashboard/src/utils/desktopBridge.ts` | 新增 `CapsuleSceneMediaInfo` + `readSceneMedia?` |
| `dashboard/src/components/VideoBreakdownModal.tsx` | 接上 `onTryScene` → 打开试做对话框 |
| `dashboard/src/locales/zh.json` / `en.json` | 新增 `videoStoryboard.try` 文案块 |

### 2.3 关键设计决策

**新增了一条 `octop://app/video/scene/<cap>` 通道，没有复用 rerender 那条。**
现有通道 `octop://app/video/rerender/<cap>` 的签发依赖 `resolveRerenderResult()`，
它强制要求 `.mp4` 且路径语义在 `release/` 下。而单个镜头：
- 画面是 **png**（不是 mp4）
- 片段在 `work/videos/` 下（不是 `release/`）

所以另开一路 capability 表与协议路由，两条互不干扰。

**试做产物会自然进入下一次整片渲染。**
影studio 的 `repair_scene` 会把 `image_path` / `video_path` 写回
`storyboard.json`，所以 `reassemble_workspace` 读到的就是新版本。
这条链路本来就是通的，不需要额外接线。

**提示词预填但可改。**
预填的是影studio 自己写的提示词（用户改提示词 = 与影studio 沟通的成本最低方式），
但留了编辑框——因为「换个角度再试一次」正是这个检查点最有价值的用法。

**不再弹 toast。**
对话框里已经有 Alert 显示结果，再弹一个 toast 会让一次动作看起来像两次。

### 2.4 验收结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 桌面端单测 | `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/video/{storyboard,scene-media,capsule-workspaces,rerender-result}.test.ts preload/index.test.ts` | ✅ 23/23 |
| 桌面端类型 | `desktop/src` 下 `./node_modules/.bin/tsc --noEmit` | ✅ 无输出 |
| 前端单测 | `npx vitest run`（6 个相关文件） | ✅ 32/32 |
| 前端类型 | `dashboard` 下 `npx tsc -b` | ✅ 无输出 |

> **未做实机验证**：Windows + 真实胶囊影studio MCP 的完整闭环
> （交接 → 读分镜 → 试做单镜 → 看到画面 → 整片渲染）仍需人工过一遍。

---

## 3. 已知坑位速查

| 症状 | 根因 | 处理 |
|---|---|---|
| 面板显示 key 而不是中文 | 测试环境的 i18n mock 不查 bundle，第二个参数传对象时返回 key | 组件里用 `t(key, "fallback")` 三参形式，见 `CapsuleStoryboardPanel.tsx` / `CapsuleSceneTryPanel.tsx` |
| antd Table 抛 `Cannot destructure property 'matches'` | 测试里 `vi.restoreAllMocks()` 会清掉 setup 装的 `matchMedia` 实现 | 改用 `vi.clearAllMocks()` |
| JSX 属性里的 Windows 路径少一层反斜杠 | JSX 属性不是 JS 字符串字面量，`\\` 原样传递 | 用常量：`workspaceDir={WORKSPACE}` |
| 影studio 报「找不到分镜 N」 | 界面上显示的编号与影studio 认的编号不一致 | A 阶段已修：`capsuleSceneId()` 复刻影studio 规则 |
| 试做结果显示成空白 | 分镜媒体在 `work/` 下，不在 `release/` 下 | B 阶段已修：另开 `octop://app/video/scene/<cap>` 通道 |
| 面板不显示 | 老桌面端没有 `readStoryboard` 通道 | 预期行为：面板静默不出现，不报错 |

---

## 4. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-06 | 建档：核实 Capsule Cinema 四层预览机制在 Octop GUI 的覆盖情况，确认只接了「审阅分镜」且只显示路径；A 阶段（分镜审阅面板）实施完成并通过验收；B 阶段（单镜试做）待续 |
| 2026-12-06 | B 阶段（单镜试做入口）实施完成：新增 `octop://app/video/scene/<cap>` 通道承载单镜媒体、试做对话框、可改提示词；前后端共 55 个焦点测试全绿，两端类型检查通过。遗留：Windows + 真实影studio MCP 实机验证 |
