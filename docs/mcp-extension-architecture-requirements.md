> 类型：需求
> 状态：待实施（本文件是派给 CNB bot 的任务书，验收标准写定后不得随意改）
> 建档：2026-12-07
> 归属仓库：Octop-electron（`mengxa.com/Octop-electron` / GitHub `zhuimeng2026-hub/Octop-electron`）

# MCP 扩展架构需求：让「添加外部应用」从手工配置变成声明式注册

---

## 0. 三十秒速查

**一句话目标**：把现在「用户在抽屉里手填目录 / 命令 / 参数」才能接入一个 MCP 应用的流程，
变成**「应用自己声明一份 manifest，桌面端读 manifest 自动注册、校验、列出工具、可视化调用」**。

| 项 | 现状 | 目标 |
|---|---|---|
| 应用接入方式 | 手填路径 + 命令 + 参数 | 声明一份 manifest（`octop-extension.json`） |
| 传输 | 仅 stdio | stdio + streamable_http（远程 MCP） |
| 应用发现 | 壳内硬编码 `PRESET_APPS` / `managed-registry.ts` | **通用注册表**，不认应用名，只认 manifest |
| 工具浏览 | 每个应用各自写死调用（`reassemble_workspace` 等） | **通用工具目录 UI**，任何 MCP 工具都能列、能调 |
| 配置格式 | 扁平 `ExternalAppConfig` | manifest（声明）+ instance（用户实例）分离 |
| 校验 | 路径存在 + 命令可执行 | manifest 声明校验 + 连接握手实测 + 工具能力探测 |

**本轮不碰的东西**（避免范围蔓延）：

- ❌ 不做应用市场 / 在线商店 / 自动下载安装（那是 `managed-components` 与发布流水线的活）
- ❌ 不做远程 MCP 服务器的托管与鉴权体系（沿用现有 `custom_mcp` 连接器的凭据模型）
- ❌ 不改后端 `src/octop/` 的服务端口径（本轮是**桌面端本地扩展**）
- ❌ 不动 `capsule-cinema` / `rea-video` 两个组件仓库（它们是**使用者**，不是被改对象）

---

## 1. 背景与现状

### 1.1 已经落地的部分（本轮不要重写）

| 能力 | 落点 | 状态 |
|---|---|---|
| 手写 stdio JSON-RPC MCP 客户端 | `desktop/src/main/external-apps/mcp-client.ts` | ✅ 已实现（不依赖 MCP SDK，有意为之） |
| 会话管理 / 超时预算 | 同上（握手 20s、调用 180s、长调用 1h） | ✅ 已实现 |
| 外部应用条目存储 | `desktop/src/main/external-apps/store.ts` | ✅ 已实现（`external-apps.json`，用户数据目录） |
| 路径与命令校验 | `desktop/src/main/external-apps/validate.ts` | ✅ 已实现 |
| 一键配置 preset | `desktop/src/main/external-apps/preset-paths.ts` | ✅ 已实现（**壳内硬编码应用名**） |
| 受管组件注册表 | `desktop/src/main/external-apps/managed-registry.ts` | ⚠️ **硬编码两个组件 id**，且带 `isReaVideo` / `isCapsuleCinema` 分支判断 |
| 前端配置抽屉 | `dashboard/src/components/ExternalAppsDrawer.tsx` | ✅ 已实现（手填表单） |
| 前端 API 封装 | `dashboard/src/api/externalApps.ts` | ✅ 已实现 |
| 服务端 MCP 连接器 | `src/octop/infra/connectors/custom_mcp.py` | ✅ 已实现（`streamable_http` / `stdio`），但**是服务端连接器，与本轮桌面端本地扩展是两条链路** |

### 1.2 现状的结构性问题（就是本轮要解决的）

**问题 1：注册表认应用名，不认协议。**

`managed-registry.ts` 的 `resolve()` 里有一段：

```ts
const isReaVideo = manifest.id === "rea-video" && manifest.entry === "scripts/rea_video_mcp.py" && manifest.runtime?.kind === "python";
const isCapsuleCinema = manifest.id === "capsule-cinema" && manifest.entry === "scripts/mcp_server.py" && manifest.runtime?.kind === "python";
if (!isReaVideo && !isCapsuleCinema) {
  return { state: "invalid", message: "当前受管注册器仅支持已核验的 rea-video MCP 和 capsule-cinema CLI 入口", ... };
}
```

→ **加第三个 MCP 应用，必须改桌面壳的 TypeScript 源码并重新打包**。
这与「未来可以通过 MCP 添加外部应用」的产品预期直接冲突。

**问题 2：入口与工具名在前端硬编码。**

- `dashboard/src/layouts/sidebarNav.tsx`：`export type NavAction = "video-rerender" | "video-breakdown";`
- `dashboard/src/api/capsuleCinema.ts` → `findCapsuleCinemaEntry()`：靠
  `path.includes("capsule-cinema")` / `name.includes("capsule")` 认应用。

→ 前端知道具体应用是谁，通用扩展无从谈起。

**问题 3：没有通用的工具目录。**

`listExternalAppTools()` 已存在（`dashboard/src/api/externalApps.ts:103`），
但没有任何 UI 用它列出「MCP server 提供了哪些工具、参数 schema 是什么」。
每个新能力都要前端写死一个对话框 + 一个 `invokeExternalApp(id, { tool: "xxx" })` 调用。

**问题 4：只有 stdio。**

远程 MCP（`streamable_http`）在**后端**连接器里已经跑通了
（`src/octop/infra/connectors/custom_mcp.py`），但桌面端本地扩展只能起本地进程。
用户想接一个托管在别处的 MCP 服务（比如内网部署的 HTTP MCP），现在做不到。

**问题 5：没有连接级诊断。**

条目「校验通过」= 路径存在 + 命令可执行。
但**能不能真的握手成功、工具是否真的可用**，要等到用户点了按钮才知道。

---

## 2. 需求清单

> 每条需求都带**落点文件**与**判定标准**。判定标准必须是可执行的命令或可读的文件状态。

### E1（P0）扩展 manifest 格式与 schema

新增一份**声明式**的应用清单文件，让应用自己描述自己。

**落点**：新建 `desktop/src/main/external-apps/extension-manifest.ts`（类型 + 解析 + 校验）

**格式**（文件名 `octop-extension.json`，放在应用目录根下）：

```json
{
  "schemaVersion": 1,
  "id": "my-tool",
  "name": { "zh": "我的工具", "en": "My Tool" },
  "description": { "zh": "干什么用的", "en": "What it does" },
  "version": "1.2.0",
  "icon": "my-tool",
  "kind": "mcp",
  "transport": {
    "type": "stdio",
    "command": ".venv/Scripts/python.exe",
    "args": ["scripts/mcp_server.py"]
  },
  "workingDirectory": ".",
  "capabilities": {
    "tools": true,
    "resources": false,
    "prompts": false
  }
}
```

**远程 MCP 的 `transport`**：

```json
{
  "schemaVersion": 1,
  "id": "remote-tool",
  "name": { "zh": "远程工具" },
  "kind": "mcp",
  "transport": {
    "type": "streamable_http",
    "url": "https://example.com/mcp",
    "headers": { "Authorization": "Bearer ${OCTOP_MCP_TOKEN}" }
  }
}
```

**规则**：

| 字段 | 必填 | 约束 |
|---|---|---|
| `schemaVersion` | ✅ | 当前只接受 `1`；不认识就报「不支持的版本」，不猜 |
| `id` | ✅ | `^[a-z0-9][a-z0-9-]{1,63}$`，稳定，定了不改 |
| `name` | ✅ | `{zh?, en?}`，至少一个语言；展示名 ≤60 字符 |
| `description` | — | `{zh?, en?}`，≤200 字符 |
| `version` | — | 语义化版本字符串 |
| `icon` | — | `^[a-z0-9-]{1,32}$` |
| `kind` | ✅ | 只接受 `"mcp"`（本轮） |
| `transport.type` | ✅ | `"stdio"` \| `"streamable_http"` |
| `transport.command` | stdio 必填 | 相对应用目录或绝对路径 |
| `transport.args` | — | 字符串数组，≤32 项 |
| `transport.url` | http 必填 | 必须是 `https://`（本机 `http://` 仅在 `localhost`/`127.0.0.1` 时允许） |
| `transport.headers` | — | 值支持 `${ENV_VAR}` 占位，**运行时从环境取，不落盘明文** |
| `workingDirectory` | — | 默认 `"."`（应用目录） |
| `capabilities` | — | 默认全部 `false`，只声明确实支持的 |

**判定**：

- 新增 `desktop/src/main/external-apps/extension-manifest.test.ts`
- 覆盖：合法 manifest 解析成功 / `schemaVersion` 不认识 / `id` 非法 / `kind` 非 mcp /
  stdio 缺 command / http 缺 url / http 用非 https 外部地址被拒 / headers 占位符解析
- `[命令]` `cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/extension-manifest.test.ts` 全绿

---

### E2（P0）通用注册表：按 manifest 注册，不认应用名

把 `managed-registry.ts` 里那段 `isReaVideo` / `isCapsuleCinema` 判断换成**通用解析**。

**落点**：

- 新建 `desktop/src/main/external-apps/extension-registry.ts`（通用注册表）
- 改 `desktop/src/main/external-apps/managed-registry.ts`（**降级为「内置 manifest 提供者」**，
  即它只负责产出 `rea-video` / `capsule-cinema` 两份内置 manifest，其余交给通用注册表）

**要求**：

1. 注册表接收**一串 manifest**，不内置任何应用名判断。
2. 每个 manifest 解析出：应用目录、启动命令、参数、工作目录、传输类型。
3. **stdio 版的命令解析规则**沿用现有 `validate.ts` 语义：
   绝对路径原样用；相对路径相对应用目录；裸名先查应用目录再查 `PATH`。
4. 目录布局沿用现有受管组件约定（**不要另发明一套**）：
   - 应用目录：`<appData>/components/<id>/`
   - 共享解释器：`<appData>/runtime/python/python.exe`
   - 组件自带解释器优先：`<componentDir>/python/python.exe`
5. 新增一个 manifest 时，**桌面壳不需要改任何 TypeScript 源码**。

**判定**：

- 新增 `desktop/src/main/external-apps/extension-registry.test.ts`
- 用例：两个任意 id 的假 manifest 都能注册并解析出正确命令 / 缺文件时状态为 `missing`
  且 `missingPaths` 列出缺哪些 / `schemaVersion` 不支持时状态为 `invalid` 且**不抛异常**
- `[文件]` `desktop/src/main/external-apps/managed-registry.ts` 中**不再出现**
  `isReaVideo` / `isCapsuleCinema` 形式的按应用名分支判断
- `[文件]` `desktop/src/main/external-apps/extension-registry.ts` 中不出现字符串
  `"rea-video"` 或 `"capsule-cinema"`

---

### E3（P0）应用发现：扫描已安装的扩展

用户装了一个带 manifest 的目录，桌面端要能发现它。

**落点**：新建 `desktop/src/main/external-apps/extension-discovery.ts`

**扫描根目录**（按顺序，全部扫描）：

1. `<appData>/components/<id>/octop-extension.json`（受管布局）
2. 用户数据目录下的 `extensions/<id>/octop-extension.json`（用户自装布局）
3. 已配置条目对应的应用目录里的 `octop-extension.json`（已配置的条目优先用 manifest 补全信息）

**要求**：

- 扫描**只读**，不创建目录、不写文件。
- 同一个 id 出现在多处时，**受管布局优先**，其次用户布局，最后已配置条目。
- 扫描结果里**不含**未通过 manifest 校验的条目，但要在结果里带上「被拒绝的原因」，
  供 UI 解释为什么某个目录没出现。

**判定**：

- 新增 `desktop/src/main/external-apps/extension-discovery.test.ts`
- 用例：三个根目录都能发现；同 id 冲突时受管优先；manifest 非法时出现在「拒绝清单」里而非消失

---

### E4（P0）通用工具目录 UI

这是「扩展架构」最有用户感的一环：**装完就能看到它有哪些工具，并直接调用。**

**落点**：

- 新建 `dashboard/src/components/ExtensionToolCatalog.tsx`
- 新建 `dashboard/src/api/extensions.ts`（薄封装，走现有 `desktopBridge`）
- 改 `dashboard/src/components/ExternalAppsDrawer.tsx`（在条目下挂「查看工具」入口）

**要求**：

1. 选中一个 `kind === "mcp"` 的条目 → 点「查看工具」→ 调用现有
   `listExternalAppTools(id)` → 渲染工具列表。
2. 每条工具显示：工具名、描述、**参数 schema 生成的表单**。
3. 参数表单由 `inputSchema`（JSON Schema）**动态生成**：
   - `string` → 输入框
   - `number` / `integer` → 数字输入框
   - `boolean` → 开关
   - `enum` → 下拉选择
   - `array` → 简单文本输入（逗号分隔，够用即可，不做复杂编辑器）
   - `object` → **不生成表单**，显示「该工具需要复杂参数，暂不支持在此调用」（降级不报错）
4. 点「调用」→ `invokeExternalApp(id, { tool, payload })` → 展示返回结果（JSON 格式化）。
5. **超时**：渲染类工具可能很久，UI 上给一个「长任务」开关，走长预算（1 小时）。
6. 工具名**不得**在前端硬编码 —— 全部来自 `tools/list` 返回。

**判定**：

- 新增 `dashboard/src/components/ExtensionToolCatalog.test.tsx`
- 用例：mock `listExternalAppTools` 返回两个工具 → 渲染出两个条目；
  选 enum 字段 → 下拉出现该枚举值；点调用 → 断言 `invokeExternalApp` 收到
  `{ tool: "<来自 mock 的名字>", payload: {...} }`
- `[命令]` `cd dashboard && npx tsc -b` 退出码 0
- `[命令]` `cd dashboard && npx vitest run src/components/ExtensionToolCatalog.test.tsx` 通过

> ⚠️ 现有前端测试命令请以 `dashboard/package.json` 的 `scripts` 为准，实现前先看一眼实际命令。

---

### E5（P1）远程 MCP 传输（streamable_http）

让扩展可以指向一个托管的 HTTP MCP 服务，而不必在本机起进程。

**落点**：

- 新建 `desktop/src/main/external-apps/mcp-http-client.ts`
- 改 `desktop/src/main/external-apps/manager.ts`（按 `transport.type` 分流）
- 改 `desktop/src/main/external-apps/mcp-client.ts`（抽出可复用的协议编解码）

**要求**：

1. 实现 MCP `streamable_http` 传输：POST JSON-RPC 到 `transport.url`，
   响应可能是 `application/json` 或 `text/event-stream`（两种都要能解析）。
2. 必须发 `Accept: application/json, text/event-stream`。
3. 会话标识：若响应带 `Mcp-Session-Id` 头，后续请求要带上它。
4. **安全**：
   - 只允许 `https://`；`http://` 仅允许 `localhost` / `127.0.0.1` / `[::1]`。
   - **禁止**把内网地址直接暴露到公网隧道（不做代理，本轮无此需求）。
   - headers 里的 `${ENV_VAR}` 在运行时从环境读取，**不写进 `external-apps.json`**。
5. 超时与重试：沿用现有预算；**不做自动重试**（避免重复触发有副作用的工具）。
6. 远程 MCP 的工具目录与调用，与 stdio **走同一套前端 API**，前端不区分。

**判定**：

- 新增 `desktop/src/main/external-apps/mcp-http-client.test.ts`
- 用例：mock 一个本地 HTTP 服务器 → `initialize` 成功 → `tools/list` 返回两个工具 →
  `tools/call` 成功；`http://` 的非本机地址被拒；`Mcp-Session-Id` 被正确带回下一次请求
- `[文件]` `desktop/src/main/external-apps/mcp-http-client.ts` 中不出现硬编码的真实密钥

---

### E6（P1）配置模型分离：manifest（声明） vs instance（用户实例）

现在 `ExternalAppConfig` 把「应用是什么」和「用户怎么用」混在一起。

**落点**：

- 改 `desktop/src/shared/ipc-contract.ts`（新增 `ExtensionManifest` / `ExtensionInstance` 类型）
- 改 `desktop/src/main/external-apps/store.ts`（`external-apps.json` 改成存 instance）

**目标模型**：

| 层 | 内容 | 来源 |
|---|---|---|
| **manifest**（声明） | id / name / transport / capabilities / version | 应用自己提供的 `octop-extension.json` |
| **instance**（实例） | 实例 id / manifest id / 启用状态 / 用户覆盖项（如自定义 URL、路径） | 用户在本机配置 |

**要求**：

1. `external-apps.json` 里的条目引用 manifest id，而不是复制一份 manifest 内容。
2. 用户覆盖项**只能覆盖白名单字段**（如 `transport.url`、`transport.headers`、
   `path`、`enabled`），**不能改 id / kind / transport.type**。
3. **向后兼容**：老条目（直接带 `command`/`args` 的扁平结构）必须能读，
   迁移为「内联 manifest」。迁移在 `store.ts` 的 `migrate()` 里做一次，读时兼容、写时升级。
4. 存量 `managed-*` 条目（`managed-rea-video` / `managed-capsule-cinema`）**行为不变**。

**判定**：

- 新增 `desktop/src/main/external-apps/store.test.ts` 用例（或在现有文件追加）：
  - 老格式条目读出来仍 `ok`
  - 保存后写出的文件是新版结构
  - 用户覆盖 `id` / `kind` / `transport.type` 被拒绝
- `[文件]` `desktop/src/shared/ipc-contract.ts` 含 `ExtensionManifest` 与
  `ExtensionInstance` 两个导出类型

---

### E7（P1）连接级诊断：握手实测 + 工具能力探测

「校验通过」不等于「能用」。加一个显式的「测试连接」动作。

**落点**：

- 改 `desktop/src/main/external-apps/manager.ts`（新增 `test()` 语义）
- 改 `desktop/src/main/preload/index.ts` + `desktop/src/shared/ipc-contract.ts`（新 IPC 通道）
- 新建 `dashboard/src/components/ExtensionDiagnostics.tsx`（或并入抽屉）

**诊断输出**（结构化，UI 直接渲染）：

| 检查项 | 判定 |
|---|---|
| 路径存在 | 目录是否存在 |
| 命令可执行 | 解析后的命令是否存在且可执行 |
| 握手 | `initialize` 是否成功（失败给出 stderr 尾部） |
| 协议版本 | 服务端返回的 `protocolVersion` |
| 工具数量 | `tools/list` 返回的工具数 |
| 工具清单 | 工具名列表（截断到前 50 个） |
| 能力一致 | manifest 声明的 `capabilities` 与实测是否吻合 |

**要求**：

- 「测试连接」**不落配置**、不改变任何状态。
- 握手失败要能给出**可操作**的原因，而不是 `MCP_HANDSHAKE_FAILED` 这种天书。
- 诊断结果的工具清单可**一键**带入 E4 的工具目录。

**判定**：

- 新增 `desktop/src/main/external-apps/manager.test.ts` 用例：
  握手失败 → 结果里含 stderr 尾部片段；握手成功 → 结果里含工具数量与工具名
- 新增/扩展 `dashboard/src/components/ExtensionDiagnostics.test.tsx`：
  渲染各项检查结果；失败项有可读文案

---

### E8（P2）前端去硬编码：把应用名从通用路径里摘出去

现在前端知道「capsule-cinema 是谁」。通用扩展架构下，前端**不应**再这样。

**落点**：

- 改 `dashboard/src/api/capsuleCinema.ts`（`findCapsuleCinemaEntry` 改为
  「按 manifest id 查」而不是「按路径/name 猜」）
- 改 `dashboard/src/layouts/sidebarNav.tsx`（`NavAction` 保持字面量联合 ——
  **动作行是产品功能，不是扩展点**，本轮不改；但要注释说明）

**要求**：

1. 前端查找应用时优先用 manifest id（`managed-capsule-cinema` / `capsule-cinema`），
   路径猜测作为**兜底**（兼容老配置）。
2. **不**改 `NavAction` 的字面量联合类型 —— 侧栏动作行是产品定义的能力，
   通用扩展走 E4 的工具目录，不自动生成侧栏项。
3. 旧的 `path.includes("capsule-cinema")` 匹配逻辑保留为兜底，但**标注为 deprecated**。

**判定**：

- `[文件]` `dashboard/src/api/capsuleCinema.ts` 中，先按 id 查找的分支出现在
  按 path/name 猜测的分支**之前**
- 现有 `dashboard/src/api/capsuleCinema.test.ts` 仍全绿（老配置仍能命中）

---

### E9（P2）文档同步

**落点**：改 `docs/desktop-external-apps-mcp.md`

**要求**：

1. 新增一节「扩展架构：manifest 接入」，写清：
   manifest 格式、目录布局约定、如何新增一个扩展（**不改壳的 TypeScript**）。
2. 更新 §3.5「新增一个外部应用 preset = 只改壳」—— 补一句：
   **现在还有 manifest 这条路（连壳都不用改）**。
3. 在 §8「关键文件」表补上新文件。

**判定**：

- `[文件]` `docs/desktop-external-apps-mcp.md` 含「manifest」章节，且新增文件清单完整

---

## 3. 协议（规格已定，照做不要自创）

### 3.1 目录布局约定

| 位置 | 用途 |
|---|---|
| `<appData>/components/<id>/` | 受管组件根目录 |
| `<appData>/components/<id>/octop-extension.json` | 该组件的 manifest |
| `<appData>/components/<id>/python/python.exe` | 组件自带解释器（优先） |
| `<appData>/runtime/python/python.exe` | 共享解释器（兜底） |
| `<appData>/extensions/<id>/` | 用户自装扩展根目录 |
| `<appData>/external-apps.json` | 用户实例配置（**新版只存 instance**） |

### 3.2 现有 IPC 通道（**复用，不要另起炉灶**）

| 通道 | 用途 |
|---|---|
| `octop:external-apps:list` | 列出条目（含校验结果） |
| `octop:external-apps:save` / `:delete` | 增删改实例 |
| `octop:external-apps:validate` | 校验一个目录 |
| `octop:external-apps:invoke` | 调用（`tool` + `payload` + `timeoutMs`） |
| `octop:external-apps:tools` | 列出工具 |
| `octop:external-apps:presets` | 一键配置候选 |
| `octop:external-apps:managed` / `:managed-install` / `:managed-install-status` | 受管组件 |

**新通道**（只有 E7 需要）：

| 通道 | 入参 | 出参 |
|---|---|---|
| `octop:external-apps:diagnose` | `{ id }` | `{ ok, checks: [{ name, ok, detail }], tools: string[], protocolVersion }` |

### 3.3 错误码

沿用现有 `ExternalAppErrorCode`（见 `desktop/src/shared/ipc-contract.ts`）。
**新增**以下错误码（不要自创别的命名风格）：

| 错误码 | 含义 |
|---|---|
| `MANIFEST_INVALID` | manifest 存在但不合规 |
| `MANIFEST_VERSION_UNSUPPORTED` | `schemaVersion` 不认识 |
| `MANIFEST_NOT_FOUND` | 目录里没有 manifest |
| `TRANSPORT_UNSUPPORTED` | `transport.type` 不支持 |
| `MCP_HTTP_FAILED` | 远程 MCP 传输层失败 |
| `MCP_HTTP_FORBIDDEN` | URL 不安全（非 https 且非本机） |

---

## 4. 实施顺序

```
第一批（互不依赖，可并行）
  ├─ E1 manifest 格式与解析
  ├─ E2 通用注册表
  └─ E3 应用发现

第二批（依赖第一批）
  ├─ E4 通用工具目录 UI      ← 需要 E1/E2 的 manifest 与注册表
  └─ E6 配置模型分离          ← 需要 E1 的 manifest 类型

第三批
  ├─ E5 远程 MCP 传输
  └─ E7 连接级诊断            ← 需要 E4 的工具目录概念

第四批
  ├─ E8 前端去硬编码
  └─ E9 文档同步
```

---

## 5. 验收

| # | 用例 | 判定 |
|---|---|---|
| AC-1 | [命令] `cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/extension-manifest.test.ts` | 退出码 0 |
| AC-2 | [命令] 同上，`--test main/external-apps/extension-registry.test.ts` | 退出码 0 |
| AC-3 | [命令] 同上，`--test main/external-apps/extension-discovery.test.ts` | 退出码 0 |
| AC-4 | [命令] 同上，`--test main/external-apps/mcp-http-client.test.ts` | 退出码 0 |
| AC-5 | [命令] 同上，`--test main/external-apps/store.test.ts` | 退出码 0 |
| AC-6 | [命令] 同上，`--test main/external-apps/manager.test.ts` | 退出码 0 |
| AC-7 | [命令] `cd dashboard && npx tsc -b` | 退出码 0 |
| AC-8 | [命令] `cd dashboard && <package.json 里实际的单测命令> src/components/ExtensionToolCatalog.test.tsx` | 通过 |
| AC-9 | [文件] `desktop/src/main/external-apps/managed-registry.ts` 不含按应用名分支的判断 | 人工复核 |
| AC-10 | [文件] `desktop/src/main/external-apps/extension-registry.ts` 不含字符串 `rea-video` / `capsule-cinema` | 人工复核 |
| AC-11 | [文件] `desktop/src/shared/ipc-contract.ts` 导出 `ExtensionManifest` 与 `ExtensionInstance` | 人工复核 |
| AC-12 | [文件] `docs/desktop-external-apps-mcp.md` 含 manifest 接入章节 | 人工复核 |
| AC-13 | [人工] 加一个新扩展**不需要改桌面壳 TypeScript 源码**即可被发现并列出工具 | 用户拍板 |

> **AC-13 是本轮的核心验收**。前 12 条全过但 AC-13 不成立，说明注册表还是在认应用名。

---

## 6. 边界与红线

| 红线 | 说明 |
|---|---|
| **不改 `src/octop/`（后端）** | 本轮是桌面端本地扩展架构。后端 `custom_mcp` 连接器是另一条链路，别混进来 |
| **不改 `capsule-cinema` / `rea-video`** | 它们是使用者。它们的 MCP server 不需要为这轮改任何东西 |
| **不引入 MCP SDK 依赖** | `mcp-client.ts` 刻意手写 JSON-RPC，理由是「壳不能依赖用户外部应用可能没装的运行时」。**保持这个选择** |
| **不写死真实密钥** | headers 里用 `${ENV_VAR}` 占位，运行时取环境变量 |
| **不做自动重试** | 有副作用的工具重试 = 重复执行 |
| **本地只做冒烟** | 单文件测试 + `tsc`。**不要在本地跑全量测试套件**，全量交给 `.cnb.yml` |
| **不 push 到 `develop`** | 工作分支是 `feature/mcp-extension-registry`，只推这个分支 |
| **不擅自重构工作代码** | 只碰本需求涉及的文件；周边代码风格不一致就留着，别顺手统一 |

---

## 7. 关联文档

- [桌面端外部应用 MCP 接入手册](./desktop-external-apps-mcp.md) —— 三段链路的权威说明
- [PRD §3.2.2](./PRD.md#322-侧栏动作行与外部应用-mcp-入口2026-12-01-补入) —— 产品预期
- [视频工具链集成：待实施清单](./video-toolchain-integration-plan.md) —— 三仓库分工
- [向 CNB 提需求、让 Bot 承接开发的完整流程](./cnb-issue-bot-workflow.md) —— 派单与验收流程
