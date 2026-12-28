# 微信快登（Wails/WebView2 宿主）「很慢」定位 — 分阶段排查记录

> 类型：参考（诊断报告）
> 状态：活文档
> 最新核实：2026-12-06
> 关联：[wechat-webview2-sso-bridge.md](../../wechat-webview2-sso-bridge.md)（宿主实现，本篇是它的性能诊断）、
> [wechat-open-login.md](../../wechat-open-login.md)、[wechat-local-bridge-gate.md](../../wechat-local-bridge-gate.md)、
> [todo.md](../../todo.md) T-002（真人走查落点）
> 读者：接手排查的人 / 智能体。**每阶段独立可用**，中断后从 §1「阶段进度」继续。

---

## 0. 结论速览

**「很慢」不是一个原因，是三个独立的感觉点，各有各的来源：**

| 用户感觉 | 生产实测 | 真正来源 | 我方能否优化 |
|---|---|---|---|
| **P1** 点按钮后窗口空白一阵 | 6.9 s | **网络经过本机 fake-IP 代理**（直连 45–60 ms，经代理 1.5–4.9 s），不是 SPA 首屏 | 能（让 WebView2 真正直连） |
| **P2** 窗口有内容后，快登按钮迟迟不来 | 9.2 s | 微信页面自己探 6 个桥端口 + 渲染二维码，外加 **15 s 长轮询** `lp…/l/qrconnect` | 基本不能，只能给反馈 |
| **P3** 点了快登后等一会儿才进主界面 | 9.6 s | 串行 `/setup/status` → `/auth/me`，叠加 dev 模式抢 CPU | 能（前端并行） |

宿主自身（WebView2 初始化 0.05–0.55 s、桥端口探测 ≈0 ms）不是瓶颈。

> 这一版纠正了上一版的一处误读：**`navigation -> backend login page` 是空白页导航完成，
> 不是后端页加载完成**。因此「1.6 MB SPA 首屏」并不在拿 code 的关键路径上（CDP 实测
> `/oauth/start` 在后端文档创建后 50 ms 就发出），它不是 P1 的主因。

---

## 1. 阶段进度

| 阶段 | 内容 | 状态 | 落点 |
|---|---|---|---|
| 1 | 找日志、建时间线 | ✅ 完成 | §2 |
| 2 | 逐段量化（宿主 / 后端 / 微信 / 渲染） | ✅ 完成 | §3 |
| 3 | 受控复跑宿主、分离阶段 | ✅ 完成 | §3.2 |
| 4 | 根因判定与证据强弱 | ✅ 完成 | §4 |
| 5 | 改进方案（收益/成本排序） | ✅ 完成 | §5 |
| 6 | 验证改进（需一次真人点击） | ⏳ 待做 | §6（落点 [todo.md T-002](../../todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)） |

---

## 2. 阶段 1 — 日志在哪、时间线怎么建

### 2.1 日志位置（先记牢，否则会白找）

| 运行形态 | 日志路径 | 依据 |
|---|---|---|
| 开发（`pnpm dev` 起的 Electron） | 本机实际落在 `<repo>/logs/desktop.log`（`OCTOP_LOG_DIR` 一旦设了就写它） | `desktop/src/main/log/desktop-log.ts:21` |
| 绿色包 | `<exe目录>/data/logs/desktop/desktop.log` | `desktop/src/main/storage/app-data-dir.ts:71` `windowsGreenPaths()` |
| 便携自解压包 | `%TEMP%\<随机>\data\logs\desktop\desktop.log`，退出即消失 | 见 [run3-tls-blocker](run3-tls-blocker.md) |

⚠️ 诊断时**必须**设 `OCTOP_LOG_DIR`，否则绿色包/便携包跑完日志就没了。

本次实际用到的：

- `C:\Octop-electron\logs\desktop.2026-12-05.log` —— **一次完整的宿主登录成功**（生产形态，本篇主线证据）
- `C:\Octop-electron\logs\desktop.2026-12-03.log.gz` —— 旧 Electron 内嵌路径 `runDesktopSso`，仅作对照

### 2.2 一次成功登录的日志事件顺序

宿主写 stderr，`runWebView2Sso` 逐行转成 `[sso] WebView2 host: …` 落盘
（`desktop/src/main/sso/webview2-sso.ts:123`）：

```
[sso] WebView2 host spawn
[sso] WebView2 host: authorization deadline …
[sso] WebView2 host: WebView2 version …
[sso] WebView2 host: bridge_14013=UP
[sso] WebView2 host: navigation -> backend login page     ← 宿主开始导航到后台
[sso] WebView2 host: window shown …
[sso] WebView2 host: navigation ocbot.aixifs.com/videogen/login
[sso] WebView2 host: stage oauth-start
[sso] WebView2 host: stage navigate-authorize host=open.weixin.qq.com path=/connect/qrconnect
[sso] WebView2 host: navigation open.weixin.qq.com/connect/qrconnect
[sso] WebView2 host: check-login HTTP 0, errcode unavailable      ×N  ← 探失败的端口
[sso] WebView2 host: check-login HTTP 200, errcode 0                   ← 桥放行
[sso] WebView2 host: quick-login button visible (nickname real)
[sso] WebView2 host: authorize HTTP 200, errcode 0                     ← 用户点击
[sso] WebView2 host: navigation ocbot.aixifs.com/videogen/login/oidc/complete
[sso] WebView2 host exit: 0
```

渲染进程侧（`dashboard/src/utils/loginLog.ts`）：
`sso.start` → `sso.desktop.code` → `sso.token.set` → `guard.check.start` → `guard.status` → `guard.me.ok`。

### 2.3 生产日志完整时间线（相对 `sso.start`，秒）

```
  0.000  [renderer] [login] sso.start kind=wechat_open desktop=true
  0.520  [sso] WebView2 host spawn
  0.564  HOST authorization deadline
  0.595  HOST WebView2 version 158.0.4370.45
  0.596  HOST bridge_14013=UP
  1.264  HOST navigation -> backend login page      ← 开始导航
  1.272  HOST window shown                          ← 窗口已可见
  8.103  HOST navigation ocbot.aixifs.com/videogen/login   ← ★ 6.8 s 空白窗口
  8.104  HOST stage oauth-start
 10.224  HOST stage navigate-authorize              ← /oauth/start 2.1 s
 11.917  HOST navigation open.weixin.qq.com/connect/qrconnect
 14.076  HOST check-login HTTP 0 ×5
 17.308  HOST quick-login button visible (nickname real)   ← ★ 点按钮后 17.3 s
 17.309  HOST check-login HTTP 200, errcode 0
 24.024  HOST authorize HTTP 200, errcode 0          ← 用户点击
 27.132  HOST navigation .../login/oidc/complete
 27.275  [sso] WebView2 host exit: 0
 27.276  [renderer] [login] sso.desktop.code
 28.759  [renderer] [login] sso.token.set
 29.810  [renderer] [renderer] dashboard first paint in 965ms
 29.843  [renderer] [login] guard.check.start
 32.430  [renderer] [login] guard.status             ← /setup/status 2.6 s
 33.666  [renderer] [login] guard.me.ok              ← /auth/me 1.2 s
```

三段可独立攻击：**1.27→8.10（6.8 s 空白窗口）**、**8.10→10.22（2.1 s 取授权 URL）**、
**27.28→33.67（6.4 s 串行 bootstrap）**。

> `window shown` 与 `navigation ->` 的先后每轮会颠倒（两个回调并发，成因见 §4.2）。
> 判「有内容」一律以 `navigation …/login` 的时刻为准。

---

## 3. 阶段 2/3 — 逐段量化

### 3.1 后端 API 本身不慢（排除项）

本机 `curl --noproxy '*'` 打 `https://ocbot.aixifs.com/videogen`：

| 请求 | 实测 |
|---|---|
| `GET /login?desktop=1`（HTML 13 951 B） | TTFB **0.042–0.089 s** |
| `GET /manifest.json` | TTFB 0.039–0.071 s |
| `POST /api/auth/oauth/start` | 0.067–0.145 s |
| `GET /api/setup/status` | 0.047 s |
| `GET /api/auth/oauth/status` | 0.052 s |
| `GET /api/auth/ldap/status` | 0.050 s |

⇒ 日志里 `/oauth/start` 的 2.1 s、`/setup/status` 的 2.6 s、`/auth/me` 的 1.2 s
**都不是服务端处理时间**，是客户端侧（渲染/排队/主线程）造成的。

### 3.2 宿主的真实开销（go 复跑，每次全新临时 profile）

```
octop-sso-host.exe --backend-base https://ocbot.aixifs.com/videogen --timeout-seconds 8
```

四轮（秒，相对进程启动；不点击，靠按钮出现判定）：

```
run0  ver=0.07  bridge=0.07  navbackend=3.56  login=3.73  wx=4.29  btn=5.05
run1  ver=0.54  bridge=0.55  navbackend=1.81  login=1.97  wx=2.63  btn=3.25
run2  ver=0.52  bridge=0.52  navbackend=1.22  login=1.37  wx=2.27  btn=4.17
run3  ver=0.06  bridge=0.07  navbackend=0.50  login=0.65  wx=1.89  btn=4.79
```

另一组（`--timeout-seconds 10/12`）`btn` 落在 **1.7 / 3.9 / 4.6 / 6.2 s**。

- `ver`（WebView2 初始化）：**0.05–0.55 s**，不是瓶颈；
- `bridge`（探 14013，`bridge_windows.go:34` 先探主端口）：桥在时**≈0 ms**；
- `navbackend - bridge`（空白窗口期）：**0.4–3.5 s**，波动 8 倍。

### 3.3 白屏期（`bridge → login`）的构成 + CDP 实测

> [!warning] 对上一版的纠正（2026-12-06 第二轮实测）
> 上一版把第一节的 `navigation -> backend login page` 读成了「后台页面加载完成」，**这是错的**。
> 那个事件是**空白页**（`<!doctype html><title>Octop</title>`）导航完成，`main_windows.go` 的 `initialPage()` 附近。
> `navigation ocbot.aixifs.com/videogen/login` 才是后端文档创建（document-start 注入点）。
> 所以 `bridge → login` 的时长 = 空白页加载 + 后端首个文档到达，**不包含** SPA 的 1.6 MB JS 下载——
> 注入脚本在 document-start 就发出 `/oauth/start` 了，不等 SPA 起来。

**CDP 瀑布实测**（宿主开 `--remote-debugging-port`，从 `open.weixin.qq.com` 起算）：

```
  0.061 ->  0.111   452 B   ocbot…/api/auth/oauth/start        ← 实测 50 ms
  0.117 ->  0.404 17 821 B   open.weixin.qq.com/connect/qrconnect
  0.623 ->  0.817 47 057 B   open.weixin.qq.com/connect/qrcode/<uuid>   ← 二维码图
  0.651 -> FAIL             localhost.weixin.qq.com:14013/api/check-login   ← 桥没起
  0.751 -> 15.942   174 B   lp.open.weixin.qq.com/connect/l/qrconnect     ← ★ 长轮询 15 秒
```

⇒ **真正的「慢」是 `lp.open.weixin.qq.com/connect/l/qrconnect` 这个 15 秒长轮询**
（微信的扫码结果轮询通道）。它在快登失败、页面回落二维码后一直挂着，
和「快登按钮何时出现」是两条并行线。§4 会重新区分它们。

**关于 1.6 MB 首屏**（仍然记录，但它不在关键路径上）：

| 资源 | gzip 后 |
|---|---|
| `index.DVNEVP8m.js` | 808 KB |
| `vendor-antd.hP6SzFdz.js` | 646 KB |
| `vendor-react.CUk4X2B3.js` | 74 KB |
| `vendor-utils.C6xbrEUY.js` | 61 KB |
| `vendor-icons.BmFmjbxe.js` | 29 KB |
| **合计** | **≈1.62 MB**（解压 ≈4.5 MB） |

5 路并行下载实测 2.4–3.6 s（本机直连）。这部分**只影响 SPA 自己的首屏渲染**，
不影响宿主拿 code 的关键路径。

### 3.4 代理是最大的环境变量（重要）

同一时刻、同一 URL，本机 `curl` 对照：

| 路径 | `POST /api/auth/oauth/start` | `index.DVNEVP8m.js`(808 KB) |
|---|---|---|
| 直连（`--noproxy '*'`） | **45–61 ms** | 0.9–1.5 s |
| 经 clash `127.0.0.1:7897` | **1.55–4.86 s** | 3.0–3.7 s |

本机系统代理配置：`ProxyEnable=0`、`ProxyServer=127.0.0.1:7897`、Clash `tun.enable=false`、
DNS `enhanced-mode: fake-ip`、`fake-ip-range: 198.18.0.1/16`。

⇒ **代理开着时，同样的后端请求慢 30–80 倍**。生产日志里
`stage oauth-start → stage navigate-authorize` 花了 **2.1 s**（今天直连只要 0.1–0.4 s），
与「经代理 1.5–4.9 s」的量级完全吻合。**这是生产那轮慢的最强候选。**

宿主固定带 `--no-proxy-server`（已确认编译进 `build/octop-sso-host.exe` 与打包产物），
所以 WebView2 **不应**走系统代理。但 Windows 上 WebView2 的代理解析有多处来源
（IE 设置 / WinHTTP / WPAD / 环境变量），`--no-proxy-server` 是否覆盖**全部**来源，
本次未实测闭环（§4.5 H-P）。

### 3.5 拿 code → 进主界面（C 段，生产 6.4 s）

`dashboard/src/components/AuthGuard.tsx:66-130` 是**串行**的：

```
guard.check.start → GET /setup/status (2.6 s) → GET /auth/me (1.2 s)
```

再叠加 `sso.token.set`（token 写盘）、路由切换、`dashboard first paint in 965ms`。
两个接口服务端各 50 ms（§3.1），所以这 3.8 s 也全在客户端侧；生产那轮是 **dev 模式**
（`vite ready in 16931ms`、`first paint in 18490ms`），dev 服务器本身在抢 CPU。

---

## 4. 阶段 4 — 根因判定

> [!note] 先把「慢」拆成三个互相独立的用户感知点
>
> | # | 用户感知 | 起止 | 生产实测 | 真正来源 |
> |---|---|---|---|---|
> | P1 | 点按钮后，窗口空白一段时间 | `window shown` → 后端 `/login` 文档创建 | **6.9 s** | 见 §4.1（代理 / 网络） |
> | P2 | 窗口有内容后，快登按钮迟迟不出现 | 后端文档创建 → `quick-login button visible` | **9.2 s** | 见 §4.2（探桥 + 二维码渲染） |
> | P3 | 点了快登后，等一会儿才进主界面 | `authorize` → `guard.me.ok` | **9.6 s** | 见 §4.3（点击往返 + 串行 bootstrap） |
>
> P1/P2/P3 可以分别优化，改动面完全不同。上一版把它们混成了一句话，这是不准的。

### 4.1 P1「窗口空白」：环境网络/代理，不是 SPA 首屏

今天反复复跑宿主，`setURL → 后端文档创建` 只有 **0.1–0.7 s**（8 核满负载时 0.6–0.9 s）；
生产那轮是 **6.8 s**。唯一显著的环境差异是**生产时系统代理在生效**：

- 直连 `/oauth/start` 45–61 ms，经 clash 7897 **1.55–4.86 s**（§3.4）；
- 生产日志 `oauth-start → navigate-authorize` = **2.1 s**，与经代理量级吻合。

⇒ **P1 的主因是「网络请求经过了本机 fake-IP 代理」**，而不是 SPA 首屏。

**决定性对照实验（2026-12-06，同一宿主二进制，仅切换 WebView2 的代理参数）**，
每组 6 轮，测「空白页导航完成 → 后端文档创建」：

| WebView2 代理参数 | 后端文档到达耗时 | 中位数 | 最大 |
|---|---|---|---|
| `--proxy-server=http://127.0.0.1:7897`（强制走代理） | 1.57 / 4.11 / 1.21 / 1.65 / 1.28 s | **1.57 s** | **4.11 s** |
| `--no-proxy-server`（强制直连，**= 当前实现**） | 0.56 / 0.41 / 0.71 / 0.21 / 0.88 / 0.09 s | **0.49 s** | 0.88 s |

⇒ **代理让这一段慢 3–8 倍**。当前实现已经带 `--no-proxy-server`，所以宿主本身**已经规避了主因**；
生产那轮 6.8 s 需要另行解释（见 §4.5 H-Q）。

### 4.2 P2「快登按钮不出现」：微信侧探桥 + 二维码渲染，非我方代码

生产日志：后端文档创建 8.10 s → 按钮可见 17.31 s（9.2 s）。CDP 瀑布显示这段时间依次发生：

1. `POST /api/check-login` 并发探 6 个端口，失败的那些要等超时；
2. `GET /connect/qrcode/<uuid>` 拉二维码图（47 KB，0.2 s）；
3. `GET lp.open.weixin.qq.com/connect/l/qrconnect` **长轮询 15 秒**（扫码结果通道）。

`check-login` 与 `l/qrconnect` 都是**微信页面自己发的**，我方 `auth.js` 只旁路观察、不控制。
⇒ 这段能做的只有**给用户明确反馈**（方案 C），压时间不在我方控制范围内。

### 4.3 P3「点击后进主界面」：**主 session 的 API 请求也走系统代理**

**新证据（2026-12-06 第三轮）**：同一时段、同一后端，`curl` 直连 vs 经 clash `127.0.0.1:7897`：

| 接口 | 直连 | 经代理 | 倍数 |
|---|---|---|---|
| `GET /api/setup/status` | 41–103 ms | **1.51–2.01 s** | ~20× |
| `GET /api/auth/oauth/status` | 45–56 ms | **1.58–1.86 s** | ~30× |
| `GET /api/auth/me` | 115–214 ms | **1.53–1.83 s** | ~10× |
| `POST /api/auth/oauth/start` | 45–61 ms | 1.55–4.86 s | 30–80× |

**这解释了 P3 的生产 2.6 + 1.2 s**：渲染进程的 API 全部经 `octop://app/api/...`
→ 主进程 `protocol.handle("octop")` → `net.fetch(target)`（`desktop/src/main/index.ts:511-524`）。
`net.fetch` 走 Chromium 网络栈 + 默认 session，**默认继承系统代理**；
代码里只有 SSO 独立窗口调用了 `setProxy({mode:"direct"})`（`desktop/src/main/sso/desktop-sso.ts:109`），
**主 session 没有任何代理绕过**。串行两个请求 × 1.5–2 s ≈ 3–4 s，与生产吻合。

⇒ P3 不只是「串行」，主因是**每个请求都被代理拖慢 1.5–2 秒**。
⇒ 优化点因此在 **desktop 主进程**（给主 session 后端做代理绕过），前端并行只算次要收益。

### 4.4 已证伪 / 已排除

| 假设 | 证据 | 结论 |
|---|---|---|
| 「必须先渲染整站 SPA 才能拿 state cookie」 | 裸 HTTP `POST /oauth/start` 即下发 cookie；带 cookie 回跳得 `oidc_error=exchange`，不带 cookie 得 `oidc_error=state` | **证伪**；但仍**不需要**改成轻量页，因为首屏 JS 不在关键路径（§3.3） |
| Wails v3.1.0 初始化慢 | 实测 0.05–0.55 s | 排除 |
| 本机桥 TLS 慢 | tcp 0.02–0.03 s、tls 0.15–0.21 s、200 OK | 排除 |
| CPU 负载导致 P1 | 8 核 burn 下只到 0.6–0.9 s | 放大有限，非主因 |

### 4.5 未闭环（需真机 / 特定环境）

| # | 待验 | 怎么闭环 |
|---|---|---|
| H-P | ~~宿主 `--no-proxy-server` 是否让 WebView2 完全直连~~ | ✅ **已闭环**：强制代理 1.57 s（中位）vs 直连 0.49 s，参数确实生效 |
| H-Q | 生产 6.8 s 是否可由代理配置完全解释 | **部分**：代理可解释 1.5–4.1 s，还差 ~2.7 s。生产那轮在 dev 模式（vite 抢 CPU），且 Windows 上 IE/WinHTTP/WPAD 三个代理来源中只要有一个泄漏就会命中代理。需在 `ProxyEnable=1` 的真实生产机上复测 |
| H-R | `lp…/l/qrconnect` 15 s 长轮询是否会阻塞快登按钮出现 | 需微信登录态 + 一次真实点击，按 §2.3 建时间线 |

### 4.6 补充：宿主启动链路本身

`supervise()` 先 `exec.Command` 起 worker 子进程，再通过 stdin gate 单字节放行
（`supervisor_windows.go:86-125`），worker 才 `application.New()` 建 WebView2。
worker + WebView2 初始化合计 **0.05–0.55 s**，可忽略；但窗口是「先建空白页并显示、再 SetURL」，
所以空白观感是结构性的（P1 的放大器，不是根因）。

---

## 5. 阶段 5 — 改进方案（按 收益/成本 排序）

> [!important] 关键约束已实测放宽（2026-12-06）——**不是待确认，是已证实**
> state cookie 的 `Path` 是 `{base}/api/auth`（实测响应头：`Path=/videogen/api/auth`），
> 后端只校验 **cookie 与 query 里的 state 是否相等**，**与发起页是不是 SPA 无关**。实测对照：
>
> | 请求 | 结果 |
> |---|---|
> | `POST /api/auth/oauth/start`（裸 HTTP，不带任何页面上下文） | 200 + `Set-Cookie: octop_sso_state=…; Path=/videogen/api/auth` |
> | `GET /api/auth/oauth/callback?code=…&state=…` **带**该 cookie | 302 → `oidc_error=exchange`（假 code 才失败，**state 已通过**） |
> | 同上，**不带** cookie | 302 → `oidc_error=state` |
> | 同上，**带错误** cookie | 302 → `oidc_error=state` |
>
> ⇒ 「必须先渲染整个 SPA 登录页」**是当前实现的选择，不是协议要求**。
> 方案 A 的收益因此是确定的（见 §5.1），剩下的只是产品是否放行新增一个轻量同源页。

### 方案 A（收益最大）：宿主不再加载 SPA，只加载一个同源骨架页

| 项 | 内容 |
|---|---|
| 做法 | 宿主改导航到后台一个**极小同源页**（例如 `{base}/sso-bootstrap`，只有几十行 HTML/JS），在该页内 fetch `/api/auth/oauth/start` 拿 cookie，再 `location.replace(授权 URL)` |
| 收益 | 去掉 1.6 MB JS 与 React 挂载；空白窗口期从 **0.4–6.8 s → ≈0.1–0.3 s**（只剩同源空页 + 1 个 50 ms 请求） |
| 依据 | §5 顶部对照实验：后端只比对 cookie 与 state，不需要 SPA |
| 成本 | 1 处后端改动（新增静态页或路由）+ `auth.js` 改起始 URL。**超出原定「后端零改动」边界，需产品放行** |
| 风险 | 需确认该页在 `base_path` 下可访问且未登录可请求；**不改变 OAuth 契约**（§7 仍不变） |

> 若产品仍坚持「后端零改动」：退而求其次，找**现有**任一轻量同源页做引导页，
> 但必须验证它在未登录状态下可访问、且允许执行 `fetch`（当前 `/login` 会拉整站，不可用）。

### 方案 B（零后端改动，收益中）：窗口先隐藏，首个业务页加载完再显示

| 项 | 内容 |
|---|---|
| 做法 | `WebviewWindowOptions{Hidden: true}`；在回调里 `SetURL` 到目标页，等**那个**导航完成再 `window.Show()` |
| 收益 | 消灭「弹出来却空白」的观感；但**总时长不变**——用户改为「按钮转圈」的等待 |
| 成本 | 改 `main_windows.go` 几行；无协议影响。注意 Wails 的 `Hidden` 窗口在**首次 `NavigationCompleted`** 分支里会 `chromium.Hide()` → `chromium.Show()` 硬切一次（Wails v3.1.0 `webview_window_windows.go` 的首屏分支，约 2926–2938 行），显示后需确认内容正常 |
| 风险 | 若网络慢，按钮转圈可能被误判为「坏了」，需配合超时提示 |

> **2026-12-06 复核结论**：方案 B **技术上可行**（`Hidden: true` 时窗口创建就不带 `WS_VISIBLE`，不会闪白；隐藏期间 WebView2 仍在跑，导航与注入脚本不受影响），但**坑比本文原先写的多**，且与方案 C 收益重叠：
> ① 「首个 `NavigationCompleted`」不等于「后端文档到达」——Wails 在每次 `SetURL` 后都会重置并重放首屏分支，需要另找信号（如 `WebViewDidCommitNavigation`）；
> ② `Show()` 有 **3 秒兜底超时**，实现不严谨会变成「藏 3 秒后照样白屏」；
> ③ 诊断口径 `window shown` 会后移；
> ④ 用户在等待期只会看到一个转圈的按钮（Electron 侧没有独立窗口），**观感可能更差**。
> ⇒ **结论：只做方案 C（占位页），不做方案 B**；B 留到「宿主预热常驻」时一并处理。

### 方案 C（零后端改动，收益中）：保留骨架空白页，但在窗口里先画「正在发起微信登录…」

| 项 | 内容 |
|---|---|
| 做法 | 把 `bridgeWaitingPage` 的样式复用成「正在连接…」页，**立刻显示**，导航到后台前不换成空白 |
| 收益 | 用户至少知道在做事；崩溃/卡死更容易归因 |
| 成本 | 极低（纯宿主） |
| 风险 | 无 |

### 方案 D（零后端改动，收益小-中）：并行 / 跳过拒绝端口的探测

- 本机桥已在 `14013` 上（`bridge_14013=UP`），但微信页面自己仍顺序探 6 个端口，
  其中 5 个失败要等超时（§3.4 实测 0.6–1.8 s）。
- 我方**无法**改微信页面；但可以在 `--host-resolver-rules` 之外再加
  「把其余 5 个端口 map 到已监听端口」这类 trick——**未验证，风险高**（微信可能校验端口），
  **不建议**。
- 现实做法：接受这段，把它算进「授权页准备了 N 秒」。

### 方案 E（后端/前端，收益中）：渲染侧 bootstrap 并行

- `AuthGuard.tsx` 里 `/setup/status` → `/auth/me` 串行（§3.5，生产 2.6 + 1.2 s）。
- 有 token 时可以直接 `auth.me()` 并在失败时再探 `/setup/status`，省 2.6 s 的一次串行。
- 属 `dashboard/` 改动；按部署边界，后端环境**不构建前端**，需在前端环境另行实施。

### 方案 F（构建侧，收益中，需发布）：拆分首屏

- `vite.config.ts:351-360` 当前把 antd 全量打进 `vendor-antd`（646 KB gzip）。
  登录页只用 Button/Checkbox/message，可做路由级按需加载，首屏 JS 有望压到 ≈300 KB 以下。
- 属 `dashboard/` + 发布流程，非本次诊断范围。

### 不建议

- 砍掉「页面内发起 `/oauth/start`」这条约束（会直接触发 `oidc_error=state`，已被 2026-12-03 实测证伪）。
- 在客户端重试或缓存授权的 state（state 与 cookie 一对一，重放会导致 mismatch）。

---

## 6. 阶段 6 — 验证计划（待做）

| 验证项 | 命令 / 操作 | 通过判据 |
|---|---|---|
| A 方案落地前基线 | §3.2 的 go 复跑脚本，记 5 轮 `navbackend/login/btn` | 建立可比基线（本文已有 4 轮） |
| B/C 方案 | 同脚本，观察 `window shown` 与 `navigation` 是否只出现「有内容的窗口」 | 无「先弹出空白后补内容」 |
| A 方案 | 同上，且 `navbackend - bridge < 0.4 s` | 空白窗口期 < 0.4 s |
| 端到端 | 真人点一次「微信快捷登录」，按 §2.3 建时间线 | A′ 总耗时相较 17.3 s 明显下降；A1/A2 判定见 [todo.md T-002](../../todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) |

> 验证时的硬性纪律（沿用 [wechat-webview2-sso-bridge.md](../../wechat-webview2-sso-bridge.md) §4.7）：
> 日志里 code 一律 `<redacted>`；只记 host + path，不记 query/fragment。

---

## 7. 复现环境速查

```
微信：Weixin.exe 在运行，Get-NetTCPConnection → 127.0.0.1:14013 Listen
WebView2：158.0.4370.61（2026-12-06 本机）
宿主：desktop/sso-host/build/octop-sso-host.exe（Wails v3.1.0 / Go 1.26.2）
后端：https://ocbot.aixifs.com/videogen
诊断一律加：--noproxy '*'（curl）或先确认 HTTP_PROXY 为空
```

> 一个易踩的坑：curl 在这个微信桥上走 Windows schannel 会失败
> （`schannel: failed to receive handshake`），必须用 Python/OpenSSL 或带 OpenSSL 的 curl 测桥。