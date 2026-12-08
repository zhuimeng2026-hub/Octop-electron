# 桌面壳 Go 残留清理清单（W2 收口）

> 文档类型：工程执行清单（Engineering Checklist）
> 状态：活文档，2026-11-30 起持续更新，2026-12-01 按 CNB 侧进展重排
> 代码基线：`cnb/develop` = `9f4fb824`（腾讯云仓库线，已含清理批次）
> 相关文档：[ADR-004 桌面壳从 Wails 全面切换到 Electron](./adr/004-electron-shell-adoption.md) · [electron-only-desktop.md](./electron-only-desktop.md)（CNB 侧实施方案）· [W2 最小删除清单](./desktop-w2-minimal-removal-checklist.md)

> **本清单是本次收口的唯一续做入口。** 下次接手先读「进度追踪」表，从「当前阶段」继续。

---

## 0. 口径（本轮已拍板，不再讨论）

| 决策 | 结论 | 依据 |
|---|---|---|
| 落点分支 | 在 develop 上做完，再走 `release/*` 合 `main` | 用户 2026-11-30；`AGENTS.md` §10 |
| Go-only 本机能力 | 随 Go 壳下线并登记；CNB 侧已移植的（拖放 / dev SSO / runtime 分片）以移植实现为准 | 用户 2026-11-30；PRD §4.1 S7 |
| Windows 交付形态 | 按 ADR-004 §2.5 S5 **只出免安装产物**：不再产出 NSIS 安装器；`win.target: ["zip", "portable"]`（2026-12-08 起 zip 绿色包 + 单文件 exe 双产物） | 用户 2026-11-30；PRD §4.1 S5 / RELEASE-MATRIX §1.2 |

---

## 1. 分工与当前状态（2026-12-01 复核）

**CNB 侧（cnb.cool/mengxa.com/Octop-electron，develop）已完成的「清理批次」**：

| 项 | 提交 | 结果 |
|---|---|---|
| 删 Go 源码与构建链 | `707beb17` | 89 个 `.go` + `go.mod`/`go.sum` + Wails `Taskfile`/`build/` + `assets/`、`navprobe.js`、`dev_sso_*.js`、`bundled/` 全部清零 |
| 补齐功能缺口 | `0389b05b` | 聊天附件拖放移植到 Electron（`desktop/src/main/drop/`） |
| 清理失效探测 | `707beb17` | Dashboard 侧 `DesktopWindowControls` / `utils/desktopExternalLinks.ts` / `octopDesktopShell` 标记位 |
| 同步活跃引用 | `707beb17`、后续提交 | `.gitignore`、`desktop/src/.gitignore`、CODEOWNERS 注释、两个桌面 workflow 注释、`AGENTS.md` 本地验证表、`desktop/README.md`、`desktop/portable/AGENT_ELECTRON_INTEGRATION.md` |
| 打包入口收敛 | `8dd6d313` | 绿色版接入微信 SSO 桌面桥，`utils/build-green.ps1` 成为绿色执行版唯一入口 |

**本轮（`feature/desktop-go-removal`，基于 `cnb/develop`）要补的**——CNB 侧明确把 NSIS→绿色包 判为
「产品口径变更（PRD §4.1.1.1），不在本轮清理范围内」，现已拍板，故由本轮执行：

| 步骤 | 内容 | 状态 | 证据 / 提交 |
|---|---|---|---|
| S0 | 基线核对 + 并发会话隔离（独立 worktree `.worktrees/go-removal`） | ✅ 完成 | 分支 `feature/desktop-go-removal` |
| S1 | 并行复核：Go 文件库存 / CI 引用 / 功能对位 / 打包脚本 / 文档残留 | ✅ 完成 | 结论：89 文件、CI 无 Go 调用点、Go-only 能力清单 |
| S2 | 与 CNB 侧 develop 复核，消除重复工作，基线切到 `cnb/develop` | ✅ 完成 | 本提交 |
| S3 | CI 死步骤收尾（删「Resolve the runtime download URL」——已无消费者） | ✅ 完成 | 随 S4 一并落在 `68b45cbb` |
| S4 | **Windows 交付形态按 S5 收敛为绿色包**：`win.target` → `zip`、删 `nsis` 块与 `installer.nsh`、CI 上传改 `.zip`、删手工 NSIS 安装步、本地脚本与 Gitee 下载页口径同步 | ✅ 完成（代码）/ ✅ 完成（文档） | 代码：`68b45cbb`；文档：见 §4 会话记录 |
| S5 | 文档收口（`docs/RELEASE-MATRIX.md`、`docs/desktop-windows-build.md`、`docs/README.md` 索引、PRD 引用） | ✅ 完成 | `deploy/desktop/README*.md` 无需改——两份文件通篇是 Go/Wails 时代排查记录且已在文首自行标注「命令已不适用」 |
| S6 | Go-only 能力台账定稿 + ADR-004 §5.4 验收勾选 | ✅ 完成 | 台账见本文 §3；ADR-004 §5.4 已加「结论」列（5 项通过 / 1 项待实测） |
| S7 | 验证（desktop typecheck + build + 聚焦测试 + 全仓无 Go 活跃调用点） | ⬜ 未开始 | |
| S8 | 合流：`feature/desktop-go-removal` → `develop` → `release/*` → `main` | ⬜ 未开始 | |

---

## 2. 每步的验收命令

```bash
cd /opt/Octop-electron/.worktrees/go-removal

# Go 源码清零（应无输出）
git ls-files '*.go' 'go.mod' 'go.sum' | wc -l

# 活跃 Go / Wails 调用点（文档与 CHANGELOG 除外）
git grep -n -E 'wails3|go build|go test|go mod tidy|setup-go' -- ':!*.md' ':!CHANGELOG.md'

# Electron 独立构建
cd desktop/src && pnpm run typecheck && pnpm run build
```

---

## 3. Go-only 能力台账

> 口径：以 CNB 侧移植结果为准——已移植的保留移植实现，未移植的随 Go 下线并在此登记。

| 能力 | 原 Go 实现 | 现状 | 处置 |
|---|---|---|---|
| 聊天附件拖放 | `filedrop.go` | **已移植**：`desktop/src/main/drop/`（CNB `0389b05b`） | 保留移植实现 |
| dev SSO 桥 | `dev_sso_*.go` | **已移植**：`desktop/src/main/dev-sso.ts` | 保留移植实现 |
| 运行时/组件分片安装 | `bootstrap/`、`runtime_install.go` | **已移植**：`desktop/src/main/runtime/`、`main/supervisor/` | 保留移植实现 |
| 本机素材库与本机渲染 | `library_bridge.go`、`library_store.go`、`library_render.go` | **已移植**：`main/library/` + preload | 保留移植实现 |
| 视频作业管线 | `video.go` | **已移植**：`main/video/` | 保留移植实现 |
| 环境检测与组件安装 | `video_environment.go`、`video_install.go` | **已移植**：`main/video/environment.ts` | 保留移植实现 |
| **Windows SAPI 本机配音 / 本地配音合成** | `sapi_voice_windows.go`、`narration_local.go` | Electron 侧无对等实现 | **随 Go 下线**（登记在此；如需恢复须另立需求） |
| **防休眠** | `preventsleep*.go` | Electron `ClientSettings` 无该键 | **随 Go 下线** |
| **开机自启真正生效** | `main.go` 的 Wails `Autostart.Enable` | Electron 侧 `launchAtLogin` 仅存储、未接 `setLoginItemSettings` | **随 Go 下线** |
| **导航探针（页面内失败请求 / 未捕获错误）** | `navlog.go` + `navprobe.js` | Electron 仅有壳侧 `desktop-log.ts` | **随 Go 下线** |
| **最简模式落点跳转（`/product-library`、`?desktop=1`）** | `minimal_mode.go` | Electron 仅保留 `minimalMode` 布尔量 | **随 Go 下线** |
| **Service Worker / 缓存清理** | `desktop_frontend_marker.go` | `octop://` 协议下不复用 | **随 Go 下线** |
| **SQLite 升级前备份** | `portable_upgrade.go` | 壳不再托管本机 runtime | **随 Go 下线** |

> S5 形态变更带来的连带下线（随 NSIS 安装器一起消失）：安装向导、桌面快捷方式创建、
> 「应用正在运行」检测（`build/installer.nsh`）。绿色包不再写注册表、不写 Program Files。

### 3.1 本轮发现的两处连带影响（已登记，未擅自扩大改动范围）

| 影响 | 事实 | 处置 |
|---|---|---|
| **Windows 端内更新没有可安装产物** | `desktop/src/main/update/installer.ts` 的 `EXTENSION_KINDS` 只认 `dmg`/`pkg`/`exe`/`msi`/`appimage`/`deb`；绿色包是 `.zip`，落不到任何一项 → `installerKindFor()` 返回 `unsupported`，`installUpdate()` 以 `reason: "unsupported"` 优雅退出 | **登记，不改代码**。Windows 用户的更新方式变为「重新下载绿色包并覆盖解压目录」。要恢复内更新需要另一份需求（自更新解包 + 进程交接），不在本轮范围。改动前 Windows 的 `.exe` 安装器是可被内更新消费的——这是 S5 的既定代价 |
| **绿色包体积逼近 Gitee 100 MB 单附件上限** | 旧下载页的「5.3 MB」是 Wails 裸壳 zip 的体积；新绿色包打的是**整个 Electron 应用目录**（Electron 运行时 + `app.asar` + `resources/portable` 内嵌 Dashboard 静态资源约 50 MB） | **登记，需实测**。`scripts/gitee/assets.py` 的 `is_small()` 会把超限产物划到 `large` 桶，下载页改为给 GitHub Release 外链，不会 404；但「Gitee 直接挂附件」这条路可能失效。已在 ADR-004 §5.4「绿色包体积」行记为**待实测**，需在 Windows 打包机或 CI 上打出真实 zip 后量体积 |

---

## 4. 会话记录

| 日期 | 提交 | 内容 |
|---|---|---|
| 2026-11-30 | `01528e20` | 建清单，定口径与步骤表（基于 `origin/develop`） |
| 2026-11-30 | `faf5b3f1` | CI 摘掉 Go 制品链路（该批改动已由 CNB 侧 `707beb17` 覆盖，基线切换后不再重复） |
| 2026-12-01 | （本提交） | 与 CNB 侧 develop 复核：删除重复工作，基线切到 `cnb/develop`，步骤表按剩余项重排 |
| 2026-12-01 | `68b45cbb` | S3 + S4（代码）：删 CI 的 NSIS 手工安装步与死步骤、Windows 上传改 `.zip`、`win.target` → `zip`、删 `nsis` 块与 `installer.nsh`、本地打包脚本产物路径与校验改 zip、删 `scripts/pack_green_client.py` |
| 2026-12-01 | （本提交） | S4（文档）+ S5：Gitee 下载页模板、GitHub Release 说明生成器与 README 的 Windows 产物口径；PRD §4.1 S5 与 §5.1 D3 行；ADR-004 §2.2 / §2.5 / §3.3 / §5.3 / §5.4 与 §7 变更记录；`RELEASE-MATRIX.md`、`desktop-windows-build.md`、`electron-only-desktop.md`、`desktop-w2-minimal-removal-checklist.md`、`desktop-external-apps-mcp.md` 同步 |
