# Windows 最小下载与视频渲染按需交付

状态：方案评估与实施交接。依据为 Octop-electron `develop` 的 `e71bb788`。本次只提交设计文档。需求边界见 [PRD §4.1](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线) 和[发布矩阵](./RELEASE-MATRIX.md)。

## 1. 结论

沿用现在的 **Windows Electron 绿色执行版**。基础包包含 Electron、内嵌 Dashboard、完整 preload 桥及启动所需资源。用户解压后即可启动并连接固定的远程 HTTPS 后端。微信登录、聊天、远程 AI 图片识别、素材入库和 AI 分镜生成按现有接口运行。首次本机渲染时，再由用户选择下载 Node、Remotion 和 Chromium Headless Shell。

先在 Windows x64 打包机实测原版绿色 ZIP。**如果能稳定压到 95,000,000 字节以内，Gitee 直接附绿色 ZIP。若超限，Gitee 附一个只下载绿色基础包的 Windows 小下载器，并在发行页同时给出 COS/CDN 绿色 ZIP 的直链。** 直链是最少步骤的入口，下载器在断网或镜像抖动时提供续传与校验。两个入口最终启动同一份 `Octop.exe`。

| 交付层 | 内容 | 下载时机与渠道 |
|---|---|---|
| Windows 绿色基础包 | Electron、经构建的本地 Dashboard、完整 preload、启动资源 | 用户首次获取基础包。Gitee 直挂取决于实测大小，COS/CDN 保留直链与镜像 |
| Windows 小下载器 | 下载界面、固定版本清单验签、公钥、基础包下载和解压逻辑 | 仅在绿色 ZIP 超预算且需要 Gitee 实际附件时发布。下载器取到基础包后再启动真正客户端 |
| 本机视频组件 | 现有 `core.zip`、`browser.zip` 及版本化 manifest | 登录后，用户在视频功能点击下载或安装时由客户端经 HTTPS 下载 |
| 业务服务 | 微信登录、聊天、图片识别、AI 分镜与其他现有外部 API | 正常使用时调用现有远程后端。客户端的渲染环境状态只影响本机预览和出片能力 |

首次启动的界面由包内 Dashboard 提供。远程后端可达且账户具有相应服务权限时，基础业务即可执行。Windows x64 先做，其他平台保留原有分发。本批不引入本机 Python 后台、NSIS、首启环境向导、自动更新或渲染组件的静默下载。

## 2. 仓库核对与体积证据

- [Electron 绿色打包配置](../desktop/src/electron-builder.config.ts) 排除 `video-runtime/**`，并携带 `resources/portable`。当前绿色打包入口 [build-exe.ps1](../utils/build-exe.ps1) 将 Dashboard 静态文件放在该目录下。验收要检查实际包的内容和体积，确认没有旧 Python ZIP、sidecar 或构建残留。
- [PRD §4.1.1](./PRD.md#411-禁用本机后台s7的执行口径) 保留内嵌 Dashboard 和完整桥。[旧远程壳](../desktop/src/electron-builder.remote.config.ts) 使用远端页面，代码仅注入窄视频桥，欠缺本机素材桥和现有本机渲染链路。它已冻结。仓库的 [bootstrap/README.md](../bootstrap/README.md) 描述的是另一种安装 Python 并启动本机 Octop 服务的引导器，和本方案的客户端交付目标不同。
- Windows x64 的 Electron 版本在 [pnpm 锁文件](../desktop/src/pnpm-lock.yaml) 中为 `45.0.0`。[Electron 官方 Release API](https://api.github.com/repos/electron/electron/releases/tags/v45.0.0) 的 `electron-v45.0.0-win32-x64.zip` 为 **158,223,852 字节**。官方整包与成品的文件清单和压缩方式不同，因此只作体积基准。[Octop-electron v1.5.3 Release](https://api.github.com/repos/zhuimeng2026-hub/Octop-electron/releases/tags/v1.5.3) 的附件列表未见 Windows 桌面 ZIP，没有可引用的该版成品尺寸。
- [Gitee 官方文档](https://help.gitee.com/repository/release/create) 给出普通项目单附件 100M、仓库附件合计 1G 的上限。95,000,000 字节是本方案的内部挂载预算，用于预留平台单位、签名及后续体积变化的余量。现有 [Gitee 资产分类](../scripts/gitee/assets.py) 按 `100 × 1024 × 1024` 字节区分附件和外链。实施时为本发行入口加实测字节校验，保留分类规则对其他资产的现有行为。

## 3. 实施顺序

### P0 · Windows 体积基准与首启回归

1. 在 Windows x64 构建机用本分支候选 SHA 走现有 `scripts/build-green.ps1 -Full -NoRun` 和固定版本的 Electron/pnpm。记录 SHA、Electron 版本、原始 ZIP 字节数、包内文件清单，以及 Electron 文件、Dashboard 静态资源和 `app.asar` 的体积分布。按构建入口原有前置准备 Dashboard。检查发行 CI 是否暂存了本地后台运行时，避免把 CI 的构建中间件混入绿色产物。
2. 只清理确认无需运行的残留，例如旧 sidecar、旧 ZIP、调试映射和未被消费的重复静态资源。对比清理前后包的字节数与功能。保留 Electron 原有运行依赖、Dashboard 首屏和完整 preload，保留 `octop://app` 与远程 HTTPS 后端。
3. 在可写的新目录解压并启动 `Octop.exe`，以从未安装渲染组件的 Windows 用户收集网络与进程证据。安装前登录并真实验证一次聊天、素材导入/AI 识别、分镜生成；在视频页面直到点击下载前确认没有对渲染 CDN 的 manifest 或 part 请求。将成品 SHA256 与测试结果绑定，按 95,000,000 字节门槛决定 Gitee 入口。

### P1 · 按需渲染接线与发布验证

1. 复用 [VideoEnvironmentManager](../desktop/src/main/video/environment.ts) 和 [组件下载实现](../desktop/src/main/video/download.ts)。环境状态和下载入口放在登录后的本机预览/渲染步骤。缺环境时显示「下载本机视频环境 / Download local video components」，同时保留 AI 分镜和已经保存的项目。用户明确触发后才请求 manifest 和分片，下载中可继续使用其他 AI 功能。
2. 用 [组件打包脚本](../scripts/pack_video_components.py) 生成匹配 Windows x64 的 `core.zip`、`browser.zip` 和 manifest。发布到 **CNB 私有仓 `mengxa.com/octop-electron-deploy` 的统一 Release**（当前 tag `dist-2026-12-09`），核对大小、SHA256、可取性、Range 和鉴权。内嵌配置 `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` 与产品版本一起记录。组件缓存继续走现有数据目录，绿色包升级或重新解压时验证素材与会话路径。
   > ⚠️ **2026-12-09 更新**：分发渠道已从 `dw.mengxa.com`/COS 改为 **CNB 私有仓单一 Release**（该站已冻结，仅保留作产物取货源）。
   > 渲染组件清单附件名 = `manifest-remotion.json`，与视频组件的 `manifest.json` 分开。
   > 私有仓附件**必须带 Bearer token**（客户端从后端 `/api/providers/component-download` 拿到）。
   > 详见 [分发产物汇总到单一 CNB Release](./distribution-single-release.md)。
3. 重点回归**首次安装即出片**。当前 `VideoJobManager.loadRuntimeManifest()` 在应用启动时调用，环境页则可以即时读取新的 `runtime.json`。验收同一进程安装完成后仍能使用本机出片和已承诺的多比例输出。如果工作管理器仍缓存旧能力，成功安装并验证后刷新其 manifest。现有组件解包会直接修改目标目录，遇到升级失败须验证原版本是否仍可用。如果不可用，先把组件提取至同卷临时目录，验证后再替换，保留已验证的旧版本用于恢复。

### P2 · 超预算时实施 Gitee 小下载器

仅在 P0 证实绿色包超预算，且 Gitee 需要实际附件时实施。首版建议用 **Windows x64 的 C# WinForms 小程序**，目标 `net48`，复用 Windows 已有的 .NET Framework，下载器内部目标 ≤5,000,000 字节。Microsoft 文档列出 Windows 10 22H2 自带 4.8，Windows 11 自带 4.8/4.8.1。优先验收实际支持范围内的干净 Windows 11，在仍需兼容 Windows 10 22H2 的环境补测。缺少兼容框架的用户可用 Gitee 发行页上的绿色 ZIP 直链。实现放在 `desktop/downloader/windows/`，用 Windows CI 的 .NET Framework 4.8 targeting pack 编译 x64，记录签名前后字节数。若签名、体积或无管理员运行验证未通过，发行页使用 COS/CDN 绿色包直链。 [Microsoft Windows 框架版本表](https://learn.microsoft.com/en-us/dotnet/framework/install/on-windows-and-server)

1. **输入与发布顺序**。绿色包内要求签名的程序完成签名、ZIP 定稿后，生成版本固定的 `client-manifest.json`。记录 `schemaVersion`、产品版本、`windows-x64`、绿色 ZIP 的字节数和 SHA256、解压上限、`Octop.exe` 入口和受控 HTTPS 镜像。对 manifest 原始字节做离线签名，用 Windows CNG 支持的 RSA-PSS/SHA-256，由下载器内置公钥验签。下载器只接受自己对应的版本和平台。先上传绿色 ZIP、manifest 和签名，再验证公开下载和 SHA，最后上传签名的小下载器并更新 Gitee 下载页。
2. **下载与恢复**。下载器显示绿色包大小和目标目录，用户确认后开始。默认用户可写目录，单任务互斥。用同卷临时目录保存 `.part`，以版本、平台、大小和摘要绑定缓存。收到正确的 HTTP 206 和 `Content-Range` 才续传。镜像不支持 Range 时重新下载该文件，摘要不匹配时清除损坏缓存并报告失败。允许取消、重试与镜像切换，保留普通用户可读的进度和诊断。
3. **解压与启动**。验签和校验完整 ZIP 后解压至新的同卷目录，限制总大小，拒绝绝对路径、目录穿越、链接与重解析点，检查 `Octop.exe` 及关键文件之后才切换到最终目录并启动。已有相同的有效版本直接启动。目标目录有其他版本或 `data/` 时，MVP 提供新目录或打开现有版本的选择，保留用户已有素材和设置。下载器不会运行系统安装向导，基础包无管理员权限即可启动。
4. **分发接线**。沿用 [桌面构建工作流](../.github/workflows/octop-desktop.yml)、[COS 发布工作流](../.github/workflows/upload-release-cos.yml) 和 [Gitee 发布工作流](../.github/workflows/gitee-release.yml)。新附件建议命名 `Octop-download-windows-amd64-<version>.exe`。在资产选择和下载页生成器中明确区分下载器、绿色 ZIP、渲染组件，固定用同一版本。为 Gitee 普通用户确认无需登录可下载，超预算或缺签名时显示绿色 ZIP 外链，防止把下载器、旧远程壳和 Python 引导器当成同一类资产。

## 4. 验收与交接

| 项目 | 通过判据 | 实现状态 |
|---|---|---|
| 最小基础包 | 干净 Windows x64 双击可开内嵌界面，产物无本机后台和渲染依赖。发布前记录 ZIP 与 Gitee 附件真实字节数 | 口径已定·实现待做 |
| AI 可用与组件隔离 | 确认没有本机 Python 后台。未安装渲染环境时，真实微信登录、聊天、图片 AI 识别和 AI 分镜生成通过。到点击下载前，视频组件传输字节数为零 | 口径已定·实现待做 |
| 用户主动安装后出片 | 普通用户完成下载后，同一会话可预览并输出可播放的 MP4。若发布宣称支持多比例输出，至少验证两种比例，并实测断网续传、校验错包和安装重试 | 口径已定·实现待做 |
| Gitee 小下载器（超预算时） | 签名与清单验证通过，小下载器目标 ≤5,000,000 字节，附件上限预算 ≤95,000,000 字节，取得并启动同版本基础包。无渲染下载。取消、断网、错包、已有目录和权限不足都有可恢复行为 | 口径已定·实现待做 |
| 单一发版口径 | 构建、下载页、附件和组件的版本可追溯到本次候选。Windows 功能测试记录与发布检查按 [发布分支与验收流程](./release-readiness.md) 交接 | 口径已定·实现待做 |

用户文案要成对维护中英文。下载器最低文案为「下载 Octop / Download Octop」「暂停并退出 / Pause and exit」「重试 / Retry」「打开 Octop / Open Octop」。无需改后端 API、数据库或其他操作系统的配置。P0、P1 可交低成本模型分开实施。P2 只有在体积门槛触发后才排期，下载与解压完整性及 Windows 真机发布验收单独审核。当前开放项是 Windows 绿色 ZIP 的实测字节数，以及需要启用 P2 时可用的签名凭据与 CI 签名入口。
