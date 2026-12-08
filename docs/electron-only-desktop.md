# Electron 桌面端收口实施方案

基线为 Octop-electron `main` 的 `f171a6c`，实施分支为 `refactor/electron-only-desktop`。本次范围包括桌面壳、桌面构建与交付入口、失效的桥接代码和当前文档。Python 服务端、Dashboard 共用业务、Remotion 和其他部署形态沿用原有技术栈。

## 实施顺序

1. 清点每个旧 Go/Wails 入口、资产和构建目标，标记 Electron 替代入口及验证方法。确认正在运行的脚本与 CI 均已切换，再删除旧文件。保留 Electron 共享的图标、安装脚本、运行时资源和测试样本。
2. 核对发布、开发热更新和本地打包脚本，将有效入口统一到 Electron。按项目现有交付契约核对 Windows 绿色包和其他已启用的目标，并检查内嵌 Dashboard 的路径。
3. 清理旧桥接探测及失效说明，保留当前 Electron IPC 契约、兼容既有本地素材与草稿。历史 ADR 和归档文档可保留迁移记录。
4. 提交前检查仍由 Git 跟踪的 Go/Wails 文件、构建依赖和实际调用方。若有必须保留的共享资源，记录引用来源与验证结果。

## 功能验收

| 功能 | 核对方法 |
|---|---|
| 远程 HTTPS 与微信登录 | 核对授权回调、记住登录、登出和回环拒绝。Windows PC 微信快捷确认在同机对照实测，记录是否仍出现。 |
| 本机素材库与视频制作 | 核对导入、远端识别返回、本地素材兼容、分镜编辑及两种实际画幅的本机批量输出。 |
| 渲染环境 | 核对环境检测、HTTPS 分块下载、校验和安装复检。 |
| 桌面壳和打包 | 核对单实例、托盘、文件选择与导出、开发热更新、内嵌页面及目标平台产物。 |

## 接续方式

先读 `AGENTS.md` 和本方案，以本分支最新提交为准检查未提交差异和现有 CI。接手时在 PR 或本文记录已完成项、可复现的失败和下一项验证。未执行的 Windows 实机测试标为待验收。

## 迁移清单

> 下表是迁移前的对照基线，保留以便审核时逐项核对；「Go/Wails 基线入口」一列的文件已在本轮删除，
> 表中路径只作为历史索引。



| Go/Wails 基线入口 | Electron 实施入口 | 验收要点 |
|---|---|---|
| `main.go`、`settings*.go`、单实例与托盘代码 | `desktop/src/main/index.ts`、`main/windows/`、`main/storage/client-settings.ts` | 第二次启动唤醒已有窗口。关闭、托盘恢复、退出及后台任务清理符合现有行为。用旧配置验证服务地址和显示偏好。 |
| `dev_sso*.go`、`dev_sso_*.js` | `main/dev-sso.ts`、`main/session/`、`main/sso-validation.test.ts` | Windows 真机验证扫码、同机快捷确认、授权取消、登录恢复和登出。按生产模式验证回调来源及参数，记录与旧包的实测差异。 |
| `filedrop.go` 和旧桥接脚本 | `desktop/src/preload/`、Dashboard 聊天附件入口 | 分别验证聊天区拖放和文件选择。附件能预览、发送和重试，拖到窗口外或取消选择时当前草稿保持可用。 |
| `library_bridge.go`、`library_store.go`、`library_render.go` | `main/library/`、preload、Dashboard 本机素材库与视频向导 | 用上一版本的本机数据验证素材、归档、草稿和用户隔离。验证单张识别失败可重试、同批次重复提交、登录失效后恢复。 |
| `video*.go`、`narration_local.go`、`sapi_voice_windows.go` | `main/video/`、Remotion、本机配音实现 | 接通 Windows SAPI 本机配音。验证中文语音、缺少语音包、超时、取消及临时文件清理。用现有素材跑完分镜、配音、渲染及两种画幅导出，检查成品画面和音轨。 |
| `bootstrap/`、`runtime_install.go`、`portable_upgrade.go` | `main/runtime/`、`main/supervisor/`、`main/update/` | 核对首次安装、升级、组件下载中断重试、校验失败、旧版本可启动性及进程退出回收。验证视频组件和 Python 运行时各自的下载、校验和复检。 |
| `Taskfile.yml`、`build/`、`go.mod`、`go.sum` | `desktop/src/package.json`、Electron Builder 配置、`desktop/package-release.sh`、桌面 Actions | 逐项迁出仍被使用的图标、平台资源和交付脚本，再移除旧桌面入口。核对 CI 与手工包的版本、平台、架构及资源内容。 |

表中的 `main/` 路径以 `desktop/src/` 为起点。共享的 Dashboard 逻辑只清理已经没有调用方的 Wails 探测。聊天附件、纯浏览器模式及现有 Electron IPC 需要独立回归。

## 实施批次与交付

1. **补齐功能后再删除旧入口。** 优先处理 Windows 本机配音和聊天附件拖放，按表逐项确认实际调用链。以现有 IPC 类型为依据检查请求、返回值、授权和错误传递。用旧包生成的测试数据验证读取和升级，涉及数据转换时验证中断后重启及重复执行。
2. **统一开发与发布入口。** 按 `desktop/src/package.json` 的 Node 和 pnpm 版本要求安装锁定依赖。用 `pnpm run dev` 检查 Dashboard 页面变更后的刷新，再分别确认 main/preload 修改所需的重启行为并写入开发说明。用 `pnpm run typecheck` 和相关定向测试检查改动。
3. **修复手工包的 Dashboard 衔接。** 对照 `.github/workflows/octop-desktop.yml`，先构建静态产物到 `src/octop/dashboard`，再随 Electron 壳进入内嵌 Dashboard 的资源目录。全功能包在源产物或目标 `index.html` 缺失时应报错退出。Windows 解压到全新目录后启动，检查实际包内页面和静态资源。远程客户端包按其配置单独验收。
4. **清理并盘点残留。** 删除已迁移的 Go/Wails 源码、模块清单、生成绑定、旧构建目标及失效说明。用 `git ls-files '*.go' 'go.mod' 'go.sum' '**/go.mod' '**/go.sum'` 和 `git grep -in wails -- desktop dashboard .github` 检查提交树及活跃调用方。历史记录可保留，并注明适用版本。更新桌面 README、Windows 构建指南及相关验收用例，确保命令指向当前实现。
5. **通过 CI 后交付真机验收。** 用 `.github/workflows/m1-desktop-smoke.yml` 验证桌面和 Dashboard 变更，用 `.github/workflows/octop-desktop.yml` 验证现有交付矩阵。Windows 保留两份记录，一份是全新绿色包首启，另一份是使用上一版配置、素材和草稿的升级试验。每项记录提交 SHA、平台、产物和结果。

## 发布门槛与回退

Windows 绿色包必须跑通微信登录、本机中文配音、首次组件安装、聊天附件和双画幅导出。发布记录还需确认目标包的 Dashboard、运行时及版本信息符合当前交付矩阵。任一必测项失败，保留上一正式包与更新入口，修复后重新出包。升级实测前复制用户数据到测试目录，并验证旧包读取副本的能力。涉及不可逆的数据迁移时，在完成兼容性验证前暂停发布。

## 实施状态（2026-12 本轮）

本分支 `refactor/electron-only-desktop` 只做**第 4 步「清理并盘点残留」**：Go/Wails 源码、
模块清单、旧构建目标与 Go 专用嵌入资源已从 `desktop/src/` 清空，活跃入口全部指向 Electron。

| 项 | 结果 |
|---|---|
| `git ls-files '*.go' 'go.mod' 'go.sum' '**/go.mod' '**/go.sum' '**/Taskfile.yml'` | 无输出 |
| 删除范围 | 89 个 `.go`（含 `bootstrap/` 9 个、`cmd/devserver` 1 个）、`go.mod`/`go.sum`、`Taskfile.yml`、`build/{Taskfile,config}.yml` + `build/{darwin,linux,windows}/` + `build/stamp_version.py` + `build/appicon*.png`、`assets/`（托盘图标与内嵌页）、`navprobe.js`、`dev_sso_*.js`、`bundled/` |
| 保留的共享资源 | `desktop/src/resources/*`（`electron-builder` 的 `extraResources` / `buildResources`）、`build/linux-after-*.sh` + `linux-desktop-shortcut.sh`（deb/rpm 维护脚本）、`desktop/portable/`（发布链仍在用）；`build/installer.nsh` 当时按 NSIS `include` 保留，随 NSIS→zip 切换（`68b45cbb`）一并删除 |
| 补齐的功能缺口 | 聊天附件拖放：新增 `desktop/src/main/drop/`，复用 Dashboard 既有的 `octop:desktop-file-drop` 契约；沙箱页拿不到 `File.path`，由 dom-ready 脚本上报路径、主进程铸一次性 URL |
| 清理的失效探测 | Dashboard 侧 `DesktopWindowControls`（只发 `_wails.invoke`）、`utils/desktopExternalLinks.ts`、`octopDesktopShell` 标记位 |
| 同步的活跃引用 | `.gitignore`（去掉 Wails 产物规则）、`desktop/src/.gitignore`、`.github/CODEOWNERS` 注释、两个桌面 workflow 注释、`AGENTS.md` 本地验证表、`desktop/README.md`（整篇改为 Electron 现状）、`desktop/portable/AGENT_ELECTRON_INTEGRATION.md` |

**未在本轮完成（仍按上文验收）**：功能验收表里的 Windows 实机项（微信登录同机快捷确认、
SAPI 本机配音、绿色包首启与升级）标为**待验收**。

**后续已交付（`68b45cbb`，分支 `feature/desktop-go-removal`）**：NSIS→免安装绿色包的切换已完成。
`desktop/src/electron-builder.config.ts` 的 `win.target` 改为 `["zip"]`，`nsis` 配置块与
`build/installer.nsh` 一并删除；`build-exe.ps1` 不再走 NSIS 目标，Windows 交付物是
`Octop-desktop-windows-amd64-<version>.zip`（免安装绿色包，解压到任意可写目录后双击 `Octop.exe`）。
> 当前口径更新（2026-12-08）：`win.target` 已扩为 `["zip", "portable"]` 双产物——zip 绿色包仍为主交付，另附单文件 exe，两者均免安装。

本地验证：`desktop/src` 的 `pnpm run typecheck`、`pnpm run build`、`main/drop/*.test.ts`（9 例）
通过；`dashboard` 的 `npx tsc -b` 与 `desktopShellDetection` / `desktopFileDrop` /
`useChatAttachments`（28 例）通过。跨平台真机与完整套件交 CI。

本文记录实施与验收要求。方案落地按功能、打包、清理三个批次提交，每批在 PR 里留下验证结果与待实机确认项；本轮已交付「清理」批次，「打包」批次的 NSIS→免安装绿色包 zip 切换已随 `68b45cbb` 交付，功能与打包批次的实机验收仍未执行。
