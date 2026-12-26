# 桌面端外部应用（MCP）接入手册

> **面向对象**：AI Agent / LLM，以及要改桌面端「侧栏动作行」或「外部应用」相关代码的开发者。
>
> **这份文档要解决什么**：桌面端左侧栏可以通过 MCP 调用本机的其他应用（如胶囊影棚
> Capsule Cinema）。这条链路涉及**前端动作行 → 桌面端 MCP 代理 → 外部应用进程**三段，
> 以及一份**位于用户数据目录**的外部应用配置。这几处的任何一环缺失，用户看到的都是
> 「入口不见了」或「点了没反应」，但根因完全不同。本文给出**判定表**，让 LLM 一次定位。
>
> 关联：[PRD §3.2.1](./PRD.md#321-pc-桌面端视频制作能力范围入口与打包义务2026-11-30-补入)、
> [桌面 Windows 构建](./desktop-windows-build.md)、[交付矩阵](./RELEASE-MATRIX.md)。

---

## 0. 三十秒速查（先看这张表）

**症状 → 根因 → 判据**：

| 症状 | 最可能的根因 | 一句话判据 |
|---|---|---|
| 侧栏**完全没有**这个入口 | 打包吃进了**旧的前端产物** | `grep video-rerender <exe 内嵌 dashboard>/assets/*.js` → 0 处 |
| 入口在，但**点了提示「未找到 XX 外部应用」** | 外部应用未配置 | Windows 绿色版检查 `<应用目录>\data\external-apps.json` 及受管组件安装状态 |
| 入口在，点了**报 MCP 握手失败** | 配置的**命令/参数错**，或解释器没装依赖 | 直接用配置里的 command+args 手动跑一遍 |
| 入口在，点了**超时** | 渲染类调用耗时 > 默认预算 | 确认走的是 `timeoutMs` 长预算（渲染 1 小时） |
| 入口在，点了**路径报错 workspace_dir does not exist** | 工作区路径解析口径不一致 | 见 §4.3 |
| 入口在，但**老用户看不到** | 存量侧栏布局把新 key 当隐藏项 | `NEWLY_ADDED_NAV_KEYS` 是否含该 key |
| 抽屉里**没有「检测到可自动配置的应用」** | preset 未命中本机目录，或壳太老没有 `presets?()` | 见 §3.5「排查：提示没出现」 |
| 想**加一个新的外部应用** | 只改壳侧 preset 定义，前端零改动 | 见 §3.5 |

---

## 1. 架构：三段链路，各司其职

```
┌─────────────────────────────────────────────────────────────┐
│  dashboard（前端，React）                                     │
│  ├─ layouts/sidebarNav.tsx      声明侧栏项，区分「路由行」与「动作行」│
│  ├─ layouts/Sidebar.tsx         渲染 + onAction 回调          │
│  ├─ components/VideoReRenderModal.tsx  动作对话框            │
│  └─ api/capsuleCinema.ts        MCP 客户端（定位外部应用、组装参数）│
└────────────────────────┬────────────────────────────────────┘
                         │ preload IPC
                         │ externalApps.invoke(id, {tool, payload, timeoutMs})
┌────────────────────────▼────────────────────────────────────┐
│  desktop（Electron 壳，主进程）                                │
│  └─ main/external-apps/                                        │
│     ├─ manager.ts     入口持有者，唯一允许起外部进程的地方        │
│     ├─ mcp-client.ts  手写 JSON-RPC 2.0 over stdio            │
│     ├─ validate.ts    校验 path/command 是否可用                │
│     └─ store.ts       读写 external-apps.json                  │
└────────────────────────┬────────────────────────────────────┘
                         │ spawn(command, args, {cwd, env})
┌────────────────────────▼────────────────────────────────────┐
│  外部应用（例：胶囊影棚 capsule-cinema）                          │
│  └─ scripts/mcp_server.py → lib/src/mcp_server/server.py        │
│     FastMCP，11 个工具，stdio 传输                              │
└─────────────────────────────────────────────────────────────┘
```

**职责边界（重要）**：

- **桌面端不硬编码任何工具名**。`mcp-client.ts` 只提供通用的 `tools/call`，
  工具名（如 `reassemble_workspace`）由前端传入。
  → **新增一个 MCP 工具不需要改桌面端**，只改前端即可。
- **前端不自己起进程**。它只通过 preload 的 IPC 通道喊桌面端代劳。
- **外部应用不感知 Octop**。它是一个独立 MCP server，能被任何 MCP 客户端调用。

---

## 2. 侧栏「动作行」与「路由行」的区别

侧栏有两种行，**不要混淆**：

| |路由行 | 动作行（NavAction） |
|---|---|---|
| 有 `path` | ✅ | ❌（**必须没有**） |
| 点击行为 | 路由跳转 | 执行 `onAction(action)` |
| 典型例子 | 「视频制作」「本机素材库」 | 「重新渲染视频」「视频拆解」「修改配音」 |
| 定义位置 | `sidebarNav.tsx` 的 `NavItem` | 同上，额外带 `action` 字段 |

```ts
// dashboard/src/layouts/sidebarNav.tsx
export type NavAction = "video-rerender" | "video-breakdown" | "video-narration";

export interface NavItem {
  key: string;
  path?: string;          // 动作行必须省略
  labelKey: string;
  action?: NavAction;     // 动作行走这个
  disabled?: boolean;
  disabledReasonKey?: string;
}
```

### ⚠️ 改侧栏必须同步的位置（当前布局本机存储）

当前侧栏布局由前端本机按用户保存（`dashboard/src/layouts/sidebarNavStorage.ts`，`localStorage`，键 `octop:sidebar-nav-layout:v1:<userId>`），新增侧栏项只需同步下面前三处。第 4 处是旧版远程 `sidebar_nav` 接口的兼容白名单，当前前端不再提交 `sidebar_nav`，**不要为新侧栏 key 修改第 4 处**。

漏掉任何一处，入口都可能「存在但看不见」：

| # | 位置 | 漏了会怎样 |
|---|---|---|
| 1 | `dashboard/src/layouts/sidebarNav.tsx` → `SIDEBAR_NAV_KEYS` | 侧栏自定义器不认识该 key |
| 2 | 同上 → `SIDEBAR_GROUPED_NAV_KEYS` | 分组归属判定失败 |
| 3 | 同上 → `NEWLY_ADDED_NAV_KEYS` | **老用户保存过的布局会把新 key 当成"用户删掉的项"而隐藏** |
| 4 | `src/octop/infra/users/preferences.py` → `SIDEBAR_NAV_KEYS`（旧版兼容） | 仅旧版前端仍走 `PATCH /api/preferences` 的 `sidebar_nav` 时相关；当前前端已改为本机存储 |

> **第 3 条是最隐蔽的**：`sidebarNavLayout.ts` 的 `editorFromCatalog()` 把「存储的布局里没提到的
> key」一律视为隐藏。**新版本新增的 key 必须显式加进 `NEWLY_ADDED_NAV_KEYS`**，
> 才会回落到默认位置而不是消失。
> 现成例子：`export const NEWLY_ADDED_NAV_KEYS = ["video-wizard", "video-rerender", "video-breakdown", "video-narration"] as const;`

> **公共后台边界（T-008，2026-12-22 记录）**：第 4 处 `src/octop/infra/users/preferences.py` 属于公共后台。
> T-008 A 组 PR #85 曾为 `/micro-drama` 侧栏项在该文件 `SIDEBAR_NAV_KEYS` 增加 `"micro-drama"` 一行；
> `feature/t008-integration` 已把侧栏布局改为前端本机存储，该白名单随之**冻结**：既有条目（含 `"micro-drama"`）
> 保留供旧版远程布局读出并一次性迁移，但**不再为新侧栏 key 增加条目**。
> 后续新增侧栏项只同步前三处；确需改动第 4 处须先与公共后台归属方 `octop_blender` 确认。
> 详见 [PRD §4.1.1.3](./PRD.md#41113-双机开发任务的公共后台边界t-0082026-12-22-记录)。

### ⚠️ 临时隐藏名单

`sidebarNav.tsx` 里的 `TEMP_HIDDEN_NAV_KEYS` 是产品侧主动隐藏某些入口的开关。
**新入口不要加进去**——加进去等于功能写了但永远看不见。当前内容：

```ts
export const TEMP_HIDDEN_NAV_KEYS: readonly string[] = [
  "personalization", "channels", "connectors",
  "skill-packages", "knowledge-bases", "bridge",
];
```

---

## 3. 外部应用配置（最常见的「入口在但用不了」）

> **口径说明（feat/portable-video-components）**：本节的 JSON 示例和 `external-apps.json`
> 是旧的手工外部应用配置路径。当前绿色版受管组件另有开发期源码覆盖入口，配置变量、
> 解析顺序和验证方式见[视频组件本地源码调试](./design/portable-video-components/PRD.md#11-开发期本地源码调试)。
> 该覆盖只影响受管 `managed-rea-video` 与 `managed-capsule-cinema` 两个 **MCP** 条目，
> 不会改写本节的手工条目。

### 3.1 配置文件在哪

Windows 绿色版中，配置位于 `Octop.exe` 同级的 `data/`。其他平台按 Electron 的数据目录规则解析。

| 平台 | 路径 |
|---|---|
| Windows 绿色版 | `<应用目录>\data\external-apps.json` |
| macOS | `~/Library/Application Support/octop-desktop/external-apps.json` |
| Linux | `~/.config/octop-desktop/external-apps.json` |

Windows 绿色版的组件路径、缓存和搬移验收见 [Windows 绿色版目录隔离](./windows-green-directory.md)。

### 3.2 配置格式

```json
[
  {
    "id": "ext_capsule_cinema",
    "name": "胶囊影棚 (Capsule Cinema)",
    "kind": "mcp",
    "path": "D:\\capsule-cinema",
    "command": "D:\\capsule-cinema\\.venv\\Scripts\\python.exe",
    "args": ["D:\\capsule-cinema\\scripts\\mcp_server.py"],
    "cwd": "D:\\capsule-cinema",
    "description": "可选备注，显示在侧栏条目旁",
    "enabled": true
  }
]
```

字段规则（`store.ts` → `sanitizeEntry()` 强制）：

| 字段 | 必填 | 约束 |
|---|---|---|
| `id` | ✅ | 非空字符串，≤64 字符。**稳定 ID**，编辑时不要变 |
| `kind` | ✅ | `"mcp"` 或 `"cli"`，其它值整条丢弃 |
| `path` | ✅ | 应用目录绝对路径，≤512 字符 |
| `command` | ✅ | 启动命令，≤512 字符。绝对路径原样用；裸名先查 `path` 再查 `PATH` |
| `args` | — | 字符串数组，≤32 项，每项 ≤512 字符 |
| `cwd` | — | 工作目录，缺省用 `path` |
| `name` | — | ≤60 字符，缺省用 `id` |
| `description` | — | ≤200 字符 |
| `enabled` | — | `false` 则从侧栏隐藏但保留配置 |

### 3.3 前端如何识别「胶囊影棚」条目

`dashboard/src/api/capsuleCinema.ts` → `findCapsuleCinemaEntry()`：

1. 先筛出 `kind === "mcp"` **且** `enabled === true` 的条目；
2. 再按顺序匹配：
   - `path` 含 `capsule-cinema`（不区分大小写）← **最可靠，推荐让 studio 目录名带上这个**
   - 或 `name` 含 `capsule`
   - 或 `name` 含 `胶囊`

> ⚠️ **命名建议**：外部应用目录名请保留 `capsule-cinema` 这类稳定标识。
> 改名成 `studio` 或 `video-tool` 会让 `path` 匹配失效，只能靠 `name` 兜底。

### 3.4 配置怎么写才安全

- **JSON 里的反斜杠要转义**：Windows 路径写 `D:\\capsule-cinema`，不是 `D:\capsule-cinema`。
  （用编辑器生成 JSON 时通常自动处理；手写容易漏。）
- **`command` 用绝对路径**：`resolveCommand()` 对裸名会先查 `path` 目录再查 `PATH`，
  但桌面应用的 `PATH` 往往和交互式终端不同（GUI 应用继承的环境变量更少），
  **裸名 `python3.12` 很可能解析不到**。用绝对路径最稳。
- **先手动验证命令能跑**：把 `command` + `args` 拼起来在终端执行，
  应该看到 MCP server 的 stderr 启动横幅（或 `--check` 的 ready 消息），而不是报错。

### 3.5 一键配置（preset）与「如何新增一个外部应用 preset」

除了手填表单，「外部应用」抽屉顶部还有一块**自动配置**提示：shell 探测到本机装了的
外部应用时，逐个列出应用名 + 目录，点「自动配置」就写进 `external-apps.json`。
配置完提示自动消失（该 preset 已配置），条目出现在下方列表。

链路（前端只有一层胶水，没有第二套配置逻辑）：

| 层 | 落点 | 职责 |
|---|---|---|
| 壳（事实来源） | `desktop/src/main/external-apps/preset-paths.ts` → `PRESET_APPS` | 声明「有哪些应用、可能装在哪些目录、脚本、解释器」 |
| 壳（探测） | `resolvePreset()` / `externalApps.presets?()` | 逐个候选目录 `existsSync`，命中就返回 `available: true` 的 preset |
| 前端（API） | `dashboard/src/api/externalAppPresets.ts` | `listUnconfiguredPresets()` 按 **id + 规范化 path** 双重去重；`applyExternalAppPreset()` 落盘 |
| 前端（UI） | `dashboard/src/components/ExternalAppPresets.tsx` | 通用组件，只渲染 shell 下发的列表；挂在抽屉与视频对话框里 |

#### 新增一个外部应用 preset = 只改壳，前端零改动

这是可扩展性的硬约束（**前端不得硬编码任何应用名/路径**）。
**现在还有 manifest 这条路（连壳都不用改）**：应用自带一份
`octop-extension.json` 即可被发现、列出工具并调用，见 §9。preset 适合
官方随包分发的应用；manifest 适合第三方 / 用户自装的应用。步骤：

1. **在 `desktop/src/main/external-apps/preset-paths.ts` 的 `PRESET_APPS` 里加一项**：

   ```ts
   {
     id: "preset-my-tool",              // 稳定 id，同时作为条目 id；≤64 字符，定了就别改
     name: "我的工具",                   // 展示名
     candidates: ["D:\\my-tool", "C:\\my-tool"], // 候选目录，最可能的排前面
     script: "scripts/mcp_server.py",    // MCP 服务脚本，相对应用目录
     interpreters: [".venv\\Scripts\\python.exe"],   // 候选解释器，相对应用目录
     description: "干什么用（MCP）",       // 条目备注
   }
   ```

   字段含义（`PresetApp` 接口）：`candidates` 按顺序试，第一个存在的目录胜出；
   `interpreters` 同理；两者都相对应用目录，所以项目放在哪都能用。

2. **重新构建桌面壳**（`build-exe.ps1`，注意 §5.1：它**不构建前端**）。

3. **前端什么都不用改**：抽屉和视频对话框读的是同一个 `externalApps.presets?()`，
   新 preset 会自动出现在「检测到可自动配置的应用」里，点一下即可配置。

> 只要宿主 shell 暴露 `externalApps.presets?()`，前端就认；老壳没有这个通道时列表为空、
> 提示整块不渲染。也就是说**降级是安全的**，不会出现半个入口。

#### 为什么路径必须由壳来解析

渲染进程没有文件系统权限，前端写死一个目录，项目换个盘符就静默失效。
所以 preset 里存的是**候选目录**，由壳探测后把真实路径下发给前端；前端只负责展示和落盘。

#### 排查：提示没出现

| 现象 | 原因 |
|---|---|
| 整块提示都不见了 | 老 shell 无 `presets?()` 通道；或本机没有任何 preset 命中候选目录（`available: false`） |
| 某个应用没列出 | 该应用不在 `candidates` 里找到；或**已配置**（id 相同，或 `path` 规范化后相同） |
| 点了「自动配置」条目仍为红 | 壳校验失败，条目上会显示 `validation.message`（多为解释器/脚本路径不存在） |

---

## 4. MCP 调用协议要点

### 4.1 桌面端用的是手写 JSON-RPC（不是 SDK）

`desktop/src/main/external-apps/mcp-client.ts` 刻意**不依赖 MCP SDK**：
外部应用可能没装对应运行时，桌面壳不能因此产生依赖。

- 传输：**stdio**，一行一个 JSON-RPC 2.0 消息
- 握手：`initialize` → `notifications/initialized` → `tools/list` / `tools/call`
- 协议版本：客户端硬编码 `2025-06-18`（与服务端 FastMCP 协商结果一致）

### 4.2 超时预算

| 场景 | 预算 | 常量 |
|---|---|---|
| 握手 | 20 秒 | `HANDSHAKE_TIMEOUT_MS` |
| 普通工具调用 | 180 秒 | `CALL_TIMEOUT_MS` |
| **渲染类调用** | **1 小时** | `LONG_CALL_TIMEOUT_MS` / 前端 `REASSEMBLE_TIMEOUT_MS` |

渲染要跑 ffmpeg 和供应商 SDK，几分钟起步，**必须走长预算**。
前端在 `invokeExternalApp(..., { timeoutMs })` 里显式传，桌面端 `manager.ts` 透传给 `mcp-client.ts`。

### 4.3 ⚠️ 路径解析：前端与服务端口径不同（但实际等价）

这是最容易误判的一处。

**MCP 服务端**（`lib/src/mcp_server/tools.py`）把相对路径解析到**项目根**：

```python
workspace = Path(workspace_dir).expanduser()
if not workspace.is_absolute():
    workspace = (PROJECT_ROOT / workspace).resolve()
```

**前端**（`dashboard/src/api/capsuleCinema.ts` → `resolveWorkspaceDir()`）解析到 **`<studio>/output/`**：

```
"run3"        →  D:/capsule-cinema/output/run3
"output/run3" →  D:/capsule-cinema/output/run3
绝对路径       →  原样透传
```

**为什么不等价却不出错**：前端主动补齐了 `output/` 前缀（因为 `output_guard` 强制
工作区必须在 `output/` 下），所以两边最终都命中 `output/<name>`。

**但要注意**：如果你**绕过前端**直接用 MCP 客户端调 `reassemble_workspace`，
必须传 `output/run3` 而不是 `run3`，否则会报 `workspace_dir does not exist`。

### 4.4 路径守卫在哪一层

文档常说「产出目录被限制在 `output/` 下」，但**拦截点比想象的深一层**：

- MCP 工具层 `reassemble_workspace` **只校验目录是否存在**，不校验是否在 `output/` 下；
- 越界拦截发生在它调用的**子脚本** `scripts/run_concat.py` 里
  （`require_workspace_under_output` → `require_under_output`）。

行为正确（越界会报错），但错误是经子进程 stdout 回传的，**错误信息形态不同**——
排查时别以为是 MCP 层拒绝的。

### 4.5 失败语义

MCP 层与 CLI 层用**同一套 envelope**（`ok` / `status` / `data` / `issues`）：

- MCP：`result.isError === true` 表示失败，文本在 `result.content[].text`
- CLI：exit code 0 = 成功，1 = 失败，JSON 打到 stdout

服务端的铁律：**失败是数据，不是异常**——工具永不抛 traceback，因为抛异常的���具
对 Agent 来说很难恢复。

---

### 4.6 从拆解结果创建复刻项目

拆解完成页通过 `octopDesktop.reaVideoResult.remakeProject` 创建和打开复刻项目。Electron 根据 rea-video `get_job` 确认任务已完成、结果目录一致，并检查 `VIDEO.md` 和 `breakdown.json`。Capsule Cinema 的 `remake_reference.py start` 读取拆解包并生成复刻简报、配方选项和镜头参考表，此步骤无付费生成调用。

项目保存在 Capsule Cinema `output/remake-<id>` 下。重复提交同一个拆解任务返回同一项目。渲染进程仅传递任务 ID 和拆解结果目录，由主进程选择本地规划入口和项目路径。

复刻编辑器通过 `octopDesktop.reaVideoResult.localRemake` 载入及保存 `local-draft.json`、选择本机素材和渲染。草稿包含镜头顺序、时长、字幕、画幅、分辨率和适配方式。镜头可以使用原片对应片段或本机导入的素材。每个镜头可编辑对白台词并独立选择对白音轨，整片单独选择背景配乐。拆解包有分离产物时，编辑器提供人声 `stems/vocals.wav` 和伴奏 `stems/music.wav`，保持参考时间轴。用户也可导入自己的对白音频和配乐。编辑台词只保存文本，音频由所选音轨提供。提交后由本机 FFmpeg 生成 `release/local-remake.mp4`，校验非空成片后提供桌面预览。原片复用由用户选择，渲染无需付费模型。

#### 4.6.1 渲染版本

复刻项目的每次「应用并渲染」产出**独立版本**，不覆盖上一版：

```
<project>/local-draft.json              # 当前工作草稿
<project>/local-draft.v<N>.json          # 第 N 版草稿快照
<project>/release/local-remake.mp4       # 兼容路径：最新一版的副本
<project>/release/v<N>/local-remake.mp4  # 第 N 版成片
```

- 版本号 `N` 从 1 起**单调递增**；渲染失败时版本号仍在，重试**复用同一版本号**，不新建版本。
- 旧版本成片保留可回看；渲染失败**不覆盖**已成片（渲染在暂存目录完成，非空校验通过后才落到版本路径）。
- 兼容路径 `release/local-remake.mp4` 是**副本**而非硬链，两份文件各有时间戳，「这次渲染是不是刚才那次」仍可用指纹判断。
- 草稿快照是改动卡「修改前」的唯一来源：草稿本身被覆盖后，原始文案只存在于版本快照与 `inputs/reference_sheet.json` 里。

#### 4.6.2 对话改片（改动卡）

编辑器内置对话面板：用户用自然语言描述修改，桌面端规划出**逐镜头的文案前后对照**（改动卡），用户确认后应用到草稿并渲染为新版本。

- 规划走中转站 LLM（凭据取自后台当前模型），请求体**只由分镜摘要构造**——镜头号、字幕文本、配音文案文本。不含本机路径、素材库内容或缩略图；边界由请求体结构保证，不依赖提示词自律。
- 改动卡的「修改前」取自项目当前状态，**不取模型自述**——模型记错旧文案也不会让卡片说谎。
- 字幕改后**烧录进画面**，成片立即可见；配音文案只记录进草稿与版本，声音仍由所选音轨决定（本机渲染管线不读台词文本）。
- 模型不可达时回落到本地规则：按序数（「第一个镜头」）或被引用的原文定位镜头。

#### 4.6.3 胶囊影棚的改动卡（多镜头多字段）

影棚编辑面板（`CapsuleAgentPanel.tsx`）另有一条**改动卡**链路：用户用自然语言描述修改，桌面端规划出**逐镜头、逐字段的改动前后对照**，用户逐张确认后交给影棚执行。

它与 4.6.2 的复刻改动卡**不是同一条链**，也不要互相复用代码：

| | 复刻项目（4.6.2） | 胶囊影棚（本节） |
|---|---|---|
| 改什么 | 字幕 / 配音文案两个纯文本字段 | 结构化 edit kind：`image_region` / `video` / `voice` / `voice_captions` |
| 一张卡的形状 | 固定两个文案字段 | `changes: {field, before, after}[]`，字段可为字幕 / 对白 / 画面提示词 |
| 执行动作 | 写回本地草稿 + 本机 ffmpeg 渲染 | 走影棚 MCP `preview_edit`，**可能付费** |
| 面板 | `LocalRemakeEditor.tsx` | `CapsuleAgentPanel.tsx` |

链路与不变量：

- **通道独立**：影棚走 `octop:capsule-agent:change-cards`（`capsuleAgentChangeCards`），与单 edit 提案的 `octop:capsule-agent:plan`（`capsuleAgentPlan`）**各走各的**。后者回答「该跑哪一次编辑」，前者回答「每个镜头现在是什么、改完是什么」。
- **共用校验链**：两个通道的工作区读取与全部校验（entry 存在/启用/是影棚/`validation.ok`、`kind=mcp`、工作区在 `output` 内、`read_editable_project` 可用）走同一个 `readCapsuleProjectSnapshot()`，**不复制两份**——改动卡不可能被规划到一个单 edit 路径会拒绝的工作区上。
- **数据边界**：发给模型的请求体**只由分镜摘要构造**——镜头 id、标签、字幕文本、对白文本。不含 `snapshot.assets[].path`、不含任何本机路径或缩略图；边界由请求体结构保证，不依赖提示词自律。
- **「修改前」取自 snapshot**：字幕取 `snapshot.captions`、对白取 `snapshot.dialogue`，按镜头 id 对齐。**模型给的 before 字段一律丢弃**——模型记错旧文案也不会让卡片说谎。
- **画面提示词没有「修改前」**：影棚保存的是画面本身，不是生成它的提示词，所以这一栏**按「新增画面描述」呈现，不画删除线**（画一条空白删除线会让用户以为数据丢了）。字幕与对白仍是真实的删除线前后对照。
- **模型优先、规则兜底**：模型不可达时回落到本地规则；规则**改不了文案**，此时卡片如实标注「没有改写文案」，不假装改写成功。
- **逐张采纳，不批量执行**：影棚的 `preview_edit` / `repair_scene` 可能调用付费视频供应商，因此每张卡单独确认后才可能产生付费调用，**不提供「一键批量执行」入口**。一张卡若同时要求改文案和改画面，影棚一次只跑一种 kind，因此拆成两个采纳动作。

实现落点：

| 文件 | 角色 |
|---|---|
| `desktop/src/main/external-apps/capsule-change-cards.ts` | 改动卡规划器（prompt 构造、归一化、model / rules 两条路） |
| `desktop/src/main/index.ts` | `capsuleAgentChangeCards` handler + 共用的 `readCapsuleProjectSnapshot()` |
| `desktop/src/shared/ipc-contract.ts` | 通道与 `CapsuleChangeField` / `CapsuleChangeCard` / `CapsuleChangeCardsResult` 类型 |
| `desktop/src/preload/index.ts` | 暴露 `capsuleAgentChangeCards(appId, workspaceDir, intent, token?)` |
| `dashboard/src/components/CapsuleChangeCardList.tsx` | 改动卡渲染与逐张采纳 |
| `dashboard/src/components/CapsuleAgentPanel.tsx` | 「生成改动卡（只读）」入口 |

实施规格与分阶段验收见 [design/video-production-workbench/capsule-multi-change-card-ticket.md](./design/video-production-workbench/capsule-multi-change-card-ticket.md)。


## 5. 打包：最容易踩的坑（务必读）

### 5.1 ⚠️ `build-exe.ps1` **不构建前端**

这是「入口不见了」的第一号根因。

`src/octop/dashboard` 是**唯一**的 Dashboard 来源（由 `make build-frontend` 产出）。
`build-exe.ps1` 的第 4 步只做 `robocopy /MIR`，把**已有**的产物同步进安装目录：

```
src\octop\dashboard  --robocopy /MIR-->  <stage>\packages\octop\dashboard
```

**它自己不跑 `npm run build`。**

而打包前置检查只校验 `src/octop/dashboard/index.html` **是否存在**，
**不校验新鲜度** → 旧产物在即放行 → **静默产出缺少新功能的 EXE**。

> **铁律：改完 `dashboard/` 后，必须先重建前端再打包。**
> ```bash
> cd dashboard && npm run build     # 产出到 ../src/octop/dashboard
> # 或
> make build-frontend
> ```
> 不重建 = 打出来的还是旧前端 = 白打包。

### 5.2 打包版加载的是**内嵌**前端

`resolveRemoteDashboardUrl()` 在 `packaged === true` 时返回 `null`，
所以打包版**必然**加载内嵌 dashboard（`registerProtocol(dashboardDir)`）。

→ **内嵌资源是否更新，直接决定用户能否看到新入口。**

（打包版仍连远程后台 `https://ocbot.aixifs.com/videogen`，那是 S7 架构，
只影响 API，不影响前端来源。）

### 5.3 验证产物确实带新代码

打包后**必须**验证，不要只看时间戳：

```bash
# 1. 内嵌 dashboard 的索引哈希应与源产物一致
grep -o 'assets/index\.[A-Za-z0-9_-]*\.js' \
  desktop/src/release/win-unpacked/resources/portable/packages/octop/dashboard/index.html
grep -o 'assets/index\.[A-Za-z0-9_-]*\.js' src/octop/dashboard/index.html

# 2. 直接搜新功能的特征串
grep -rc "video-rerender" \
  desktop/src/release/win-unpacked/resources/portable/packages/octop/dashboard/assets/*.js | grep -v ":0"

# 3. 桌面壳的 MCP 链路是否完整（asar 内）
asar extract <resources/app.asar> <临时目录>
grep -c "timeoutMs" <临时目录>/out/main/index.js      # 期望 ≥1
grep -c "tools/call" <临时目录>/out/main/index.js      # 期望 ≥1
```

> **asar 工具的坑**：`asar extract-file` 在本仓库会**静默失败**，并把文件写到
> **当前工作目录**（曾误生成 `desktop/src/index.js`）。用 `asar extract <asar> <目标目录>`
> 解到独立目录再 grep，用完清理，并检查 `git status` 有没有冒出新文件。

### 5.4 打包命令

```powershell
# 预检（工具链是否齐全）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Check

# 完整打包
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1
```

> **在 Bash 里调 `powershell` 会被安全策略拦截**，请用 PowerShell 工具执行。

产物：
- `desktop/src/release/Octop-desktop-windows-amd64-<version>.zip`（免安装绿色包）
- `desktop/src/release/win-unpacked/Octop.exe`（免安装目录）

### 5.5 环境变量陷阱

本机 shell 里存在 `ELECTRON_RUN_AS_NODE=1`。它会让 Electron **以纯 Node 模式运行**：
`require("electron").app` 变成 `undefined`，应用静默不启动、日志不写。

**跑桌面端相关探针/调试前先 `unset ELECTRON_RUN_AS_NODE`。**

---

## 6. LLM 排障决策树

```
侧栏看不到入口
  │
  ├─ grep 新功能特征串 <exe 内嵌 dashboard>/assets/*.js
  │    ├─ 0 处 → 打包吃了旧前端
  │    │    └─ 修复：cd dashboard && npm run build  →  再跑 build-exe.ps1
  │    └─ 有 → 继续往下
  │
  ├─ 检查 TEMP_HIDDEN_NAV_KEYS 是否含该 key
  │    └─ 含 → 产品主动隐藏（正常，勿"修复"）
  │
  ├─ 检查 NEWLY_ADDED_NAV_KEYS 是否含该 key
  │    └─ 不含 → 老用户布局会隐藏它 → 加进去
  │
  ├─ 检查前三处侧栏 key 是否同步（布局已本机存储；后台白名单仅兼容旧客户端）
  │    └─ 漏 → 按 §2 的表补齐
  │
  └─ 入口在但点了报错
       │
       ├─ 「未找到 XX 外部应用」
       │    └─ 查应用目录\data\external-apps.json 是否匹配，并检查受管组件安装状态
       │       （注意目录名，不是 ~/.octop/，也不是历史的 Octopus8/）
       │
       ├─ MCP 握手失败
       │    └─ 手动跑配置里的 command+args，看 stderr
       │
       ├─ 超时
       │    └─ 确认走 timeoutMs 长预算（渲染 1 小时）
       │
       └─ workspace_dir does not exist
            └─ 相对路径要带 output/ 前缀（见 §4.3）
```

---

## 7. 改完之后

按仓库规范（见 `AGENTS.md`）：

- **本地只做冒烟**，不跑全量测试套件；全量交给 CI。
- 前端改动至少跑：`npx tsc -b` + 受影响的那一个测试文件。
- 桌面端改动至少跑：`pnpm run typecheck` + 受影响的那一个测试文件
  （`node --test`，注意 TS 导入无扩展名，需要 `--import ./scripts/register-extensionless-ts.mjs`）。
- 改了 `dashboard/` → **记得重建前端**，否则打包等于没改（§5.1）。

---

## 8. 快速参考：关键文件

| 关注点 | 文件 |
|---|---|
| 侧栏项声明 | `dashboard/src/layouts/sidebarNav.tsx` |
| 侧栏渲染 + 动作回调 | `dashboard/src/layouts/Sidebar.tsx` |
| 动作行按钮 / 折叠态图标 | `dashboard/src/layouts/SidebarNavItemButton.tsx`、`SidebarCollapsedIconNav.tsx` |
| 布局合并（新老 key 处理） | `dashboard/src/layouts/sidebarNavLayout.ts` |
| MCP 客户端（前端侧） | `dashboard/src/api/capsuleCinema.ts` |
| 外部应用 API 封装 | `dashboard/src/api/externalApps.ts`、`dashboard/src/utils/desktopBridge.ts` |
| 外部应用抽屉（含一键配置入口） | `dashboard/src/components/ExternalAppsDrawer.tsx` |
| 一键配置 preset（前端胶水 + UI） | `dashboard/src/api/externalAppPresets.ts`、`dashboard/src/components/ExternalAppPresets.tsx` |
| **新增 preset 只改这里** | `desktop/src/main/external-apps/preset-paths.ts`（§3.5） |
| **manifest 格式 / 解析** | `desktop/src/main/external-apps/extension-manifest.ts`（§9） |
| **通用注册表（不认应用名）** | `desktop/src/main/external-apps/extension-registry.ts` |
| **内置 manifest 提供者** | `desktop/src/main/external-apps/managed-registry.ts` |
| **扩展发现（只读扫描）** | `desktop/src/main/external-apps/extension-discovery.ts` |
| **远程 MCP（streamable_http）** | `desktop/src/main/external-apps/mcp-http-client.ts` |
| **连接诊断** | `desktop/src/main/external-apps/manager.ts`（`diagnose()`）、`dashboard/src/components/ExtensionDiagnostics.tsx` |
| **通用工具目录 UI** | `dashboard/src/components/ExtensionToolCatalog.tsx`、`dashboard/src/api/extensions.ts` |
| 动作对话框 | `dashboard/src/components/VideoReRenderModal.tsx` |
| 桌面端 MCP 代理 | `desktop/src/main/external-apps/mcp-client.ts`、`manager.ts` |
| 配置校验 / 存储 | `desktop/src/main/external-apps/validate.ts`、`store.ts` |
| IPC 契约 | `desktop/src/shared/ipc-contract.ts` |
| 后端侧栏键（旧版远程布局兼容） | `src/octop/infra/users/preferences.py` |
| 打包脚本 | `build-exe.ps1`（**注意不构建前端**） |
| 外部应用自身文档 | `D:\capsule-cinema\docs\mcp.md` |

---

## 9. 扩展架构：manifest 接入（2026-12-07 建档，实施中）

> **状态**：需求已定稿，实施中。完整需求与验收见
> **[MCP 扩展架构需求](./mcp-extension-architecture-requirements.md)**。
> 本节是给后续开发者的**速览**，规格以那份文档为准。

### 9.1 为什么要有这条

§3.5 说「新增一个外部应用 preset = 只改壳」。**那条路仍然有效，但要求改壳的
TypeScript 源码并重新打包**——加第三个应用就不是「加个配置」而是「改产品代码」。

扩展架构要把它变成**两条路**：

| 接入方式 | 要改什么 | 适合 |
|---|---|---|
| **preset**（§3.5，已有） | 壳的 `preset-paths.ts` + 重新打包 | 官方随包分发的应用 |
| **manifest**（本节，新增） | **什么都不用改** —— 应用自带一份清单 | 第三方 / 用户自装的应用 |

**判据**：加一个新应用后，**不需要改 `desktop/src/main/` 下的任何 TypeScript 源码**
就能被发现、列出工具并调用 —— 这是这套架构的核心验收（AC-13）。

### 9.2 manifest 是什么

应用目录根下一个 `octop-extension.json`，**应用自己描述自己**：

```json
{
  "schemaVersion": 1,
  "id": "my-tool",
  "name": { "zh": "我的工具", "en": "My Tool" },
  "description": { "zh": "干什么用的" },
  "version": "1.2.0",
  "kind": "mcp",
  "transport": {
    "type": "stdio",
    "command": ".venv/Scripts/python.exe",
    "args": ["scripts/mcp_server.py"]
  }
}
```

远程 MCP 用 `"transport": { "type": "streamable_http", "url": "https://..." }`。

### 9.3 目录布局

| 位置 | 用途 |
|---|---|
| `<appData>/components/<id>/` | 受管组件根目录 |
| `<appData>/components/<id>/octop-extension.json` | 该组件的 manifest |
| `<appData>/components/<id>/python/python.exe` | 组件自带解释器（优先） |
| `<appData>/runtime/python/python.exe` | 共享解释器（兜底） |
| `<appData>/extensions/<id>/` | 用户自装扩展根目录 |

### 9.4 与现有链路的关系

- **三段链路不变**：前端 → preload IPC → 桌面端 MCP 代理 → 外部应用进程。
  manifest 只影响「**桌面端怎么找到并理解这个应用**」。
- **桌面端不硬编码工具名**这条铁律不变：工具名来自 `tools/list`，
  通用工具目录 UI 直接按 `inputSchema` 生成表单。
- **`mcp-client.ts` 继续手写 JSON-RPC**，不引入 MCP SDK —— 壳不能依赖
  用户外部应用可能没装的运行时。
- **后端 `src/octop/` 的 `custom_mcp` 连接器是另一条链路**（服务端 OAuth MCP），
  与本节的桌面端本地扩展**不要混**。

### 9.5 排障

| 现象 | 检查 |
|---|---|
| 装了扩展但列表里没有 | manifest 文件名是不是 `octop-extension.json`；`id` 是否符合 `^[a-z0-9][a-z0-9-]{1,63}$` |
| 提示「不支持的版本」 | `schemaVersion` 只接受 `1` |
| 远程 MCP 连不上 | URL 必须是 `https://`（本机 `http://` 除外）；看握手失败原因 |
| 工具目录是空的 | 先用「测试连接」看握手与 `tools/list` 是否成功 |

### 9.6 如何新增一个扩展（不改桌面壳的 TypeScript）

1. 在应用目录根放一份 `octop-extension.json`，按 §9.2 的字段声明 `id`、
   `transport`、`capabilities`。
2. 把目录放到下面任一位置（发现顺序即优先级，见 §9.3）：
   - `<appData>/components/<id>/`（受管布局，优先）
   - `<appData>/extensions/<id>/`（用户自装布局）
   - 已配置 external-app 条目的应用目录（兜底）
3. 重启桌面端。`extension-discovery.ts` 只读扫描这些根目录，解析 manifest，
   `extension-registry.ts` 按协议解析出启动命令与工具能力；桌面壳里**没有任何
   应用名分支**，所以不需要改 TypeScript，也不需要重新打包。
4. 在抽屉里点该条目的「查看工具」→ `ExtensionToolCatalog` 直接从 `tools/list`
   渲染工具与参数表单并调用。工具名、参数 schema 全部来自服务端。

**注册链路**：`discoverExtensions()` → `registerManifest()` → `entryFromManifest()`
→ `ExternalAppManager.listTools()` / `invoke()`。注册表收到的是 manifest 数据
而不是应用名，`managed-registry.ts` 只产出两份内置 manifest，不再判应用名。

**远程 MCP**：`transport.type = "streamable_http"` 时由 `mcp-http-client.ts`
接管，POST JSON-RPC 到 `url`，支持 `application/json` 与 `text/event-stream`，
并回传 `Mcp-Session-Id`。前端走同一套 `listTool` / `invoke` API，不区分本地与远程。
headers 里的 `${ENV_VAR}` 在运行时从环境读取，不写进 `external-apps.json`。

**连接诊断**：抽屉里的「测试连接」走 `octop:external-apps:diagnose`，返回
结构化的 `checks[]`（路径 / 命令 / 握手 / 协议版本 / 工具数量 / 工具清单 /
能力一致）。诊断不落配置、不改变任何状态；失败项给出可读原因（含 stderr 尾部），
成功项可一键带入工具目录。
