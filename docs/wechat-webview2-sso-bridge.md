# 微信免扫码登录：WebView2 授权宿主（Go/Wails）方案

> 类型：需求
> 状态：**已实现**（Step 0–Step 3 已落地，2026-12-04）；Step 4 端到端回归**待真人验收**
> 最新核实：2026-12-04
> 关联：[wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md)（桥的准入机制实测，本篇的证据来源）、
> [wechat-open-login.md](./wechat-open-login.md)（功能口径与续做清单）。
> 读者：**实现者（含 codex）**——本篇按「可直接照着写」的粒度给出接口、协议、文件与验收口径。
> 验收落点：逐条判定见 [§10](#10-验收标准可判定逐条可复现)；仍待真人走查的项**唯一落点**是
> [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)。

---

## 0. 速览（给实现者）

| 问题 | 答案 |
|---|---|
| 要做什么 | 加一个 **Go 写的独立进程**（`octop-sso-host.exe`），用 **WebView2** 承载微信授权页；Electron 只负责拉起它、接收一次性 code |
| 为什么不是继续修 Electron | 实测 Chromium（Electron / 独立 Edge / Chrome，经中继也不行）**在 TLS 阶段被本机微信桥挂死**；只有 `msedgewebview2.exe` 能让桥返回 `errcode 0` |
| 改动面 | 新增 `desktop/sso-host/`（Go）、`desktop/src/main/sso/webview2-sso.ts`（TS）、打包配置一处；**后端零改动**、**前端零改动**、**IPC 协议零改动** |
| 当前进展 | **Step 0–Step 3 已实现**：宿主成型 / Electron 接入 / Windows x64 打包均已落地并本地验证；Step 4 端到端回归待真人走查，逐条判定见 §10 |
| 兜底 | 宿主不可用（缺 WebView2 运行时、非 Windows）→ 自动退回现有 Electron 窗口（二维码登录），功能不回归 |

---

## 1. 结论与依据

### 1.1 结论

**新壳的免扫码登录必须由 WebView2 承载授权页。** 新壳（Electron）继续在 `electron.exe` 里开授权窗是**死路**，
应当实现为一个**独立的 WebView2 宿主进程**（Go/Wails），由 Electron 通过子进程方式调用。

### 1.2 依据（实测，2026-12-03）

同一台机器、同一个微信客户端（Weixin 4.2.0.13）、同一个桥端口（14013）、同一时刻：

| 客户端 | 承载进程映像 | 桥的响应 | 页面结果 |
|---|---|---|---|
| 旧壳授权窗 | `msedgewebview2.exe` | **HTTP 200 + `errcode 0`** | 渲染「使用微信快捷登录 / 追梦成真 / 微信快捷登录」按钮 |
| 独立 Edge / Chrome（直连） | `msedge.exe` / `chrome.exe` | **TLS 阶段零回包**（netlog 无 `net_error`，请求永久 pending） | 页面自身超时 → 回落二维码 |
| Chromium 经独立 `node.exe` TCP 中继 | socket 由 `node.exe` 开，握手是 Chromium 的 | 桥收到 Chromium ClientHello，**零回包** | 同上，回落二维码 |
| node / curl / python 脚本 | 各自映像 | HTTP 200 + **`errcode 10057`** | 业务层拒绝，无快登 |

推论（**本篇全部设计的依据**）：

1. 免扫码能力**不由我方代码产生**，而由**微信官方 qrconnect 页面自己发起的本机探测**是否成功决定；
2. 该探测能否成功，取决于「**承载这个页面的网络栈是谁**」——目前只有 WebView2 形态能通过；
3. 因此我方唯一可控的杠杆是：**换一个能通过的承载形态**（WebView2），而不是继续调 Electron 的网络栈。

详细实验记录见 [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md) §3.2 / §4 / §12。

### 1.3 尚未解释的一点（不阻塞实施，但必须记录）

桥放行的**规则本体未定位**：

- 同一条 `node.exe` 中继上，桥对 node 自己的 ClientHello 正常握手、对 Chromium 的 ClientHello 挂死
  ⇒ 判别**不只**看「谁开的 socket」，还看**握手内容**；
- 而 WebView2 用的也是 Chromium 系 TLS 栈，却能通过
  ⇒ WebView2 的 ClientHello 与 Edge/Chrome 的存在**实质差异**（TLS 版本 / ALPN / 扩展顺序 / GREASE，均未逐项比对）。

**风险**：若判别是「TLS 指纹白名单」，那么宿主 WebView2 运行时一旦自动升级到指纹不同的版本，免扫码会**静默失效**。
⇒ 对策见 §8.1（运行时版本固定 + 冒烟用例）。

---

## 2. 目标与非目标

### 2.1 目标

- G1：Windows 版新壳在**微信已登录**的机器上，必须能完成**免扫码**登录（点一次「微信快捷登录」即成）。
- G2：宿主进程必须**独立于 Electron**，Electron 侧只拿到**一次性 code**，不接触 JWT / Cookie。
- G3：宿主不可用时，登录能力**不回归**：自动退回当前的 Electron 窗口（二维码）。
- G4：改动**不得**触达后端（`src/octop/`）与前端（`dashboard/`）。

### 2.2 非目标

- N1：不追求在 Electron 内解决（已判定不可行，§1.2）。
- N2：不追求 macOS / Linux 的免扫码（WebView2 是 Windows 专有；这两端保留二维码路径）。
- N3：不改变微信开放平台的 `redirect_uri` 与授权域名配置（**必须**沿用现有
  `{public_base}/api/auth/oauth/callback`，否则开放平台侧需要重新配置）。
- N4：不追求「宿主窗口与 Electron 窗口视觉一体」；先要**功能可用**，样式后续再说。

---

## 3. 方案总览

### 3.1 组件与数据流

```
┌─ Electron 主进程 ────────────────────┐        ┌─ octop-sso-host.exe (Go) ─────────┐
│  renderer  ──ipc: ssoRequest──►     │        │  WebView2 窗口（msedgewebview2.exe）│
│                     │               │        │   ① 载入 {base}/login?desktop=1     │
│                     ▼               │        │   ② 注入 JS：POST /oauth/start      │
│         webview2-sso.ts             │ spawn  │   ③ location.replace(qrconnect)      │
│           ├─ resolveHelperPath()    │───────►│   ④ 页面自探本机桥 → errcode 0      │
│           ├─ spawn(helper)          │◄───────│   ⑤ 用户点「微信快捷登录」          │
│           └─ read stdout → code     │ stdout │   ⑥ 回调 {base}/login/oidc/complete  │
│                     │               │  JSON  │   ⑦ 注入 JS 取 hash 里的 code       │
│                     ▼               │  line  └───────────────────────────────────┘
│              resolve({ code })      │
└─────────────────┬───────────────────┘
                     │ ipc: ssoRequest → code
                     ▼
              renderer → POST /api/auth/oauth/exchange → JWT   （**与今天完全一致，不变**）
```

### 3.2 与现有实现的关系（关键：下游完全不动）

今天 Electron 侧的实现是 `desktop/src/main/sso/desktop-sso.ts` 的 `runDesktopSso(backendBase, kind)`，
它自己开一个 `BrowserWindow`，最终 `resolve({ code })`；
`desktop/src/main/index.ts:1344` 的 IPC handler 把 code 交给 renderer，renderer 自己去换 JWT。

本方案**只替换 `runDesktopSso` 内部的「谁来开授权窗」**：

```ts
// desktop/src/main/sso/webview2-sso.ts（新增）
export function runWebView2Sso(backendBase: string, kind: string): Promise<SsoResult>
```

**必须**保持 `SsoResult = { code: string }` 与 `SsoError` 的错误码（`start` / `cancelled` / `timeout`）不变，
IPC 通道名、renderer 侧的兑换流程、预加载桥**一律不动**。

---

## 4. 宿主进程规格（Go）

### 4.1 位置与形态

| 项 | 值 |
|---|---|
| 源码目录 | `desktop/sso-host/`（独立 Go module，`module octop-sso-host`） |
| 产物 | `octop-sso-host.exe`（Windows）；其他平台**不构建** |
| UI 框架 | **Wails v3**（见 §4.6 选型） |
| 窗口 | 单个 WebView2 窗口，520×720，标题「Octop 微信登录」 |
| 进程模型 | 一次性：拿到 code 或出错即退出（退出码 0 / 2） |

Windows 桌面壳启动时提前创建一个隐藏的 Go 宿主，并在同一 WebView2 会话中加载后端登录页以建立连接。宿主只服务一次授权。收到桌面壳的授权信号后才展示窗口并请求 `/api/auth/oauth/start`。启动后一分钟内没有授权请求时退出，授权的 300 秒期限从收到信号起算。预加载宿主在授权前退出时，桌面壳按需启动宿主。宿主不可用时沿用扫码回退。

### 4.2 CLI 与退出码

```
octop-sso-host.exe --backend-base <url> [--kind wechat_open] [--timeout-seconds 300] [--preload]
```

| 参数 | 必填 | 说明 |
|---|---|---|
| `--backend-base` | 是 | 后端地址，**必须**含 base path，例如 `https://ocbot.aixifs.com/videogen`（Electron 侧现有的 `backendBase` 原样传入，去掉尾部 `/`） |
| `--kind` | 否 | 固定 `wechat_open` |
| `--timeout-seconds` | 否 | 默认 300 |
| `--preload` | 否 | 隐藏初始化并预热后端连接，等待 stdin 的单字节信号 `0x01` 发起授权。授权前关闭 stdin 会结束宿主 |

| 退出码 | 含义 |
|---|---|
| 0 | 成功；**stdout** 输出一行 JSON `{"type":"code","code":"<one-time-code>"}` |
| 2 | 失败；**stdout** 输出一行 JSON `{"type":"error","error":"<reason>"}` |

`reason` 取值（**必须**与 Electron 侧 `SsoError` 对齐）：`start` / `cancelled` / `timeout` / `exchange`。

### 4.3 浏览器参数（**必须**）

WebView2 的浏览器参数是**环境级**的（所有窗口共享），通过 Wails 的
`application.WindowsOptions{AdditionalBrowserArgs: ...}` 传入：

```
--host-resolver-rules="MAP localhost.weixin.qq.com 127.0.0.1"
--no-proxy-server
```

- `--host-resolver-rules`：**必须**。本机装有假 IP 代理（`127.0.0.1:7897`）时，系统解析会把
  `localhost.weixin.qq.com` 答成 198.18.x.x 假 IP 段，探测必然失败。旧壳 dev 模式正是靠这条参数
  （`C:\Octop\desktop\src\dev_mode.go:86-94`）绕过。**不得**依赖用户机器 hosts 里的那条记录。
- `--no-proxy-server`：**应当**默认开启。宿主只需访问「后端 + 微信」，假 IP 代理会掐断本机探测。
  取舍：若目标网络**必须**经代理访问后端，则改为「不传 `--no-proxy-server`，但保留 host-resolver-rules」
  并在 §9 的验收里覆盖该形态。**必须**在实现说明里写清当前取值与理由。

### 4.4 注入 JS（document-start）

宿主**必须**在文档开始时注入脚本（Wails 的 `application.WebviewWindowOptions{JS: ...}` 在 HTML 源文档下即为
document-start 注入，旧壳 `dev_sso_windows.go:140-147` 依赖此行为）。

注入脚本的职责（可直接改造旧壳 `C:\Octop\desktop\src\dev_sso_auth.js`，逻辑几乎一致）：

| 页面 | 动作 |
|---|---|
| `{base}/login?desktop=1` | `fetch("{base}/api/auth/oauth/start", {method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json"}, body:JSON.stringify({kind, redirect_after:"/chat"})})` → 取 `authorization_url` → `location.replace(url)` |
| `{base}/login/oidc/complete#code=…` | 从 `location.hash` 取 `code`；**必须**先 `history.replaceState(null,"",location.pathname)` 清掉地址栏里的 code，再上报 |
| 任意页面带 `?oidc_error=…` | 上报 `exchange` 错误 |

约束：

- `fetch` **必须** `credentials: "same-origin"`——`/oauth/start` 的响应会下发 **HttpOnly + SameSite=Lax 的 state cookie**，
  它必须落在 WebView2 自己的 cookie jar 里，后续 `GET {base}/api/auth/oauth/callback`（顶层导航）才会带上它，
  否则后端判 `state mismatch` 直接跳 `?oidc_error=state`。
- `authorization_url` **必须**校验协议为 `https:`（或回环 `http:`），否则拒绝跳转。
- 上报通道：Wails 事件桥（`window._wails.invoke("wails:event:emit:...")`，旧壳同款）或 WebView2 原生
  `window.chrome.webview.postMessage`。二者选一即可，**必须**与 §4.2 的 stdout 协议解耦（页面 JS **不得**直接写 stdout）。

> [!warning] 已实证的失败模式：state cookie 落错 jar（2026-12-03 16:58）
> 旧壳窗口里人工点「微信快捷登录」，桥侧 `POST /api/authorize` **status=200** —— **快登点击确实被桥接受了**；
> 但 3 秒后页面回跳到 `/videogen/login?oidc_error=state`，全程**没有** `oidc/exchange` ⇒ **登录没走完**。
> 原因：那次是把 qrconnect URL **从外部直接喂给**旧壳窗口的，state 由外部 curl 调 `/oauth/start` 铸造，
> **state cookie 从未进入那个 WebView2 的 cookie jar**，后端比对失败。
> ⇒ 本节「`/oauth/start` 必须在页面内自己发起」这条约束**不是洁癖，是硬要求**；
> 宿主**不得**接受外部传入的 `authorization_url`。

### 4.5 stdout 协议（宿主 ⇄ Electron）

宿主**必须**只通过 stdout 与 Electron 通信，且**只输出一行 JSON**；其余信息（诊断、日志）走 stderr。
公开协议有两种 `type`、五种有效结果。成功的 code 必须非空且至多 4096 字节，退出码必须为 0。
失败结果只含 `type` 与允许的 `error` 值，退出码为 2。协议行以 LF 结束。
宿主从内存校验窗口子进程的响应与退出码，再发出这一行。子进程异常退出或响应无效时，返回 `start`。

```
{"type":"code","code":"6f1c…"}          # 成功
{"type":"error","error":"cancelled"}    # 用户关窗 / 取消
{"type":"error","error":"timeout"}      # 超时
{"type":"error","error":"start"}        # /oauth/start 失败或授权 URL 非法
{"type":"error","error":"exchange"}     # 回调带 oidc_error
```

安全约束：

- code **不得**写入 stderr、**不得**写入任何日志文件（Electron 侧的 `desktopLog` 同理，见 §5.3）；
- Electron 侧**必须**校验：行是合法 JSON、`type` 已知、`code` 长度 ≤ 4096、非空；
- helper 进程**必须**以**最小权限**运行。预加载仅保留到一次授权完成、空闲超时或收到退出信号。

### 4.6 技术选型：Wails v3 vs go-webview2

| 方案 | 优点 | 代价 | 结论 |
|---|---|---|---|
| **Wails v3**（推荐） | 旧壳**已验证**跑通同一流程；document-start 注入、导航事件、窗口管理都是现成的 | 引入 Wails v3 依赖（Go 侧体积小，但依赖树不小） | **主选** |
| `go-webview2`（备选） | 依赖极少、单文件宿主、易于静态链接 | 无 Wails 的事件/窗口抽象，要自己实现 document-start 注入与导航监听 | Step 0 探针可用；正式实现若 Wails 依赖解析受阻则切换 |

**理由**：旧壳的成功不是「WebView2 玄学」，而是**同一套 Wails v3 + WebView2 代码**跑出来的。
复用同一套框架 = 把已验证的路径搬过来，而不是重新发明。

### 4.7 诊断日志（**必须**：超时可归因、可复盘、可重试）

用户只有一次点击机会，错过就得重来。因此宿主**必须**把「走到哪一步」实时写进 stderr，
Electron 侧**必须**把它落盘，使每次失败都能归因到**具体一步**，而不是「超时了，不知道卡在哪」。

**宿主 stderr 的进度事件（按出现顺序）**

| 事件 | 含义 |
|---|---|
| `authorization deadline <time>` | 本轮授权截止时刻，使用含时区偏移的 RFC 3339 时间 |
| `WebView2 version <x>` | 运行时版本（版本不同 ⇒ 桥的准入行为可能不同） |
| `bridge_14013=UP` | 开窗前探测本机微信桥：`14013` 有监听 |
| `bridge_14013=DOWN` | 开窗前探测本机微信桥：`14013` **无**监听 ⇒ 走 §4.8 的「等待微信」路径，**不得**静默退化成二维码 |
| `bridge_14013=DOWN bridge_port=<n>` | `14013` 无监听，但授权页可用的备用端口 `<n>` 有监听（端口表见 §4.8）⇒ 桥**通**，正常放行 |
| `navigation -> backend login page` | 宿主自身 HTML 已就绪，开始导航到 `{base}/login?desktop=1` |
| `window shown <time>` | 操作系统报告宿主窗口已显示，用于安排人工点击 |
| `navigation <host><path>` | 顶层文档跳转（**只记 host + path**：query/fragment 携带 OAuth 状态与 code，**不得**记录） |
| `stage oauth-start` | 已在页面内发起 `/api/auth/oauth/start`（state cookie 在此产生，见 A9） |
| `stage navigate-authorize host=… path=…` | 已拿到 `authorization_url`，即将跳转 |
| `check-login HTTP <n>, errcode <n>` | 授权页探测本机桥的结果（`errcode 0` = 桥放行） |
| `quick-login button visible (nickname real\|placeholder)` | 「微信快捷登录」按钮可见；`nickname real` = 页面显示真实账号名（不是默认「微信用户」）——比「按钮可见」**更强**的独立证据 |
| `authorize HTTP <n>, errcode <n>` | 用户点击后桥的应答 |
| `OAuth callback reported oidc_error=state` | 回调的 state 校验失败（**宿主实现问题**，见 A9），不是路线问题 |
| `window closed by user` | 用户关窗 |
| `timeout after <n>s` | 超时 |

**宿主 stderr 绝对不得出现**：code 值、完整 query/fragment、微信 AppID。

**重试编排（诊断用，**不得**进产品）**

人工验证需要一个「错过机会能重来」的编排器。它**不得**是产品代码，但**必须**遵守同一套脱敏规则：

| 能力 | 约定 |
|---|---|
| 每轮独立日志 | `probe-NN-<yyyyMMdd-HHmmss>.log`，另存 `.out` / `.err` 便于区分 stdout（协议）与 stderr（诊断） |
| 轮次台账 | `attempts.log` 记录每轮 `start` / `end` / `exit` / `verdict` / 日志路径；`verdict` 取值 `CODE_RECEIVED` / `TIMEOUT` / `CANCELLED` / `ERROR` |
| 自动重试 | 上一轮结束后间隔 N 秒开下一轮；每轮**必须**打印下一轮的**开始时刻**，让人知道何时能重来 |
| 成功即停 | 判定为 `CODE_RECEIVED` 后**必须**停轮，不得再开新窗口 |
| 脱敏 | 写盘**前**把 `"code":"…"` 替换为 `"code":"<redacted>"`；台账与日志**不得**出现 code 值 |

**参考实现**：Step 0 期间使用的一组脚本在 `C:\Users\Admin\AppData\Local\Temp\sso-matrix-20261203\`
（临时目录，不入库）。Step 1 起**应当**把同样的进度事件折进 Electron 侧的 `desktopLog`（字段级脱敏，不落 code）。

### 4.8 桥未就绪时的宿主行为（**必须**：不得静默退化成二维码）

授权页只探测本机桥**一次**。微信客户端没在运行时，端口无监听，授权页探测失败后**自己**回落到二维码——
用户只看到一个二维码，**没有任何报错**，也不知道该做什么。

⇒ 宿主**必须**在开窗前探测本机桥，并在桥不通时**接管**这段等待：

| 环节 | 约定 |
|---|---|
| 探测时机 | **开窗前**探测一次；端口表 `[14013, 14014, 14015, 13013, 13014, 13015]`（授权页自己会按序回落） |
| 判定 | **任一**端口有监听即视为桥通（`14013` 优先）；全都不通才是「桥不通」 |
| 桥通 | 直接导航到 `{base}/login?desktop=1`，行为与无此探测时**完全一致** |
| 桥不通 | 窗口**不**导航，改为显示「请先打开并登录 PC 微信客户端」；宿主**每 2 秒**重探一次 |
| 自动继续 | 探到桥通后，宿主**自行**导航到 `{base}/login?desktop=1`——用户**不需要**再点一次 |
| 超时边界 | 等待**不**额外延长授权总时限；总时限仍由 `--timeout-seconds` 统一约束 |
| 文案 | 宿主窗口内的提示语**必须**是中文（宿主是独立进程，不走后端 i18n bundle；窗口标题已是中文） |

诊断事件见 §4.7 的 `bridge_14013=…`。

---

## 5. Electron 侧改动

### 5.1 改动清单

| 文件 | 动作 | 说明 |
|---|---|---|
| `desktop/src/main/sso/webview2-sso.ts` | **新增** | 拉起宿主、解析 stdout、超时、清理 |
| `desktop/src/main/sso/webview2-sso.test.ts` | **新增** | `node:test` 单测（见 §9 Step 2） |
| `desktop/src/main/sso/desktop-sso.ts` | **不改** | 保留为**兜底**实现（QR 路径） |
| `desktop/src/main/index.ts` | **小改** | 在原 IPC handler 中启动宿主，仅在不可用时显示提示并调用 `runDesktopSso` |
| `desktop/src/electron-builder.config.ts` | **Step 3** | `extraResources` 增加宿主 exe |
| `utils\build-exe.ps1` | **Step 3** | 打包前构建宿主 |

原 `IPC_CHANNELS.ssoRequest` 继续返回 `Promise<string>`（一次性 code），失败使用 `SsoError`。
文件或平台不可用及 spawn 失败由 Electron 判定。宿主已启动时，只有退出码 2、合法 `start` 结果和
`WebView2 version unavailable` 诊断同时出现，才判定运行时不可用。其他 `start` 结果代表流程启动失败，直接返回错误。

**回退语义（必须严格区分，否则会出现「用户关窗 → 又弹一个二维码窗口」）**：

| 情形 | 判定 | 行为 |
|---|---|---|
| 宿主**起不来**（文件不存在 / `ENOENT` / 非 Windows / 无 WebView2 运行时 / spawn 抛错） | `isHostUnavailable(err) === true` | **回退** Electron 窗口（二维码），并给用户一句「本机不可用微信快速登录，已切换到扫码登录」 |
| 用户**主动关闭**宿主窗口 | `error === "cancelled"` | **结束**，不再弹任何窗口 |
| **超时**（5 分钟） | `error === "timeout"` | 结束 + 提示一次 |
| 宿主正常启动，但微信**不在可快登**状态 | 宿主窗口**自己显示二维码** | **留在当前窗口**让用户扫码；**不得**另开 Electron 窗口 |
| 微信侧授权失败（`oidc_error`） | `error === "exchange"` | 结束 + 把后端给的错误透出 |

⇒ 一句话：**只有宿主「不可用」才回退**；其余情况由宿主窗口自己负责到底。

### 5.2 宿主可执行文件路径解析（**必须**按此顺序）

| 场景 | 路径 |
|---|---|
| 打包后（Windows） | `path.join(process.resourcesPath, "sso-host", "octop-sso-host.exe")` |
| 开发 | 环境变量 `OCTOP_SSO_HOST` 指定的绝对路径；否则 `<repo>/desktop/sso-host/build/octop-sso-host.exe` |
| 其他平台 | **直接判定宿主不可用**，走兜底（不构建、不启动） |

开发路径从 Electron 的 `app.getAppPath()`（`desktop/src`）向上一级解析。相对路径形式的 `OCTOP_SSO_HOST` 按未配置处理。
**必须**在 `spawn` 前用 `fs.existsSync` 检查存在性；不存在时**不得** spawn，直接走兜底。

### 5.3 生命周期与安全

- **超时**：5 分钟（与现有 `SSO_TIMEOUT_MS` 一致）。Electron 传入 `--timeout-seconds 300`，同时保留独立截止计时。到期时清理仍在运行的宿主进程树，返回 `SsoError("timeout")`。
- **取消**：用户关闭宿主窗口 → 宿主自己退出并输出 `{"type":"error","error":"cancelled"}`；
  IPC 调用方销毁、渲染进程退出、主框架跨文档导航或应用退出时，Electron 通过 `AbortSignal` 取消请求并清理仍在运行的宿主进程树。
- **进程树**：Electron 派生监督者。由 Electron 主动结束时，对监督者 PID 执行 `taskkill /F /T /PID <pid>`，覆盖窗口 worker 和 WebView2 子进程，使用 `windowsHide` 隐藏控制台。宿主正常退出或用户关窗时由监督者清理。
- **协议**：等进程与输出流关闭后解析 stdout。要求一行 LF 结尾的 JSON、字段与结果类型匹配，退出码 0 接受非空且不超过 4096 UTF-8 字节的 code，退出码 2 接受四种已知错误。协议不匹配返回 `start`。
- **日志**：`desktopLog()` 记录启动、stdout 到达、退出、取消、超时，逐行转发宿主已脱敏的 stderr。stdout 内容与 code 值**不得**写日志。

### 5.4 与现有 Electron 实现的差异（写代码时不要照抄 Electron 版）

| 点 | Electron 现版 | 宿主版 |
|---|---|---|
| 授权页承载 | `wxLogin.js` **iframe** + `fast_login=1` + LNA `allow` 属性 + `Permissions-Policy` 注入 | **顶层导航**直接进 qrconnect（旧壳做法） |
| LNA 权限 | 必须显式 grant（Chromium 142+ 默认拒绝） | WebView2 无该权限回调，默认放行（旧壳已验证） |
| 代理 | `session.setProxy({mode:"direct"})` | `--no-proxy-server` |
| 拿 code | `will-navigate` / `will-frame-navigate` 拦截 URL | 注入 JS 在 `oidc/complete` 页取 hash |

**宿主版必须用顶层导航**（不要引入 wxLogin.js iframe）——旧壳的顶层导航**已被验证**能出快登按钮；
iframe + LNA 那套是 Electron 专属补丁，在宿主里**没有**也**不需要**。

---

## 6. 打包与分发

| 平台 | 处理 |
|---|---|
| Windows x64 | **必须**随包携带 `octop-sso-host.exe`。为 `extraResources` 加入 `{ from: "../sso-host/build/octop-sso-host.exe", to: "sso-host/octop-sso-host.exe" }`。 |
| Windows ARM64 | 原生 ARM64 包省略宿主，应用启动登录时按宿主文件缺失处理，走现有二维码兜底。当前只构建 amd64 宿主。 |
| macOS / Linux | **不构建**宿主；`runWebView2Sso` 恒返回「不可用」→ 兜底二维码 |

其它约束：

- 宿主 exe **必须**随「绿色包」一起分发（`win.target = ["zip"]`），且 `Unblock.bat` 的解封范围要覆盖它。
- 构建顺序：`./utils/build-exe.ps1` 先在 `desktop/sso-host/` 运行 `go build`，生成 amd64 宿主，再调用 `electron-builder`。
- 资源来源相对 `desktop/src/` 解析。仅 Windows x64 打包进程在宿主文件存在时加入该条目，显式 `windows-arm64` 目标同样排除宿主。资源落到 `resources/sso-host/octop-sso-host.exe`。
- Go 依赖由 `desktop/sso-host/go.mod` 与 `go.sum` 固定版本和校验和（Wails v3.1.0、`golang.org/x/sys` v0.48.0）。构建使用 Go 默认模块缓存。首次空缓存构建需要联网访问模块代理，依赖缓存齐全后可离线重建。
- **绿色包解压后增加约 16.9 MB**，对应新增的宿主 exe。ZIP 下载体积增量受压缩率影响。
- Python CI 作业**不得**依赖宿主。直接调用 `electron-builder` 的发布流程需要预先生成宿主，才会将其纳入资源。后续如需 CI 冒烟，可使用单独的 Windows Go 作业跑 `go build` 和 `go test`。

---

## 7. 与后端/前端的契约（**必须**零改动）

| 环节 | 契约 | 是否改动 |
|---|---|---|
| `POST {base}/api/auth/oauth/start` | body `{kind:"wechat_open", redirect_after:"/chat"}`；返回 `authorization_url` + `state`；下发 state cookie | 否 |
| `GET {base}/api/auth/oauth/callback` | 微信回跳；后端校验 state 后 302 到 `{frontend}/login/oidc/complete#code=…` | 否 |
| `POST {base}/api/auth/oauth/exchange` | body `{code}`；返回 JWT 登录响应 | 否 |
| 开放平台 `redirect_uri` | `{public_base}/api/auth/oauth/callback`（`infra/auth/sso/public_base.py`） | 否 |

⇒ 宿主只是**换了个浏览器**，OAuth 协议侧**零改动**。这是本方案最大的价值：风险集中在宿主进程本身。

---

## 8. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| 8.1 | WebView2 运行时自动升级 → ClientHello 指纹变化 → 桥不再放行 | 免扫码**静默失效**（用户只看到二维码，很难归因） | **Step 0/Step 1–4 阶段**：用系统 Evergreen 运行时（与旧壳同版，保证对照有效），**必须**把 WebView2 版本号写进 stderr 便于归因；**发布前**再决定是否随包固定版本（fixed-version distribution）——**该项不阻塞** Step 1–4 |
| 8.2 | 机器没装 WebView2 运行时 | 宿主启动失败 | `spawn` 前检查 + 捕获 `ENOENT` → 兜底；**应当**在兜底路径上给用户一句「本机未安装微信快速登录环境，已切换到扫码登录」 |
| 8.3 | 微信未登录 / 不在「可快登」状态 | 页面只出二维码 | 属预期：宿主窗口会显示二维码，用户扫码即可；**不得**把这种情况报成失败 |
| 8.4 | 假 IP 代理 / 企业代理 | 探测被掐 | §4.3 的 `--no-proxy-server` + `--host-resolver-rules`；**必须**在验收里覆盖「开代理」形态 |
| 8.5 | 宿主进程 / WebView2 残留 | 端口占用、cookie 泄漏 | §5.3 的进程树清理 |
| 8.6 | code 在 stdout 被旁路进程读取 | 一次性 code 泄漏 | stdout 只在父子进程间存在，**不得**落盘；Electron 侧**不得**打印 code |
| 8.7 | 免杀软/安全软件拦陌生 exe | 宿主起不来 | 兜底路径必须可靠（这是 G3 的意义） |
| 8.9 | **`14013` 由 PC 微信客户端进程提供**：客户端进程不在 ⇒ 端口无监听 ⇒ 连接被拒（10061）。客户端退出后**不会**自动恢复 | 免扫码**静默退化为二维码**（用户只会看到二维码，不会看到任何报错）| 宿主启动后**必须**先探 `14013`：不通就**在宿主窗口内**提示「请先打开微信客户端」，**不得**静默回落；诊断侧记录桥的 UP/DOWN 状态。**已实现**（见 §4.8）：桥不通 ⇒ 窗口内提示 + 每 2 秒轮询，探到即自动继续；桥通 ⇒ 正常放行 |
| 8.8 | 授权域名白名单 | 微信侧报 10003 / 40029 | 本方案**不改** `redirect_uri`，沿用现网配置；若现网本就用 `/api/auth/oauth/callback`，则无此风险（**实现前必须核对现网 `redirect_uri`**） |

---

## 9. 实施拆解（step → verify）

> 每一步都必须能**独立验证**；前一步不通过**不得**进入下一步（尤其 Step 0）。

### 桥的生命周期（2026-12-03 22:27 实测，影响验收与上线）

**`14013` 由 PC 微信客户端进程（`Weixin.exe`）提供。客户端进程不在，端口就没有监听。**

实测：

- 22:27:26 前后，微信客户端的 netbridge 写下 teardown 文件
  （`AppData/Roaming/Tencent/xwechat/ilink/netbridge/{isolateinfo,devinfo}.ini`
  与 `wechat/cloud_account.txt` 三个文件同时被重写），日志目录此后不再更新；
- 当前 `Weixin.exe` 与 `WeChatAppEx` 进程**已全部不存在**，此时连 `14013` 得到
  **10061 connection refused**（不是「监听着但不响应」）；
- ⇒ 桥**不会自行恢复**，必须重启微信客户端。

> [!warning] 一条被推翻的推断（保留以免重犯）
> 最初据「最后一个客户端断开后约 5 分钟桥就下线」推断桥有**空闲超时**。这是**误判**——
> 当时把「**客户端进程退出**」读成了「空闲超时」。**客户端在运行、但没有浏览器连接时，
> 桥会不会自己下线，至今未验证。** 不要把这个当既成事实。

**一条与桥为何消失无关、但同样成立的约束**：授权页对桥只探测**一次**，
所以「窗口开着之后桥才恢复」这一轮**救不回来**——必须重开一轮。

⇒ **产品含义**：用户点「微信登录」时，如果微信客户端没在运行，免扫码会退化成二维码
而**没有任何报错**。宿主**应当**在窗口内显式提示「请先打开微信客户端」，
诊断侧**应当**记录桥的 UP/DOWN 状态（见 §4.7 的 `bridge_14013=UP/DOWN`）。

### Step 0 — 最小验证（**最高优先级**，约半天）

**目标**：证明「**独立进程里的 WebView2**」也能让桥返回 `errcode 0`。

**做法**：在 `desktop/sso-host/` 起一个最小 Go 程序（Wails v3 或 go-webview2），
只做一件事：开窗口 → 载入 `{base}/login?desktop=1` → 注入 §4.4 的 JS → 打印 stdout。
人工确认：窗口里出现**「使用微信快捷登录 / 微信快捷登录」按钮**（不是二维码）。

**判定分两级（必须分开记录，不得合并）**：

| 级别 | 通过条件 | 不通过意味着 |
|---|---|---|
| **桥接通过** | 三者**同时**成立：① `POST https://localhost.weixin.qq.com:<port>/api/check-login` **HTTP 200**；② 业务 **`errcode: 0`**；③ 窗口出现「微信快捷登录」按钮（**不是**二维码） | 承载形态不被桥放行 → 路线作废 |
| **回调通过** | 点击后 stdout 收到**一行合法** `{"type":"code","code":"…"}`（记录时**省略 code 值**），且**没有**出现 `oidc_error=state` | 授权页与回调不在同一会话 → **宿主实现问题**，修 `/oauth/start` 的发起位置，不是路线作废 |

**Step 0 的放行门槛 = 桥接通过 + 回调通过**（两者都要）。
若「桥接通过、回调不通过」→ 定位并修正宿主的 `/oauth/start` 发起位置（**必须**在页面内自己发起，见 §4.4），
修好后重测；只有「桥接不通过」才判定路线作废。

**对照要求（必须当场做）**：同一台机器、同一微信客户端、同一 WebView2 运行时，**先**用旧壳确认这轮
确实具备快登条件（按钮出现），**再**跑独立宿主。旧壳对照失败 ⇒ 本轮记为**不可判定**，不得据此否定路线。

**verify**：
1. 宿主 stderr 打印 WebView2 版本号；
2. 桥侧（旧壳 `desktop-nav.log` 或微信侧日志）出现 `POST https://localhost.weixin.qq.com:14013/api/check-login status=200`；
3. 宿主 stdout 打印出 `{"type":"code",...}`（人工点一次「微信快捷登录」后）。

**2026-12-03 22:17–22:18 实测结果（Step 0）——两级判定均通过**

探针：`desktop/sso-host/build/octop-sso-host.exe`（Wails v3.1.0，Go 1.26.2）独立进程，
WebView2 **158.0.4370.45**，后端 `https://ocbot.aixifs.com/videogen`（与旧壳同一套），PC Weixin 4.2.0.13 已登录。

| 级别 | 结果 | 证据 |
|---|---|---|
| **桥接通过** | ✅ **通过** | `check-login HTTP 200, errcode 0` + 「微信快捷登录」按钮可见，且 `nickname real`（页面显示真实账号名，非默认「微信用户」） |
| **回调通过** | ✅ **通过** | 点击后 `authorize HTTP 200, errcode 0` → 导航到 `{base}/login/oidc/complete` → stdout 收到一行合法 `{"type":"code",…}`；**未出现** `oidc_error=state` |

两轮独立复现（**每轮只需用户点一次**；多轮是诊断脚本的自动重试，不是流程要求）：

| 轮次 | 窗口起 | 按钮可见 | 用户点击 | code 到手 | 整轮耗时 |
|---|---|---|---|---|---|
| 1 | 22:17:21 | 22:17:38 | 22:17:50 | 22:17:56 | 35 秒 |
| 2 | 22:18:01 | 22:18:16 | 22:18:27 | 22:18:30 | 29 秒 |

⇒ **「独立进程里的 WebView2 也能被桥放行」已证实**，`wechat-local-bridge-gate.md` §1.2 的推论成立：
承载形态（`msedgewebview2.exe`）才是决定性变量，与宿主是不是 Electron 无关。
⇒ **「页内自发起 `/oauth/start` → 回调拿 code」这条路也已走通**（A9 成立）。

**证据文件**：`desktop/sso-host/build/live-evidence.txt`（宿主侧自记，不含 code 值）；
逐轮日志见 §4.7 的诊断约定。**注意**：code 值只出现在 stdout（协议本身要求），
诊断日志写盘前已脱敏为 `"<redacted>"`。

**停止条件**：**桥接不通过**（拿不到 `errcode 0`、仍回落二维码）→ **本方案作废**，回到
[wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md) §13.2 继续定位桥的准入规则。

**验收基准环境（固定，避免每次重新拍板）**

| 项 | 取值 |
|---|---|
| 机器 | 本机 Windows 10 Pro 19045 x64 |
| 后端 | 现网 `https://ocbot.aixifs.com/videogen`（与旧壳同一套） |
| 微信应用 | 后端 `sso_providers` 中 `kind='wechat_open'` 的那一行（其 `client_id` 即 AppID；**不得**写进本文档或日志） |
| 微信客户端 | PC Weixin 4.2.0.13，**已登录** |
| WebView2 运行时 | **Step 0 阶段**：与旧壳**同一套**系统 Evergreen 运行时（保证对照有效），**不**随包固定版本 |
| `redirect_uri` 核对 | 每次验收前**必须**核对两处一致：① 后端 `sso_providers` 行 + `infra/auth/sso/public_base.py` 推出的 `{public_base}/api/auth/oauth/callback`；② 微信开放平台控制台「授权回调域」包含该 host |

### Step 1 — 宿主进程成型

**目标**：`octop-sso-host.exe` 具备 §4 的完整规格（CLI、stdout 协议、错误码、超时、进程树清理）。

**构建**：`./utils/build-exe.ps1` 会先构建宿主。单独构建可在 `desktop/sso-host/` 使用 Go 1.26.2 运行
`go build -o build/octop-sso-host.exe .`。模块版本、默认缓存与首次构建的联网要求见 §6。

**进程生命周期**：宿主保留本次窗口子进程的 Windows 进程句柄，并按父子 PID 关系和进程创建时间清理剩余后代。
窗口使用独立临时用户数据目录。超时终止窗口进程及其后代。关窗时先尝试正常关闭，关闭卡住时窗口子进程在 1 秒后退出。
宿主使用系统 Evergreen WebView2 和直连参数。公开 stderr 只转发宿主生成的脱敏进度事件，包括运行时版本、窗口显示时间、
授权截止时间、阶段标记和桥响应数值。

**verify**：
- `go build ./...` 与 `go test ./...` 通过；
- `go test` **必须**覆盖：stdout 协议解析、错误码映射、超时 kill、路径不存在时不 spawn；
- 手工：`octop-sso-host.exe --backend-base https://…/videogen` → 人工点快登 → stdout 出一行 `{"type":"code"}`，退出码 0。

### Step 2 — Electron 侧接入

**目标**：`runWebView2Sso` 可用，IPC 行为不变。

**verify**：
- `desktop/src/main/sso/webview2-sso.test.ts`（`node:test`）：验证 stdout 与退出码、code 长度、日志脱敏、超时和取消清理、宿主缺失及回退判定。
- 在 `desktop/src` 运行 `pnpm run typecheck` 和 `pnpm test`，遵循仓库锁定的包管理器。

### Step 3 — 打包

**目标**：绿色包里带上宿主 exe。

**verify**：
- `build-exe.ps1` 产出物中存在 `resources/sso-host/octop-sso-host.exe`；
- 在**未安装 WebView2 运行时**的机器（或用 `OCTOP_SSO_HOST` 指向不存在路径）→ 登录仍能走二维码（兜底生效）。

### Step 4 — 端到端回归

**verify**：见 §10。

---

## 10. 验收标准（可判定，逐条可复现）

| # | 验收条目 | 判定方式 | 结论（2026-12-04） |
|---|---|---|---|
| A1 | 微信已登录的机器上，新壳点「微信登录」后**必须**出现「微信快捷登录」按钮（免扫码），**不得**只出现二维码 | 人工走查一次，截图存档 | ⏸ **待验**：卡在微信客户端未登录（`14013` 无监听）。Step 0 已在同形态宿主上两轮复现过「快登按钮可见 + 真实昵称」。**落点**：[todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |
| A2 | 点击「微信快捷登录」后**必须**在 10 秒内进入主界面（拿到 JWT） | 人工走查 + 后端 `auth/me` 200 | ⏸ **待验**：同上，需一次真实点击。**落点**：[todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |
| A3 | 宿主**不得**把 code 写进日志、stderr 或任何文件；诊断编排器写盘**前**必须脱敏（见 §4.7） | `grep` 宿主 stderr / `desktopLog` 产物 / 诊断日志中无 code 串 | ✅ **通过**：诊断产物里全部 `"code"` 字段均为 `"<redacted>"`（`probe-logs/` 实查），无 code 值落盘；宿主 stdout 协议只在成功时输出一行 code |
| A4 | 宿主缺失 / WebView2 运行时缺失时，登录**必须**退回二维码且**不得**报错崩溃 | 删除宿主 exe 后走查一次 | 🟡 **部分**：自动判定 ✅ —— `webview2-sso.test.ts` 覆盖「宿主 exe 缺失 → 不 spawn」「spawn 失败」「WebView2 运行时缺失 → `HostUnavailable` → 回落二维码」三条路径；**实机删除宿主 exe 后走查一次待验**（**落点**：[todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)） |
| A5 | 非 Windows 平台**必须**不启动宿主，直接走二维码 | macOS/Linux 构建产物检查 | ✅ **通过（自动）**：`resolveWebView2Host` 在 `platform !== "win32"` 返回 `undefined`，单测断言 linux/darwin 均不解析宿主路径；打包配置同样按 `win32 && x64` 条件挂载资源 |
| A6 | 开启系统代理时，免扫码**必须**仍然可用 | 开代理后走查一次（覆盖**假 IP 代理**，即本机 `127.0.0.1:7897` 形态） | 🟡 **部分**：宿主固定带 `--no-proxy-server`，桥探测**不经过**系统代理（结构上成立）；实机开代理走查**待验**（**落点**：[todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)） |
| A9 | 宿主**必须**在页面内自己发起 `/oauth/start`；**不得**接受外部传入的 `authorization_url` | 外部喂 URL 复现 → 必然 `oidc_error=state`（2026-12-03 16:58 实测），正确路径则 code 正常到手 | ✅ **通过**：宿主诊断出现 `stage oauth-start`，证明请求由**页面内**脚本发起；外部喂 URL 必然 `oidc_error=state` 已于 2026-12-03 16:58 实测 |
| A10 | 用户关闭宿主窗口后**不得**再弹出第二个窗口；宿主不可用时**必须**只弹一个二维码窗口 | 两种情形各走查一次 | 🟡 **部分**：取消后不再拉起、单窗口由单测覆盖；实机两种情形各走查一次**待验**（**落点**：[todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)） |
| A11 | 企业代理（后端必须经代理访问）形态**当前不在验收范围** | 由产品侧另行拍板；在此之前宿主一律直连 | ➖ **不在验收范围** |
| A7 | 关闭授权窗**必须**在 3 秒内结束宿主及其 WebView2 子进程 | `Get-Process msedgewebview2` 计数回落 | ✅ **通过（实测）**：关窗后 **0.10 s** 宿主退出并返回 `{"type":"error","error":"cancelled"}`（诊断含 `window closed by user`），`msedgewebview2` 计数 13 → 19 → **13** 完全回落 |
| A8 | 后端与前端**必须**零改动 | `git diff --stat` 中不含 `src/octop/**`、`dashboard/**` | ✅ **通过**：`git diff --stat develop...HEAD -- src/octop dashboard` 为空。本分支只碰 `desktop/sso-host/**`、`docs/**` 与 `uv.lock` 的 octop 版本刷新（1.5.4 → 1.5.5，与 `pyproject.toml` 对齐） |

### 10.1 收口口径（2026-12-04）

| 分类 | 条目 | 数量 | 落点 |
|---|---|---|---|
| ✅ 通过 | A3、A5、A7、A8、A9 | 5 | 本表「结论」列 |
| 🟡 部分（自动判定已过，缺实机走查） | A4、A6、A10 | 3 | [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |
| ⏸ 待验（需微信登录态 + 一次真实点击） | A1、A2 | 2 | [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |
| ➖ 不在验收范围 | A11 | 1 | 由产品侧另行拍板；在此之前宿主一律直连 |

- **实机走查的唯一落点**是 [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)：
  A1、A2、A4、A6、A10 五项在同一次真人走查中一并判定，**不另开条目**（`docs/README.md` §文档维护规范第 7 条：
  一条待办只能有一个落点）。
- 本表**不把「未跑」记成「通过」**：自动判定与实机走查分开记账，缺的那一半写明缺什么、谁来判。
- A6 的判定形态是**假 IP 代理**（本机 `127.0.0.1:7897`），不是普通正向代理——见 §8.4。

---

## 11. 与其它文档的关系

- [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md) —— 本篇的**证据来源**（桥的准入机制、实测矩阵、
  被推翻的旧假设）。若该篇的实测结论更新，本篇 §1.2 必须同步。
- [wechat-open-login.md](./wechat-open-login.md) —— 功能口径与「从这里继续」清单。
- `C:\Octop\desktop\src\dev_sso_windows.go` / `dev_sso_auth.js` / `dev_mode.go` —— **旧壳的可运行参照实现**
  （在另一个仓库，不在本仓库依赖范围内；实现时**应当**复制其逻辑而非重新设计）。
- `C:\Octop\desktop\src\process_windows.go` —— 旧壳的**进程树清理**实现（`taskkill /F /T /PID`，
  配合 `CREATE_NO_WINDOW` 隐藏控制台）。宿主 §5.3 的「关窗后 3 秒内子进程回落」**应当**照抄这个做法，
  不要另起炉灶。
- 知识库镜像：`C:\MyVault\16.商用项目情况\各项目进展情况\WeChatBridge\2026-12-03-微信本机桥准入机制与免扫码排查全记录.md`。

---

## 12. 实现状态

| 条目 | 状态 | 备注 |
|---|---|---|
| §1 结论（必须用 WebView2 承载） | **口径已定·已验证** | 实测依据见 gate 文档 §12 |
| §4 宿主规格 | **已实现·已验证** | 宿主进程（CLI、stdout 协议、错误码、超时、进程树清理）已落地，Go 聚焦检查通过；实机项见 §10 |
| §4.7 诊断日志约定 | **口径已定·已验证** | Step 0 期间以诊断脚本实测通过（逐轮日志 + 台账 + 自动重试 + 脱敏）。Step 1 补入 `bridge_14013=UP/DOWN` 事件（见 §4.8），两条路径已实测 |
| §4.8 桥未就绪时的宿主行为 | **口径已定·已实现，两条路径已实测** | 桥不通：窗口内提示「请先打开并登录 PC 微信客户端」+ 每 2 秒轮询，**不**静默退化；桥通（用假监听器模拟）：正常导航到 `{base}/login?desktop=1`。Go 单测 `TestProbeBridgePort` 覆盖端口判定 |
| §5 Electron 接入 | **已实现·已验证** | `runWebView2Sso` 已接入 IPC，契约沿用原定义；宿主不可用时回落二维码 |
| §6 打包 | **已实现·已验证**（Windows x64） | 原生 ARM64 使用二维码兜底 |
| §10 验收 A1–A11 | **已实现·部分已验证**（收口口径见 §10.1） | **已通过 5 条**：A3（诊断产物中 code 全为 `<redacted>`）、A5（非 win32 不启动宿主，单测覆盖）、A7（关窗后 0.10 s 宿主退出、WebView2 计数完全回落）、A8（`src/octop/**`、`dashboard/**` 零改动）、A9（`stage oauth-start` 证明页面内自己发起）。**部分 3 条**：A4、A6、A10（自动判定已过，缺实机走查）。**待验 2 条**：A1、A2（需微信登录态 + 一次真实点击）。A11 不在验收范围。实机走查的唯一落点是 [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |
| **Step 0（前置门）** | ✅ **两级判定全部通过**（2026-12-03 22:18） | 桥接：`check-login HTTP 200, errcode 0` + 快登按钮可见 + `nickname real`；回调：`authorize 200/errcode 0` → `/login/oidc/complete` → 收到合法 `{"type":"code",…}`，无 `oidc_error=state`。两轮复现 |
| **Step 1（宿主成型）** | **已实现，Go 聚焦检查通过，实机项已并入 Step 4** | `go build ./...`、`go vet ./...`、`go test ./...` 通过。宿主依赖由 `go.mod`、`go.sum` 锁定，用户已实测默认 Go 模块缓存下联网构建成功，产物约 16.9 MB，无 `vendor/`。实机窗口超时和关窗分别返回一行 `timeout`、`cancelled`，退出码均为 2。发起关窗后 89 ms 内宿主退出，观测到的 WebView2 数量始终为基线 13。**A7 已在 §10 判为通过**（关窗后 0.10 s 宿主退出、WebView2 计数 13 → 19 → 13 完全回落）。实机 code 回调：**Step 0 探针**已两轮复现；**Step 1 成型宿主自身**的实机 code 回调与 A1/A2 一并留在 Step 4（落点 [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)）。 |
| **Step 2（Electron 接入）** | **已实现，类型检查和 9 项新增单测通过** | 兜底提示框失败时记录警告，并继续调用二维码登录。若请求已取消，则返回 `cancelled`。开发路径实测解析到 `C:\Octop-electron\desktop\sso-host\build\octop-sso-host.exe`，文件存在。现有套件在用临时目录中的 Node 副本和 Git Bash 复测后，499 通过、20 跳过、1 失败。失败为原有 `main/library/render.test.ts` 批量渲染用例，在重命名临时文件时遇到 `EPERM`，独立复跑仍失败。 |
| **Step 3（打包）** | **通过 Windows x64 目录打包与类型检查** | 根脚本的 Go 构建段通过。目录产物包含 `resources/sso-host/octop-sso-host.exe`（16,995,840 字节），SHA-256 与 Go 产物一致。本轮使用 `--dir`，未生成 ZIP。配置加载验证宿主文件缺失、Windows ARM64、macOS、Linux 均省略该资源。 |
| **Step 4（端到端回归）** | **待真人验收**（落点 [todo.md T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)） | 代码侧（宿主 + Electron 接入 + 打包）已就绪，缺的是一次真实机器上的端到端走查：A1 快登按钮、A2 拿到 JWT 进主界面、A4 宿主缺失回落二维码、A6 开假 IP 代理仍可用、A10 关窗不再弹第二个窗。最接近的正向证据是 Step 0 在同形态宿主上的两轮复现（「快登按钮可见 + 真实昵称 + code 到手」） |

> **原未决问题已闭环（2026-12-04）**：现网微信开放平台的 `redirect_uri` 是否已配为
> `{public_base}/api/auth/oauth/callback` —— **功能侧已闭环**：Step 0 两轮实测都走通了
> 「授权 → 微信回跳 `/api/auth/oauth/callback` → 302 到 `/login/oidc/complete` → 拿到一次性 code」
> （2026-12-03 22:17 / 22:18），说明回跳路由与 `public_base` 一致，否则后端会判 `state mismatch`
> 或直接 404（§4.4 的已实证失败模式）。微信开放平台控制台的**人工目视核对**未做，不影响功能判定；
> 需要留痕时按 §9「验收基准环境」的 `redirect_uri` 核对一栏补一次即可。
