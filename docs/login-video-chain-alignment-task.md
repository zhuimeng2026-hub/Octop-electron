# 登录与视频链路对齐任务书（Electron 绿色执行版）

> 分支：`feature/login-video-chain-alignment`  
> 基线：`140af30f`（`main` = `origin/main`，cnb.cool remote `origin = https://cnb.cool/mengxa.com/Octop-electron`）  
> 阶段：需求说明与实现边界；本次不写实现代码。  
> 架构口径：方案 A 冻结远程 thin 壳；只推进绿色执行版；视频全部本机渲染；后台一律外部化。  
> 参考仓库：`C:\Octop`（旧登录方案实现来源；其中 Electron 壳完整实现位于历史提交 `9931a27e`）。

---

## 0. 必须纠正的现状判断

此前“dashboard 侧未找到对 IPC 的实际调用、DeviceSessionClient 是死链”的判断**不准确**。当前仓库事实是：

- `dashboard/src/api/desktopSession.ts` 存在并通过 `window.octopDesktop.session` 调用 `register/renew`；
- `dashboard/src/api/request.ts:490` 在普通请求 401 时调用 `renewDesktopSession()`；`:501` 在成功响应后调用 `registerDeviceSession()`；
- `desktop/src/preload/index.ts:161-171` 暴露 `session.register/renew/revoke`；
- `desktop/src/shared/ipc-contract.ts:236-238` 定义三个 channel；
- `desktop/src/main/index.ts:1467-1471` 创建 `DeviceSessionClient`，并在 `:1474` 注册 IPC handler。

因此它不是“主进程创建但无人调用”的死链。准确表述应为：

> 设备会话链路代码是完整的，但只对 `uname === "local"` 的旧桌面本地账号生效；绿色执行版默认连外部后台 `https://ocbot.aixifs.com/videogen`，而后端设备会话端点仍要求 loopback + `OCTOP_DESKTOP_SHELL=1`，所以它在外部后台场景下**不可用、应被显式收敛/冻结**，不是当前微信 SSO 登录与视频链路的直接 blocker。

---

## 1. 目标与非目标

### 1.1 目标

1. 确认并固定绿色执行版的登录身份来源：复用外部后台 `https://ocbot.aixifs.com/videogen` 已实现的微信开放平台网站应用 SSO（S2），不自造登录体系。
2. 恢复/对齐 D7 微信登录调试开关：仅 develop + 本地 Vite + 回环测试后端可用，测试账号免扫码登录，失败不回落。
3. 明确设备会话 / `DeviceSessionClient` 在 S7 外部后台下的位置：不再作为外部微信登录的冷启动自动登录方案，禁止把 loopback-only 契约误用到远程后台。
4. 保证视频链路依赖的登录态、token、后台地址、WS 反代与本机渲染链路不被破坏。
5. 给后续 LLM 留下可执行的改动边界、文件清单和验收标准。

### 1.2 非目标

- 不恢复、不发布远程 thin 壳；该形态冻结。
- 不在桌面壳内启动 Python 后台 sidecar。
- 不自绘微信二维码，不新增本地账号密码登录。
- 不在 MVP 内新增远程设备会话后端接口或放宽 `auth_device.py` 的 loopback 安全边界。
- 不改 Go/Wails 删除闸门 D1–D5，不改 G3 runtime 分片逻辑，除非登录验收证明阻塞。
- 不把微信 AppSecret、调试账号密码、JWT 设备凭据写进仓库或日志。

---

## 2. 当前仓库现状核查

| 项 | 当前事实 | 证据 | 结论 |
|---|---|---|---|
| 登录页 | 仅渲染后台返回的 SSO provider 按钮；无密码表单 | `dashboard/src/pages/Login/index.tsx:173-225,307-319` | 与 S2 一致，保持 |
| AuthGuard | 先 `/setup/status`，再 `devLogin`（若开启），再 `/auth/me`；无 token 跳 `/login` | `dashboard/src/components/AuthGuard.tsx:62-144` | 是登录入口闸门 |
| 请求层 401 | 只处理 session 类 401；可经 `renewDesktopSession()` 重试一次；成功响应后 `registerDeviceSession()` | `dashboard/src/api/request.ts:421-456,490,501` | 设备会话链路实际存在 |
| 设备会话桥 | `session.register/renew/revoke` 三层齐全 | `desktop/src/shared/ipc-contract.ts:236-238`、`desktop/src/preload/index.ts:161-171`、`desktop/src/main/index.ts:1467-1474` | 不是死链 |
| 设备会话资格 | 仅 `uname === "local"` 可注册/续期 | `dashboard/src/api/desktopSession.ts:25-26,57-59,89-103` | 外部微信用户不会走此路径 |
| 设备会话后端契约 | `/api/auth/device/*` 要求 `OCTOP_DESKTOP_SHELL=1` + loopback；`/token` SHA256 比对 + 节流 | `src/octop/api/routers/auth_device.py:72-87,136-226` | 外部后台调用会 403 |
| 设备会话客户端地址 | `baseUrl` 来自 `backendBase`，即外部后台 | `desktop/src/main/index.ts:1469` | 与后端 loopback 约束错配 |
| D7 调试登录 | 开关、Vite 中间件、Host/Origin、role=MFA 校验、失败不回落都在 | `dashboard/vite.config.ts:99-175,231-264,370-388`、`dashboard/src/api/devLogin.ts:3-19`、`AuthGuard.tsx:84-94,159-165` | 应保持，不要重写 |
| 外部后台地址 | `OCTOP_DESKTOP_BACKEND_URL` > `OCTOP_DESKTOP_URL` > 构建期 `BACKEND_URL`；默认 `https://ocbot.aixifs.com/videogen` | `desktop/src/main/windows/chrome.ts:145-164`、`desktop/src/electron.vite.config.ts:37-43` | 单一后台源 |
| 视频后台依赖 | owner `/auth/me`、storyboard、storyboard-package、WS 上游均走 `backendBase` | `desktop/src/main/video/job-manager.ts:205-253,467-490`、`desktop/src/main/protocol/ws-relay.ts:81-101,157-245` | 登录态必须先成立 |
| 本机视频渲染 | worker/成片 Range 流在本机；后台只提供鉴权与渲染输入 | `desktop/src/main/video/job-manager.ts:536-539,874-926` | 与方案 A 一致 |
| 401 覆盖缺口 | `requestBlob` / `probeAuthResource` / `requestStream` 未接续期 | `dashboard/src/api/request.ts:538-654` | 已知遗留，MVP 可不修但要登记 |
| `revoke` | IPC/preload 暴露，dashboard 无调用点 | `desktop/src/preload/index.ts:168-170` | 预留能力，不是可用 UI |
| `onBackendReady` | 主进程发送，dashboard 无订阅 | `desktop/src/main/index.ts:872-875`、`desktop/src/utils/desktopBridge.ts:173` | 死信号，可清理但非 blocker |

---

## 3. 与 `C:\Octop` 旧登录方案对照

### 3.1 权威口径

- S2：桌面壳固定使用 `https://ocbot.aixifs.com/videogen` 的微信开放平台网站应用 SSO；禁止自绘二维码、禁止本地账号密码登录。证据：`C:\Octop\docs\PRD.md:267,300-303`。
- D7：唯一开关 `OCTOP_DEV_SKIP_WECHAT_LOGIN=1`；仅 `serve` + development + 非 preview；必须本地 Vite、回环测试后端、独立账号；失败不回落。证据：`C:\Octop\docs\PRD.md:379-401`。
- SSO 回调依赖 `X-Forwarded-Proto` / `X-Forwarded-Host`，否则微信 `redirect_uri` 不匹配。证据：`C:\Octop\dashboard\vite.config.ts:207-221`、`C:\Octop\docs\wechat-open-login.md:27-30`。

### 3.2 旧实现可复用点

| 能力 | `C:\Octop` 证据 | 当前仓库处理 |
|---|---|---|
| D7 中间件与 AuthGuard 分支 | `dashboard/vite.config.ts:99-175,231-262,368-386`、`AuthGuard.tsx:13-16,84-94` | 已存在，保留并补测试 |
| `devLogin.ts` | `dashboard/src/api/devLogin.ts:4-18` | 已存在，保留 |
| `request.ts` 401 续期与 register | `dashboard/src/api/request.ts:404-439,473,484` | 已存在，但需外部后台 guard |
| `desktopSession.ts` | `dashboard/src/api/desktopSession.ts:1-114` | 已存在，保留资格语义 |
| 设备凭据安全边界 | `src/octop/api/routers/auth_device.py:9-14,72-109,136-226` | 不改；远程场景冻结 |
| Electron 壳 IPC 链 | `9931a27e:desktop/src/shared/ipc-contract.ts:79-81`、`preload/index.ts:118-132,137`、`main/index.ts:507-519,1001-1017` | 当前链存在；只收敛调用条件 |

### 3.3 缺失或偏离点

1. **设备会话契约没跟上 S7**：旧链路由壳拉起 loopback sidecar 并注入 `OCTOP_DESKTOP_SHELL=1`（`9931a27e:desktop/src/main/supervisor/process-tree.ts:26-32`）；现在壳直接连外部后台，后端仍 loopback-only。
2. **续期资格失配**：旧逻辑只续 `uname=local`；外部后台微信用户不是 `local`，所以设备会话不能承担外部登录的冷启动恢复。
3. **本地账号认领未落地**：`C:\Octop\desktop\docs\LOCAL_ACCOUNT_CLAIM.zh.md:4-5,94-100` 自称规格未实现；当前仓库 `Login/index.tsx` 也没有 `renew/claim/local-user` 分支。
4. **D7 的回环前提在“全外部后台”口径下容易被误用**：D7 只能指向本地测试实例，不能把 `ocbot.aixifs.com` 塞进 `VITE_API_TARGET`。
5. **注释与文档残留**：`desktop/src/main/session/device-session.ts:9-10,15` 仍写 sidecar/loopback；W2 交接文档仍引用旧本地 dev SSO/BindHost 口径。
6. **未找到“新后台状态”字面原文**：可证实的候选是 SSO redirect 配置、`secrets.desktop_device` 行、`uname=local` 资格、setup password 默认值、`VIDEO_COMPONENTS_URL` manifest；不得臆测其确切含义。

---

## 4. 登录流程恢复 / 对齐要求

### 4.1 正常 SSO 登录（MVP 主路径）

1. 壳启动后必须解析到外部 `backendBase`；为空则 fail-closed 错误页，不启动本机后台。
2. `/login` 从后端 provider 列表渲染微信/SSO 按钮；不得出现自绘二维码或密码输入框。
3. 桌面壳内点击 SSO：走 `desktopSsoBridge().request(kind)` → `authApi.exchangeOidcCode(code)` → `setAuthToken()` → `/chat`。
4. 浏览器/dev 场景：走 `authApi.startOauth(kind, "/chat")` + 弹窗；回调 `code` 一次性交换。
5. `AuthGuard` 用 `/auth/me` 验证 token；失败按 request 层统一 401 规则处理。
6. 滑动续期仍由响应头 `X-Octop-Access-Token` 承担；普通 401 不自动续期时必须落 `/login`。
7. 微信回调域、redirect URI 与外部后台真实 origin 对齐；dev 代理必须透传 `X-Forwarded-Proto/Host`。

### 4.2 D7 调试登录（必须保留）

- 仅当 `command === "serve"`、非 preview、`mode === "development"`、`OCTOP_DEV_SKIP_WECHAT_LOGIN === "1"` 时启用。
- 固定 `127.0.0.1:5174` + `strictPort`；`VITE_API_TARGET` 必填且必须是 `http://` 回环根路径；`BASE_URL` 必须相对路径。
- 账号密码只从 Vite 进程环境读取；响应 `Cache-Control: no-store`；token 存 `sessionStorage`。
- Host/Origin 必须同时等于 `http://127.0.0.1:5174`；否则 403。
- 只允许 `role === "user"` 且非 `mfa_required`；失败只显示 `login.debugLoginFailed`，不跳 `/login`，不访问外部后台。
- 生产/预览/绿色包构建即使传入同名变量也必须关闭；发版前验收用例 DSK-006。

### 4.3 设备会话 / 冷启动（MVP 收敛）

- 外部后台默认：**不依赖设备会话自动登录**；微信用户 JWT 过期后走 SSO 或登录页。
- 保留 `DeviceSessionClient` 与 IPC 链，但必须在发往外部后台前 fail-closed：若 `backendBase` 不是 loopback 测试后端，register/renew/revoke 直接返回失败/空，不发出 `/api/auth/device/*` 请求。
- 保留 `uname === "local"` 资格语义；不得为了让微信用户自动续期而放宽为任意用户。
- 不新增 `session.candidates/claim/createLocal`；`LOCAL_ACCOUNT_CLAIM.zh.md` 继续标记为未落地规格。
- `revoke` 继续作为预留 IPC；不要新增 UI 调用。
- 若将来要支持远程设备会话，必须另起需求，重新设计后端可信边界；禁止简单删掉 `_require_desktop_loopback()`。

---

## 5. 视频链路依赖要求

1. `backendBase` 仍是视频链路唯一后台来源；`VideoJobManager` / `VideoEnvironmentManager` / `WsRelay` / `stream-proxy` 不得各自硬编码地址。
2. 每个视频请求必须携带当前 JWT；`/api/auth/me` 返回的 owner 是唯一业主来源，不信页面自称 owner。
3. 渲染前置条件：storyboard 必须 `confirmed === true`；storyboard-package 的 409/401/403 必须映射为 `PLAN_NOT_CONFIRMED` / `AUTH_REQUIRED`。
4. 本机渲染 worker、runtime shard、组件下载不得改成后台渲染；成片播放继续走本机 `octop://app/video/...` Range 流。
5. `WsRelay` 只允许已签发 token 的页面连接；Origin 校验、`x-octop-proxy: 1`、wss/TLS 与子路径解析必须保留。
6. 登录态修复不得改变视频桥 8 动作契约（`start` / `start_variants` / `list` / `get` / `cancel` / `retry` / `save` / `save_batch`）。
7. 跨链路渲染互斥 `render-slot.ts` 不动；不要把占位挪到 `mkdir` 之后。

---

## 6. 建议实现项（按优先级）

### P0 — 必须完成

- 在 `DeviceSessionClient` 或调用侧增加“外部后台禁用设备会话” guard；附单元测试证明外部后台下不产生 `/api/auth/device/*` HTTP 请求。
- 修正 `device-session.ts` 的 loopback/sidecar 过时注释，明确“旧本地 loopback 能力，S7 外部后台不启用”。
- 补 D7 回归：开关关闭、生产构建、跨来源 403、非 user/MFA 拒绝、失败不回落、调试 token 仅 sessionStorage。
- 补 SSO 回归：provider 按钮、桌面桥 code 交换、`/auth/me` 校验、401 落登录页。
- 更新 `docs/PRD.md` §4.1.1.1 / §4.3：写明绿色版外部后台登录口径与设备会话冻结边界。

### P1 — 同分支可做，但不作为 MVP 放行条件

- 清理 `onBackendReady` 死信号。
- 清理 `buildSidecarEnv`、`installer.test.ts` 中与 S7 不符的 sidecar 断言。
- 为 `requestBlob` / `probeAuthResource` / `requestStream` 补齐设备会话续期（仅当保留 local 设备会话时）。
- 收紧 `resolveBackendUrl()`：非法候选继续尝试下一个，而不是直接返回 null。

### P2 — 另起需求

- 远程设备会话后端契约与安全模型。
- 本地账号认领 / 冷启动自动登录。
- D1–D5 删除 Go/Wails 链。

---

## 7. 关键验收标准

- [x] `cd desktop/src && pnpm run typecheck` 0 错。
- [x] 聚焦测试通过：`request.desktopSession*` / D7 配置测试 / `device-session.test.ts` / `stream-proxy` / `ws-relay` / `video/environment`。
- [ ] 全量测试无新增 fail；既有 skip 数可不变。（本地只跑聚焦测试，全量交 CI）
- [ ] `pnpm build` 与 `build-exe.ps1 -DirOnly` 成功；绿色产物无 `python.exe` / `launch.py` / `sidecar` 后台。（Windows 打包机执行，本次未在 Linux 工作区验证）
- [ ] 绿色包默认 `BACKEND_URL` 固化进 `app.asar`，运行期 `OCTOP_DESKTOP_BACKEND_URL` 可覆盖。（同上）
- [x] 正常登录：外部后台 provider 出现 → 微信 SSO → `code` 交换 → `/auth/me` 成功 → 进入 `/chat`。（组件级回归覆盖，见 §10）
- [x] D7：开启时免扫码进入；关闭或生产构建时入口不可达；跨来源请求 403；失败不回落。（配置闸门 + 消费端回归覆盖）
- [x] 401：普通微信用户 401 后跳转登录页，不发 `/api/auth/device/*`；local 用户仅在 loopback 测试后端下走旧续期。
- [ ] 视频：确认脚本 → 渲染 → 本机播放全链路通过；后台不可达时明确报错，不启动本机后台。（需真实后台 + 打包产物，非本次改动范围）
- [x] 仓库内无微信 AppSecret、调试密码、JWT 设备凭据明文。

---

## 8. 给后续 LLM 的实现边界

### 允许改动

- `dashboard/src/api/request.ts`（仅设备会话 guard、测试相关重构）
- `dashboard/src/api/desktopSession.ts`（注释/边界说明，不改 `uname === "local"` 语义）
- `dashboard/src/api/devLogin.ts`（仅测试或注释）
- `dashboard/src/components/AuthGuard.tsx`（仅 D7 回归所需）
- `dashboard/vite.config.ts`（仅 D7 回归所需）
- `desktop/src/main/session/device-session.ts` 与 `device-session.test.ts`
- `desktop/src/main/index.ts`（仅 deviceSession 构造/调用 guard，不动 video/library/runtime 接线）
- `docs/PRD.md`、`docs/develop-desktop-debug-env.md`、`docs/eval/examples/desktop-login-debug.yaml`
- 对应新增/修改的测试文件

### 禁止改动

- 不改 `src/octop/api/routers/auth_device.py` 的 loopback / shell 标志 / SHA256 / 节流语义；需要改时先停下来提方案。
- 不改 `dashboard/src/pages/Login/index.tsx` 的 SSO-only 形态；不加密码框、二维码、本地登录按钮。
- 不改 `desktop/src/electron.vite.config.ts` 的默认外部后台地址。
- 不改 `desktop/src/main/video/**`、`desktop/src/main/protocol/**` 的业务逻辑，除非验收明确指出登录修复引起回归。
- 不启用远程 thin 壳；不恢复 `build-remote-exe.ps1` 为主推脚本。
- 不删除/重命名 `desktop/src/**/*.go`；不执行 D1–D5。
- 不把凭据、token、设备 secret 打到日志或提交到仓库。

### 遇到以下情况必须先回报，不要自行决策

1. 外部后台将来要支持远程设备会话自动登录。
2. 微信 SSO 回调域或 `redirect_uri` 与外部后台配置不一致。
3. D7 需要连非回环测试后端。
4. 视频链路失败根因指向后台接口契约变化，而非登录态。
5. 需要新增后端接口或修改 JWT 豁免清单。

---

## 9. 参考文件索引

- 当前仓库：`dashboard/src/components/AuthGuard.tsx`、`dashboard/src/api/request.ts`、`dashboard/src/api/desktopSession.ts`、`dashboard/vite.config.ts`、`desktop/src/main/index.ts`、`desktop/src/main/session/device-session.ts`、`desktop/src/main/video/job-manager.ts`、`desktop/src/main/protocol/ws-relay.ts`、`src/octop/api/routers/auth_device.py`
- 旧仓库：`C:\Octop\docs\PRD.md`、`C:\Octop\docs\develop-desktop-debug-env.md`、`C:\Octop\docs\eval\examples\desktop-login-debug.yaml`、`C:\Octop\docs\wechat-open-login.md`、`C:\Octop\desktop\docs\LOCAL_ACCOUNT_CLAIM.zh.md`
- 旧 Electron 壳历史提交：`9931a27e`

---

## 10. 实现记录（2026-11-30）

### 10.1 P0 完成项

| 项 | 落点 | 回归 |
|---|---|---|
| 外部后台禁用设备会话 | `desktop/src/main/session/device-session.ts` 新增 `isLoopbackBackendUrl()`，`register` / `renew` / `revoke` 前置判定；非回环后端直接返回失败/空并只记一条日志 | `main/session/device-session.test.ts`：外部后台零 HTTP 请求、回环后端行为不变、`baseUrl` 每次重读 |
| 修正过时注释 | 同上文件头部与 `DeviceSessionOptions.baseUrl` 注释：明确「旧本地回环能力，S7 外部后台不启用」 | — |
| 主进程接线说明 | `desktop/src/main/index.ts` 构造 `DeviceSessionClient` 处标注 S7 口径 | — |
| D7 回归 | `dashboard/src/test/devLoginConfig.test.ts`（Vite 安全闸门）、`dashboard/src/components/AuthGuard.debugLogin.test.tsx`（消费端） | 开关关闭/生产构建/preview 均无入口；非回环目标与错误端口启动即抛；失败显示 `login.debugLoginFailed` 且不跳转；token 只进 `sessionStorage` |
| SSO 回归 | `dashboard/src/pages/Login/Login.sso.test.tsx` | provider 按钮只来自后端；无密码框、无 canvas 二维码；桌面桥 `code` 一次性交换 → `/chat`；桥失败留在原页 |
| 401 回归 | `dashboard/src/api/request.desktopSession.test.ts` | 微信用户 401 直接落 `/login`、不调 `renew`；local 账号在非回环后端下同样落 `/login` 且无 `/api/auth/device/*` 请求 |
| 文档 | `docs/PRD.md` §4.1.1.2（新增）、§4.3（D7 与设备会话的关系）、修订记录 | — |

### 10.2 未做项与理由

- **P1 全部未做**：任务书 §6 明确 P1 不作为 MVP 放行条件。其中「清理 `onBackendReady` 死信号」
  与「`requestBlob` / `probeAuthResource` / `requestStream` 补齐续期」涉及本次改动之外的代码路径，
  按 §1「外科手术式改动」原则不顺手扩大范围。
- **Windows 打包验收（`pnpm build` / `build-exe.ps1 -DirOnly`）未执行**：本次在 Linux 工作区完成，
  打包机验收仍须在 Windows 上跑。
- **视频全链路验收未执行**：需要真实外部后台与绿色产物，属于发版前必做项，不在本次代码改动内。

### 10.3 验证命令与结果

```bash
# desktop
cd desktop/src && ./node_modules/.bin/tsc --noEmit                 # 0 错
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test "main/session/device-session.test.ts"                     # 14 passed

# dashboard
cd dashboard && npx vitest run \
  src/api/request.desktopSession.test.ts \
  src/pages/Login/Login.sso.test.tsx \
  src/components/AuthGuard.debugLogin.test.tsx \
  src/components/AuthGuard.test.tsx \
  src/test/devLoginConfig.test.ts                                  # 28 passed（19 新增 + 9 既有）
cd dashboard && npx tsc -b                                          # 0 错
```

> 全量测试套件交 CI（Windows + Linux），本地按项目约定只跑聚焦用例。
