---
title: Octop 外部视频组件集成与绿色版部署专项
status: design-baseline
updated: 2026-12-02
baseline: develop @ 53ed4000f9dd6ddda2abb1ece3b817697618300c
branch: feat/portable-video-components
---

# Octop 外部视频组件集成与绿色版部署专项

## 1. 目标与边界

Octop-electron 负责用户界面、素材库、任务编排、分镜编辑、对话式修改、结果预览和多平台输出；两个外部项目保持独立仓库、独立版本和独立运行时，不进行源码级合并。

- rea-video：参考视频拆解、分镜识别、关键帧/音频/字幕分析及拆解包输出。
- capsule-cinema：根据拆解包或复刻方案执行镜头重构、生成、合成、质量检查和重新渲染。
- Octop：把两个组件组织成普通用户可理解的生产流程，并负责组件检测、下载、启动、进度、取消、失败恢复和结果展示。

本专项不重复进行已经完成的上游同步。当前重点是独立部署、版本锁定、接口核验和完整链路验证。

## 2. 已核验版本

| 项目 | 仓库 | 基线 | 当前 SHA | 状态 |
|---|---|---|---|---|
| Octop-electron | zhuimeng2026-hub/Octop-electron | develop | 53ed4000f9dd6ddda2abb1ece3b817697618300c | 主应用基线 |
| rea-video | zhuimeng2026-hub/rea-video | main/develop | 7a623e92cae35b21879423d14092c95eba006317 | main 已同步；develop 已 fast-forward 对齐 |
| capsule-cinema | zhuimeng2026-hub/capsule-cinema | main | ffbd2788ca629b2525d5fec4f4ce6278be22e226 | 升级到含 MCP server（`scripts/mcp_server.py`）与四项编辑工具的 revision |

专项分支：

- Octop-electron：`feat/portable-video-components`
- rea-video：`feat/octop-portable-integration`
- capsule-cinema：`feat/octop-portable-integration`

Octop 后续通过版本清单锁定组件版本，不跟随上游浮动。

## 3. 目标用户流程

参考视频导入 → rea-video 拆解 → Octop 分镜工作台 → 用户确认/对话修改/替换素材 → 可选图生视频素材 → capsule-cinema 重构或重新渲染 → Octop 预览 → 多平台输出。

“未安装组件”不能阻塞远程 AI、素材管理和其他不依赖组件的功能。组件缺失时应展示用途、所需空间、预计下载内容和安装按钮。

## 4. 部署原则

优先采用 Octop 启动目录内的可移动目录，不写系统目录、不依赖全局 PATH、不要求管理员权限、不把组件源码复制进主应用。

建议目录：

```text
Octop/
├── Octop.exe
├── components/
│   ├── rea-video/<locked-version>/
│   └── capsule-cinema/<locked-version>/
├── runtime/
│   ├── python/
│   ├── node/
│   └── ffmpeg/
├── data/
│   ├── materials/
│   ├── projects/
│   └── outputs/
├── logs/
├── cache/
└── config/
    └── components.lock.json
```

实际实现必须先复用当前绿色版已有目录解析和运行时目录，不能平行再造一套路径规则。所有子进程均使用绝对路径启动，显式传入工作目录和运行时环境。

## 5. 组件封装决策

不预设必须打成单文件 EXE 或 DLL。

- rea-video 优先评估：便携式 Python 运行时 + 固定依赖，或 PyInstaller/Nuitka 产物。以启动稳定、中文路径、错误可诊断为优先。
- capsule-cinema 优先评估：随组件分发独立 Node.js 运行时及其依赖，或官方提供的可执行入口。只有确认边界稳定后再考虑单文件封装。
- DLL 不是首选：两个项目当前是命令行/脚本式工具，DLL 会增加 ABI、升级、崩溃隔离和调试成本。
- FFmpeg、Node、Python 是否共用，必须以依赖版本和真机测试为依据；默认允许组件独立运行时，避免主应用升级造成组件回归。

## 6. P0A 接口审查

需要形成机器可读的接口清单，至少覆盖：

1. rea-video CLI/API/MCP 入口、参数、输出、错误、进度和取消语义。
2. rea-video 的 VIDEO.md、breakdown.json、缓存和 Capsule Cinema 交接格式。
3. capsule-cinema 的 CLI、工作区、复刻任务、镜头映射、合成和 QA 入口。
4. Octop 当前桌面 MCP 代理、外部应用配置、动作行、视频桥和结果预览入口。
5. 三方的许可证、再分发义务和运行时许可文件。
6. 哪些能力需要远程模型或 API Key，哪些能力可离线执行。

已有功能优先复用，不重复实现同名拆解、缓存、进度或渲染逻辑。

## 7. P0B/P0C 绿色版与组件管理

组件管理器应支持：

- 存在性、版本、依赖和健康检查；
- 组件版本锁定、独立升级和回滚；
- 分块下载、完整性校验、断点续传；
- 安装失败清理临时目录且保留诊断日志；
- 普通用户权限、中文路径、空格路径和移动目录；
- 子进程超时、取消、崩溃、重试和日志隔离；
- 无组件时主应用继续运行。

组件清单至少记录组件版本、来源、SHA-256、运行时版本、入口命令、兼容平台和回滚版本。

## 8. P1 MCP 与调用链

优先使用本地 MCP stdio。Octop 主进程负责启动和回收 MCP 子进程，标准输出只承载协议消息，普通日志写入 stderr 或统一日志目录。

必须支持：

- 任务 ID、开始时间、阶段进度和耗时；
- 超时、取消、异常退出和有限重试；
- 项目工作目录和输出目录显式传递；
- rea-video 高耗时步骤缓存复用；
- capsule-cinema 若无现成 MCP，则增加独立轻量适配层，不侵入其核心业务；
- 不在客户端硬编码远程 AI 密钥。

## 9. 测试验收

分为单组件测试、模拟接口测试、真实接口测试和 Windows 真机测试，不能把其中一种结果冒充完整验收。

最低验收矩阵：

- 无全局 Python/Node/FFmpeg；
- 普通用户权限；
- 中文路径、空格路径、移动整个 Octop 目录；
- 组件下载、断点恢复、校验、升级和回滚；
- MCP 连接、进度、取消、超时和崩溃恢复；
- 视频拆解、缓存、关键帧回退、字幕/音频时间轴；
- VIDEO.md/breakdown.json 交接；
- Capsule Cinema 多镜头任务映射、素材替换和重新渲染；
- Octop 结果预览及多平台、多比例输出；
- 组件缺失时远程 AI 与基础功能仍可用。

## 10. 实施顺序与断点

- P0A：完成三个仓库接口、依赖、许可证和现有 Octop 桥接审查。
- P0B：确定 Windows 绿色运行时和目录规范。
- P0C：实现组件清单、下载、校验、断点和健康检查。
- P1A：完成 rea-video MCP 接入与 capsule-cinema 调用适配。
- P1B：跑通拆解 → 编辑 → 重构 → 预览 → 多平台输出。
- P2：完成四类测试和 Windows 真机验收。

每阶段单独提交，文档记录代码版本、测试结果、遗留问题、下一步和回滚方法。未经 P2 验收不得合并正式发布分支。

## 11. 开发期本地源码调试

本节是本次 managed component 功能的开发者排障说明；它不增加 Capsule Cinema 的 renderer 工作流或 IPC。

### 11.1 配置与解析

开发版可为两个受管组件分别指定本机源码目录和 Python：

| 组件 | 源码目录 | 可选 Python 解释器 | 固定入口 |
|---|---|---|---|
| rea-video | `OCTOP_DEV_REA_VIDEO_DIR` | `OCTOP_DEV_REA_VIDEO_PYTHON` | `scripts/rea_video_mcp.py`（MCP stdio） |
| Capsule Cinema | `OCTOP_DEV_CAPSULE_CINEMA_DIR` | `OCTOP_DEV_CAPSULE_CINEMA_PYTHON` | `scripts/mcp_server.py`（MCP stdio） |

- Without a source directory, Octop MUST resolve `<app data>/components/<id>/<manifest version>`, use the portable Python runtime, and preserve existing data/cache paths.
- With a source directory, Octop MUST use that checkout's `.venv` interpreter by default: `.venv\Scripts\python.exe` on Windows and `.venv/bin/python` on macOS/Linux. The matching `_PYTHON` variable MAY select another interpreter.
- Setting `_PYTHON` without `_DIR` MUST be a configuration error. Directories and interpreters MUST be fully qualified absolute paths; on Windows, a drive root or UNC share is required, so drive-less `\foo` and `/foo` paths MUST be rejected. Missing roots, fixed entries, or interpreters MUST produce component-specific status and call diagnostics, with no fallback to the manifest installation or PATH Python.
- The main process MUST derive each fixed script, working directory, and command from the component ID. The renderer MUST NOT supply a developer path or arbitrary command. The installer MUST NOT write into an override checkout. Component jobs MAY keep their existing writes to Octop data/output directories.
- Packaged applications MUST ignore the developer variables. Status MUST label an override `local checkout`, not with the manifest's pinned SHA.
- Manual `external-apps.json` settings MUST keep their existing behavior; a saved manual entry with the same ID MUST take precedence over the managed fallback.

### 11.2 Windows PowerShell 调试

在启动开发版 Octop 的同一个 PowerShell 会话中设置路径，然后完整退出并重启桌面应用，让主进程重新读取变量：

```powershell
$env:OCTOP_DEV_REA_VIDEO_DIR = 'D:\work\rea-video 源码'
$env:OCTOP_DEV_CAPSULE_CINEMA_DIR = 'D:\work\capsule-cinema 源码'
# 可选：若项目默认 .venv 不存在或要使用其它解释器，填写绝对路径
$env:OCTOP_DEV_REA_VIDEO_PYTHON = 'D:\work\rea-video 源码\.venv\Scripts\python.exe'
$env:OCTOP_DEV_CAPSULE_CINEMA_PYTHON = 'D:\work\capsule-cinema 源码\.venv\Scripts\python.exe'

# 在同一会话启动源码版桌面端；此 pnpm script 调用 scripts/run-dev.sh
Set-Location 'D:\work\Octop-electron\desktop\src'
pnpm run dev
```

`pnpm run dev` 是当前桌面开发启动命令；Windows 需安装 pnpm 12、桌面依赖，并确保 Git Bash 提供的 `bash` 在 `PATH` 中，因为 package script 会调用 `bash scripts/run-dev.sh`。

关闭覆盖并恢复 manifest 解析：

```powershell
Remove-Item Env:OCTOP_DEV_REA_VIDEO_DIR, Env:OCTOP_DEV_REA_VIDEO_PYTHON -ErrorAction SilentlyContinue
Remove-Item Env:OCTOP_DEV_CAPSULE_CINEMA_DIR, Env:OCTOP_DEV_CAPSULE_CINEMA_PYTHON -ErrorAction SilentlyContinue
```

确认开发版主进程收到变量后，可在 renderer DevTools 检查 preload 实际暴露的 `window.octopDesktop.externalApps.managed()`：目标组件应为 `ready`，版本字段为 `local checkout`，消息标明本地版本不报告。两个组件都是 MCP stdio，可分别调用 `window.octopDesktop.externalApps.tools("managed-rea-video")` / `tools("managed-capsule-cinema")` 检查 MCP 握手与工具列表。Capsule Cinema 通过 `runCapsuleCinema` 适配器调用 manager 的 `managed-capsule-cinema` MCP 工具 `reassemble_workspace`（`run_concat.py` 由该工具在影棚内部调用）。

### 11.3 按入口定位故障

1. `missing`/`invalid` 状态首先检查源码根目录是否绝对且存在、固定入口是否存在、解释器是否存在并可执行。变量改动后必须重启应用。不要把 `_PYTHON` 写成 `python`、相对路径或仅配置解释器而漏掉源码目录。
2. rea-video 是 MCP stdio：检查 Python 环境依赖、MCP 启动/握手错误和标准输出是否被普通日志污染（协议只走 stdout，日志应走 stderr）。可在独立终端从项目根目录用同一解释器运行 `scripts/rea_video_mcp.py` 观察 stderr；MCP 客户端协议交互仍应通过 Octop 的 `tools()`/`invoke()` 验证。
3. Capsule Cinema 也是 MCP stdio（入口 `scripts/mcp_server.py`）：检查 MCP 启动/握手错误与 stdout 是否被普通日志污染（协议只走 stdout，日志应走 stderr）。合成失败再往下查工具返回的 `issues`、影棚内部 `run_concat.py` 的参数/stderr 与退出码；它不是 CLI 直连路径。
4. 入口已启动但合成失败时，分别检查源码项目依赖、所需 FFmpeg 可执行文件/版本和任务素材路径。Python 源码覆盖不会自动配置 FFmpeg，也不会改变组件的正常输出目录。
5. 如状态为 ready 但调用异常，保留受管状态、错误消息及 stderr；用当前固定入口和同一绝对解释器复现。不要用 manifest pinned SHA 描述本地 checkout 的版本。

### 11.4 实现状态与可判定检查

| 要求 | 实现状态 | 可判定检查 |
|---|---|---|
| 两个组件独立选择本地源码、固定入口和对应 Python；打包版忽略开发变量 | 已实现·已验证 | 注册器单测分别断言路径、入口、解释器、Win32 drive/UNC 校验及 packaged guard：通过 |
| 默认 manifest/便携 Python、data/cache、手工配置语义保持原样 | 已实现·已验证 | 原 manifest 路径测试通过；手工配置实现未改动 |
| 错误路径可诊断且 manager 不启动无效覆盖；本地版本不伪报 pinned SHA | 已实现·已验证 | manager invoke/tools 单测断言错误与不启动；managed 状态版本值为 `local checkout`：通过 |
| 文档说明入口差异、Windows 设置/清除、重启及定位步骤 | 已实现·已验证 | PowerShell 操作步骤、preload bridge 名称和固定入口已与实现核对 |

本地验证记录（2026-12-07）：`node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/external-apps/managed-registry.test.ts main/external-apps/capsule-cinema-client.test.ts` — 16/16 通过；`node --experimental-strip-types --check main/index.ts` — 通过；`preload/index.test.ts` — 5/5 通过；`git diff --check` — 通过。本轮 `tsc --noEmit` 未运行：`desktop/src` 无 `node_modules`，`npx` 因 devEngines 要求 pnpm 12.15.0 而拒绝启动；该类型检查留给 CI。本地结果不代表 Windows 真机、真实 MCP/FFmpeg 或完整视频链路验收。
