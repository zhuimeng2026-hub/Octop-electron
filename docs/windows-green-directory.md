# Windows 绿色版目录隔离

关联 [PRD §4.1](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)、[Windows 构建](./desktop-windows-build.md)。实现基线为 `develop` 的 `a07b342`。

## 差距与产品约束

- 正式 Windows 客户端必须以应用目录 ZIP 交付，以 `Octop.exe` 所在的可写目录为根。双击、快捷方式、从其他工作目录启动必须得到同一根目录。曾用于微信真机测试的自解压 EXE 会在系统临时目录展开，不能作为该交付入口。
- 原实现的设置与 Chromium 数据默认在应用目录，但允许系统用户目录回退。原实现的日志、视频运行时及任务数据还可以被环境变量重定向。正式包必须把应用管理的设置、会话数据、日志、缓存、素材、渲染组件和临时数据收在启动目录内。目录不可写时应明确提示并退出。旧用户目录的自动读取不得影响严格绿色启动。开发环境继续支持诊断覆盖。
- 新下载的渲染组件放在 `data/video-runtime/`，旧版本已在 EXE 同级的合法 `video-runtime/` 可以复用。必须使用组件内的 Node、Remotion、Chromium。缺失时给出下载或修复提示。基础包解压即开，渲染仍由用户主动按需下载。远程 HTTPS 登录、AI 和资源分发属于联网功能，微信快捷确认继续依赖已登录的本机微信。
- Windows 绿色包的应用内更新入口必须避免运行 EXE/MSI 安装器和写系统临时目录。在目录式 ZIP 更新实现前，本轮使用明确的手动 ZIP 更新说明，并保留原 `data/`。显式导出到用户选择的文件路径属于用户操作。
- **外部工具与字体必须取自应用目录**（PRD §4.1 S8）。ffmpeg / ffprobe 与中文字体只允许从**应用目录内**取到：运行时分片装到 `data/tools/`，离线内网包可随包放 `tools/`。壳在应用目录里先找它们，找不到才退回系统 `PATH`（仅开发机兜底）。系统 `PATH` 上的 ffmpeg 可能只是一个裁剪版 shim（例如工具链自带的那版没有 `pad` / `drawtext` 滤镜），把它的能力不足报成「本机没有 FFmpeg」会让用户误判。**默认不随包分发**这两个工具——完整版 ffmpeg + ffprobe 约 320MB，会撑破绿色包体积预算，违背 S6；正式包走「登录后按需下载」，需要离线内网包时用 `build-exe.ps1 -WithMediaTools`。缺工具时界面报出**具体缺哪个、在哪找过**。
- **受管视频组件（rea-video / capsule-cinema）也必须装在应用目录内**。落点是
  `<Octop 应用数据目录>/components/<id>/<version>/`（分发清单里每个分片的 `target`），该组件自带的 Python 运行时
  在同一版本目录下的 `python/`。应用数据目录的解析规则：绿色版 = `Octop.exe` 同级的 `data/`
  （`resolveAppDataDir()`：应用目录可写就用 `<exeDir>/data`，否则才回退 `<userData>/data`；正式包要求可写，
  不可写时明确提示并退出）。组件路径由 `resolveManagedComponentPaths()` 用 `resolveWithin` 守卫解析，
  **拒绝任何落到该根之外的目标或联接**。因此绿色版全程不写系统目录、不写 `%APPDATA%`；
  只有开发版才允许用本机源码 checkout 代替下载件（`OCTOP_DEV_REA_VIDEO_DIR` / `OCTOP_DEV_CAPSULE_CINEMA_DIR`
  及其 `*_PYTHON`，打包版忽略这些变量，见 [portable-video-components/PRD.md §11](./design/portable-video-components/PRD.md)）。

## Windows 依赖安装与运行写入审计（2026-12-03）

同一个仓库包含 Windows 开发工作区、正式桌面 ZIP 和单独部署的 Python 服务。开发命令从脚本所在的仓库目录定位工具和产物。正式桌面从 `Octop.exe` 所在目录定位数据和组件。安装、验证和启动必须在各自的根目录内解析依赖，无论从哪个工作目录执行。

| 检查范围 | 本轮发现 | 修正要求 |
| --- | --- | --- |
| `setup-local-deps.ps1` 和 `scripts/bootstrap-local.ps1` | uv 原先可以安装到用户目录。Python、包管理器和浏览器的缓存各有默认位置。Node 的旧安装入口会调用 `winget`，初始化还可能把新目录联接到旧的 `~/.octop`。 | 必须使用仓库内的 `.tools/`、`.venv/` 和构建目录。下载安装、缓存和临时目录必须一并指定。启动器可以设置当前进程及其子进程的环境变量。旧目录和旧联接的目标必须保留原样。 |
| 本机构建和启动脚本 | 从新 PowerShell 启动时，部分脚本仍从系统 `PATH` 查找工具。部分打包验收会注册 Windows 计划任务。 | 桌面构建入口必须能从仓库内调用工具。验收启动必须直接运行刚构建的 EXE。 |
| 正式 Windows 桌面、渲染和 MCP | 正式壳已有 `data/`、日志和 Chromium 存储隔离。运行时下载、子进程环境和手工组件配置仍需分别核对。 | 必须在应用目录内解析执行程序、组件工作目录、缓存与临时文件。具有目录外目标的联接不得作为受管安装位置。发现依赖缺失时必须报告缺件，并提供应用内的下载或修复入口。 |

系统文件选择框、网络、Win32 进程管理和调用用户已选择的导出目录属于桌面正常操作。微信快捷确认依赖用户可选的本机微信，桌面登录仍可走扫码流程。服务器安装脚本和 CI 部署运行在各自的环境中。

工具的配置项见 [uv 安装选项](https://docs.astral.sh/uv/configuration/installer/)、[uv 存储路径](https://docs.astral.sh/uv/reference/storage/)和 [Electron 下载缓存](https://www.electronjs.org/docs/latest/tutorial/installation)。

### 开发工作区验收

| 操作 | 通过条件 |
| --- | --- |
| 从其他工作目录运行 `scripts/bootstrap-local.ps1 -Check` 和 `setup-local-deps.ps1 -CheckNode` | 按脚本位置解析仓库，检查本地工具，检查本身不创建目录、不执行安装。 |
| 在没有全局 Node、Python、uv 或 pnpm 的 Windows 上执行 `setup-local-deps.ps1 -NoBuild` | 工具及安装缓存落在 `.tools/`，开发 Python 环境落在 `.venv/`，包依赖落在各自的 `node_modules/`。用指定到外部目录的缓存和 Python 环境变量复验，工具仍写入本仓库。 |
| 使用以前运行过的工作区重新安装 | 受管目录若指向外部联接，必须中止并显示路径。原目录中的数据和旧联接目标保持原样。 |
| 执行打包后的启动验证 | 直接启动新产物的 EXE 并跟踪返回的进程，无 Windows 计划任务记录。 |

本轮用含空格的临时仓库和独立用户目录验证了两个只读检查入口，以及 `setup-local-deps.ps1 -NoBuild -WithBrowser` 对模拟工具的路径传递。Electron 启动前置检查在没有 Python 时通过。`tsc --noEmit` 和桌面数据目录、外部应用校验及子进程环境的 33 项定向测试通过。另以 Windows 目录联接复验了安装和运行会拒绝目录外目标，并保持目标文件原样。当前验证环境无法连接官方下载地址，真实依赖下载与可搬移 ZIP 的真机验收仍待执行。

合入 develop 时保留了按需下载媒体工具的链路。正式版的视频复刻从应用目录内解析 FFmpeg、ffprobe 和字幕字体，缺件时提示安装。可选离线打包从仓库 `.tools/media/` 读取这些文件。

## 断点与验收

| 阶段 | 实施与验收 | 状态 |
| --- | --- | --- |
| 0 | 保存目录契约并从 PRD 链接 | 已推送 `ca7f2e0` |
| 1 | 统一正式包启动根、应用数据、Chromium 路径和早期文件日志。覆盖目录不可写和环境覆盖隔离 | 已推送 `ef4bfcd`，14 项启动路径测试及类型检查通过 |
| 2 | 收紧渲染子进程及更新入口。覆盖缺失组件和已有便携组件复用，检查代码和桌面定向测试 | 已实现。60 项定向测试及 TypeScript 检查通过 |
| 3 | Windows 普通用户运行真实 ZIP，跟踪首次启动、组件下载及本地出片的写入，测试换目录或换机器后行为 | 待真机 |

Windows 最低验收要用全新可写目录和干净用户配置。用其他工作目录启动，检查 `data/logs/desktop/desktop.log`。登录后安装组件并输出 MP4。在 Windows 上检查所有 Octop、渲染子进程的应用文件写入均在目录内。关闭应用并移动整个目录再重跑。已移动的素材、设置和组件应可用，会话允许重新授权。只读目录应给出清晰提示，不能留下用户目录回退数据。

### Windows 验收记录模板

| 用例 | 通过条件 |
| --- | --- |
| 首次启动 | 解压到普通用户可写的含空格或中文目录，从不同工作目录运行。界面可打开，执行一次远程 HTTPS 登录。日志从启动阶段写到 `data/logs/desktop/desktop.log`，登录前无需下载渲染组件。 |
| 运行时下载与修复 | 无外置 Node 或浏览器时，按需下载到 `data/video-runtime/` 并输出 MP4。移开随组件交付的浏览器，环境检查应报告缺件，即便系统装有浏览器。 |
| 受管视频组件 | 从界面安装 rea-video / capsule-cinema 后核对：组件落在 `data/components/<id>/<version>/`，自带 `python/` 运行时在同一版本目录内；用写入跟踪确认全程没有写 `%APPDATA%`、`Program Files` 或其它系统目录；把整个应用目录搬到新位置后组件仍可用。 |
| 环境隔离 | 给 `OCTOP_HOME`、`OCTOP_LOG_DIR`、`OCTOP_DESKTOP_DATA_DIR`、`OCTOP_DESKTOP_VIDEO_RUNTIME` 和 `REMOTION_BROWSER_EXECUTABLE` 设置指向目录外的值。正式包仍使用包内路径，有效的开发态覆盖另行验证。 |
| 无写权限 | 当普通用户无法写入应用目录时，清晰提示并退出。使用文件与进程跟踪核对 Octop 管理的日志、缓存、临时文件与组件均未写入外部用户目录。 |
| 搬移和更新 | 退出后把整目录移动到新位置，复测设置、素材、日志和组件。更新时把新 ZIP 解压到新目录，从旧目录复制 `data/`，旧版同级运行时可以随目录复制。换机登录允许重新授权。 |
| **不依赖机器环境（S8）** | 在**未安装 FFmpeg 的机器**（或把 `PATH` 里的 ffmpeg 全部移除/改名）上解压绿色包，双击即用：本地复刻渲染能正常出片，字幕烧录为中文而非方块——说明用的是包内的 `resources/tools/ffmpeg.exe` 与包内字体。日志与缓存仍全部落在 `data/`。若包内确实没有工具，界面应报出**具体缺哪个、在哪找过**（而不是笼统的「FFmpeg 不可用」）。 |

旧渲染记录可能保留创建时的绝对路径。本次验收中的“搬移”覆盖素材、设置、日志和运行时，历史成片记录的路径重定位需单独验证。
