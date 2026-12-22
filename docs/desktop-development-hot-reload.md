# 桌面端开发热重载

## 目标

开发者保存 Electron 外壳改动后，运行中的应用必须自动加载新代码；允许自动重启应用。
Dashboard 源码继续使用 Vite HMR 和 React Fast Refresh。开发环境必须连接已配置的外部
Octop 后台，不得启动本地 Python 后台。

## 范围

- 必须监视 Electron main、preload、shared、外壳 renderer 源码，以及会影响外壳构建的配置。
- 保存改动后必须合并编辑器的一组连续写入，只执行一次构建；构建成功后，监督器必须先请求
  Electron 正常退出并等待退出，再启动唯一一个新 Electron 进程。
- 构建失败时必须保留当前应用，并继续监视；后续修正保存必须可以恢复构建和重启。
- Ctrl+C 或正常关闭应用必须结束开发会话，不得重新启动应用。
- Dashboard 自有的 Vite 开发服务器由 Electron 管理；外壳重启时监督器必须等待旧 Vite 进程退出、
  释放端口后再启动新应用。Dashboard 源码仍由 Vite HMR 更新。
- 必须保持正式打包和外部后台契约不变。

## 不在范围内

- 启动本地 Python 后台或改变后台选择。
- 重建正式安装包或改变更新器行为。
- 因 Dashboard 单独改动而重启外壳；此类改动仍由 Vite HMR 处理。

## 验收要求

1. Windows 和 POSIX 的默认开发入口必须自动完成首次构建、启动应用和监视外壳输入，不得要求
   开发者添加开关或手动操作。
2. main、preload、shared 或外壳 renderer 源码变化必须触发一次合并后的构建和正常应用重启；
   不得遗留重复的 Electron 进程或 Dashboard Vite 服务器。
3. Dashboard 改动必须通过现有 Vite HMR 生效，不得触发 Electron 重建。
4. 构建失败必须报告错误且继续监视；之后的有效保存必须能重新构建并启动应用。
5. Ctrl+C 和正常关闭应用必须停止监督器及其管理的进程。
6. 显式的 `-NoBuild` / `--no-build` 必须保留，且只跳过首次构建。默认启动不得复制或启动本地后台。

`desktop/package-dev-remote.ps1` 和 `desktop/package-dev-remote.sh` 是用于远程 Dashboard / D7
登录调试的专用入口，不属于本方案的默认自动重载入口。

## 启动方式

Windows 在仓库根目录双击 `scripts/dev-hot.cmd`，或运行以下命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1
```

macOS 和 Linux 在 `desktop/src` 运行 `pnpm run dev`。可以通过 `OCTOP_DESKTOP_BACKEND_URL` 指定开发后台。
`Ctrl+C` 或托盘菜单中的「退出」会结束监听。

## 实现方式

1. 共享 Node 开发监督器监听源码和构建输入，把构建结果写入临时目录。全部目标构建成功后，先等待旧进程退出，再切换到新产物并启动 Electron。
2. Windows PowerShell 默认入口和 POSIX `pnpm dev` 共用监督器。监督器使用 Electron 已有的重启标记和父进程监视，保留 Windows 的可选启动参数及外部后台配置。
3. 更新桌面开发文档及 PRD 引用，并对监督器和启动入口执行聚焦验证。
