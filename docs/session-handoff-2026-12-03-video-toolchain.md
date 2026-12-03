> 类型：会话交接 / 断点续接
> 状态：活文档（2026-12-03 建档）
> 最新核实：2026-12-03
> 取代关系：无（新文档）
> 适用对象：下一次接手本仓库的 LLM 或开发者

# 2026-12-03 会话断点：视频工具链排查与桌面端改造

## 0. 先读这里（30 秒接力）

| 项 | 当前状态 |
|---|---|
| 分支 | `develop` |
| 已提交 | 7 个本次新增提交：`32013e23`、`2919bb12`、`20ea2cab`、`a3f60479`、`4f91e0fa`、`7c31dc2e` 与本文档提交（见 §3 / §6.3） |
| 上游同步 | `feat/portable-video-components` 已合入（合并提交 `a62c0673`） |
| 断点位置 | **「探针与侧栏导航」已收尾并提交**；详见 §6 |
| 未完成动作 | 只剩产品层面的拍板：`docs/video-toolchain-integration-plan.md` 的 A1 / A2 / Q1（见 §6.4） |
| 探针 | `wechat-loopback-probe.ts` 按用户最终决定**保持现状**：留在磁盘上、未跟踪、未提交，不补成正式功能 |
| 已停任务 | 本会话没有需要等待结果的后台任务；dev-hot 的后台运行已结束，不要盲目重启 |
| 接力第一件事 | 若要继续做功能，先看 §6.4 的 A1 / A2 与 Q1 拍板 |

**一句话定位**：用户要从「重新渲染视频」报错一路追到「拆解 → 编辑复刻 → 本地渲染」全链路打通；
机制问题已查清并实机跑通，「探针与侧栏导航」这批改动也已验证、提交。

> **最容易犯的错**：把 `D:\rea-video` 或 `D:\capsule-cinema\output` 根目录当成可重渲染工作区，
> 或者把 `storyboard.jpg` 当成 `storyboard.json`。详见 §2.1。

---

## 1. 会话脉络（用户问了什么 → 得到什么结论）

| # | 用户问题（原话要点） | 结论 / 动作 |
|---|---|---|
| 1 | 「这里要从哪里获取可以重新渲染的资源？」 | 影棚 `reassemble_workspace` 只认 `output/<run>/storyboard.json` + `work/videos/*.mp4`（可选 `work/audios/`），见 §2.1 |
| 2 | 「D:\rea-video 有重渲染资源吗？正常流程是它先拆解，再在当前应用调用 D:\capsule-cinema 编辑、调整、重渲染」 | 没有；rea-video 产物在**自己的** `out/`，不是影棚工作区。它出 `breakdown.json` / `VIDEO.md` / 镜头 JPG / stems / 文字方案，缺 `storyboard.json` 和分镜 MP4 |
| 3 | 「github 上的 develop 有更新，同步下来看看」 | `github/develop` 与本地无差异；真正更新在 `github/feat/portable-video-components`（领先 3 提交），已 `--no-ff` 合并为 `a62c0673`；17 项未提交改动用 `stash -u` 备份后恢复 |
| 4 | 「先实机跑一遍拆解→编辑复刻→本地渲染验证整条链路」 | 跑通，见 §2.3 |
| 5 | 「当前启动是新版本的桌面前端壳吧，确认下」 | 前端是最新，但 Electron 主进程还在加载旧的 `out/main/index.js`，形成「前端新、壳旧」 |
| 6 | 「把 dev-hot.ps1 修改为如果有新代码就要重新打包」 | 已实现自动检测并重建，见 §2.5 |
| 7 | 「还是一样。这是新界面还是旧界面？」 | 新界面。截图文案 `workspaceOutsideOutput` 是合并后新增 key，证明是新版；失败来自影棚内部工作区守卫，不是界面旧 |
| 8 | 「拆解出来的结果应该可以直接重新渲染为原来的视频，为什么会这样？」 | 概念澄清：拆解产物 ≠ 可重渲染工作区；复刻产出 `remake.mp4`，重渲染需要 `storyboard.json` + `work/videos/`，两者是不同路线 |
| 9 | 「检查手动生成的拆解产物为什么桌面端识别不了，两边有什么差异」 | 产物本身完全合法（`list_jobs` 可见、11 个 completed、`get_job` 可读、24 镜头）；根因在前端只读浏览器本地存储「最近一次」，见 §2.7 |
| 10 | 「可以，把拆解历史列表做出来」 | 已实现并提交 `2919bb12`，见 §3 |
| 11 | 「把探针与侧栏导航都一起补上」 | **当前断点**：改动已在工作区，但取舍、验证、提交未完成，见 §4 |

---

## 2. 已确证的机制与结论（不要再从头验证）

### 2.1 重渲染资源的唯一来源与目录契约

影棚 `reassemble_workspace` 的输入契约：

```
output/<run>/
├── storyboard.json        ← 必须有：镜头顺序 + 配音路径
└── work/
    ├── videos/*.mp4       ← 必须有：分镜视频，否则报「没有找到可拼接的视频文件」
    └── audios/            ← 可选
```

- **`storyboard.json` 是「可重渲染工作区」的唯一判据**；`storyboard.jpg` 只是预览图，不是契约。
- `run_concat.py` 从 `storyboard.json` 读镜头顺序与配音路径；桌面端 `isCapsuleWorkspace()` 按此判定。
- 影棚只接受**自己 `output/` 下**的路径。相对路径直调 MCP 时要带 `output/` 前缀。
- `D:\rea-video` 的产物在自己的 `out/` 下（`breakdown.json`、`VIDEO.md`、`shots/`、`stems/`、文字方案），
  **没有** `storyboard.json` 和分镜 MP4，所以**不能**直接喂给 `reassemble_workspace`。
- 三条交接路线里只有 `produce_video(storyboard_only=true)` 产出 `storyboard.json`：
  - `remake_reference.py start` → `remake_brief.md`，不是工作区；
  - `to_capsule.py` / `capsule-draft` → `*.capsule`，是配方不是工作区；
  - `produce_video(storyboard_only=true)` → `general_video_*` + `storyboard.json`，✅ 唯一可用。

### 2.2 Git 同步结果

- `github/develop` 与本地 `develop` 实际无差异。
- 真正更新：`github/feat/portable-video-components`，领先 3 个提交。
- 处理方式：`--no-ff` 合并 → `a62c0673`；本地 17 项未提交改动先 `git stash -u` 再恢复。
- 合并带进来的能力：`LocalRemakeEditor.tsx`、`local-remake.ts`、`capsule-remake-project.ts`、
  五态工作区检查 `checkRerenderWorkspace()`。

### 2.3 全链路实机验证（已通过）

```text
D:\capsule-cinema\.venv\Scripts\python.exe scripts/remake_reference.py start --package <rea-video-output> -o <out>
```

产出：`remake_brief.md`、`remake_brief.json`、`recipe_options.md`、`inputs/reference_sheet.json`。

`renderLocalRemake()` 实机 **18.7 秒**出片：1280×720、H.264 + AAC、54.56 秒；
抽帧确认字幕烧录正确、末镜字卡正确。

### 2.4 本机渲染的两个修复

| 文件 | 问题 | 修复 |
|---|---|---|
| `desktop/src/main/external-apps/local-remake.ts` | 裸 `execFile` 在 Windows 上无法执行 `.bat/.cmd`，报 `spawn EINVAL` | 按 `needsCommandInterpreter` 约定走 `ComSpec /c` |
| 同上 | Remotion 裁剪版 ffmpeg 缺 `pad` 滤镜 | 新增 `assertFfmpegFilters()`，检查 `pad/scale/drawtext/tpad/apad/amix`，缺失抛 `missingRuntime` |
| `dashboard/src/locales/zh.json` / `en.json` | 新错误码没有文案 | 补 `missingRuntime` |
| `desktop/src/main/external-apps/local-remake.test.ts` | 无回归覆盖 | 新增 3 个用例 |

### 2.5 桌面壳版本与 dev-hot 改造

- 现象：前端最新，但 Electron 主进程加载旧的 `out/main/index.js`。
- `utils/dev-hot.ps1` 已改：启动前比较**壳源码最新 mtime** 与 `out/` 中**最早产物 mtime**，有更新自动构建。
  - `-RebuildShell`：强制重建；
  - `-NoRebuild`：跳过自动检测。
- 重建后实机确认 IPC 已注册：`reaVideoRemakeProject`、`reaVideoLocalRemake`、`reaVideoFindRemakeWorkspace`。
- 截图里出现 `workspaceOutsideOutput` 文案 → 该 key 是合并后新增，证明**是新界面**；
  报错来自影棚内部守卫，不是旧界面，也不是 MCP 参数没传到（MCP 日志证明握手正常、11 个工具可用、`reassemble_workspace` 收到了参数）。

### 2.6 手动拆解产物为什么「桌面端识别不了」

实机验证手动 job `b8e01ed42b03`：

- `list_jobs` 能看见，11 个 completed；
- `get_job` 返回的字段是 **`out`**（不是 `out_dir`，前端已做双兼容）；
- `VIDEO.md`、`breakdown.json` 都在，`get_breakdown` 能读到 24 个镜头。

**真正根因**：产物一直是合法且可访问的；`VideoBreakdownModal` 只读浏览器保存的「最近一次」，
`listReaVideoJobs()` 从未被 UI 调用，所以命令行跑出来的任务完全不可见。

**修复**（已提交 `2919bb12`）：弹窗顶部加「拆解历史（N）」折叠面板，
`loadHistory(entry)` → `switchToJob(entry, listed)` → `get_job` 补全 → 整体替换 `saved`，
避免两个任务状态混合。`docs/video-toolchain-integration-plan.md` 的 A5 已标记完成。

---

## 3. 已提交变更（本次会话新增）

| 提交 | 内容 | 验证 |
|---|---|---|
| `32013e23` | local-remake 适配 `.bat` shim（`ComSpec /c`）+ ffmpeg 滤镜能力检测 + 文案 + 3 个测试 | dashboard `tsc -b`、相关测试 37/37；local-remake 3/3；desktop 定向测试 12/12 |
| `2919bb12` | 拆解弹窗历史列表（`VideoBreakdownModal.tsx`） | `VideoDialogs.test.tsx` 6/6 |
| `20ea2cab` | dev-hot 自动重建；文档纳入版本管理 | 实机重建后 IPC 已注册 |

上游合并提交：`a62c0673`（不是本次新写的代码，但同属本轮工作）。

---

## 4. 当前未提交工作区（断点所在）

### 4.1 这一批改动的意图

对应用户第 11 句「把探针与侧栏导航都一起补上」：

- **侧栏导航**：把付费的「分析目标视频」入口从侧栏和极简壳里退掉，
  因为同样的能力已经由「视频拆解」动作行承接（背后是同一个 rea-video MCP 服务）；
- **外部应用列表**：同一个应用可能有两个条目（手工添加 + 预设），id 不同但目录相同，
  导致侧栏重复显示、预设又提示「自动配置」，需要按**目录**去重；
- **探针**：区分「调试探针」与「正式回归测试」，保留该留的，不把调试文件误提交。

### 4.2 文件清单与内容

| 文件 | 状态 | 内容 |
|---|---|---|
| `dashboard/src/utils/externalAppPath.ts` | 新增 | `normalizeExternalAppDir()`（小写、反斜杠转正斜杠、去尾分隔符、去空白）；`dedupeExternalApps()`（按目录去重，首条胜出，禁用条目丢弃） |
| `dashboard/src/utils/externalAppPath.test.ts` | 新增 | 8 个用例覆盖大小写、分隔符、禁用条目、跨应用 |
| `dashboard/src/api/externalAppPresets.ts` | 修改 | `listUnconfiguredPresets()` 除按 id 外，再按规范化目录过滤已配置的 MCP 条目 |
| `dashboard/src/api/externalAppPresets.test.ts` | 修改 | 新增 4 个用例：同目录不同 id、大小写/分隔符差异、禁用条目、不同应用 |
| `dashboard/src/layouts/SidebarExternalApps.tsx` | 修改 | `visible` 由 `entries.filter(enabled)` 改为 `dedupeExternalApps(entries)` |
| `dashboard/src/layouts/sidebarNav.tsx` | 修改 | 注释掉 `video-analysis` 导航项；移除 `FileVideo`、`isPaidTierUser` 导入；**保留 `SIDEBAR_NAV_KEYS` 中的 key** 以兼容旧用户布局 |
| `dashboard/src/layouts/sidebarNav.test.ts` | 修改 | `notRendered` 增加 `video-analysis` |
| `dashboard/src/pages/ProductLibrary/index.tsx` | 修改 | 移除极简壳里的「分析目标视频」按钮及相关导入 |
| `dashboard/src/pages/VideoAnalysis/index.tsx` | **删除** | 页面退役（148 行） |
| `dashboard/src/routes/index.tsx` | 修改 | 移除 lazy import、`pathToKey`、`routeConfigs` 中的 `/video-analysis` |
| `dashboard/src/routes/prefetch.ts` | 修改 | 移除 `/video-analysis` 预取 |
| `docs/PRD.md` | 修改 | §3.2.2 补「工作区从哪来」「模型配置从哪来」；原「对话修改拆解结果并渲染新版」由 §3.2.2 顺延为 §3.2.3，§4 引用同步 |
| `desktop/src/main/external-apps/mcp-client.outcome.test.ts` | 新增 | **正式回归测试**，5 个用例覆盖 `readToolOutcome()` 的无 `ok` 字段、影棚失败信封、结构化 error、issues 兜底、成功信封 |
| `desktop/src/main/sso/wechat-loopback-probe.ts` | 新增（未跟踪） | **调试探针**，234 行，用 Node TLS 探测微信回环端口，解决 Chromium BoringSSL 与微信 TLS 1.2 服务器握手失败 |
| `.tmp-probe/`、`.tmp-wxlogin/` | 已忽略 | 临时调试目录（CDP 脚本、备份 JSON、`oa.json` 843 KB、`wxLogin.js`），已加入 `.gitignore`，内容保留未删 |

### 4.3 探针的取舍（需要接力者拍板/确认）

| 文件 | 建议 | 理由 |
|---|---|---|
| `desktop/src/main/external-apps/mcp-client.outcome.test.ts` | **保留并提交** | `readToolOutcome()` 实现真实存在于 `mcp-client.ts:335` 并在 `:427` 被调用；这是正式回归测试，锁住「MCP 传输成功但影棚信封报失败」的判定 |
| `desktop/src/main/sso/wechat-loopback-probe.ts` | **不要直接提交** | 生产代码没有任何引用（`wechat-loopback-probe` 在仓库里除自身外无 import）；文件本身是排查 Chromium/微信 TLS 问题的调试产物，且含 `rejectUnauthorized: false` |
| `.tmp-probe/`、`.tmp-wxlogin/` | **加入 `.gitignore`，不删内容** | 纯本地调试产物，含机器特定路径和较大的 `oa.json`；加入忽略即可，避免误提交 |

> **最终决定（2026-12-03）**：用户先选过「作为正式功能补齐」，随后明确改为
> **「探针功能用保持现状」**。因此 `wechat-loopback-probe.ts` 留在磁盘上、
> 未跟踪、未提交，也不补 IPC/SSO 调用与测试；不要自作主张把它做成功能。

### 4.4 验证状态

§3 里的验证数字属于前三个提交。§4 这批改动已在 2026-12-03 单独跑过 §6.2 的聚焦检查并通过，
随后提交（见 §6.3）。

---

## 5. 已跑过的验证（历史记录）

| 验证 | 结果 |
|---|---|
| dashboard `tsc -b` | 通过（对应 `32013e23`） |
| dashboard 相关测试 | 37/37 |
| `local-remake.test.ts` | 3/3 |
| desktop 定向测试 | 12/12 |
| `VideoDialogs.test.tsx`（历史列表） | 6/6 |
| `renderLocalRemake()` 实机出片 | 18.7 秒，1280×720 / H.264+AAC / 54.56 秒，抽帧确认字幕与字卡 |
| MCP 握手日志 | 11 个工具正常，`reassemble_workspace` 收到参数 |
| `get_job b8e01ed42b03` | `out` 字段有效，`get_breakdown` 返回 24 镜头 |
| `cd dashboard && npx tsc -b`（§4 改动） | 通过 |
| `npx vitest run` 三个改动测试文件 | 3 文件 / 24 用例全通过（8 + 6 + 10） |
| `cd desktop/src && pnpm run typecheck` | 通过 |
| `node --experimental-strip-types --import … --test main/external-apps/mcp-client.outcome.test.ts` | 5/5 通过 |

---

## 6. 收尾记录与下一步

### 6.1 已完成（2026-12-03）

1. `.gitignore` 末尾已追加：
   ```gitignore
   # Local debug scratch from the rea-video / capsule-cinema toolchain probe
   .tmp-probe/
   .tmp-wxlogin/
   ```
2. 微信回环探针按用户最终决定保持未跟踪、未提交、未补成功能（见 §4.3）。
3. `dashboard/src/pages/VideoAnalysis/index.tsx` 的删除已确认；
   `SIDEBAR_NAV_KEYS` 保留 `video-analysis`，旧布局不会报「unknown sidebar nav item」。
4. §6.2 的聚焦验证已全部通过。

### 6.2 跑过的聚焦验证（按 AGENTS.md 的最小 smoke 规则，各跑各的）

```bash
cd dashboard && npx tsc -b
cd dashboard && npx vitest run src/utils/externalAppPath.test.ts src/api/externalAppPresets.test.ts src/layouts/sidebarNav.test.ts
cd desktop/src && pnpm run typecheck
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/mcp-client.outcome.test.ts
```

> 已知的测试陷阱：Collapse 默认收起时内容不渲染，历史列表测试必须先展开面板。
> 若测试里出现 `Typography.Text type="strong"` 之类类型错误，改用样式而非 `type` 属性。

### 6.3 实际提交

- `a3f60479` `fix(dashboard): 外部应用按目录去重，避免预设重复配置与侧栏重复显示`
- `4f91e0fa` `refactor(dashboard): 退役视频分析入口，由视频拆解动作行承接`
- `7c31dc2e` `test(desktop): 锁定 MCP 工具结果信封判定`
- 本文档、`.gitignore`、`docs/PRD.md`、`docs/video-toolchain-integration-plan.md` 同属一个 docs 提交

### 6.4 之后的任务

回到 `docs/video-toolchain-integration-plan.md`：A1（端到端验收）、A2（工作区内容完整性）
仍待拍板 Q1（交接定位是「造分镜」还是「一条龙出片」）；A7 文档状态同步可顺手做掉。

---

## 7. 坑位速查（本轮踩过的）

| 症状 | 根因 | 处理 |
|---|---|---|
| `spawn EINVAL` | Windows 上裸 `execFile` 执行 `.bat/.cmd` | 走 `ComSpec /c` |
| 渲染缺 `pad` 滤镜 | Remotion 裁剪版 ffmpeg | `assertFfmpegFilters()` 报 `missingRuntime` |
| 报「工作区必须在胶囊影棚输出目录内」 | 传了 rea-video 的 `out/` 或影棚 `output/` 根目录 | 选 `output/<run>/` 且含 `storyboard.json` 的目录 |
| 报「没有找到可拼接的视频文件」 | 没有 `storyboard.json` 或 `work/videos/` 为空 | 不要手填路径，用工作区选择器 |
| 以为是 MCP 参数没传 | 实机日志证明参数收到了 | 看影棚内部守卫，别改 MCP 客户端 |
| 以为是旧界面 | 文案 `workspaceOutsideOutput` 是新版 key | 从文案判断版本，不看直觉 |
| 手动拆解产物「看不见」 | 前端只读 localStorage「最近一次」 | 用拆解历史列表（已修） |
| `get_job` 误判无产物 | 只检查 `out_dir` | 实际返回 `out`，前端已双兼容 |
| 改了后台模型影棚没变 | MCP 会话复用，env 启动时注入 | 重启 MCP 会话或壳 |
| Collapse 测试断言失败 | 默认收起，内容未渲染 | 测试里先展开面板 |

---

## 8. 关键路径与命令

| 用途 | 路径 / 命令 |
|---|---|
| 本仓库 | `D:\Octop-electron`，分支 `develop` |
| 拆解工具 | `D:\rea-video` |
| 渲染工具 | `D:\capsule-cinema` |
| Python 解释器 | `D:\capsule-cinema\.venv\Scripts\python.exe` |
| 复刻入口 | `python scripts/remake_reference.py start --package <rea-video-output> -o <out>` |
| 热加载脚本 | `utils/dev-hot.ps1 [-RebuildShell] [-NoRebuild]` |
| 工作区选择器 | `desktop/src/main/video/capsule-workspaces.ts` |
| 交接逻辑 | `dashboard/src/api/capHandoff.ts` |
| 拆解弹窗 | `dashboard/src/components/VideoBreakdownModal.tsx` |
| 本地渲染 | `desktop/src/main/external-apps/local-remake.ts` |
| MCP 结果判定 | `desktop/src/main/external-apps/mcp-client.ts` 的 `readToolOutcome()` |

---

## 9. 关联文档

- [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md) —— 三类待实施清单与坑位（A1–A8 / B1–B5 / C1–C5 / Q1–Q6）
- [PRD.md §3.2.2](./PRD.md) —— 侧栏动作行与外部应用 MCP 入口
- [rea-video-integration-parameters.md](./rea-video-integration-parameters.md) —— rea-video 全参数面
- [rea-video-feature-tasks.md](./rea-video-feature-tasks.md) —— 分步缓存 F1–F8（A5 与 F5 是同一件事，勿重复做）
- [wechat-open-login.md](./wechat-open-login.md) —— 微信登录背景（探针相关）
- [AGENTS.md](../AGENTS.md) —— 本地验证的最小 smoke 规则

---

## 10. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-03 | 建档：把本轮「重渲染资源来源排查 → Git 同步 → 全链路实机验证 → 渲染修复 → 热加载改造 → 手动拆解不可见根因 → 历史列表」的结论，以及「探针与侧栏导航」未提交改动的取舍与验收清单，整理为断点续接文档 |
| 2026-12-03 | 收尾：临时目录加 gitignore；探针按用户最终决定保持现状；聚焦验证 24/24 + 5/5 通过；改动按主题提交（§6.3），文档状态同步为已完成 |
| 2026-12-03 | 工作区目录选中即校验（未提交）：三条选目录入口统一校验影棚 output 边界，并修掉输入中控件误变下拉的 bug |
| 2026-12-03 | 复刻编辑器自动补齐 + 对白/背景音效分离（未提交）：草稿生成时原片可用即默认 `video: "source"`，旧草稿 load 时升级；新增全局 `dialogueVolume` 与 `musicSource: "original"`，渲染时两路独立混合；桌面 13/13、前端 23/23，并用合成素材实机出片（H.264+AAC，3.02 秒）。注意：改主进程后必须重建 `desktop/src/out` 并**重启应用**；Vite HMR 只更新前端，旧壳会继续使用旧草稿逻辑 |
