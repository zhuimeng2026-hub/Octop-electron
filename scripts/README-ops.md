# scripts/ —— 运维与自测脚本

本目录原来分成两个：`scripts/`（产品与部署链路：安装、发版、同步）和 `utils/`（本地自测工具、
**唯一打绿色执行版的入口**、夜间定时作业）。2026-12-22 合并为一个 `scripts/`，
下面的文件按用途分组说明。通用安装入口见 [README.md](./README.md)。

## nightly/ —— 三条夜间定时作业

00:30 后端、Dashboard 和 Electron 三组件检查、01:15 上游增量巡检、02:30 PyPI 镜像预热。
脚本住在仓库里（**唯一出处**），crond 经启动器 `scripts/nightly/run-from-develop.sh`
从 `cnb/develop` 的工作树调起——被测版本永远是最新的 develop，且不受主工作区分支影响。
设计原理与运维口径见 [docs/nightly-jobs.md](../docs/nightly-jobs.md)。

> ⚠️ **路径迁移**：本目录原为 `utils/nightly/`。crond 与仓库外的运行时启动器
> `/opt/octop-nightly/run-from-develop.sh` 都以相对路径调用本目录的脚本，
> 迁移后必须同步更新 crontab 里的 `utils/nightly/...` 参数，否则夜间作业会以退出码 2 失败。
> 详见 [docs/nightly-jobs.md](../docs/nightly-jobs.md) §3。

## release_preflight.py —— 发布前证据检查

检查 `develop` 全量报告、发布分支继承关系和候选 SHA 的全量报告。命令示例、退出结果及人工验收见
[发布分支与验收流程](../docs/release-readiness.md)。

## bootstrap-local.ps1 —— 一键自举本机依赖（打包前的入口）

依赖坏掉（node_modules 被换成占位文件、系统找不到 Node/npm/pnpm/uv）时先跑它。
工具与缓存放在 `<repo>\.tools\`，项目依赖放在仓库内的 `.venv` 和 `node_modules`。工具解析使用仓库内的路径。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -Check  # 只检测，不改任何文件
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1         # 一键修复+安装+验证
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -NoBuild # 只装依赖，跳过前端/壳构建
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -UseSystemNode  # 将已有 Node 复制到仓库后使用
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -ForceNode     # 强制重下项目内 Node
```

它做四件事：① 把“文件形态/断链”的 `node_modules` 隔离到 `.tools\quarantine\<时间戳>\`
（包管理器不会自己清理这类文件，这是此前失败的根源）；② 项目内自举 Node 24 + uv；
③ 把所有缓存（npm/uv/Electron/electron-builder/Playwright）重定向到应用目录；
④ 复用 `scripts\setup-local-deps.ps1` 完成安装，最后用 `build-green.ps1 -Check` 验证。
只准备依赖，不打包不启动。

## dev-hot.ps1 / dev-hot.cmd —— 热加载调试启动器

Windows 开发默认入口。保存 Electron main、preload、shared、外壳 renderer 源码后会自动构建并重启应用；Dashboard 源码继续由 Vite HMR 更新。首次构建失败时启动器继续监视，修正并保存后会重试。开发模式连接外部 Octop 后台，不启动本地 Python 后台。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1 -Check  # 只查前置，不启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1         # 启动并监视
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1 -NoBuild # 用现有 out/ 启动后监视
# 也可直接双击 scripts\dev-hot.cmd
```

`-SyncBackend` 仍可选：把 `src/octop` 同步到 `.octop/portable/packages/octop`；它只复制源码，不启动本地后台。`-RebuildShell` 为兼容旧调用保留；默认启动已自动构建。`-Port 5174` 可设置 Dashboard Vite 端口（默认 5173）。POSIX 开发使用 `cd desktop/src && pnpm run dev`，同样自动监视外壳源码。

完整验收要求见 [桌面端开发热重载方案](../docs/desktop-development-hot-reload.md)。

> **仅在未打包模式**下，Electron 才读取上述开发配置；打包版本不会启用 Vite HMR 或外壳源码监视。
> **后台连接远端**：桌面壳不启动 Python 后台；`https://ocbot.aixifs.com/videogen` 在构建时写入 `BACKEND_URL`，Vite dev server 的 `VITE_API_TARGET` 也指向同一地址。
> 脚本路径与启动位置无关：`$repo` = 脚本目录的上一级，不依赖当前工作目录。
> 日志说明见 [docs/desktop-login-logging.md](../docs/desktop-login-logging.md) §7。

兼容参数包括 `-NoRebuild`（`-NoBuild` 的别名）、`-Watch`、`-NoWatch` 和 `-DebounceMs`（默认 1500 毫秒）。
