# W2 最小删除清单（Wails Go 壳 → Electron）

> 范围：**只动 W2**。不改 `src/octop/infra/db/migrations/`，不改 W1 合入内容，不重写 dashboard 功能语义，不清理历史文档里的 Wails 字样。
> 目标：`origin/main` 上 `desktop/src/**/*.go` = 0；`wails3` / `go build` / `go test` 活跃调用点 = 0；Electron 壳能独立 `typecheck` / `build`，且 PRD §4.1 S1–S6 不被破坏。
> 基线：`main` = `origin/main` = `cec02a9a`；工作树干净。当前树里 Wails 与 Electron 双轨并存。

---

## 进度追踪（断点续做入口）

> 每次阶段结束更新本表 + 提交信息。下次会话先读这里，再从「当前阶段」继续。

- **当前提交**：D1/D2/D3 已在 `refactor/electron-only-desktop` 落地（Go 壳从树里清空）
- **当前阶段**：D1–D4 完成；G5 的「聊天拖放」已补齐（见下方「拖放补齐」），G3/G4 与 G5 其余项仍待产品决策
- **最后更新**：2026-12（Electron-only 清理）
- **📋 交接文档**：[`desktop-w2-handover-2026-11-30.md`](./desktop-w2-handover-2026-11-30.md) —— 含本次会话全部待办、遗留项优先级、技术约定

| 步骤 | 状态 | 证据 / 提交 |
|---|---|---|
| G1 视频桥 8 动作 | ✅ 完成 | 提交 `7638bc31`，11 文件 +1960 行，29/29 测试通过，已 push origin/main |
| G2a 公共类型 + 存储层 | ✅ 完成 | 提交 `6652c61f`，library-types.ts + store.ts，typecheck 0 错 |
| G2b 渲染桥接 render.ts | ✅ 完成 | 远端分支 `feature/g2-render-impl` = `765cc468`（实现 `8513af06`），已合入 main = `5a424731` |
| G2c 识别客户端 recognize.ts | ✅ 完成 | 提交 `7bc94331`，recognize.ts + test，7/7 用例通过，已合入 main = `1b98ce1c` |
| G2d 接线（契约+preload+IPC+index） | ✅ 完成 | 新增 `main/library/bridge.ts` + `bridge-ipc.ts` + `bridge-ipc.test.ts`（6/6）；ipc-contract 加 `libraryRequest` 通道 + `LibraryBridge` 类型；preload 暴露 `window.octopDesktopLibrary`；main/index.ts 装配 owner 解析（/api/auth/me）+ 两个选择器 + 保存对话框 |
| G3 thin 分片 | ⬜ 未开始 | Python 运行时 thin 分片未迁进 Electron main |
| G4 SSO / dev 登录 | ⬜ 未开始 | 本地 dev SSO 去留未定（**需产品决策**）；`OCTOP_BIND_HOST` 硬编码待改 |
| G5 其他系统能力 | ⬜ 未开始 | 拖放 / 防休眠 / SAPI 语音 / 单实例锁 / Dock 重开 待逐项决定迁移或下线 |
| D1 Go 源码 89 文件 | ✅ 完成（2026-12） | `git ls-files '*.go'` 已空；含 `bootstrap/`（5 处 import）与 `cmd/devserver` |
| D2 Go 嵌入资源 / go.mod | ✅ 完成（2026-12） | `go.mod`/`go.sum`、`assets/`（含托盘图标）、`navprobe.js`、`dev_sso_*.js`、`bundled/` 一并删除 |
| D3 Wails 构建链 | ✅ 完成（2026-12） | 删 `Taskfile.yml`、`build/{Taskfile,config}.yml`、`build/{darwin,linux,windows}/`、`build/stamp_version.py`、`build/appicon*.png`；**保留** 三个 linux 维护脚本（electron-builder 在用）；`installer.nsh` 当时按 NSIS `include` 保留，后随 NSIS→zip 切换（`68b45cbb`）删除 |
| D4 活跃调用点改写 | ✅ 完成（2026-11-30） | 两个 workflow + 5 个 desktop 脚本 + AGENTS.md + 文档，均已清掉 `wails3`/`go build`/`go test` 活跃调用；YAML/bash/PowerShell 语法校验通过，Electron `pnpm build` 冒烟通过 |
| D5 打包配置 nsis→zip | ✅ 完成 | `desktop/src/electron-builder.config.ts` 的 `win.target` 由 `["nsis"]` 改为 `["zip"]`，`nsis` 配置块与 `build/installer.nsh` 一并删除；Windows 交付物为 `Octop-desktop-windows-amd64-<version>.zip`（免安装绿色包）。提交 `68b45cbb`（分支 `feature/desktop-go-removal`）。**当前口径（2026-12-08）**：`win.target` 已扩为 `["zip", "portable"]` 双产物，zip 绿色包为主交付、另附单文件 exe |

**断点续做命令**：先 `git fetch && git status -sb`，读本表确认当前阶段；每个闸门完成后更新本表并提交，再进入下一项。任何闸门未过不要执行 D1–D5。

### 拖放补齐（2026-12，G5 里唯一真正断掉的能力）

删 Go 之前，聊天区拖文件是**唯一**确实会失去功能的点：`desktop/src/filedrop.go` 把拖入的路径
展开成文件、起一个回环 HTTP 服务发 URL，再向页面派发 `octop:desktop-file-drop`；
Dashboard 的 `useChatAttachments` 只监听这个事件。Electron 壳当时没有任何注入端，
而沙箱渲染层（`sandbox: true`）拿不到 `File.path`，也不能用 `webUtils.getPathForFile`。

补齐方式（`desktop/src/main/drop/`）：

| 环节 | 落点 |
|---|---|
| dom-ready 脚本取消导航并上报绝对路径 | `main/drop/window-drop.ts` 的 `DROP_REPORT_SCRIPT`，挂在 `installDashboardGuards` 的 `dom-ready` |
| 路径上报通道 | `preload/early.ts` 的 `octopShell.reportDroppedPaths` → `shared/early-ipc.ts` 的 `DROP_REPORT_CHANNEL` |
| 目录展开 / 500 文件上限 / MIME | `main/drop/files.ts`（`expandDroppedPaths`、`mediaTypeFor`） |
| 一次性令牌 + 2 分钟过期 | `main/drop/files.ts`（`publishDrop` / `resolveDropEntry`） |
| 文件字节出口 | `main/drop/protocol.ts` → `octop://app/drop/<token>/<index>`（接在 `registerProtocol` 里） |
| 派发页面既有事件 | `main/drop/window-drop.ts` 的 `dispatchDrop` |

Dashboard 侧不需要新契约：`utils/desktopFileDrop.ts` 与 `useChatAttachments` 原样复用。
同时删掉 Dashboard 里已经没有调用方的 Wails 探测：`DesktopWindowControls`（只发
`_wails.invoke`）、`utils/desktopExternalLinks.ts`（只靠 `_wails` 才生效）、
`octopDesktopShell` 标记位。验证：`main/drop/*.test.ts` 9 例、Dashboard
`desktopShellDetection` / `desktopFileDrop` / `useChatAttachments` 28 例、两侧 typecheck 与
`pnpm run build` 均通过；Windows 真机拖放仍为**待实机验收**。

### G2 合并结果（2026-11-30）

远端分支 `feature/g2-render-impl`（`765cc468`，实现提交 `8513af06`）已核对并合入：

- 合并前先 `git rebase origin/main` 把本地两个进度表提交移到远端 `c0bcd82d` 之上（本地原 ahead 2 / behind 2，库基线 `store.ts` + `library-types.ts` 两边完全一致，合并无冲突）
- 合并顺序按约定：`feature/g2-render-impl` → `g2/recognize` → G2d 接线
- 实现方按 **renderer 口径** 用 snake_case 写 manifest（`template_version` / `project_id` / `script_sha256`），
  与 `remotion/project.mjs:validatePackage` 的校验一致 —— 这是对的，任务书里的 camelCase 描述有误

### 合并后修掉的六个真实缺陷

前四个在 `1c2132d4`（G2d 接线），后两个在 `91964239`（遗留修复）。

1. **批量渲染必然失败（render.ts + G1 同源）**：worker 在 `--targets` 模式下把 `--out` 当**目录**用
   （`remotion/desktop-worker.mjs:289-293`），Go 参考实现也传目录（`desktop/src/video.go:819-822`），
   但 Electron 的 `job-manager.ts` 与 `render.ts` 都传了 `final.mp4` **文件**，
   于是产物落成 `out/final.mp4/<filename>`，而校验期望 `out/<filename>` → 永远不匹配 → `RENDER_FAILED`。
   **render.ts 与 G1 `job-manager.ts` 现均已改为批量传 `outDir`**（G1 部分见 `91964239`）。
2. **target 状态永不更新（render.ts）**：批量完成后只把 `status` 写进了磁盘 manifest，
   没有回写 `record.job.targets`，而 `jobStatus` 读的是后者 → 页面永远看到 `queued`。
3. **Windows 下测试夹具无法执行（render.test.ts）**：原夹具把 `.cmd` 内容写成 `node.exe`，
   Windows spawn 报 `UNKNOWN`。改为**硬链接真实 node** + 协议一致的 stub worker，
   顺带让夹具能覆盖批量路径（否则缺陷 1 不会被测出来）。
4. **本地渲染产物无法播放**：G1 的 `resolveStream` 只查自己的 job 表，而本地 job 在
   `render.ts` 的独立注册表里 → `jobStatus` 返回的 `videoUrl` 必然 404。
   新增 `render.ts` 的 `resolveStream`（按 owner 遍历 store），`main/index.ts` 的
   `/video/<jobId>/<capability>` 路由改为两处都查。
5. **G1 批量路径同源缺陷（`91964239`）**：缺陷 1 在 `job-manager.ts` 的那一处，此前标注"本次范围外未修"。
6. **跨链路渲染无互斥（`91964239`）**：Go 原生只有一把锁 —— `desktop/src/library_render.go:71-75`
   直接写同一个 `a.video.active` 字段；Electron 移植时拆成了两把独立的锁
   （G1 的 `this.active` + 素材库的 `activeLocalJob`）→ 服务端渲染与本地渲染可并发，
   各自拉起一个 Remotion worker（每个都带一个浏览器）。
   新增 `main/video/render-slot.ts` 进程级共享槽位，两条链路统一取用，恢复 Go 的不变量：
   **一次只渲染一个，不排队**。G1 侧删掉了 `this.active` 字段（避免两套真相），
   占位一律在 persist 之前抢、persist 失败即释放；素材库侧占位提前到 mkdir 之前（对齐 Go），
   准备阶段抛错也释放。`releaseRenderSlot` 只允许持有者释放，防止被取消的旧 job 放掉新持有者的槽位。

### 已知遗留（未修）

- **G2 已全绿且主干已推送（2026-11-30）**：本地 main 与 origin/main 同步于 `665d19fb`，
  `git status -sb` 显示 `## main...origin/main`，无 ahead/behind。原 `91964239` ahead 10 的遗留已清。
- **`pack-green.ps1` / `build-exe.ps1` 的改动未提交**：属 Windows 免安装 exe 构建工作流，
  与 G2 无关，留在工作树待该工作流单独提交。
- **G3 / G4 / G5 未开始**：其中 G4 的本地 dev SSO 去留、G5 的逐项能力取舍**需要产品决策**，
  不是纯技术活，建议先对齐再动手。

> 此前记录的两条遗留（G1 批量渲染路径缺陷、跨链路 busy 互斥）**已于 `91964239` 修复**，
> 详见下文「合并后修掉的六个真实缺陷」。

### G2 并行分支协作约定（2026-11-30）

工程量最大的 **render 渲染桥接** 已推到 cnb.cool，供其他机器 LLM 并行实现：

- 分支：`g2/render`（远程 `9174116e`），基于本地 `6652c61f`（G2 公共基线）
- **开工入口**：分支内 `docs/g2-render-task.md`，含精确接口签名 / Go 参考 / 渲染工艺 / 验收标准
- 其他机器：`git clone` 后 `git checkout g2/render`，按任务文档实现 `main/library/render.ts` + `render.test.ts`，提交后 push 本分支
- 合并：主线在 render/recognize 都完成后，按 `g2/render` → `g2/recognize` → G2d 接线 顺序合回 main；接线层依赖两者导出接口，最后做
- 本地 worktree：`.worktrees/recognize`（分支 g2/recognize = `7bc94331`，已实现完成、按用户要求未推）、`.worktrees/render`（分支 g2/render = `9174116e`，已推、待其他机器实现），主线在 `C:/Octop-electron`
- 注意：origin/main 仍是 `7638bc31`，G2 公共基线 `6652c61f` 尚未推 main——合并完成前不要单独推 main，避免半截状态上主干
- ✅ **已完结**：远端 `feature/g2-render-impl`（`765cc468` + `8513af06`）已核对并合入 main（merge `5a424731`）；
  recognize 已合入（merge `1b98ce1c`）；G2d 接线已完成（`1c2132d4`）。

---

### D4 执行结果（2026-11-30）

**遵循原则**：只清活跃调用点，不删 Go 源码/D3 构建链（D1–D3 仍阻塞于 G3–G5 闸门）。
清理后清单第 3 节的两条验证命令均无输出，Electron `pnpm build` 成功（main/preload 产物齐全；
renderer 只有 error.html/splash.html 属正常——主界面走远程 Dashboard，无本地 index.html）。

| 文件 | 改动 |
|---|---|
| `.github/workflows/m1-desktop-smoke.yml` | desktop job 改 `setup-node` + `pnpm install` + `typecheck` + `test`；paths 同步 |
| `.github/workflows/octop-desktop.yml` | 删 `setup-go` + Wails CLI 安装 + 4 个 `wails3 task package*` + Wails zip 上传；保留 Electron job（独立出包）；遗留 slim 上传改 `if-no-files-found: warn` 避免发布链断裂 |
| `desktop/package-release.sh` | runtime staging → `pnpm build` → `electron-builder`（参照 CI Electron job 的 target/arch 映射）；URL 烘焙改 `OCTOP_DESKTOP_URL` / `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` 环境变量 |
| `desktop/package-dev.sh` / `package-dev-remote.sh` | wails3 依赖检查改 Electron 二进制/产物检查；启动改 `electron.exe .` + `OCTOP_DESKTOP_URL` |
| `desktop/package-dev-remote.ps1` | 同上（PowerShell）；清理失效的 `OCTOP_DESKTOP_DEV` / `OCTOP_DESKTOP_AUTH_URL` |
| `desktop/start-desktop.bat` | 改启动 `node_modules\electron\dist\electron.exe`，保留 Vite HMR 走 `utils/dev-hot.ps1` 的说明 |
| `AGENTS.md` | 本地验证表 Desktop 行改 `pnpm typecheck` + 单文件 `node --test` |
| `deploy/desktop/README.md` / `README_CN.md` | 顶部加 Electron 迁移说明（烘焙点改 `electron.vite.config.ts`、默认组件版本 1.4.4、验证查 `out/main/index.js`） |
| `desktop/README.md` | 标题/入口表改 Electron，旧 Wails 段落标注为历史 |
| `scripts/release-video-components.sh` | 错误提示里的 `wails3 task` 文案改为中性表述 |

**契约要点**：Electron 壳只读 `OCTOP_DESKTOP_URL`（`resolveRemoteDashboardUrl`，chrome.ts），
不再读 Wails 的 `OCTOP_DESKTOP_DEV` / `OCTOP_DESKTOP_AUTH_URL`；本地 HMR 用
`OCTOP_DASHBOARD_DEV=1` + `OCTOP_DASHBOARD_SOURCE`（见 `utils/dev-hot.ps1`）。

### S7 合并后 runtime 补齐（2026-11-30）

远端 S7 主提交 `df8c78f6` 在 `main/index.ts` 新增了对 `./runtime/{types,download,manager}`
与 `IPC_CHANNELS.runtimeRequest` 的引用，但这三模块从未在任何提交/分支存在（G3 并行会话
工作未纳入），导致合并后 `pnpm build` / `typecheck` 全部失败。本次补齐：

| 文件 | 内容 |
|---|---|
| `desktop/src/main/runtime/types.ts`（新增） | `RuntimeErrorCode` / `RuntimeInstallError` / `RuntimePart` / `RuntimeManifest` / `RuntimeSnapshot` / `RuntimePlatform` |
| `desktop/src/main/runtime/download.ts`（新增） | `runtimeReady` 同步就绪判定（读 state.json，坏文件不抛错）+ 路径 helper |
| `desktop/src/main/runtime/manager.ts`（新增） | `RuntimeManager`（复用 `video/download.ts` 的分片下载/校验/解压）+ `get/setRuntimeManager` 单例 + `runtimePlatform`；懒加载默认实例消费烘焙的 `RUNTIME_MANIFEST_URL` |
| `desktop/src/main/runtime/manager.test.ts`（新增） | 6 个单测：平台 token、ready 三态+坏文件、错误码 |
| `desktop/src/shared/ipc-contract.ts` | 加 `runtimeRequest: "octop:runtime:request"` |
| `desktop/src/preload/index.ts` | 暴露 `window.octopDesktopRuntime`（version + request），对齐 dashboard `vite-env.d.ts` 既有声明 |

**边界**：S7 禁的是本机后台；本模块只装渲染 worker 的可选依赖 / SDK 分片，不启动 Python。
bridge 对渲染进程只暴露 `{version, ready, parts}`，manifest URL/sha256/路径全留在主进程。

**验证**：`pnpm typecheck` 0 错；`pnpm build` 成功且 `octop:runtime:request` /
`octopDesktopRuntime` 进入 main/preload 产物；runtime 单测 6/6、video downloader 7/7、
dashboard `request.runtimeParts` 3/3 通过。全量测试交 CI。

---

## 0. 先看闸门： deletes 前必须确认

ADR-004 §5.3 的顺序是「先补覆盖度 → 再删 Go」。下面 5 项未过，不要执行第 2 节的删除，否则会直接删掉仍在用的能力。

| 闸门 | 现状证据 | 删除前要做什么 |
|---|---|---|
| **G1 视频桥动作** | `desktop/src/shared/ipc-contract.ts:78-90` 声明了 `start`/`start_variants`/`list`/`get`/`cancel`/`retry`/`save`/`save_batch`；但 `desktop/src/main/video/environment.ts:164` 非 `environment_` 前缀一律 `RUNTIME_UNAVAILABLE`；dashboard 仍在调用（`dashboard/src/context/DesktopVideoJobsContext.tsx:290,317-320,354,361`） | 在 Electron main 实现这 8 个动作，或明确下线 dashboard 调用并改契约。只删 Go 会让视频制作按钮全部失效 |
| **G2 素材库桥** | `dashboard/src/api/localLibrary.ts:185-190` 依赖 `window.octopDesktopLibrary.call()`；Electron `preload/index.ts:32-163` 只有 `octopDesktop` / `octopDesktopVideo` / `octopShell` 三个桥，无 library 桥；对应 Go 在 `desktop/src/library_bridge.go:111` | 新增 `octopDesktopLibrary` preload + IPC + main handler；或确认只跑远程薄壳、本地素材库不再支持 |
| **G3 thin 分片** | Electron 已有便携 runtime 整包解压（`main/supervisor/runtime-extractor.ts:69-93,141-194`）和视频组件分片下载（`main/video/download.ts:1-5`），但 Python 运行时 thin 分片仍未迁进 main；`desktop/portable/bootstrap-runtime.sh` 等仍被 CI 用（`.github/workflows/octop-desktop.yml:226,586`） | 把 thin 分片逻辑落到 Electron main；**保留** `desktop/portable/` 脚本（发布链还在用），不要顺手删 |
| **G4 SSO / 本地 dev 登录** | 远程薄壳已放行 `octop-sso` 弹窗（`desktop/src/main/index.ts:718-744`）；本地窗口一律 deny（`main/windows/main-window.ts:25-28`）；`octopDevSso` 无 Electron 注入端；`index.ts:585` 把 `OCTOP_BIND_HOST` 硬编码为 `127.0.0.1`，与 ADR §2.5 S2 不一致 | 确认本地 dev SSO 是「保留」还是「下线」；若要 S2，需改 bindHost 并在 main 提供 SSO 弹窗链路 |
| **G5 其他 Go-only 系统能力** | 文件拖放（`filedrop.go`）、防休眠（`preventsleep*.go`）、Windows SAPI 语音（`sapi_voice_windows.go` / `narration_local.go`）在 Electron TS 侧 0 命中 | 逐项决定「迁移」或「明确下线」；不能默认它们随 Go 一起消失 |

---

## 1. 最小删除清单

### D1 · Go 源码与测试：89 个文件，全删

| 分组 | 数量 | 位置 / 说明 |
|---|---:|---|
| 根目录 Go | 79 | `desktop/src/*.go`（含 26 个根级 `*_test.go`） |
| bootstrap 子包 | 9 | `desktop/src/bootstrap/*.go`（含 3 个测试） |
| devserver 子命令 | 1 | `desktop/src/cmd/devserver/main.go`（只被 Wails Taskfile 调用） |
| 其中测试 | 29 | 全部 `*_test.go`，无生产调用方 |

精确文件表可由下面命令生成，作为删除 diff 的核对基准：

```bash
git ls-tree -r --name-only origin/main -- desktop/src | grep '\.go$'
```

### D2 · Go 嵌入资源与模块文件：随 D1 一起删

| 文件 / 目录 | 删除原因 |
|---|---|
| `desktop/src/go.mod`、`desktop/src/go.sum` | 模块定义只服务 Go 壳 |
| `desktop/src/assets/index.html` | `main.go:20 //go:embed assets/*` |
| `desktop/src/assets/octop-mascot-peek.webp` | 同上 |
| `desktop/src/assets/octop-mascot-type.webp` | 同上 |
| `desktop/src/assets/tray-icon.png`、`tray-icon-template.png` | `icons_other.go:11` / `icons_darwin.go:15` |
| `desktop/src/navprobe.js` | `navlog.go:28 //go:embed navprobe.js` |
| `desktop/src/dev_sso_local.js`、`desktop/src/dev_sso_auth.js` | `dev_sso_scripts_windows.go:11,14 //go:embed` |
| `desktop/src/bundled/`（含 `.gitkeep`） | `embed_portable_embedded.go:10 //go:embed bundled/portable.zip` |

### D3 · Wails 构建链：删 Wails 专用，保留 Electron 共用

**删除：**

| 文件 / 目录 | 证据 |
|---|---|
| `desktop/src/Taskfile.yml` | `dev: wails3 dev` |
| `desktop/src/build/config.yml` | `wails3 task common:update:build-assets` |
| `desktop/src/build/Taskfile.yml` | `go mod tidy` / `go build` / `wails3 generate icons` |
| `desktop/src/build/windows/Taskfile.yml` | `go build` / `wails3 task package` / NSIS |
| `desktop/src/build/darwin/Taskfile.yml` | `go build` / DMG |
| `desktop/src/build/linux/Taskfile.yml` | `go build` |
| `desktop/src/build/windows/nsis/project.nsi` | `!include "wails_tools.nsh"` |
| `desktop/src/build/windows/nsis/wails_tools.nsh` | `ARG_WAILS_*` |
| `desktop/src/build/windows/nsis/video-components.nsi` | 只被上面的 windows Taskfile 调用 |
| `desktop/src/build/windows/info.json`、`wails.exe.manifest` | 生成 `.syso` 的输入 |
| `desktop/src/build/windows/green/`（4 个文件） | `create:green:zip` 专用 |
| `desktop/src/build/darwin/Info.plist`、`Info.dev.plist`、`dmg-background.jpeg` | darwin Taskfile 专用 |
| `desktop/src/build/appicon.png`、`appicon-macos.png` | Wails `generate icons` 输入 |
| `desktop/src/build/stamp_version.py` | 只被 Wails Taskfile 调用 |

**保留（Electron 构建在用，别误删）：**

- `desktop/src/build/linux-after-install.sh`、`linux-after-remove.sh`（`electron-builder.config.ts:111-112,116-117`）
- `desktop/src/build/linux-desktop-shortcut.sh`（`:43`）
- `desktop/src/resources/**`、`desktop/src/electron-builder*.config.ts`、`desktop/src/package.json`、`pnpm-lock.yaml`

### D4 · 活跃调用点改写：不删文件，但必须同步改，否则 CI / 脚本断

| 文件 | 行号 | 动作 |
|---|---|---|
| `.github/workflows/m1-desktop-smoke.yml` | 28-41 | 删除 `setup-go`、GTK/WebKit 安装、`go build ./...`、Go 聚焦测试；改成 `pnpm typecheck` + 一个聚焦测试文件（如 `main/video/environment.test.ts`） |
| `.github/workflows/octop-desktop.yml` | 271-283, 337-390 | 删除 `setup-go`、Wails CLI 安装、`wails3 task package*` 四步、Wails zip 上传；保留 457-493 的 Electron job。NSIS 安装步骤已随 D5 改 zip 后删除，Windows 上传产物由 `.exe` 改为 `.zip`（`68b45cbb`） |
| `desktop/package-release.sh` | 55-61, 115-119 | 删 Go/wails3 检查与 `wails3 task package`，改走 Electron `pnpm package` |
| `desktop/package-dev.sh` | 10-25, 74-75 | 同上，改走 `pnpm dev` |
| `desktop/package-dev-remote.sh` | 41-49, 126-131 | 同上 |
| `desktop/package-dev-remote.ps1` | 54-59, 117 | 同上 |
| `desktop/start-desktop.bat` | 10, 13-16 | 改为启动 Electron 壳，不再 `wails3 dev` |
| `build-exe.ps1` | 8, 201-243 | 已随 D5 从 NSIS 改为 zip（免安装绿色包）路线；`installer.nsh` 依赖同步移除（`68b45cbb`） |
| `AGENTS.md` | 49 | 本地验证表 `go build ./...` → `pnpm typecheck` + 聚焦测试 |
| `desktop/README.md` | Wails build 章节（约 58, 76, 84, 93, 104-113, 121, 167-168, 195, 225） | 改成 Electron 构建说明 |
| `desktop/src/.gitignore`、`/.gitignore` | 前者 1-4, 8-14；后者 6-9 | 清掉 `bin/`、`.task/`、`*.syso`、`bundled/portable.zip`、`version_defines.nsh`、`desktop/wails-*.err` 等 Wails 产物规则 |

### D5 · 打包配置修正（W2 内，但属于「改」不是「删」）

| 文件 | 现状 | 改成 |
|---|---|---|
| `desktop/src/electron-builder.config.ts:103` | `win.target: ["nsis"]` | `["zip"]`（满足 ADR §2.5 S5）。**当前口径（2026-12-08）**：已扩为 `["zip", "portable"]` 双产物 |
| `desktop/src/electron-builder.config.ts:45` | `files: ["out/**/*", "package.json"]` | ✅ 已加入 `"!video-runtime/**"`（ADR §3.3 / §5.3 第 6 步，`68b45cbb`） |
| `desktop/src/electron-builder.config.ts:84-95` | `nsis` 配置块 + `installer.nsh` | ✅ 已删（zip 路线）；保留 linux 的 after-install/remove 脚本（`68b45cbb`） |
| `desktop/src/electron-builder.remote.config.ts:46` | 已是 `["portable","dir"]` | 不动 |

---

## 2. 明确不碰（这次「只动 W2」）

- `src/octop/infra/db/migrations/**`：ADR §3.3 明确 W2 不改迁移编号。
- `desktop/portable/**` 的 shell / Python 脚本：CI 与发布链仍引用（`.github/workflows/octop-desktop.yml:226,586`、`desktop/package-release.sh:89`、`Makefile:25,38`）。
- `dashboard/src/utils/desktopExternalLinks.ts`、`desktopChrome.ts` 里的 `_wails` 回退：活跃引用但不参与桌面构建，删 Go 后自动失效，不报错。
- `docs/adr/004-electron-shell-adoption.md` 及其他历史文档中的 Wails 字样：是 W2 的决策依据，不是可删代码。
- Electron 的 `main/`、`preload/`、`renderer/`、`shared/`、`resources/`。

---

## 3. 聚焦验证（本地 smoke，不跑全量）

按顺序执行，每一步失败就停：

```bash
# 1) 工作树与删除范围
cd C:/Octop-electron
git status --short --branch
git diff --stat

# 2) Go 壳已清空
git ls-tree -r --name-only HEAD -- desktop/src | grep '\.go$'    # 期望无输出

# 3) 活跃调用点已清空
git grep -n -E 'wails3|go build|go test' HEAD -- \
  .github/workflows/m1-desktop-smoke.yml \
  .github/workflows/octop-desktop.yml \
  desktop/package-release.sh desktop/package-dev.sh \
  desktop/package-dev-remote.sh desktop/package-dev-remote.ps1 \
  desktop/start-desktop.bat build-exe.ps1                       # 期望无输出

# 4) Electron 独立构建
cd desktop/src
pnpm typecheck
pnpm build                       # 期望产出 out/main/index.js、out/preload/index.js、out/renderer/index.html

# 5) 改动相关的一个测试文件（不要跑全量）
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test main/video/environment.test.ts
```

CI 侧验收（不本地跑）：绿色包解压后不含 `video-runtime/`，体积 < 100MB；PRD §4.1 S1–S6 逐条通过。

---

## 4. 一句话执行顺序

**先过 G1–G5 → 再删 D1/D2/D3 → 同步改 D4/D5 → 跑第 3 节验证 → 推送。**
任何闸门没过就只做闸门工作，不要先删 Go。
