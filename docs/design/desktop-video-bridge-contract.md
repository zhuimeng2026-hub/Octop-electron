# 桌面视频桥接契约（现行）

> 类型：规范
> 状态：活文档
> 最新核实：2026-12-08
> 代码基线：Electron 壳 `desktop/src/`（`main/video/`、`main/library/`、`main/external-apps/`、`preload/`）。
> 文中 `desktop/src/video.go` / `library_bridge.go` 是迁移前的 Go 实现，已随 Go 壳删除，
> 仅作为语义对照的出处保留。
> 取代关系：取代 [archive/desktop-auto-video-2026-10/](./../archive/desktop-auto-video-2026-10/) 下的
> `contract.md` / `environment-contract.md` / `manual-components.md`——那三份记录的是**已被代码推翻**的
> 旧分发与桥接形态（随包分发运行时 → 手动安装组件 → 一键自动安装，三轮反转），继续沿用会误导实现。
> 仍有效的安全不变量已迁入本文 §5，并保持原意不变。

本文只回答一件事：**桌面壳与前端之间的视频/素材桥接，现在到底有哪些动作、什么状态、什么错误码、
哪些安全不变量不得破坏。** 产品口径见 [PRD.md](../PRD.md)，步骤模型见
[工作台 PRD](./video-production-workbench/PRD.md)，本机路径的产品落点见
[本机素材库与分步视频制作](./video-production-workbench/local-library-wizard.md)。

---

## 1. 传输层

桌面壳只向**自己配置的 Dashboard origin/base path** 注入桥接对象：

```js
window.octopDesktopVideo = {
  version: 1,
  outputBatchVersion: 1,
  environmentVersion: 1,
  minimalMode: false,
  environmentInstallerURL: "<首个 manifest 镜像 URL>",
  request(action, payload): Promise<result>,
};
```

- 走既有 `_wails.invoke` 事件通道，**不加载远程 Wails 运行时脚本**；壳侧用 nonce 保护传输。
- 回调错误只带受控错误码，**不得携带凭据或任意命令输出**。
- `environmentInstallerURL` 只给前端**第一个**可达镜像；完整镜像列表留在 Go 侧，安装器逐个尝试。
- 能力探测必须检查 `version` / `outputBatchVersion` / `environmentVersion`，不能只看 `_wails` 是否存在。

## 2. 动作清单

### 2.1 视频桥（原 `desktop/src/video.go`，现 `desktop/src/main/video/`）

| action | payload | result | 说明 |
|---|---|---|---|
| `environment_check` | `{token}` | 环境状态 | 探测本机渲染运行时 |
| `environment_verify` | `{token}` | 环境状态 | 复检已安装的运行时 |
| `environment_status` | `{token}` | 环境状态 | 读取当前状态，不触发安装 |
| `environment_install` | `{token}` | 环境状态 | **一键安装**：从 manifest 镜像列表拉取渲染引擎到启动目录下的 `data/video-runtime/` |
| `start` | `{token, projectId}` | `VideoJob` | 单目标渲染 |
| `start_variants` | `{token, projectId, targets[]}` | `VideoJob` | 多目标渲染（多平台规格） |
| `list` | `{token}` | `VideoJob[]` | 列出当前用户的任务 |
| `get` | `{token, jobId}` | `VideoJob` | 读取单个任务 |
| `cancel` | `{token, jobId}` | `VideoJob` | 取消（只影响尚未完成的目标） |
| `retry` | `{token, jobId}` | `VideoJob` | 重试失败目标，不覆盖已完成的成片 |
| `save` | `{token, jobId}` | `{saved: boolean}` | 原生保存对话框导出单个 MP4 |
| `save_batch` | `{token, jobId}` | `{saved: boolean}` | 原生保存对话框导出多目标 ZIP |

### 2.2 素材桥（原 `desktop/src/library_bridge.go`，现 `desktop/src/main/library/`）

| action | 说明 |
|---|---|
| `list` | 本机素材列表 |
| `pickFiles` / `pickDirectory` | 原生文件/目录选择框 |
| `ingest` | 导入本机图片（复制到本机素材库） |
| `recognizeExisting` | 对已导入但未识别的素材重新发起识别 |
| `updateMeta` | 更新素材元数据 |
| `archiveGroups` | 确认分组归档 |
| `listProducts` / `productAssets` | 本机产品与素材查询 |
| `remove` / `read` | 删除与读取本机素材 |
| `renderLocal` | 本机渲染编排（读本机素材目录组装 `assets/`）；载荷里的 `audioJson` + `narrationClips[]` 用于「只回灌 audio」的重新配音：片段写进 `assets/`，计划写成 `audio.json`，`script.json` 原样不动 |
| `saveLocal` / `saveLocalBatch` | 本机成片保存（单个 / 批量） |
| `jobStatus` | 本机渲染任务状态 |

### 2.3 外部应用 MCP 桥（`desktop/src/main/external-apps/`）

这条链与 §2.1 / §2.2 的动作清单**不是一回事**，别把两者的「action」混着数：

- 走 preload 的 `window.octopDesktop.externalApps`，与 §1 的 `window.octopDesktopVideo` 是**两个对象**；
- **壳侧不硬编码任何工具名**，只提供通用的 `tools/call`（`externalApps.invoke(id, {tool, payload, timeoutMs})`），
  工具名与载荷由前端给出 → **新增一个 MCP 工具不需要改桌面端**，只改前端；
- 外部应用是独立的 MCP server，**不感知 Octop**，能被任何 MCP 客户端调用。

当前前端调用到的工具（影棚一共注册了 15 个工具，完整目录见
[胶囊影棚 Agent UI 设计稿](../capsule-cinema-agent-ui-design.md)；这里只列 Octop 前端会调用的）：

| tool | payload | result | 说明 |
|---|---|---|---|
| `reassemble_workspace` | `{workspace_dir}` | 影棚 envelope | 重新合成成片（重跑配音/字幕/音乐 + 拼接）；**不调用付费供应商** |
| `repair_scene` | `{workspace_dir, scene_id, image_prompt?, video_prompt?, skip_image?}` | 影棚 envelope | 定向重生成单个分镜；**可能调用付费视频供应商** |

`repair_scene` 的载荷约定：

- `workspace_dir`：运行目录，绝对路径或相对影棚根的相对路径。前端 `resolveWorkspaceDir()` 把它补成
  `<影棚>/output/<name>`，发起调用前再用 `isWorkspaceInsideStudio()` 预检一次；影棚侧同样只认
  `output/` 下的目录（越界拦截落在影棚内部更深的层，不在 MCP 工具层——见接入手册 §4.4）。
- `scene_id`：**数字**，不是字符串。影棚按分镜的 `index` 认，没有 `index` 时按 1 起的序号认；
  前端镜头面板显示的编号用的是同一套规则。
- `image_prompt` / `video_prompt`：可选；留空则沿用影棚里已有的提示词。
- `skip_image`：可选，置真表示保留原图、只重生成视频（省一次付费调用）。

结果一律是影棚自己的信封（影棚侧是 `{ok, status, data, issues}`，前端解包成
`{ok, data, error, code, stderrTail}`）。**MCP 传输成功不等于活干成了**：`ok: false` 的信封
是一次失败的重渲染，前端必须解包后再判成败（`unwrapCapsuleCinemaResult()`）。

两条与「重渲染」有关的硬约束：

1. `repair_scene` 改写影棚的 `storyboard.json`，**修好的镜头要等随后一次 `reassemble_workspace` 才会进成片**。
2. 渲染类调用走长预算：前端显式传 `timeoutMs = REASSEMBLE_TIMEOUT_MS`（1 小时），桌面端透传；
   默认的 180 秒不够跑 ffmpeg。

链路的其余细节（stdio JSON-RPC、握手、路径守卫落在哪一层、失败语义、打包坑）见
[桌面端外部应用接入手册](../desktop-external-apps-mcp.md)，那份是这条链的权威说明。

### 2.4 拆解结果桥（`window.octopDesktop.reaVideoResult`）

这是**第三个** preload 对象，与 §2.1 的 `window.octopDesktopVideo`、§2.3 的
`window.octopDesktop.externalApps` 都不是一回事。它承载「拆解 → 复刻 → 重渲染」这条链。

`localRemake(appId, jobId, outDir, request, capsuleAppId?)` 的 `request.action` 白名单：

| action | 载荷 | 作用 |
|---|---|---|
| `load` | — | 读草稿与项目状态 |
| `open` | — | 用系统默认程序打开成片 |
| `pick` | `{kind:"video"\|"voice", shotId}` / `{kind:"music"}` | 选本机素材并导入项目 |
| `save` | `{draft}` | 保存草稿 |
| `render` | `{draft}` | 按草稿渲染（覆盖写 `release/local-remake.mp4`） |
| `plan` | `{intent, token?}` | **只读**：把一句自然语言规划成逐镜头的文案前后对照；不写任何文件 |
| `applyAndRender` | `{draft, version?}` | 把改动落到草稿并渲染为**新版本**；`version` 省略时取下一个版本号 |

两条硬约束：

1. `plan` 是只读的。它返回的改动卡在用户确认前**不触碰**草稿，模型不可达时回落到本地规则。
2. `applyAndRender` 产出独立版本（`release/v<N>/local-remake.mp4`），**不覆盖**上一版；
   渲染失败时版本号仍在，重试复用同一版本号。版本模型的完整说明见
   [桌面端外部应用接入手册](../desktop-external-apps-mcp.md) §4.6.1。

## 3. 数据形状与状态机

`VideoJob`：

```ts
{ id, projectId, ownerId, name, state, progress?, errorCode?, videoUrl?, updatedAt, targets? }
```

- `state`：`preparing | downloading | rendering | saving | completed | failed | cancelled | interrupted`。
- `progress`：仅对可度量的当前阶段给出 0–1；**不得编造整体百分比**，不可测时为 `null`。
- `updatedAt`：Unix 秒。`name` 来自校验过的项目/脚本元数据。
- `videoUrl`：**仅**对已完成且通过属主鉴权的任务提供；本地回环流支持 Range，使用不可猜测的能力串，
  **不做任意文件访问**。
- `targets[]`（多目标）：`{ id, platform?, filename, width, height, fps, status }`；旧任务 `targets` 为空，
  继续只暴露 `videoUrl`。

`VideoTargetRequest`（`start_variants` 的入参）：`{ id, platform?, profile?, width, height, fps, filename }`。

- 属主从已认证的服务端 `/api/auth/me` 解析，**不信任客户端上报的 owner ID 或任意下载 URL**。
- 服务端 base 由壳固定；项目 ID 会被校验。凭据只留在内存，不进任务文件与日志。
- 重复 `start` 复用同一 project/script 的活动或已完成任务；新的已确认脚本版本是独立结果。
- 同一时间只跑一个渲染；冲突的 `start` 返回 `BUSY`，**不引入队列**。
- 任务状态持久化在壳自有、按属主隔离的目录；真正退出导致运行中任务变 `interrupted`（可重试）。
  登出或换账号时隐藏任务，**鉴权在壳侧再执行一次**。

### 3.1 多目标渲染事件流

`desktop-worker.mjs` 以 JSONL 输出，前端按 `targetId` 归位：

```
{ type: "stage",      stage: "preparing" | "rendering" | "saving" }
{ type: "progress",   progress: 0.5 }
{ type: "target-start",    targetId }
{ type: "target-complete", targetId, output, bytes, duration, width, height, fps }
{ type: "target-failed",   targetId, errorCode, message }
{ type: "batch-complete",  succeeded, failed, outputs[] }
{ type: "complete",   output, bytes, duration }
{ type: "error",      code: "RENDER_FAILED" }
```

**每个 target 以自己的 `width`/`height`/`fps` 真实渲染**（`remotion/desktop-worker.mjs` 逐 target 调用
`renderProject`），不得用改文件名的方式伪造多规格产物。单个 target 失败**不影响**其它 target，
`batch-complete.failed` 报告失败数；取消只影响尚未完成的目标。

## 4. 错误码

视频桥：`AUTH_REQUIRED`、`NOT_FOUND`、`PLAN_NOT_CONFIRMED`、`PLAN_CHANGED`、`BUSY`、`DOWNLOAD_FAILED`、
`PACKAGE_INVALID`、`RUNTIME_UNAVAILABLE`、`RENDER_FAILED`、`SAVE_FAILED`、`CANCELLED`、`INTERNAL`。

素材桥：`AUTH_REQUIRED`、`LIBRARY_NOT_FOUND`、`LIBRARY_INVALID`、`LIBRARY_IO`、`INTERNAL`、`CANCELLED`、
`RUNTIME_MISSING`、`SAVE_FAILED`、`BUSY`、`INVALID_TARGETS`、`BATCH_UNAVAILABLE`。

外部应用 MCP 桥：`UNKNOWN_APP`、`INVALID_CONFIG`、`NOT_FOUND`、`COMMAND_MISSING`、`NOT_A_DIRECTORY`、
`NOT_EXECUTABLE`、`PATH_EMPTY`、`LAUNCH_FAILED`、`MCP_HANDSHAKE_FAILED`、`MCP_TIMEOUT`、`MCP_TOOL_FAILED`。
影棚自己报的码（如 `BAD_WORKSPACE`、`GUARD`）由壳**原样透传**，不是壳侧定义的。

前端负责把这些码映射到 zh/en 文案，**不得直接透出裸码**。

## 5. 安全不变量（不得破坏）

1. **ZIP 只读、不执行**：从服务端取得的制作包 ZIP 中**只读取** `script.json`、`manifest.json`
   与被引用的 `assets/`；校验 manifest 的 project ID / SHA256 / 大小，拒绝路径穿越与符号链接；
   **绝不执行 ZIP 内的脚本、启动器或渲染器目录**。
2. **完成判定**：任务只有在**渲染进程成功退出**且**校验出非空 MP4** 之后才算完成，
   不是「帧数到 100%」就算完成。
3. **可信运行时**：Windows 正式包从启动目录内的便携运行时启动 worker。新装位置为
   `data/video-runtime/`，已有兼容的同级运行时可以继续使用。worker 使用随组件分发的浏览器
   和固定模板，开发态可用 `OCTOP_DESKTOP_VIDEO_RUNTIME` 覆盖。见[绿色版目录契约](../windows-green-directory.md)。
4. **凭据不落盘**：token 不进任务文件、不进日志。
5. **属主鉴权两处都做**：服务端判一次，壳侧再判一次。
6. **组件安装按需**：运行环境探测与安装发生在**登录之后、用户主动触发**；未装运行时不影响其余功能。

## 6. 与其它文档的关系

| 关心什么 | 去哪看 |
|---|---|
| 产品口径、桌面六条红线、素材与数据所有权 | [PRD.md](../PRD.md) |
| 四阶段步骤模型、多平台输出规格、防回退不变量 | [工作台 PRD](./video-production-workbench/PRD.md) |
| 本机素材库与本机五步的产品落点 | [本机素材库与分步视频制作](./video-production-workbench/local-library-wizard.md) |
| 服务端接口契约 | [api.md](../api.md) |
| 外部应用（胶囊影棚等）MCP 链路、侧栏动作行 | [desktop-external-apps-mcp.md](../desktop-external-apps-mcp.md) |
| 旧方案（已归档，勿据此实现） | [archive/desktop-auto-video-2026-10/](../archive/desktop-auto-video-2026-10/) |
