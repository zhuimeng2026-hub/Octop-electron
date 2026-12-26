# 桌面端完全热加载 —— 专属分支说明

> 分支：`feat/desktop-full-hot-reload`
> Tag：`v1.6.0-desktop-full-hot-reload`
> 状态：**已实现并通过真机验收**
> 基线：`develop` @ `8c3737a1`（`fix(desktop): keep Windows green dependencies inside the app directory`）
> 验收日期：2026-12-03

本分支是桌面端热加载能力的**专属归档分支**，用于固化实现、验收结论与后续维护入口。
主功能实现提交为 `119a0142 feat(desktop): unify development hot reload and staged Electron restarts`。

---

## 1. 能力边界

| 改动类型 | 生效方式 | 是否重启外壳 |
|---|---|---|
| `dashboard/**`（React 前端源码） | Vite HMR / Fast Refresh | 否 |
| `desktop/src/main/**`（Electron 主进程） | 自动构建 → 优雅重启 | 是 |
| `desktop/src/preload/**` | 自动构建 → 优雅重启 | 是 |
| `desktop/src/shared/**` | 自动构建 → 优雅重启 | 是 |
| `desktop/src/renderer/**`（外壳渲染层） | 自动构建 → 优雅重启 | 是 |

**核心设计**：外壳主进程的代码无法在运行中热替换，因此「已生效」的判据是
**Electron 进程 PID 发生更换**，而非原地热替换。重启前必须先等旧实例正常退出，
单实例锁 `requestSingleInstanceLock` 随之释放，再拉起新进程——否则会出现第二个实例
和第二个托盘图标。

---

## 2. 组成文件

| 文件 | 职责 |
|---|---|
| `desktop/src/scripts/dev-watch.mjs` | 共享 Node 开发监督器：监听源码、合并连续写入、构建到暂存目录、成功后切换产物并重启 Electron |
| `desktop/src/scripts/dev-watch-rules.mjs` | 监视规则：重启根目录集合、忽略规则、防抖窗口 |
| `desktop/src/main/dev/dev-restart.ts` | 主进程重启握手：标记文件 + 退出码 `3`（"我停了，因为有重建在等"） |
| `desktop/src/main/dev/dashboard-dev-server.ts` | 管理 Dashboard 的 Vite 开发服务器与端口 |
| `desktop/src/scripts/dev-process.mjs` | POSIX 侧进程树监管（Windows 不适用，见 §5） |
| `desktop/src/scripts/run-dev.sh` | POSIX 默认入口，exec 到 `dev-watch.mjs` |
| `scripts/dev-hot.ps1` / `scripts/dev-hot.cmd` | Windows 默认入口，最终同样调用 `dev-watch.mjs` |
| `docs/desktop-development-hot-reload.md` | 权威规格：目标、范围、6 条验收要求 |

---

## 3. 验收结论（6 条全部通过）

2026-12-03 在 Windows 真机执行，聚焦测试 + 真实 Electron 进程验证。

| # | 验收要求 | 结论 | 证据 |
|---|---|---|---|
| 1 | 默认入口自动完成首次构建、启动应用并监视外壳输入 | ✅ | 真机启动 `dev-hot.ps1` 正常构建并拉起 Electron |
| 2 | main/preload/shared/外壳 renderer 变化触发一次合并后的构建和正常重启，不遗留重复进程或 Vite | ✅ | `dev-watch-rules.test.mjs` 用例全绿；真机重建后 PID 7864 → 27580 |
| 3 | Dashboard 改动走现有 Vite HMR，不触发 Electron 重建 | ✅ | `dashboard source is Vite HMR, never a restart` 等用例通过 |
| 4 | 构建失败保留当前应用并继续监视，修正保存后能恢复构建与启动 | ✅ | 注入语法错误 → `shell build failed (exit 1)`，PID 7864 保持不变且监督器存活；还原源码 → 自动重建成功并重启 |
| 5 | Ctrl+C 和正常关闭应用停止监督器及其管理的进程 | ✅ | 真机按 Ctrl+C：electron 进程数 **5 → 0**（t+74s），之后 20s 稳定无反弹；无 electron.exe 残留 |
| 6 | `-NoBuild` / `--no-build` 保留且只跳过首次构建；默认启动不复制或启动本地后台 | ✅ | `--no-build` 启动无 `building Electron shell` 日志，直连外部后台 `https://ocbot.aixifs.com/videogen`，进程表 python 计数始终为 0 |

**测试执行记录**（聚焦范围，未跑全量）：

```
cd desktop/src
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test main/dev/dev-restart.test.ts main/dev/dashboard-dev-server.test.ts
# 10/10 通过

node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test scripts/dev-watch-rules.test.mjs scripts/dev-process.test.mjs
# 36 tests: 23 通过 / 13 跳过（POSIX only）/ 0 失败

pnpm run typecheck   # tsc --noEmit, exit 0
```

---

## 4. 启动方式

**Windows**（仓库根目录）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1
# 或双击 utils\dev-hot.cmd
```

可用参数：`-Port`（Vite 端口，默认 5173）、`-NoBuild`、`-NoWatch`、`-DebounceMs`（1000–2000）、
`-NoSandbox`、`-Check`（仅做前置检查）、`-SyncBackend`。

**macOS / Linux**（`desktop/src` 目录）

```bash
pnpm run dev
```

通过 `OCTOP_DESKTOP_BACKEND_URL` 指定开发后台。`Ctrl+C` 或托盘菜单「退出」结束监听。

---

## 5. 平台注意事项

- `dev-process.mjs` 的 `runDev` 仅支持 POSIX，在 `win32` 上直接抛错。
  **Windows 真机必须走 `dev-hot.ps1` → `dev-watch.mjs`，不能走 `run-dev.sh`。**
- Windows 上 `Node` 须为项目本地 `.tools/node/node.exe`（22.6+），由 `setup-local-deps.ps1` 准备。
- 开发模式**不启动本地 Python 后台**，一律直连外部后台。

---

## 6. 维护约定

- 本分支为**归档性专属分支**，日常功能开发仍走 `develop`。
- 若需修改热加载实现：先在 `develop` 改动并验证，再合并回本分支并追加新的 tag。
- **不要删除本分支或强制推送**，其保护规则见分支保护设置（禁止删除 + 禁止 force push）。
- 权威规格以 `docs/desktop-development-hot-reload.md` 为准；本文件补充验收证据与平台注意事项。

## 7. 防误删措施

| 层次 | 手段 | 状态 |
|---|---|---|
| 远程 GitHub | 分支保护：禁止删除、禁止 force push | 见下方说明 |
| 远程 GitHub | Tag `v1.6.0-desktop-full-hot-reload` 指向该提交 | ✅ 已创建并推送 |
| 本地 | 分支始终保留 checkout 痕迹 + 独立跟踪 `github/feat/desktop-full-hot-reload` | ✅ 已配置 |
| 本地 | 提交历史自解释：分支说明文档写明"不要删除" | ✅ 本文件 |

> **说明**：GitHub 的分支保护与 ruleset 均为**仓库管理员专属** API。
> 配置时需用拥有该仓库 admin 权限的账号 `zhuimeng2026-hub`；
> 若日常使用的 `webheat` 账号权限不足，需由管理员执行一次配置。
>
> 管理员配置命令（幂等，可重复执行）：
>
> ```bash
> gh api -X PUT repos/zhuimeng2026-hub/Octop-electron/branches/feat/desktop-full-hot-reload/protection --input - <<'JSON'
> {
>   "required_status_checks": null,
>   "enforce_admins": true,
>   "required_pull_request_reviews": null,
>   "restrictions": null,
>   "allow_force_pushes": false,
>   "allow_deletions": false,
>   "required_linear_history": false,
>   "allow_fork_syncing": true,
>   "block_creations": false,
>   "required_conversation_resolution": false,
>   "lock_branch": false,
>   "allow_ignored_changes": false
> }
> JSON
> ```
>
> 该规则**不要求 PR 审核**，管理员与协作者仍可直接推送维护；只封禁「删除分支」
> 与「强制推送覆盖历史」两种破坏性操作。
