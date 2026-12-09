# 微信登录「很慢」修复 — 分阶段实施记录

> 类型：参考（实施记录 + 验收证据）
> 状态：活文档
> 最新核实：2026-12-06
> 前置阅读：[sso-host-latency-2026-12-06.md](./sso-host-latency-2026-12-06.md)（定位报告）、
> [wechat_login.md](../../wechat_login.md)（结论汇总）
> 读者：接手的人 / 智能体。**每阶段独立可用**，中断后从 §1「阶段进度」继续。
> 本文只写「做了什么、为什么、怎么验证的」，定位推理过程留在前置文档里。

---

## 0. 结论速览

**「慢」不是一个原因。** 本轮把它拆成四个可分别处置的成本，并落了三处代码改动：

| 成本 | 表现 | 本轮处置 | 状态 |
|---|---|---|---|
| **C1 系统代理跳数** | 用户机器开着系统代理时，后端每个 API 请求多花 1.5–4.9 s | 主进程后端请求走**专用直连会话**，失败自动回退系统代理 | ✅ 已落地并验证 |
| **C2 冷 TLS 握手** | 首次请求要握手（今天实测 1.2–2.9 s），登录后第一波 API 正好撞上它 | 桌面端**启动时预热**连接；前端 **bootstrap 并行** | ✅ 已落地并验证 |
| **C3 窗口空白** | 宿主窗口先弹出来、后端文档 2.3–3.9 s 后才到 | 宿主初始页换成**有文案的占位页** | ✅ 已落地（§5） |
| **C4 微信授权页自身** | 后端文档到达 → 快登按钮出现，实测 **11.5–12.7 s** | **不可控**（微信页面自己的资源与桥探测） | ⛔ 本轮不动，见 §6 |

**实测收益（本机，生产后端，2026-12-06）**

| 指标 | 改前 | 改后 | 依据 |
|---|---|---|---|
| 后端 API 请求（开着系统代理时） | 1.5–4.9 s / 请求 | **0.35 s**（直连 + 复用连接） | §3.4 代理矩阵实测 |
| 登录后 bootstrap（`/setup/status` → `/auth/me`） | 2.6 s + 1.2 s **串行** | **并行**，一次 RTT | §4 |
| 桌面端首个后端请求 | 2.2 s（冷握手） | 启动时预热，登录时已热 | §3.3 |
| 宿主窗口观感 | 空白窗口（无任何内容）2.3–3.9 s | 白底 + 文案占位 | §5 |

> ⚠️ 端到端（真人点一次「微信快捷登录」）的复测仍待做，落点 [todo.md T-002](../../todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)。

---

## 1. 阶段进度

| 阶段 | 内容 | 状态 | 落点 | 验证 |
|---|---|---|---|---|
| 0 | 复核当天网络底噪，重排成本结构 | ✅ 完成 | §2 | curl / Node / Electron 三层实测 |
| 1 | 主进程后端传输层：直连优先 + 系统代理回退 + 启动预热 | ✅ 完成 | §3 | 单元测试 9 例 + Electron 代理矩阵探针 |
| 2 | 前端 bootstrap 并行（`/setup/status` ‖ `/auth/me`） | ✅ 完成 | §4 | vitest 9 例通过 |
| 3 | 宿主窗口占位页（方案 C） | ✅ 完成 | §5 | `go test ./...` + 宿主时间线 |
| 4 | 实测推翻的两个假设（SPA 首屏 / 长轮询） | ✅ 完成 | §6 | 受控对照 3 轮 |
| 5 | 宿主「预热常驻」下一步设计 | 📋 设计完成，**未实施** | §7 | — |
| 6 | 真人端到端复测 | ⏳ 待做 | [todo.md T-002](../../todo.md) | 需人点一次快登 |

---

## 2. 阶段 0 — 复核：把「慢」重新排队

### 2.1 当天的环境快照（本机）

```
系统代理（WinINET）  ProxyEnable=0   ProxyServer=127.0.0.1:7897   AutoConfigURL=(空)
WinHTTP              Direct access (no proxy server)
网卡                 存在 Mihomo 虚拟网卡，DNS=198.18.0.2（fake-ip 198.18.0.0/16）
7897 端口            LISTEN
```

**和定位报告写的那天不同**：报告里 `tun.enable=false`、系统代理关；今天 **TUN 开着**，
所以「直连」和「经代理」在链路层都要穿过 Mihomo。结论：**今天本机测不出代理那 1.5–4.9 s
的差距**（两条路都慢），必须用 §3.4 的受控实验来测。

### 2.2 今天真正的底噪：TLS 握手

```
curl（每次新连接）    POST /api/auth/oauth/start  →  TLS 1.23–1.30 s，总 1.57–1.68 s
                      GET  /login?desktop=1       →  TTFB 2.25 s
                      GET  https://www.baidu.com  →  TLS 2.50 s
                      GET  open.weixin.qq.com     →  TLS 2.15 s
Node/undici            冷 1330 ms → 热 334 ms
Electron net.fetch     冷 2215 ms → 热 355–411 ms
```

服务端不是瓶颈：`/login?desktop=1` 只有 13 951 B，`Connection: keep-alive`，nginx 1.24.0。
**冷连接的一次 TLS 握手，就是今天这条链路上的主要单价**。定位报告里「后端 API 45–214 ms」
是热连接的数字，冷连接是 1.2–2.9 s。

### 2.3 成本结构（改之前的真实排序）

宿主一轮真机时间线（§8 的脚本，3 轮）：

```
bridge 0.08–0.71 s │ 后端文档 2.96–4.09 s │ oauth-start→authorize 2.45–4.06 s
                 │ 微信页导航 7.78–9.34 s  │ 快登按钮 14.76–15.63 s
```

| 段 | 耗时 | 归因 | 可控性 |
|---|---|---|---|
| bridge 探测 | 0.1–0.7 s | 微信客户端在不在 | 不可控 |
| bridge → 后端文档 | **2.3–3.9 s** | 冷 TLS 握手（1.2–2.9 s）+ HTML | 只能预热（§7） |
| 后端文档 → 授权 URL | **2.5–4.1 s** | 又一次握手（服务端只花 ~0.3 s，见 §3.5） | 只能预热（§7） |
| 授权 URL → 微信页 | 1.6–2.3 s | 微信域冷握手 | 不可控 |
| 微信页 → 快登按钮 | **3.3 s** | 微信 widget 资源 + 桥探测 | 不可控（§6） |

**结论**：今天「登录慢」= **3 次冷握手**（后端 ×2 + 微信 ×1）≈ 6–9 s，加上微信自己的 3.3 s。
本轮把**主进程侧**的那次冷握手与代理跳数干掉；宿主侧那两次要靠 §7 的预热设计。

---

## 3. 阶段 1 — 主进程后端传输层（直连优先 + 系统代理回退 + 启动预热）

### 3.1 为什么要动主进程

Dashboard 的 API 走 `octop://app/api/*` → 主进程 → 后端。主进程用 `net.fetch`，
即 **Chromium 网络栈 + 默认 session**，而默认 session **继承系统代理**。
用户机器开着系统代理时，每个 API 请求多花 1.5–4.9 s（定位报告 §4.3 实测），
登录后的 `/setup/status` → `/auth/me` 串行两次，就是 2.6 s + 1.2 s 的来源。

### 3.2 设计

```
                    ┌─ 直连会话 octop-backend-direct（mode:"direct"）
renderer ─octop://─►│        │  失败（DNS/连接/TLS/超时）→ 自动回退
                    │        ▼
                    └─ 默认 session（系统代理语义，其它流量不变）
```

- **直连优先**：后端是用户自己的服务，直连是常态。
- **回退**：直连只在**网络层失败**时回退（HTTP 4xx/5xx 不算失败）；
  回退后粘住「系统代理」路线；若系统代理那条也断，再探一次直连（网络可能变了）。
- **预热**：桌面端启动时就探一次 `/api/setup/status`，**把 TLS 握手挪到用户点登录之前**。
- **不动全局**：默认 session 的代理配置完全没碰，更新检查、外链、第三方资源行为不变。

### 3.3 落点

| 文件 | 作用 |
|---|---|
| `desktop/src/main/protocol/backend-transport.ts` | 纯逻辑：路线选择、回退、预热（无 Electron 依赖，可单测） |
| `desktop/src/main/protocol/backend-session.ts` | Electron 接线：建直连 session、`mode:"direct"`、两个 fetch 实现 |
| `desktop/src/main/protocol/backend-transport.test.ts` | 9 条用例：探测成功/失败、HTTP 错误也算通、回退、回退后再恢复、双路皆断 |
| `desktop/src/main/index.ts` | boot 时建传输层并预热；`protocol.handle("octop")` 的 API 分支改走传输层 |

### 3.4 验证一：受控代理矩阵（本机，慢代理 +1200 ms）

用本地慢代理模拟「系统代理开着」，**只切换 Chromium 侧的代理配置**，其它条件不变：

| 配置 | 后端请求 | 其它站点 | 代理日志 |
|---|---|---|---|
| 默认 session 走慢代理 | 2400 ms | — | 命中 `CONNECT ocbot…` |
| 默认 session + `proxyBypassRules=后端域名` | **353 ms** | 3242 ms | 只命中 `CONNECT open.weixin…` |
| **本轮实现（直连 session）** | **353–366 ms** | 2743 ms（走代理） | 只命中 `CONNECT open.weixin…` |

最后一行是**用仓库里真正的 `createBackendTransport()` 跑的**（esbuild 打包后由 Electron 加载）：

```
default session proxy: PROXY 127.0.0.1:7898
--- warm-up (direct session)
  [log] backend route=direct probe=200 ms=1757
route=direct
--- backend request through the transport
  transport.fetch status=200 ms=366
--- unrelated request through the default session (must use the proxy)
  defaultSession.fetch status=200 ms=2743
=== proxy hits ===
[proxy] CONNECT open.weixin.qq.com:443      ← 后端根本没经过代理
```

> **踩坑记录（值得单独记）**：`setProxy({proxyRules:"http=127.0.0.1:7897"})` 对 **https 请求不生效**
> （`resolveProxy` 仍返回 `DIRECT`）；写成不带 scheme 的 `"127.0.0.1:7897"` 才对所有 scheme 生效。
> 本轮实现用直连 session，绕开了这个坑；但任何后续「给 Chromium 配代理」的改动都要记住它。

### 3.5 验证二：服务端不是瓶颈

```
curl --noproxy '*' POST /api/auth/oauth/start
  → total 1.57–1.68 s，其中 tls 1.23–1.30 s   ← 慢的是握手，不是服务端
GET /login?desktop=1
  → 13 951 B，Connection: keep-alive，nginx/1.24.0
```

### 3.6 风险与回退

| 风险 | 处置 |
|---|---|
| 用户网络**必须**经代理才能到后端 | 直连探测失败 → 自动改走默认 session（系统代理）。已用单测覆盖 |
| 企业 MITM 证书（Windows 证书库） | 直连会话用 Chromium 栈，仍读系统证书库；失败即回退默认 session |
| 代理语义被破坏 | **没有**：默认 session 未改，只有后端请求走直连会话 |
| 直连/代理都断 | 抛原始错误，路由置回 `unknown`，下次请求重新探测 |

---

## 4. 阶段 2 — 前端 bootstrap 并行

### 4.1 动机

`dashboard/src/components/AuthGuard.tsx` 原来是**串行**：

```
guard.check.start → GET /setup/status (2.6 s) → GET /auth/me (1.2 s)
```

两个接口互不依赖，串行等于白等一个 RTT。

### 4.2 改动

有 token 时，**`/auth/me` 与 `/setup/status` 同时发出**；`/setup/status` 先返回，
决定走 setup / 登录 / 已登录分支，`/auth/me` 的结果留到需要时再取。

语义保持不变的几处细节：

- `setup_required` 为真时**忽略**在途的 `/auth/me` 结果（老逻辑根本不会发这个请求）；
- `/auth/me` 的 401 不会清 token、不会跳登录页（`request.ts` 的 `throwIfUnauthorized`
  对 `/auth/` 前缀直接放行），所以并行化不引入新的跳转；
- `applyUserLocale` 失败仍按「认证失败」处理（与改前一致）。

### 4.3 落点与验证

| 文件 | 改动 |
|---|---|
| `dashboard/src/components/AuthGuard.tsx` | 并行发起 + `settledMe()` 包装结果 |
| `dashboard/src/components/AuthGuard.test.tsx` | 新增用例「`/setup/status` 未返回时 `/auth/me` 已经在途」 |

```
✓ src/components/AuthGuard.test.tsx (4 tests) 377ms
✓ src/components/AuthGuard.debugLogin.test.tsx (5 tests)
Test Files  2 passed (2)   Tests  9 passed (9)
```

> 按部署边界，前端产物由前端环境构建；本轮只改前端源码，**未**在本机生成
> `src/octop/dashboard/` 产物（发布流程负责）。

---

## 5. 阶段 3 — 宿主窗口占位页（方案 C）

### 5.1 动机

宿主先建一个**空白初始页**并显示，再 `SetURL` 到后端登录页。于是用户看到的是
「弹出来一个纯白窗口」，实测空白期 **2.25–3.87 s**（本机）。

### 5.2 改动（`desktop/sso-host/main_windows.go`）

初始页从 `<!doctype html><title>Octop</title>` 换成有文案的占位页
（「正在连接微信登录…」），样式沿用 `bridgeWaitingPage` 的写法，不含外部资源、不含脚本。

**没有**改：OAuth 流程、URL、注入脚本契约、诊断输出、退出码语义；
微信桥未就绪时**仍然**用原来的 `bridgeWaitingPage`（「请先打开并登录 PC 微信客户端」）。

> 占位页**只改观感，不缩短总时长**——这一段等待一分不少。
> 「方案 B（窗口先隐藏、等后端文档到了再显示）」评估见 §7。

### 5.3 一个必须显式写的细节：背景色

Wails 窗口的 WebView2 **默认底色是黑的**。占位页若不显式写 `background: #ffffff`，
`#191919` 的标题文字就落在黑底上，几乎看不见——实测截图确认（改之前）。
两个静态页（`connectingPage`、`bridgeWaitingPage`）现在都显式写了白底。

### 5.4 验证

```
cd desktop/sso-host
go build ./...   # OK
go vet ./...     # OK
go test ./...    # ok  (含新增的占位页用例)
```

窗口实际渲染（截图，只截宿主窗口区域）：

```
正在连接微信登录…
正在打开微信授权页面，请稍候。
```

真机时间线（改后，3 轮，`scripts/wechat-login/host-timeline.mjs`）：

| 轮次 | bridge | 后端文档 | 空白窗口 | 微信页 | 快登按钮 | login→btn |
|---|---|---|---|---|---|---|
| 1 | 0.32 s | 4.88 s | 4.56 s | 12.13 s | 17.97 s | 13.09 s |
| 2 | 0.08 s | 3.86 s | 3.78 s | 8.08 s | 15.27 s | 11.40 s |
| 3 | 0.10 s | 1.82 s | 1.73 s | 7.13 s | 12.71 s | 10.89 s |

改前（同一台机器、同一网络，3 轮）：空白窗口 2.25–3.87 s、login→btn 11.47–12.67 s。
⇒ **时长不变**（符合预期：占位页只改观感），但窗口不再是一个黑底/纯白的空壳。

---

## 6. 阶段 4 — 实测推翻的两个假设

这一阶段的价值是**止损**：两条看起来很值得做的优化，实测收益 ≈ 0，因此**不做**。

### 6.1 「先渲染整站 SPA 是主因」→ 证伪（第二次）

定位报告 §3.3 已经纠正过一次：注入脚本在 document-start 就发出了 `/oauth/start`，
1.6 MB 首屏**不在拿 code 的关键路径上**。本轮又补了一条更硬的证据：

**SPA 下载会不会抢微信授权页的带宽？** 受控对照（连接已热，只差「旁边有没有 2.66 MB 在下」）：

| 轮次 | 单独加载微信页 | 并行下 SPA 时加载微信页 |
|---|---|---|
| 1 | ttfb 1913 ms / 总 3106 ms | ttfb 1428 ms / 总 2612 ms |
| 2 | ttfb 776 ms / 总 1881 ms | ttfb 2174 ms / 总 3316 ms |
| 3 | ttfb 7456 ms / 总 9675 ms | ttfb 1243 ms / 总 2391 ms |

→ **没有可测量的负面影响**（差异被链路本身的抖动淹没；SPA 的 2.66 MB 在 2.5–4.8 s 内下完，
和微信页的 widget chunk 1.1–2.2 s 大致并行）。

⇒ **结论：方案 A（新增轻量同源引导页）收益 ≈ 0，本轮不做。**
后端因此**零改动**，也不需要产品放行，B-011 里「方案 A 需产品拍板」这一条可以关掉。
（若将来链路再变慢、带宽成为瓶颈，再按 §7.4 的备选方案重启这条线。）

### 6.2 「15 s 长轮询阻塞快登按钮」→ 部分证伪

宿主时间线里，`check-login HTTP 0`（失败的 5 次端口探测）**全部**在
后端文档 +3.0～3.7 s 出现，而 `quick-login button visible` 在其后 **3.3–3.9 s**。
微信页面先并发探 5 个不存在的端口（秒级超时），**再**去探对的那个端口，
成功那次与按钮出现几乎同时（15.557 s / 15.557 s）。

⇒ 长轮询 `lp…/l/qrconnect` 与按钮可见**不是同一条线**；按钮的延迟来自
「桥端口探测顺序 + widget 资源加载」，都在微信页面内部，我方不可控。
**保持现状，不做任何端口映射 trick。**

---

## 7. 阶段 5 — 下一步设计：宿主「预热常驻」（未实施）

### 7.1 目标

宿主现在是**点一次登录起一个进程**：WebView2 冷启动 + 后端冷握手（×2）。
把它改成**应用启动就起、等着**，可以把这两段握手挪到用户点按钮之前。

```
现在：  点按钮 ──▶ 起进程 ──▶ WebView2 初始化 ──▶ 后端握手 ──▶ 后端文档 ──▶ oauth/start ──▶ 微信页
改后：  应用启动 ─▶ 起进程 ─▶ WebView2 初始化 ─▶ 后端握手 ─▶ 后端文档 ┐
                                                     点按钮 ─────────┴─▶ oauth/start ─▶ 微信页
```

预期把 §2.3 表里的第 2、3 段（合计 4.8–7.9 s）从关键路径上摘掉。

### 7.2 需要改的东西（草案）

| 位置 | 改动 |
|---|---|
| `desktop/sso-host/supervisor_windows.go` | 一次性进程 → 常驻；stdin 协议从「1 字节闸门」扩成「闸门 + go 信号」；超时从进程启动时刻改为**点击时刻**起算 |
| `desktop/sso-host/main_windows.go` | worker 建好窗口并**加载后端页**后，等 go 信号再触发 `auth.js` 的 OAuth start |
| `desktop/src/main/sso/webview2-sso.ts` | 登录请求改为「向已存在的宿主写 go 信号 + 等 stdout 的 code」；宿主缺失时回落到现有的一次性模式 |

### 7.3 为什么现在不做（风险）

1. **常驻一个 WebView2 进程**（约 80–150 MB）换 5 s，且窗口必须隐藏——需要产品/运营确认；
2. 隐藏窗口里已经加载了后端页面并带着 state cookie，安全面变大；
3. 宿主协议从「一次性」变「常驻」是**接口级变更**，回归面覆盖登录全链路；
4. 本机无法完成端到端验收（快登按钮必须真人点，见 todo T-002）。

### 7.3.1 方案 B（窗口先隐藏）已评估，建议不做

Wails v3.1.0 源码复核结论（2026-12-06）：

| 结论 | 依据 |
|---|---|
| **可行**：`Hidden: true` 时窗口创建就不带 `WS_VISIBLE`，不会闪白；隐藏期间 WebView2 仍在跑，导航与 document-start 注入不受影响 | `webview_window_windows.go` 的 `showRequested` 与创建 HWND 时的 `style &^ WS_VISIBLE` |
| **坑 1**：「首个 `NavigationCompleted`」≠「后端文档到达」——Wails 在每次 `SetURL` 后都会重置并重放首屏分支，要另找信号（如 `WebViewDidCommitNavigation`） | 首屏特殊分支 + `setURL` 重置 `webviewNavigationCompleted` |
| **坑 2**：首屏分支里有一次 `chromium.Hide()` → `chromium.Show()` 硬切（为绕 WebView2Feedback#1077），隐藏期间是否影响后续内容需真机验证 | 首屏分支约 2926–2938 行 |
| **坑 3**：`Show()` 有 **3 秒兜底超时**，实现不严谨会变成「藏 3 秒后照样白屏」 | `show()` 的 `AfterFunc` |
| **坑 4**：用户等待期只会看到一个转圈的按钮（Electron 侧没有独立窗口），观感可能**更差** | `dashboard/src/pages/Login/index.tsx` 的 `setSsoLoadingKind` |

⇒ 方案 B 与方案 C 解决同一个观感问题、收益重叠，而 B 的协议/时序风险高得多。
**本轮只做 C**；B 留到「宿主预热常驻」时一并处理。

### 7.4 备选（若将来带宽/握手又变差）

- **方案 A 复活**：后端对 `?desktop=1` 返回一个几十行的同源引导页（宿主 URL 不变，
  老后端自动回落到 SPA，天然向后兼容）。本轮实测收益 ≈ 0，先不做。
- **微信域预热**：并行预热 `open.weixin.qq.com` 的连接（第二个隐藏窗口），
  可省一次冷握手（1.6–2.3 s）。同样属于「常驻宿主」设计的一部分。

---

## 8. 复现工具箱（给下一个接手的人）

脚本在 `scripts/wechat-login/`，都只用标准库：

| 脚本 | 用途 | 命令 |
|---|---|---|
| `host-timeline.mjs` | 跑宿主，逐轮打时间线（bridge/后端文档/oauth/微信页/按钮） | `node scripts/wechat-login/host-timeline.mjs --rounds 3` |
| `slow-proxy.mjs` | 本地慢代理（+1200 ms），用来复刻「系统代理开着」 | `node scripts/wechat-login/slow-proxy.mjs 7898 1200` |
| `electron-proxy-matrix.cjs` | Chromium 代理矩阵：直连 / 代理 / 代理+绕过 | `desktop/src/node_modules/electron/dist/electron.exe scripts/wechat-login/electron-proxy-matrix.cjs` |
| `net-latency.mjs` | 分层测冷/热延迟（curl / undici / 后端页面 / 微信页） | `node scripts/wechat-login/net-latency.mjs` |

宿主一轮的判读口径：

```
bridge=0.08–0.71s nav->login=2.96–4.09s oauth=… wx=7.78–9.34s btn=14.76–15.63s
blank-window = nav->login − bridge      ← 后端首个文档到达前的等待（现在是冷握手）
login->btn   = btn − nav->login         ← 微信侧，基本不可控
```

---

## 9. 复现环境速查（2026-12-06）

```
微信：Weixin.exe 已登录，127.0.0.1:14013 LISTEN
WebView2：158.0.4370.61
宿主：desktop/sso-host/build/octop-sso-host.exe（Wails v3.1.0 / Go 1.26.2）
后端：https://ocbot.aixifs.com/videogen
本机代理：WinINET 关闭（ProxyEnable=0，ProxyServer=127.0.0.1:7897），Mihomo TUN 开启
        → 「直连」与「经代理」在链路层都穿过 Mihomo，测不出代理差距，要用慢代理复刻
诊断纪律：curl 一律加 --noproxy '*'；日志里的 code 一律 <redacted>，只记 host + path
```

---

## 10. 相关文档

| 文档 | 作用 |
|---|---|
| [sso-host-latency-2026-12-06.md](./sso-host-latency-2026-12-06.md) | 定位报告（阶段 1–6 的原始排查过程） |
| [wechat_login.md](../../wechat_login.md) | 结论汇总与待办（本文完成后需回写状态） |
| [wechat-webview2-sso-bridge.md](../../wechat-webview2-sso-bridge.md) | 宿主实现与 OAuth 契约 |
| [backlog.md](../../backlog.md) B-011 | 本轮的工程条目（状态需回写） |
| [todo.md](../../todo.md) T-002 | 真人端到端复测的落点 |
