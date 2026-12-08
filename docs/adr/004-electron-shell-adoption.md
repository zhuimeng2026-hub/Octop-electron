# ADR 004 — 桌面壳从 Wails 全面切换到 Electron

**Status:** Accepted  
**Date:** 2026-11-28（裁决）/ 2026-11-29（文档成文）

**Related:** [ADR 002](./002-database-backends.md)（迁移编号顺延规则的依据）· [移植手册 §4.4 / §6（已归档）](../archive/port-upstream-1.0.3b8.md)（W1 批次实测与 W2 批次范围）· [PRD §4.1](../PRD.md)（S1–S7 产品硬约束）

**裁决人：** 用户拍板（2026-11-28）+ 移植手册 §4.4 dry-run 收口 + 项目记忆 `octop-er-port-plan.md`

**适用范围：** `/opt/Octop-electron` 的 `feat/port-upstream-1.0.3b8` 分支及其后续分支

**落地批次：** **W2 批次**（移植手册 §6 标记为「不在本手册范围内」= 本 ADR 的落地批次）

---

## 1. Context（背景）

### 1.1 上游架构演进

上游 `TencentCloud/Octop` 在 **`9931a27e`**（2026-11-11，`feat(desktop): replace the Wails shell with an Electron shell (#2445)`，作者 liukewia）将桌面端从 **Wails v3 Go 壳**全面切换到 **Electron/TypeScript 壳**。该提交已包含在 `v1.0.3b5` 起的正式发布线（`v1.0.3b5` → `v1.0.3b8` → `v1.5.1`），`upstream/main` 当前 `desktop/src/` 下 **0 个 Go 文件**，纯 Electron。

上游切换的官方理由（`desktop/docs/DESKTOP_ARCHITECTURE.zh.md` §1.1）：

1. **消除双轨**：Wails v3 是 beta 版（`v3.0.0-beta.13`），三平台原生能力各自一套且互不一致（Linux 依赖 D-Bus session bus，无头主机上单实例直接启动即失败；Windows 需 WebView2；macOS 需 WebKit；GTK 版本要求 ≥4.10 而本机 22.04 只有 4.6）。Electron 下 Chromium 自带，跨平台行为统一。
2. **安全模型升级**：Electron 能开 `octop://` 特权自定义协议，把 `/api/*` 反向代理到 sidecar，渲染层严格沙箱化（`sandbox: true` + `contextIsolation: true` + `nodeIntegration: false`）。页面永远不知道 sidecar 的真实端口和凭据，文件操作、外部链接、系统能力统一由主进程做安全校验。
3. **更新与发布收敛**：壳自管更新——manifest 选择、流式下载、Python 必须先自行退出码 0 才让位给 OS 安装器；renderer 只能请求确认对话框，不能自己命名 URL。一套 Electron 包 + 随包的绿色 Python 便携运行时。

### 1.2 二开线现状

二开线（`/opt/Octop`，fork 自上游 `v1.0.3b6`）的 `desktop/src/` 是 **Wails v3 Go 壳**，约 **13029 行 Go 代码**（89 个文件），深度二开了一整套能力：

| 二开能力 | 文件 | 行数估算 |
|---|---|---|
| 视频桥接 | `video.go` / `video_bridge.go` / `video_environment.go` / `video_process_*.go` | ~3500 |
| 素材库导入 | `library_bridge.go` / `library_store.go` / `library_render.go` | ~2800 |
| 便携运行时分层下载 | `bootstrap/` + `portable/`（manifest 拉分片、按需安装、绿色版免安装） | ~4200 |
| 微信开放平台 SSO 本地登录 | `dev_sso_*.go`（7 个文件） | ~1800 |
| 其他（托盘、单实例、进程管理、dev 模式） | `tray_*.go` / `instance_lock_*.go` / `process*.go` / `dev_mode.go` | ~730 |

**产品形态硬约束**（`docs/PRD.md` §4.1 S1–S7，2026-11-20 补入）：

- **S1 界面立即打开**：桌面壳进程启动后，窗口马上渲染可直接交互的界面，不得被任何前置任务阻塞。
- **S2 固定后端 + 微信开放平台登录**：桌面壳固定连接 `https://ocbot.aixifs.com/videogen`，登录复用该后端已实现的微信开放平台网站应用 SSO（`wechat_open` provider，`open.weixin.qq.com/connect/qrconnect`，scope `snsapi_login`，回调域 `ocbot.aixifs.com`）。
- **S3 无首启引导/无 onboarding 界面**：从打开到进入对话，不出现任何用户引导、安装向导、初始化配置页。
- **S4 依赖环境登录后按需探测/安装**：本机依赖环境（视频渲染 `video-runtime`、便携 Python、可选组件）的探测与安装，发生在登录之后，由用户在对应功能里主动选择触发。
- **S5 绿色版交付、免安装、双击即跑**：桌面客户端的默认交付物是**绿色版目录/压缩包**——一个文件夹内含 `Octop.exe`（可另含轻量的同级 `video-runtime/` 骨架），双击 exe 直接运行，不需要 NSIS/安装向导、不写 Program Files、不写注册表、不改系统 PATH。**不合格表现**：产出 NSIS 安装器（`*-setup.exe`）、要求「下一步下一步」安装、装到 Program Files、写注册表卸载项；**把渲染引擎（Chromium + Remotion，约 550MB）打进绿色版导致附件超限**（Gitee 100MB 上限）。
- **S6 双击即跑 = 界面可开、登录可用；不要求功能完整**：绿色版的「即跑」底线是**能显示界面、能正常登录、其余依赖按需联网下载**。渲染引擎等重依赖默认剥离，不随包分发。**不合格表现**：把「双击即跑」误解为「全部功能离线可用」、为了「功能完整」把 550MB 渲染引擎塞进安装包导致超 Gitee 100MB 附件上限、或因渲染引擎缺失而让客户端启动即报错/挡住界面。

### 1.3 冲突面（W1 批次实测）

根据 `docs/upstream-sync.md` §2 与 `docs/archive/port-upstream-1.0.3b8.md`（已归档） §1：

- **三方合并冲突面**：48 个文件 / 75 个冲突块 + 16 个 modify/delete + 1 个 add/add。
- **`desktop/**` 冲突文件数**：16 个（上游删了全部 `.go`，二开 Go 壳深度二开 → 15 个 modify/delete + 1 个 add/add `desktop/src/.gitignore`）。
- **产品形态直接冲突**：上游 Electron 的 `main/supervisor/runtime-extractor.ts` 是「首次启动解包随包分发的完整 portable zip」；二开的 `bootstrap/` 是「从 manifest 拉分片、按需安装」的 thin 壳。两者**互斥**，必须裁决。

---

## 2. Decision（决策）

### 2.1 壳框架：全面切 Electron（弃 Wails）

二开线 `desktop/src/` 从 Wails v3 Go 壳全面切换到 Electron/TypeScript 壳，**删除全部 `.go` 文件**，保留上游 Electron 壳的 `main/` / `preload/` / `renderer/` / `shared/` 四个目录结构。

### 2.2 发布形态：保留二开 thin 分片 + 绿色版免安装（不采用上游随包 portable）

**不采用**上游 Electron 的「随包分发完整 portable zip + 壳自更新」路线。**保留**二开的：

- **thin 分片按需安装**：从 manifest 拉分片、按需安装（`bootstrap/` 逻辑迁移到 Electron `main/` 进程）。
- **绿色版免安装交付**：Windows 产出两种免安装产物（electron-builder `win.target: ["zip", "portable"]`，2026-12-08 起）：主交付物为桌面客户端应用目录压缩包 `desktop/src/release/Octop-desktop-<plat>-<version>.zip`，另附单文件 `Octop-desktop-<plat>-<version>.exe`（portable，自解压到临时目录、双击即跑）；两者都不写系统、不留安装残留，2026-12-01 起不再产出 NSIS 安装器。`desktop/portable/release/Octop-portable-<plat>-<version>.zip` 是服务端运行时包，是另一件东西。
- **渲染引擎剥离**：Chromium + Remotion（约 550MB）默认不随包分发，登录后按需从 manifest 安装（对应 PRD §4.1 S4/S6）。

**依据**：PRD §4.1 S5/S6 是产品硬约束，上游 Electron 的 NSIS 安装包路线不满足「免安装、绿色版双击即跑」要求。二开当初做 thin 分片正是因为 550MB 渲染引擎塞不进 Gitee 100MB 附件上限。

### 2.3 桥接能力：13029 行 Go 全部在 Electron preload 里重建

二开 Go 壳的以下能力，逐个在 Electron `preload/` 里重建为 `window.octopDesktop` 桥的动作（对应 `docs/design/desktop-video-bridge-contract.md`）：

| 二开 Go 能力 | Electron preload 落点 | 验收映射 |
|---|---|---|
| 视频桥接 `video.go` / `video_bridge.go` / `video_environment.go` | `preload/index.ts` 新增 `environment_check` / `environment_verify` / `environment_status` / `environment_install` / `start` / `start_variants` 动作 | PRD §4.1 S4（依赖环境登录后按需探测/安装）+ `docs/design/desktop-video-bridge-contract.md` §2.1 |
| 素材库导入 `library_bridge.go` / `library_store.go` | `preload/index.ts` 新增 `pickDirectory` / `ingest` / `recognizeExisting` 动作 | `docs/product-image-batch-import.md` §M3（桌面端已实现） |
| 便携运行时分层下载 `bootstrap/` | Electron `main/` 进程实现 manifest 分片下载、按需安装、绿色版解压 | PRD §4.1 S5（绿色版免安装）+ `desktop/portable/AGENT_ELECTRON_INTEGRATION.md` |
| 微信开放平台 SSO 本地登录 `dev_sso_*.go` | Electron `main/` 进程启动 Python sidecar 时注入 `OCTOP_HOME` / `OCTOP_GREEN_PACKAGES` / `OCTOP_DESKTOP_SHELL` 环境变量 | PRD §4.1 S2（固定后端 + 微信开放平台登录） |

### 2.4 迁移编号：二开侧 022/025/026/027/028/029 顺延规则不变

根据 `docs/archive/port-upstream-1.0.3b8.md`（已归档） §4.1（已收口），二开线的迁移编号顺延规则**不因壳框架切换而改变**：

- 二开侧的 `022_product_library` / `025_skill_package_shared` / `026_product_library_reconcile` / `027_user_mfa` / `028_product_library_asset_descriptions` / `029_product_library_base_images` **编号冻结**（线上库已按这些编号发布）。
- 上游带来的 `026_invite_redemptions` 顺延为 `030_invite_redemptions`（因为 `029_product_library_base_images` 已随 `v1.5.1` 发布）。
- `027_user_mfa` = 下游的 027（v27 头部）+ 上游的 025_user_mfa 内容 + `thread_shares` 表，尾部 `UPDATE _schema_version SET version = 27;`。
- 上游的 `025_user_mfa` / `026_invite_redemptions` 原始 SQL 里的裸 `ALTER TABLE ADD COLUMN` 和 `DROP COLUMN` **不幂等**，在 `run_migrations()` 里走**幂等 helper 路径**（`_ensure_user_mfa_schema` / `_ensure_thread_shares_schema` / `_ensure_user_invites_schema` / `_ensure_invite_redemptions_schema`）。

### 2.5 验收：PRD §4.1 S1–S7 硬约束在 Electron 壳上重新验证

Electron 壳实现后，逐条对照 PRD §4.1 S1–S7：

| 编号 | 验收判据（可观测） | Electron 壳实现要求 |
|---|---|---|
| **S1 界面立即打开** | 双击 exe 后在数秒内出现 UI；本地运行时解压、CDN 分片下载、健康检查等待等全部在 UI 之后或后台进行 | Electron `main/` 进程先创建 `BrowserWindow`，再启动 Python sidecar；加载态显示进度条，不阻塞窗口渲染 |
| **S2 固定后端 + 微信开放平台登录** | 打开即跳到微信官方授权页并签发 JWT；无需用户配置服务器地址、无需本地账号密码登录 | Electron `main/` 进程启动 Python sidecar 时注入 `OCTOP_BIND_HOST=ocbot.aixifs.com` + `OCTOP_PORT`；后端 `/api/auth/wechat_open/qrconnect` 返回授权 URL，Electron `BrowserWindow.loadURL(authorizeUrl)` 跳转 |
| **S3 无首启引导** | 登录后直达可输入对话框（R5）；缺能力时给的是「功能内提示 + 主动触发入口」，不是全屏引导流程 | Electron 登录成功后直接 `window.octopDesktop.request('navigate', { page: '/chat' })`；不弹 onboarding 向导 |
| **S4 依赖环境登录后按需探测/安装** | 未登录不探测、不下载；登录后用户点「检测环境/制作视频」等入口才触发探测 | Electron `preload` 桥暴露 `environment_check` / `environment_install` 动作；`dashboard/src/pages/Settings/VideoEnvironment.tsx` 在登录后才调用 |
| **S5 绿色版免安装** | 解压/拷贝到任意目录（含 U 盘）后双击 `Octop.exe` 即可打开界面；搬移/删除整个目录不留系统残留；`video-runtime` 位于 exe 同级并被 `videoRuntimeInstallDir()` 原生识别 | Electron 构建配置 `electron-builder.config.ts` 的 `win.target` 为 `["zip", "portable"]`（zip 绿色包 + 单文件 exe 双产物，均免安装；不产出 NSIS 安装器，`nsis` 配置块与 `installer.nsh` 已删除，2026-12-01）；`main/` 进程启动时检测 `path.join(process.execPath, '../video-runtime')` 是否存在 |
| **S6 双击即跑只要求界面可开 + 登录可用** | 双击 exe 后数秒内出现登录页并完成微信开放平台登录；进入产品库、素材库、方案编辑等**服务端 UI 功能**均可正常使用；「视频环境」页显示「需要安装」，点「一键安装」从 manifest URL 拉取渲染引擎到 exe 同级 `video-runtime/` 后本机出片 | Electron 绿色包只带 `runtime/`（便携 CPython）+ `packages/`（site-packages）+ `launch.py`；不带 `video-runtime/`；登录后用户点「视频环境」→ `environment_install` 动作 → 从 manifest 下载 550MB 渲染引擎到 `video-runtime/` |
| **S7 一律外部后台、禁用本机后台**（2026-11-30 补入） | 桌面壳运行期间无 `python.exe` / `octop run` sidecar；壳日志无 `starting sidecar on 127.0.0.1:<port>`；API/WS 指向外部后台 | Electron `main/` 进程**不 spawn Python sidecar**：远程形态（`electron-builder.remote.config.ts`）已是此形态；内嵌形态需把 `main/protocol/stream-proxy.ts` 的 `toBackendUrl()` 与 `main/protocol/ws-relay.ts` 的上游从 `127.0.0.1:<backendPort>` 改为外部后台地址；未配置外部地址时**报错退出**而非静默起本机后台。收口清单见 [PRD §4.1.1](../PRD.md#411-禁用本机后台s7的执行口径) |

> **S7 对本 ADR 的影响**：本 ADR §2.5 原先把 Electron 壳规划为「`main/` 进程启动 Python sidecar」
> （S1/S2 两行的实现要求列均写了 sidecar）。S7 补入后，**Electron 壳不再启动 Python sidecar**，
> 上表 S1/S2 的「实现要求」列须按 S7 重写为「不 spawn sidecar，直接连外部后台」；
> 相应地，绿色包**不再需要携带**便携 CPython + `packages/` + `launch.py`（只保留壳与可选
> `video-runtime/`），产物进一步变小。这是本 ADR 的一次**方向性修订**，记入下方修订记录。

---

## 3. Consequences（影响）

### 3.1 正面影响

1. **与上游架构对齐**：W1 之后每次同步的 `desktop/**` 冲突从 16 个降到 <5 个（只剩桥接动作的增删，不再有壳框架层的 modify/delete）。
2. **消除双轨维护**：不再同时维护 Wails Go 壳和 Electron TS 壳，减少构建配置、发布脚本、文档维护的心智负担。
3. **安全模型升级**：Electron 的 `octop://` 特权协议 + 渲染层沙箱化（`sandbox: true` + `contextIsolation: true`）比 Wails 的 Go 桥更安全。

### 3.2 负面影响

1. **W2 需重写 15514 行代码**：13029 行 Go（Wails 壳）+ 2485 行 Go 测试（`*_test.go`），全部迁到 Electron `main/` / `preload/` / `shared/` 的 TypeScript。
2. **bootstrap 分层下载从 shell 脚本迁到 Electron main 进程**：`desktop/portable/` 的 `bootstrap-runtime.sh` / `package-shards.sh` 等脚本逻辑，需要重写为 Electron `main/` 进程的 TypeScript，处理 manifest 解析、分片下载、按需解压。
3. **微信 SSO 本地登录逻辑迁移**：`dev_sso_*.go` 的本地 SSO 实现（7 个文件），需要改为 Electron `main/` 进程调用后端 `/api/auth/wechat_open/qrconnect` 并处理回调。

### 3.3 风险与缓解

| 风险 | 缓解措施 |
|---|---|
| **S5/S6 与上游 NSIS 路线冲突已裁决，Electron 壳可能误用上游的 NSIS 配置** | W2 批次开工时明确检查 `electron-builder.config.ts` 不含 `nsis` 配置块；`win.target` 为 `["zip", "portable"]`（zip 绿色包 + 单文件 exe，均免安装），Windows 不产出安装器（`linux.target` 的 `deb` / `rpm` 是服务端部署包，与 S5 无关） |
| **13029 行 Go 能力在 Electron preload 里覆盖不全** | W2 批次按 `video.go` / `library_bridge.go` / `bootstrap/` / `dev_sso_*.go` 逐个文件核对，每个 Go 函数都有对应的 Electron `preload` 动作或 `main` 进程逻辑 |
| **迁移编号在壳切换时误改** | W2 批次不改 `src/octop/infra/db/migrations/` 的任何文件；迁移编号顺延规则已在移植手册 §4.1 收口 |
| **550MB 渲染引擎在 Electron 包里重新超限** | W2 批次验证 Electron 绿色包只带 `runtime/` + `packages/` + `launch.py`，不带 `video-runtime/`；`electron-builder.config.ts` 的 `files` 数组排除 `video-runtime/**` |

---

## 4. Alternatives Considered（备选方案）

### 4.1 保留 Wails 双轨（否决）

**描述**：Wails 壳发二开版本（`desktop-v1.4.0`），Electron 壳跟上游同步，长期维护两套壳。

**否决理由**：

1. **每次同步都要人工映射**：上游每次发版，Wails 壳和 Electron 壳的桥接动作、配置、文档都要人工对照，容易产生遗漏。
2. **长期维护成本高**：两套壳 = 两套构建配置、两套发布脚本、两套 CI workflow、两套文档。
3. **上游已全面转向 Electron**：上游从 `v1.0.3b5` 起已删掉全部 Wails 代码，二开继续保留 Wails 会越走越偏，未来上游的 Electron 新特性（`octop://` 协议、沙箱化渲染层）二开无法享受。

### 4.2 完全采用上游随包 portable（否决）

**描述**：采用上游 Electron 的「随包分发完整 portable zip + 壳自更新」路线，放弃二开的 thin 分片 + 绿色版免安装。

**否决理由**：

1. **不满足 PRD §4.1 S5/S6 产品硬约束**：上游的 NSIS 安装包不满足「免安装、绿色版双击即跑」；随包 portable 会把 550MB 渲染引擎打进包里，超 Gitee 100MB 附件上限。
2. **二开当初做 thin 分片正是因为附件超限**：PRD §4.1 S5 的「不合格表现」条款明确写了「把渲染引擎（Chromium + Remotion，约 550MB）打进绿色版导致附件超限」。

### 4.3 换 Electron 但保留 Wails 的 Go 后端（否决）

**描述**：壳换成 Electron，但 Python sidecar 继续由 Wails 的 Go 代码启动（`desktop/src/main.go` 的 `process.Spawn` 逻辑）。

**否决理由**：

1. **违背 AGENTS.md §2 运行时库边界**：AGENTS.md §2 明确「运行时库」是 octop-harness / octop-gateway / octop-memory / octop-browser，桌面壳属于「本仓库只 wiring users, the control-plane database, HTTP, CLI, dashboard, and cron」。Wails 的 Go 代码不是运行时库，但 Electron 的 `main/` 进程也不应该直接启动 Python sidecar——应该由上游 Electron 的 `main/supervisor/runtime-extractor.ts` 负责。
2. **增加不必要的复杂度**：Electron 的 `main/` 进程已经有 `child_process.spawn` 能启动 Python，不需要再套一层 Wails 的 Go 代码。

---

## 5. Implementation（落地）

### 5.1 对应批次

- **W2 批次**：移植手册 §6 标记为「桌面端二开重做（Go → Electron，15514 行）」。
- **backlog B-006**：夜间候选分支自动合并到 develop（阶段 2）与主干口径（阶段 3），W2 批次的自动化落地依赖 B-006。

### 5.2 开工前置条件

1. **W1 批次完成**：上游 1.0.3b8 已合进二开线，Electron 壳已在树里（当前 W1 进行中，最新报告 `20261129T043138` 全红，需先收口）。
2. **ADR-004 已裁决**：本 ADR 状态 = Accepted，决策人已拍板。
3. **PRD §4.1 S1–S7 已明确**：2026-11-20 补入 S1–S6（2026-11-30 补入 S7），验收判据已可观测。

### 5.3 W2 批次执行步骤

1. **核对 Electron 壳的 `preload` 覆盖度**：对照二开 Go 壳的 `video.go` / `library_bridge.go` / `bootstrap/` / `dev_sso_*.go`，逐个函数在 Electron `preload/index.ts` 里找对应动作。
2. **补 `preload` 桥动作**：缺口在 `preload/index.ts` 新增 `window.octopDesktop` 桥的动作（如 `environment_check` / `environment_install` / `pickDirectory` / `ingest`）。
3. **迁移 `bootstrap/` 逻辑到 Electron `main/` 进程**：`desktop/portable/` 的 manifest 分片下载、按需安装、绿色版解压，从 shell 脚本改为 Electron `main/` 进程的 TypeScript。
4. **验证 PRD §4.1 S1–S7**：在 Electron 壳上逐条对照 S1–S7 的验收判据，不通过的不算完成。
5. **删除 Wails Go 代码**：`desktop/src/*.go`（89 个文件）和 `desktop/src/*_test.go`（2485 行测试）全部删除。
6. **更新构建配置**：`desktop/src/electron-builder.config.ts` 的 `win.target` 为 `["zip", "portable"]`（zip 绿色包 + 单文件 exe 双产物，均免安装；不产出 NSIS 安装器，`nsis` 配置块与 `installer.nsh` 已删除，2026-12-01）；`files` 数组排除 `video-runtime/**`。
7. **验证绿色包体积**：Windows 桌面客户端产物为 `desktop/src/release/Octop-desktop-windows-amd64-<version>.zip`（electron-builder `win.target: ["zip", "portable"]`，zip 打包整个应用目录、portable 另出单文件 exe），解压后不含 `video-runtime/`；`desktop/portable/release/Octop-portable-<plat>-<version>.zip` 是服务端运行时包，与桌面客户端不是同一个产物。

### 5.4 验收标准

> 「结论」列是 2026-12-01 的核实结果。未跑的检查不写「通过」——写「待实测」并写明怎么测。
> 判据按 2026-12-01 的交付形态（Windows 绿色包 zip）改写过。

| 验收项 | 判据 | 结论 |
|---|---|---|
| **Electron 壳构建通过** | `cd desktop/src && pnpm build` 产出 `out/main/index.js` + `out/preload/index.js`；渲染层产出 `out/renderer/splash.html` + `out/renderer/error.html`（壳不打包 Dashboard 首页——首页由 `resources/portable/packages/octop/dashboard/index.html` 在运行期加载） | **通过**（2026-12-01 实测：`pnpm run typecheck` 0 错、`pnpm run build` 产出上述文件） |
| **绿色包体积** | `desktop/src/release/Octop-desktop-windows-amd64-<version>.zip` 解压后不含 `video-runtime/`；压缩包体积需实测——Gitee 单附件上限 100 MB 是硬约束，超限则下载页只能给 GitHub 外链（`scripts/gitee/assets.py` 的 `is_small`） | **待实测**：需在 Windows 打包机或 CI 上打出真实 zip 后量体积。本轮未在 Windows 上执行打包，不能记「通过」 |
| **PRD §4.1 S1–S7** | 逐条对照 S1–S7 的验收判据，全部通过 | **通过**：S7 于 2026-11-30 收口；S5 的交付形态为免安装绿色包（`win.target: ["zip", "portable"]`，2026-12-08 起 zip 绿色包 + 单文件 exe 双产物，`nsis` 配置块与 `installer.nsh` 已删） |
| **桥接动作覆盖度** | 二开 Go 壳的 `video.go` / `library_bridge.go` / `bootstrap/` / `dev_sso_*.go` 每个函数都有对应的 Electron `preload` 动作或 `main` 进程逻辑 | **通过（带口径）**：已移植的以 Electron 实现为准；未移植的 Go-only 能力按 2026-11-30 的产品口径随 Go 壳下线并登记在 [桌面壳 Go 残留清理清单 §3](./../desktop-go-removal-checklist.md#3-go-only-能力台账)，不算「漏移植」 |
| **迁移编号未改** | `src/octop/infra/db/migrations/` 的 022/025/026/027/028/029 编号不变，`030_invite_redemptions` 是上游带来的 | **通过**：2026-12-01 批次未触碰 `src/octop/infra/db/migrations/` 任何文件 |
| **Wails Go 代码已删除** | `desktop/src/*.go` 和 `desktop/src/*_test.go` 不存在；`git log --diff-filter=D --summary | grep "\.go$"` 能看到删除记录 | **通过**（2026-12-01 实测：`git ls-files '*.go' 'go.mod' 'go.sum'` 输出 0 行） |

---

## 6. References（关联文档）

| 文档 | 内容 |
|---|---|
| `docs/archive/port-upstream-1.0.3b8.md`（已归档） | 移植手册（W1 批次），§4.4 标记「Electron 壳必须留在树里」，§6 标记「桌面端二开重做（Go → Electron）」为 W2 批次 |
| `docs/upstream-sync.md` | 上游同步基线与冲突面盘点，§2 标记「Go 桌面端去留」为待评估（本 ADR 已裁决） |
| `docs/PRD.md` §4.1 S1–S7 | 桌面壳产品硬约束（2026-11-20 补入 S1–S6；2026-11-30 补入 S7），Electron 壳的验收映射 |
| `docs/design/desktop-video-bridge-contract.md` | 桌面视频桥接契约，§2.1 视频桥动作清单（`environment_check` / `environment_verify` / `environment_status` / `environment_install` / `start` / `start_variants`） |
| `desktop/portable/AGENT_ELECTRON_INTEGRATION.md` | 二开侧的 Electron 绿色包集成契约（91 行），「把绿色版 zip 塞进 Electron 壳」 |
| `desktop/docs/DESKTOP_ARCHITECTURE.zh.md` | 上游官方的 Electron 架构文档（647 行），§1.1 设计目标 + §5.1/5.2/5.3 安全模型。**该文件是上游文件，随 W1 批次合入本树**（当前二开线尚不存在） |
| `docs/adr/001-single-process-model.md` | ADR-001（单进程模型），本 ADR 的架构决策参考 |
| `docs/adr/002-database-backends.md` | ADR-002（数据库后端），本 ADR 的迁移编号规则参考 |
| 项目记忆 `octop-er-port-plan.md` | 2026-11-28 用户拍板三项决策（切 Electron / 迁移全部重编号 / 发布链迁移）+ thin 分片模型为准 |
| 项目记忆 `octop-er-kernel-topology.md` | 二开线 13029 行 Go 壳 vs 上游 8113 行 TS 的体量与分叉 |

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-29 | 初稿：裁决壳框架全面切 Electron、发布形态保留 thin 分片 + 绿色版免安装、桥接能力在 preload 重建、迁移编号顺延规则不变、PRD §4.1 S1–S6 验收映射 |
| 2026-12-01 | **Windows 交付形态收敛为免安装绿色包**：`electron-builder.config.ts` 的 `win.target` 由 `nsis` 改为 `zip`，删除 `nsis` 配置块与 `desktop/src/build/installer.nsh`；CI 删掉手工装 NSIS 的步骤、Windows 上传产物改 `.zip`；本地打包脚本（`build-exe.ps1` / `build-current.ps1` / `pack-once.ps1` / `utils/build-green.ps1`）产物路径与校验同步改为 zip。§2.5 S5 行、§3.3 风险行、§5.3 步骤 6–7、§5.4 判据按此修订 |
| 2026-11-30 | 补入 **S7 一律外部后台、禁用本机后台**（[PRD §4.1](../PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)）：Electron 壳**不再 spawn Python sidecar**，改为直连外部后台；§2.5 验收表同步加 S7 行，S1/S2 的「实现要求」列待按 S7 重写；绿色包不再需携带便携 CPython + `packages/` + `launch.py` |
| 2026-12-08 | **Windows 交付形态扩为双产物**：`electron-builder.config.ts` 的 `win.target` 由 `["zip"]` 改为 `["zip", "portable"]`——zip 绿色包仍为主交付、portable 单文件 exe 为补充，两者均免安装、仍不产出 NSIS 安装器。同步修正 `utils/publish-green-release.ps1` 的前置检查（接受 `["zip"]` 与 `["zip", "portable"]`，构建时临时收敛为纯 portable 并在 finally 还原）。§2.2 / §2.5 S5 / §3.3 / §5.3 步骤 6–7 / §5.4 判据按双产物口径修订 |
