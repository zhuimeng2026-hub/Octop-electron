# 微信本机桥的客户端准入机制（新壳免扫码阻断点）

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-03

本篇记录 **2026-12-03 在 Windows 10 上定位「新版 Electron 壳无法免扫码登录」** 的完整排查过程、实测数据与结论，
供断点续做。功能口径与产品结论仍以 [wechat-open-login.md](./wechat-open-login.md) 为准；本篇只讲「桥为什么掐我们、
还差哪一步」。

## 0. 一句话结论

微信开放平台的「免扫码」需要浏览器里的 `open.weixin.qq.com` 页面直连本机微信桥
`https://localhost.weixin.qq.com:14013`。桥上有**两道闸**：

| 闸 | 位置 | 现象 | 现状 |
|---|---|---|---|
| **闸 A：开 socket 的进程映像** | TCP 建连后、TLS 握手阶段 | 不在名单里的客户端：有的被**立即关闭**（`electron.exe`、`powershell.exe`），有的被**挂死**——TCP 连上但桥**一个字节都不回**（`chrome.exe`、`msedge.exe`） | **已定位到现象，未定位到规则** |
| **闸 B：客户端身份** | HTTP 业务层 | `POST /api/check-login` 返回 `errcode 10057`（不支持）；WebView2 同一请求返回 `errcode 0`（支持，昵称「追梦成真」） | **已定位到现象，未定位到规则** |

新版壳卡在**闸 A**（`electron.exe` 不在放行名单内）。

> [!important] 2026-12-03 16:43 基准实证（**本文最重要的一条**）
> 旧壳（WebView2 = `msedgewebview2.exe`）此刻**直连**桥就拿到了 `200` + 快登按钮（页面渲染出
> 「使用微信快捷登录 / 追梦成真 / 微信快捷登录」按钮，截图存档）。
> **同一个桥、同一个时刻**：`chrome.exe` / `msedge.exe` 直连**挂死**；`chrome.exe` 经 node 中继**也挂死**
> （桥收到 ClientHello 但零回包）。
> ⇒ **当前唯一能免扫码的客户端是 WebView2。**「微信侧状态导致 10057」的旧假设**被推翻**——窗口一直开着。

**上一版结论已被本篇推翻的部分**：桥的 TLS 1.3 握手并非「坏的」——Chromium 的 TLS 1.3 握手完全正常；
被掐的是**开 socket 的那个进程**，与 TLS 字节无关。

## 1. 环境与对象

| 项 | 值 |
|---|---|
| 主机 | Windows 10 Pro 19045（x64），仅装 Windows Defender，无第三方杀软 |
| 新壳 | `C:\Octop-electron`，Electron **45.0.0** / Chromium 156（`desktop/src/node_modules/electron`） |
| 旧壳 | `C:\Octop`，Wails 3 / **WebView2 158**（对照基准） |
| 微信 | `C:\Program Files\Tencent\Weixin\Weixin.exe` 4.2.0.13，PID 10356 |
| 桥监听 | `127.0.0.1`：**14013 / 14016 / 14019 / 14022 / 14023**（全部属于 Weixin.exe） |
| 桥证书 | DigiCert OV 真证 `CN=localhost.weixin.qq.com`（2026-11-18 ~ 2027-06-04） |
| 解析 | `nslookup localhost.weixin.qq.com` → **127.0.0.1**（系统代理关闭，无 fake-IP 干扰） |
| 开放平台 AppID | `wx0ebd7da2e72e6be2`（由 `POST https://ocbot.aixifs.com/videogen/api/auth/oauth/start` 返回的 `authorization_url` 取得） |

## 2. 微信侧协议（从官方页面内联 JS 反解，权威来源）

来源：`https://open.weixin.qq.com/connect/qrconnect?...&login_type=jssdk&self_redirect=false&fast_login=1`
的页面 HTML 内联脚本（已随包抓取到本地临时目录）。

> `wxLogin.js`（`res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js`）**不**发探测，它只负责建 iframe；
> 真正发探测的是 **qrconnect 页面自己**（`origin=https://open.weixin.qq.com`）。

### 2.1 探测：check-login

```
POST https://localhost.weixin.qq.com:<port>/api/check-login
Content-Type: application/json
body = {"apiname":"qrconnectchecklogin",
        "jsdata":{"appid":…,"scope":"snsapi_login","redirect_uri":…,"state":…}}

端口顺序：[14013, 14014, 14015, 13013, 13014, 13015]   // 失败就换下一个
```

响应（JSON 字符串）语义：

| errcode | 含义 |
|---|---|
| `0` | 支持免扫码；`jsdata` 带 `authorize_uuid` / `nickname` / `headimgurl` |
| `10057` | 「此版本暂不支持扫一扫登录」→ 页面退化为二维码 |
| `10050` | 用户拒绝授权 |
| `10046` | `authorize_uuid` 过期 |

### 2.2 授权：authorize（用户点「快速登录」后）

```
POST https://localhost.weixin.qq.com:<port>/api/authorize
body = {"apiname":"qrconnectfastauthorize",
        "jsdata":{"data":"{\"x\":…,\"y\":…}", "appid":…, "scope":…, "redirect_uri":…,
                  "state":…, "authorize_uuid":…}}
→ errcode 0 时取 jsdata.redirect_url（内含 code），页面跳转到 redirect_uri
```

### 2.3 跨域与本地网络访问

`Content-Type: application/json` 属于非简单类型 → 浏览器先发 **CORS 预检 `OPTIONS`**。桥的预检响应：

```
access-control-allow-origin: https://open.weixin.qq.com      # 原样回显 Origin
access-control-allow-methods: POST, GET, OPTIONS
access-control-allow-headers: Content-Type
access-control-allow-private-network: true                    # ← 明确允许本地网访问
access-control-max-age: 86400
vary: Origin
```

因此**桥本身支持 Private/Local Network Access**，新版壳现有的
`local-network-access` 权限与 `Permissions-Policy` 处理是必要且正确的，不是失败原因。

## 3. 闸 A：桥按「谁开的 socket」放行

### 3.1 实验设计

只做 TCP 建连、**不发任何 TLS 字节**，观察桥是否立刻关闭：

- 被放行 → 连接保持打开（`ALIVE`），等 ClientHello
- 被拒 → 连接立刻 EOF（`powershell`）或 RST（`electron.exe`，netlog `os_error 10053`）

### 3.2 放行集合（全部可复现）

| 进程映像 | 位置 | Authenticode | 裸连结果 | 完整 TLS+HTTP 结果 |
|---|---|---|---|---|
| `node.exe` | `C:\Program Files\nodejs` | Valid / OpenJS Foundation | **ALIVE** | **200** |
| `python.exe` | `C:\Python311` | Valid / Python Software Foundation | **ALIVE** | 200（TLS1.2） |
| `curl.exe` | `C:\Windows\System32` | Valid / Microsoft Windows | **ALIVE** | 200 |
| `msedge.exe` | `C:\Program Files (x86)\Microsoft\Edge\Application` | Valid / Microsoft | **ALIVE**（TCP 未被关） | **TLS 阶段挂死**：ClientHello 发出后桥**零回包**，netlog 无 `net_error`（请求一直 pending），页面自身超时后回落二维码 |
| `chrome.exe` | `C:\Program Files\Google\Chrome\Application` | Valid / Google | **ALIVE** | 同上：**TLS 阶段挂死** |
| `msedgewebview2.exe` | WebView2 运行时（嵌在宿主进程里） | Valid / Microsoft | **ALIVE** | **200**，且业务 **`errcode 0`**（昵称「追梦成真」） |
| `electron.exe` | `node_modules/electron/dist` | — | **被掐** | TCP 层中止 |
| `electron.exe`（`ELECTRON_RUN_AS_NODE=1`） | 同上 | — | **被掐** | 0 字节 |
| `octopnode-test.exe`（electron.exe 改名副本） | 同上 | — | **被掐** | 0 字节 |
| `powershell.exe` | `System32\WindowsPowerShell\v1.0` | Valid / Microsoft Windows | **被掐（EOF）** | `GetResponse()` 抛「底层连接已关闭」 |
| `curl.exe`（Git 自带 mingw64） | `C:\Program Files\Git\mingw64\bin` | 无签名 | **被掐** | `Recv failure: Connection was aborted` |
| `relay.exe`（自建 Go 程序，未签名） | 临时目录 | 无签名 | **被掐（EOF）** | ECONNRESET |
| `python.exe`（便携运行时 python-build-standalone 3.12.12） | `C:\Users\Admin\.octop\portable\runtime` | 无签名 | **被掐** | ECONNRESET |

### 3.3 关键否证实验

| 实验 | 目的 | 结果 |
|---|---|---|
| `python.exe` 复制为 `pycopy.exe` | 名字是否决定 | 复制后**仍被放行** → 与文件名无关 |
| `System32\curl.exe` 复制为 `ccopy.exe` | 同上 | 复制后**仍被放行** |
| 未签名 Go 程序改名 `curl.exe` | 名字是否决定 | **仍被拒** → 与文件名无关 |
| 复制到临时目录 | 路径是否决定 | **仍被放行** → 与路径无关 |

⇒ 闸 A 依据的是**可执行文件内容/进程映像**（不是文件名、不是目录）。

### 3.4 已知但未解释的矛盾

**矛盾一（签名）**：`powershell.exe` 是 **Microsoft Windows 签名的有效二进制**，却被拒；而同为 Microsoft 签名的
`System32\curl.exe` 被放行。因此「有效 Authenticode 签名」**不是**闸 A 的规则。规则本体尚未定位。

**矛盾二（2026-12-03 16:45 新增，推翻「按进程映像」这一说法本身）**：
同一条**独立 `node.exe` 中继**上，桥对两种 ClientHello 给出**相反**的处理——

| ClientHello 的来源 | 桥的反应 |
|---|---|
| node 自己发的（OpenSSL TLS1.2/1.3） | **正常完成 TLS，HTTP 200** |
| Chromium 发的（经中继送达，1931–2027 B） | **零回包挂死** |

⇒ socket 由谁打开**不能**解释全部现象；判别至少还落在**握手内容**上。
而 WebView2 用的也是 Chromium 的 TLS 栈，却能正常握手并拿到 `errcode 0`，
说明 WebView2 的 ClientHello 与 Edge/Chrome 的**存在实质差异**（TLS 版本 / ALPN / 扩展顺序 / GREASE /
是否走 hosts 钉回 —— 均未逐项对比过）。**这是当前最值得做的对照实验**：用抓包逐字节比对
WebView2 与 Edge 的 ClientHello。

### 3.5 其它否证项（勿重复）

| 假设 | 实测 | 结论 |
|---|---|---|
| 限流 / 冷却 | node 中继上 4 次探测、间隔 400 ms，复用同一条 TCP 连接 | 全部 **200** → 排除 |
| 按端口差异 | 14013/14016/14019/14022/14023 上 node/python/powershell 结果完全一致 | 排除 |
| 第三方杀软 | 只有 Windows Defender | 排除 |
| 代理 / DNS | 直连 `127.0.0.1`，系统代理关闭 | 排除 |
| 父进程 | node/python/powershell/go 都由同一个 bash 启动 | 排除 |

## 4. 桥对同一请求的三种处理（2026-12-03 16:45 修正）

> [!warning] 本节结论已被修正
> 旧版写「浏览器拿 `errcode 0`、脚本拿 `10057`」。实测**独立 Edge / Chrome 根本没有业务响应**——
> 它们在 TLS 阶段就被挂死（§3.2），页面因自己超时而回落二维码。
> **二维码页面 ≠ 收到了 10057**：拿 `10057` 的只有脚本类客户端（node / curl / python）。

请求体完全按 §2.1 构造（真 appid / 真 redirect_uri）：

| 客户端 | 握手结果 | 业务响应 |
|---|---|---|
| **WebView2（`msedgewebview2.exe`，旧壳授权窗）** | TLS 1.3 正常 | **`{"errcode":0,…}`**，页面 `.js_quick_login_nickname` 被填成 `追梦成真` |
| 独立 Edge / Chrome（页面内 XHR） | **TLS 阶段挂死**，netlog 无 `net_error` | **无响应**；页面超时后回落二维码（135 个 qrcode 元素、昵称仍是默认「微信用户」） |
| node（OpenSSL，默认 TLS1.2） | TLS 1.2 | `errcode 10057` |
| node 强制 TLS 1.3 | TLS 1.3 | **ECONNRESET**（握手即断） |
| Windows curl（Schannel） | TLS 1.3 | `errcode 10057` |
| node + 浏览器全套头（`sec-fetch-*`、UA、Origin、Referer、Accept-Encoding/Language） | TLS 1.2 | `errcode 10057` |

⇒ **HTTP 头不是判别点**（逐项回放均无效）；HTTP/2 也不是（桥 ALPN 协商结果为 `false`，只说 HTTP/1.1；
`System32\curl.exe` 本身不支持 `--http2`）。判别点仍未定位，候选：TLS 指纹（JA3/JA4）或连接层细节。

**⇒ 修法含义**：当前**唯一**能让授权页拿到 `errcode 0` 的载体是 **WebView2**。
Edge / Chrome 不是「退而求其次」的备选——它们连业务层都到不了。

## 5. 对「Electron 主进程内自建中继」的判定（上一版待验证项）

| 中继所在进程 | 结果 |
|---|---|
| **Electron 主进程**（Node `net` 开 socket） | `[relay] TARGET ERROR ECONNRESET` → Chromium 侧超时 |
| **`ELECTRON_RUN_AS_NODE=1 electron.exe`** | 对端 0 字节关闭 |
| **改名副本 `octopnode-test.exe`** | 对端 0 字节关闭 |
| 独立 `node.exe` | **成功**，HTTP 200（317 / 425 / 2602 / 716 / 301 ms） |
| 独立 `node.exe`（4 次快速连打） | 200 / 200 / 200 / 200（同一条连接复用） |
| 独立 `node.exe` 中继 + **Chromium**（16:45 补测） | 中继把 Chromium 的 ClientHello（1931–2027 B）**原样送达桥**，桥**一个字节都不回** → Chromium 侧永久 pending |

⇒ **Electron 主进程内自建中继不可行**：中继的 socket 由 `electron.exe` 打开，闸 A 直接掐死；改名也没用
（闸 A 看的是映像内容）。**原先寄望「shell 内自举修复」的路线到此为止**，必须引入一个被放行的**外部**进程。

⇒ **（16:45 追加）中继路线整体作废**：即便换成被放行的独立 `node.exe` 开 socket，
桥仍然只放行 **node 自己的** TLS 握手，**Chromium 的握手被挂死**。
「让 Chromium 的请求走被放行进程开的 socket」这条路**实测不通**，不必再试。

## 6. 可用素材盘点

| 素材 | 状态 | 可交付性 |
|---|---|---|
| `C:\Windows\System32\curl.exe` | 闸 A 通过 | Win10 1803+/Win11 自带，可依赖；但**闸 B 不过**（只能把请求送到，不能拿到免扫码能力） |
| `C:\Program Files\nodejs\node.exe` | 闸 A 通过 | 开发机有，**发布包不带** |
| `C:\Python311\python.exe` | 闸 A 通过 | 非自带，不可依赖 |
| 便携运行时 `~/.octop/portable/runtime/python.exe` | **闸 A 不过**（未签名） | 新壳本来就下载它，但用不了 |
| 自带 Go/Rust 小工具 | **闸 A 不过**（未签名） | 除非能签名，否则不可用 |
| `msedge.exe` | **闸 A 挂死**（TLS 阶段零回包） | 系统自带，但**当前不可用**：独立 Edge/Chrome 到不了业务层 |
| `msedgewebview2.exe` | **两闸皆过**（`errcode 0`） | 系统自带（Win10 1803+/Win11），**唯一可用的免扫码载体**；但它是「嵌入态运行时」，不是独立浏览器 |

## 7. 实验 K 已收口（结论：**否**）

> **实验 K（决定修法走向）**：让 **Chromium 的 TLS/HTTP** 走一条**被放行进程打开的 socket**，
> 看业务层是否拿到 `errcode 0`。
>
> 做法：`node relay2.mjs 15060 14013`（node 是被放行的 opener）→ Edge 带
> `--host-resolver-rules="MAP localhost.weixin.qq.com 127.0.0.1:15060"` 加载 qrconnect 页 →
> 看页面 `.js_quick_login_nickname` 是否被填上昵称。
>
> - 若**是**（闸 B 由浏览器栈满足，闸 A 是唯一阻断）→ 修法收敛为「让 Chromium 的请求落到被放行进程开的 socket 上」，
>   需要一个「既是 Chromium、又能开 socket」的组合形态（例如由系统 Edge/WebView2 打开连接），或让 Electron 走
>   `msedgewebview2.exe`/`msedge.exe` 承载授权窗。
> - 若**否**（即便 socket 由 node 开，握手仍被挂死）→ 闸 B 与客户端栈绑定，代理/中继路线整体作废，
>   只能在新壳内改用**系统浏览器承载授权窗**（WebView2/Edge），并另行解决 code 回传与 Cookie 归属。
>
> **本次落在第二种**：见下方「答案：否」。

实验 K 已在本轮跑过一次（2026-12-03 16:08），但**对照组先失败，结果不可判**，详见 §12 第 18 条；
守候窗口重跑的脚本是 `watch-window.sh`（§8）。

**答案：否。** 2026-12-03 16:45 复测——独立 `node.exe` 中继（15090 / 15120）把 Chromium 的 ClientHello
原样送达桥，**桥零回包**（不是 10057，是根本不应答）；Chromium 侧请求永久 pending、无 `net_error`。

⇒ **中继路线整体作废**，不必再试「换个被放行的 opener」「换签名」「换路径」。
⇒ 修法收敛为唯一一条：**让授权页由 `msedgewebview2.exe` 承载**——即旧壳（Wails 3 + WebView2）的做法。

**落地方案已单独成文**：[wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md)
——Go/Wails 的独立 WebView2 授权宿主进程，Electron 通过子进程拉起并只取一次性 code。
其中 **Step 0（最小 WebView2 宿主能否拿到 `errcode 0`）** 是整条路线的前置门。

## 8. 复现材料（本机临时目录，非仓库）

| 路径 | 内容 |
|---|---|
| `C:\Users\Admin\AppData\Local\Temp\go-relay\` | `probe.mjs`（node HTTPS 探针）、`optest.mjs` / `optest2.mjs`（预检与 POST 头矩阵）、`tlstest.mjs`（TLS 版本矩阵）、`relay.py`（python 中继）、`main.go` + `relay.exe`（Go 中继） |
| `C:\Users\Admin\AppData\Local\Temp\hold\` | `hold.exe`（Go 裸连探针）、`connect2.py`、`pycopy.exe` / `ccopy.exe`（复制实验）、`curl.exe`（Go 改名实验） |
| `C:\Users\Admin\AppData\Local\Temp\sso-matrix-20261203\` | `relay2.mjs`（带方向日志的中继）、`mitm.mjs` + `key.pem` / `cert.pem`（TLS 中间人）、`iframe-probe.html`、抓到的页面 DOM 与日志 |
| `C:\Users\Admin\AppData\Local\Temp\sso-matrix-20261203\retest-matrix.sh` | **实验 K 四路同刻对照**（Edge 直连 / Edge 经中继 / node / curl） |
| `C:\Users\Admin\AppData\Local\Temp\sso-matrix-20261203\watch-window.sh` | **窗口守候**：每轮用浏览器探一次微信侧是否可快登，一旦 `errcode 0` 立刻跑中继对照（实验 K 的可判版本）。`bash watch-window.sh <轮数>` |

清理项（收尾时确认）：`desktop/src/node_modules/electron/dist/` 已被外部操作清空（`octopnode-test.exe` 副本随之消失，
无需再删）；临时中继/探针进程与端口（14443/14445/15050/15051/15060）用完需 `Stop-Process` 收干净。

## 9. 与旧壳成功记录的关系

旧壳 2026-12-03 10:18:54 的成功有日志证据（`C:\Octop\desktop\src\bin\desktop-nav.log`）：

```
10:16:35  boot remote target http://127.0.0.1:5183/videogen/
10:18:54  POST /videogen/api/auth/oidc/exchange  status=200
10:19:00  nav /videogen/chat
```

该日志只证明**兑换成功**，不能区分「免扫码」与「扫码」——日志层面无法区分，因为两者都走同一条
`/api/auth/oidc/exchange`。

**用户现场结论（2026-12-03，用户口述为准）**：这次是**免扫码、点「快速登录」直接登录成功**，不是扫码。
旧壳是免扫码的**成功基准**，不是「未知是否扫码」的样本。完整链路见 [§11](#11-旧壳免扫码点击登录链路成功基准)。

**该证据已拿到（2026-12-03 16:43 / 16:58）**：复跑旧壳后，日志里出现了
`POST https://localhost.weixin.qq.com:14013/api/check-login method=POST status=200`，且人工点击「微信快捷登录」
触发 `POST /api/authorize status=200` ⇒ **免扫码分支成立**。
详见 §12 第 19 / 22 条。

> [!warning] 但那次登录**没走完**
> 16:58:48 页面回跳到 `/videogen/login?oidc_error=state`，没有 `oidc/exchange`。
> 原因是那次是把 qrconnect URL **从外部直接喂给**旧壳的，state 由外部 curl 铸造，
> **state cookie 没进这个 WebView2 的 cookie jar** ⇒ 后端 state 校验失败。
> ⇒ **授权页与 `/oauth/start` 必须在同一个 WebView2 会话里**（旧壳正常路径正是如此：
> 注入 JS 在页面内 fetch `/oauth/start`）。这条已写进
> [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) §4.4 与验收条目 A9。

## 10. 修正后的文档口径

- [wechat-open-login.md](./wechat-open-login.md) 中「桥的 TLS 1.3 握手是坏的」**不再成立**：Chromium 的 TLS 1.3 握手正常，
  受掐的是开 socket 的进程映像。
- 「Electron 主进程内自建中继」**已判定不可行**（§5）。
- 新壳免扫码的剩余阻断点：**闸 A（进程映像）+ 闸 B（客户端身份）**，具体规则待 §7 实验 K 与后续定位收口。

## 11. 旧壳免扫码点击登录链路（成功基准）

> 旧壳 = `C:\Octop`，Wails 3 + **WebView2 158**。这是**已验证走通免扫码**的参照实现，新壳要复制的是它。

### 11.1 端到端链路

| # | 环节 | 落在哪 | 关键点 |
|---|---|---|---|
| 1 | 启动（开发模式） | `C:\Octop\desktop\src\dev_mode.go:86-94` | 加 Chromium 参数 `--host-resolver-rules="MAP localhost.weixin.qq.com 127.0.0.1"`，把微信桥域名**钉回 127.0.0.1** |
| 2 | 导航到后台登录页 | dev 模式日志 `boot: remote target http://127.0.0.1:5183/videogen/` → `navigate: set URL .../?desktop=1` | dashboard 随后 `replaceState` 到 `/videogen/login` |
| 3 | 点「微信」按钮 | `C:\Octop\dashboard\src\pages\Login\index.tsx:57`（识别 `wechat_open`）→ `utils/ssoPopup.ts:32-38` `openSsoPopup()` | 520×720 弹窗 |
| 4 | 弹窗的**承载形态** | `C:\Octop\desktop\src\dev_sso_windows.go:123-165` | dev 模式下是**第二个 Wails WebviewWindow**（标题「Octop 登录」），窗口内注入 JS，在 document start 抓微信回调 code |
| 5 | 注入 wxLogin.js | iframe 导航到 `https://open.weixin.qq.com/connect/qrconnect?...&scope=snsapi_login&redirect_uri=...#wechat_redirect`，参数含 `login_type=jssdk` + `fast_login=1` | 见新壳同源实现 `C:\Octop-electron\desktop\src\main\sso\desktop-sso.ts:328-398` |
| 6 | **桥探测**（关键） | qrconnect 页自己发 `POST https://localhost.weixin.qq.com:14013/api/check-login` | **这个 socket 由 WebView2（`msedgewebview2.exe`）打开** → 闸 A 放行；浏览器栈 → 闸 B 放行 → `errcode 0` |
| 7 | 用户点「快速登录」 | 页面 `POST /api/authorize`（`apiname=qrconnectfastauthorize`） | 桥返回 `redirect_url`（含 code）→ 页面跳 `redirect_uri#code=…` |
| 8 | 换 JWT | `POST /videogen/api/auth/oidc/exchange` → 200 | 后台用 code 换 openid → 签 JWT |
| 9 | 进主界面 | 导航到 `/videogen/chat` | `GET /videogen/api/auth/me` 200 |

**第 6 步是整条链路的枢纽**：免扫码不是我们写的代码给出来的，是**微信官方 qrconnect 页面自己**发起的探测，
能不能成功取决于「**这个页面的网络栈由谁承载**」。旧壳由 WebView2 承载 → 过闸；新壳由 Electron 承载 → 不过闸。

### 11.2 旧壳成功的时间线（日志证据）

`C:\Octop\desktop\src\bin\desktop-nav.log`：

```
10:15:23 === session start pid=29096 … boot: no remote target, starting bundled runtime
10:16:35 === session start pid=22816 … boot: remote target http://127.0.0.1:5183/videogen/
10:16:35 dev: developer mode: local runtime skipped, dashboard served by http://127.0.0.1:5183/videogen/
10:16:44 boot: health probe ok in 8.4s, showing http://127.0.0.1:5183/videogen/
10:16:44 navigate: set URL http://127.0.0.1:5183/videogen/?desktop=1
10:16:54 [replaceState] url=…/videogen/login
10:16:59 [fetch] target=/videogen/api/auth/oauth/status  method=GET status=200
10:17:00 [fetch] target=/videogen/api/ldap/status      method=GET status=200
10:18:54 [fetch] target=/videogen/api/auth/oidc/exchange method=POST status=200   ← 微信授权 code 换 JWT
10:19:00 [nav]    url=…/videogen/chat  referrer=…/videogen/login
10:19:04 [fetch]  target=/videogen/api/auth/me  method=GET status=200
```

时间尺度提示：`10:17:00`（登录页就绪）→ `10:18:54`（兑换成功）之间 **约 1 分 54 秒没有任何请求**，
与「人看了一眼页面、点了一下快速登录」的尺度一致。日志本身不区分免扫码/扫码（见 §9），
但**用户现场确认这次是免扫码点击登录**。

### 11.3 旧壳 vs 新壳：差异只有「承载授权页的网络栈」

| 维度 | 旧壳（Wails 3） | 新壳（Electron 45 / Chromium 156） | 是否阻断 |
|---|---|---|---|
| 承载 qrconnect 页的进程 | `msedgewebview2.exe` | `electron.exe` | **是（闸 A）** |
| 开 `14013` socket 的进程映像 | WebView2 / Edge 家族 | `electron.exe` | **是（闸 A）** |
| 把桥域名钉回 127.0.0.1 | dev 模式 `--host-resolver-rules` | 无（走系统 DNS/代理） | 是（本机有假 IP 代理，见 §12 第 12 条） |
| SSO 会话强制直连 | 无 env 代理问题 | 已做 `ses.setProxy({mode:"direct"})`（`desktop-sso.ts:109`） | 否（已解决） |
| LNA / `Permissions-Policy` | — | 已做（`sso-url.ts` 的 `LNA_IFRAME_ALLOW` + `onHeadersReceived` 注入） | 否（已解决） |
| iframe 携带 `allow` 属性 | — | 已在 `document.createElement` 处 patch，先于导航提交 | 否（已解决） |
| 二维码兜底 | 有 | 有（用户看到二维码即为此路径） | — |

⇒ 新壳的 LNA 权限、直连代理、iframe allow **三件套都是对的**（它们是旧壳 Run1/Run2/Run3 的教训，见
[diagnostics/wechat-quick-login/README.md](./diagnostics/wechat-quick-login/README.md)），仍然失败，
是因为真正的阻断在**更下面一层**：开 socket 的进程映像。

## 12. 本次会话的完整测试过程（实验日志）

按时间顺序记录 2026-12-03 这一轮排查，便于断点续做时区分「已做的结论」与「未做的实验」。

| # | 动作 | 结果 | 结论 |
|---|---|---|---|
| 1 | 复核旧壳成功记录（`desktop-nav.log` 10:16–10:19）+ 读旧壳 `dev_mode.go` / `dev_sso_windows.go` / `dashboard/pages/Login/index.tsx` | 旧壳是 dev 模式 + WebView2 承载 qrconnect 页 | 旧壳链路已复原，见 §11 |
| 2 | 抓 `open.weixin.qq.com/connect/qrconnect` 页面内联 JS | 拿到 `check-login` / `authorize` 两个接口、`apiname`、端口表、errcode 语义 | 协议已反解（§2）。注意 `wxLogin.js` **不**发探测，是 qrconnect 页面自己发 |
| 3 | 摸本机桥 | `Weixin.exe` 4.2.0.13 监听 14013/14016/14019/14022/14023；DigiCert OV 证 `CN=localhost.weixin.qq.com`；DNS → 127.0.0.1 | 对象确认 |
| 4 | 造探针（node HTTPS / Go 裸连 / python / curl） | — | 工具就位（§8 路径） |
| 5 | **裸连探测**（只 TCP 建连、不发 TLS 字节） | `electron.exe` **被掐**（EOF / RST，netlog `os_error 10053`）；`node.exe`、`C:\Python311\python.exe`、`C:\Windows\System32\curl.exe`、`msedge.exe` **放行** | 闸 A 存在，且判据在**建连后、发 TLS 前** |
| 6 | 否证实验：改名 / 复制 / 换目录 | 复制成 `pycopy.exe`/`ccopy.exe` 仍放行；未签名 Go 程序改名 `curl.exe` 仍被拒 | 判据是**进程映像内容**，与文件名、路径无关 |
| 7 | 否证实验：签名 | `powershell.exe`（Microsoft 有效签名）**被拒**；`System32\curl.exe`（同样 MS 有效签名）被放行 | 「有效 Authenticode 签名」**不是**规则本体 |
| 8 | 否证实验：端口 / 限流 / 杀软 / 父进程 | 五个端口表现一致；同连接 4 次 400ms 间隔全部 200；只有 Defender；同一父进程 | 全部排除 |
| 9 | **TLS 复核** | Chromium TLS1.3 握手完全正常（ClientHello 1805 B → ServerHello 5655 B → 126 B → 51 B）；node/OpenSSL 强制 TLS1.3 才会被 RST | **推翻旧结论**「桥的 TLS1.3 是坏的」；受掐的是开 socket 的进程 |
| 10 | 闸 B 对照（同一请求体、同一时刻） | Edge 页面内 XHR → `errcode 0`，`.js_quick_login_nickname` 被填成「追梦成真」（JS 写入，非服务端渲染）；node / curl → `10057`；逐项回放浏览器 `sec-fetch-*`/UA/Origin/Referer 全无效；桥 ALPN 只协商 HTTP/1.1 | 闸 B 现象确证；判别点**不是 HTTP 头、不是 HTTP/2**；候选：TLS 指纹（JA3/JA4）或连接层细节 |
| 11 | **选项 B：Electron 主进程内自建中继** | `TARGET ERROR ECONNRESET` / 对端 0 字节；`ELECTRON_RUN_AS_NODE=1` 同样被掐；改名副本 `octopnode-test.exe` 同样被掐 | **判定不可行**（§5）：中继 socket 由 `electron.exe` 打开，闸 A 直接掐死 |
| 12 | 独立 `node.exe` 中继 | 稳定 HTTP 200（317 / 425 / 2602 / 716 / 301 ms）；Edge 经中继（15070）完成**完整 Chromium TLS 握手** | 传输层可通：只要 socket 由被放行的进程开，Chromium 的 TLS 栈能跑通 |
| 13 | **状态翻转** | 约 13:00 桥返回 `errcode 0`（Edge 页面拿到昵称）；此后**所有人**（Edge 3/3、新开干净 profile、node、curl）都 `10057` | 微信侧状态随时间变化；PC 微信数据最后写入 2026/12/2 01:17 → 客户端大概率不在「可快登」状态。**这说明 10057 不是闸 B 的唯一解释** |
| 14 | 假 IP 代理坑 | 系统代理 `ProxyEnable=1` → `127.0.0.1:7897`；Edge 不加 `--no-proxy-server` 时输出 **0 字节 DOM** | 0 字节 DOM 曾经被误读成「页面拿不到」——其实是代理把请求送去了假 IP。**必须 `--no-proxy-server`** |
| 15 | 脚本坑（MSYS 路径转换） | `node probe.mjs` → `Cannot find module 'C:\c\Users\…'`；`ERR_UNESCAPED_CHARACTERS: Request path` | 传 Windows 风格路径 `C:/Users/…` 并设 `MSYS_NO_PATHCONV=1` |
| 16 | 脚本坑（后台与端口） | Go 程序 `&&` 链尾加 `&` → 整链后台化、日志不生成；15050/15060 `EADDRINUSE`（残留进程，其中一个是**未签名的便携 python**，它曾污染过一次实验结果） | 中继启动用独立命令；每次先清理端口占用 |
| 17 | 脚本坑（进程等待） | `retest-matrix.sh` v1 把 Edge 放进 `$(...)` → 父进程无法 `wait` → 0 字节 DOM | v2 改为在主 shell 直接后台启动 + `$!` / `wait` |
| 18 | **实验 K 首跑**（16:08，四路同刻） | `node` → 200 / `errcode 10057`；`curl` → 200 / `errcode 10057`；**浏览器直连** → 昵称仍是默认「微信用户」、DOM 含 135 个 qrcode 元素、无快登按钮 → 回落二维码（**非** 10057，见第 20 条）；**浏览器经 node 中继** → 完全相同（两个 DOM 均 44227 B）；中继侧 12 次客户端连接，Chromium 的 **ClientHello 1805 B 经 node 的 socket 送达桥并被接受** | **对照失败，结论不可判**：连「浏览器直连」这条已知在 13:00 拿到过 `errcode 0` 的路径，本轮也 10057 **当时的解读已被推翻**（见第 19–21 条）：浏览器那路并非拿到 10057，而是 TLS 阶段挂死后页面超时回落二维码——「浏览器直连也 10057」不能作为「微信侧状态」的证据 |

| 19 | **旧壳窗口实测**（16:43，决定性） | 旧壳（WebView2）直连桥 → `POST https://localhost.weixin.qq.com:14013/api/check-login` **status=200**；截图显示「使用微信快捷登录 / 小讯智能秘书 / 追梦成真 / 绿色「微信快捷登录」按钮」 | **免扫码窗口一直开着** ⇒「微信侧状态翻转导致 10057」的假设**被推翻** |
| 20 | **独立 Chrome / Edge 直连**（16:40–16:45，25 轮） | 页面能加载（DOM 44227 B、135 个 qrcode 元素、昵称仍是默认「微信用户」），但对桥的请求**无响应、无 `net_error`**，永久 pending | 浏览器那路**到不了业务层**；二维码是页面自身超时后的兜底，**不是**收到 10057 |
| 22 | **旧壳窗口里人工点「微信快捷登录」**（16:58） | 桥侧 `POST https://localhost.weixin.qq.com:14013/api/authorize` **status=200**（快登点击**被桥接受**）；但 16:58:48 页面回跳到 `/videogen/login?oidc_error=state`，全程**没有** `oidc/exchange` | 免扫码的**点击链路成立**（WebView2 承载 ⇒ 桥应答 ⇒ 出快登按钮 ⇒ 点击被接受）；失败在后端 **state 校验**：16:43 那次是把 qrconnect URL **直接喂给**旧壳的，state 由外部 curl 铸造、**state cookie 没进这个 WebView2 的 cookie jar** → 后端拒 |
| 21 | **Chromium 经独立 node 中继**（16:45） | 中继把 Chromium 的 ClientHello（1931–2027 B）送达桥，**桥零回包** | **中继路线作废**；实验 K 收口为「否」（§7） |

**本轮未完成的实验**：桥的准入规则本体仍未定位（§3.4 两个矛盾）；落地修法见
[wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) 的 Step 0。

**收尾清理项**：临时中继/探针进程与端口（14443 / 14445 / 15050 / 15051 / 15060 / 15070 / 15080 / 15090）
用完需 `Stop-Process` 收干净；`desktop/src/node_modules/electron/dist/` 已被外部操作清空
（`octopnode-test.exe` 副本随之消失）。

## 13. 当前结论与续做入口

### 13.1 判定汇总

| 问题 | 状态 |
|---|---|
| 新壳免扫码卡在哪一层 | **承载形态**：只有 `msedgewebview2.exe` 形态能过；`electron.exe` / `chrome.exe` / `msedge.exe` 均被挂死（§3.2） |
| 闸 A 规则本体 | **未定位**；已知**不是**单纯的「进程映像」——同一条 node 中继上，node 自己的 ClientHello 通过、Chromium 的被挂死（§3.4 矛盾二） |
| 闸 B 是否存在 | **存在，但表述需修正**：脚本客户端得 `10057`；独立 Edge/Chrome **根本没有业务响应**（TLS 阶段挂死）；只有 **WebView2 得 `errcode 0`**（§4） |
| 10057 的成因 | **已收口**：只有**脚本类客户端**（node / curl / python）会拿到；浏览器那路是**挂死**不是 10057（§4、第 20 条）。「微信侧状态导致 10057」**被推翻**（第 19 条） |
| 实验 K（Chromium 经中继能否快登） | **已收口：否**——桥收到 Chromium 的 ClientHello 但零回包（§7、第 21 条）。中继路线作废 |
| Electron 主进程自建中继 | **不可行**（§5） |
| 旧壳为什么能 | WebView2 承载授权页 → 两闸皆过（§11）。**新壳照抄这条路**：Go/Wails 独立 WebView2 宿主（[wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md)） |
| LNA 权限 / 直连代理 / iframe allow | 新壳**已做对**，不是失败原因 |
| **桥的生命周期** | **`14013` 由 `Weixin.exe` 提供**：客户端进程不在 ⇒ 无监听 ⇒ 10061 connection refused，且**不会自恢复**（须重启微信客户端）。2026-12-03 22:27 客户端退出（`ilink/netbridge/*.ini` 同时重写）。**2026-12-04 补一条：客户端在运行但没登录 ⇒ 桥同样不起**——`ilink` 组件根本没启动（当天只有 `main/host` 日志、没有 `ilink_*.xlog`，`xwechat\wechat\` 目录与 `wxid_*` 账号目录都不存在），此时窗口停在 296×388 的登录窗。⇒ 免扫码静默退化为二维码时，**先查 14013、微信进程和微信登录态**，而不是查我们的代码 |
| WebView2 独立宿主路线是否成立 | **已成立**（2026-12-03 22:18）：独立 Go 进程内 WebView2 158.0.4370.45 拿到 `check-login 200 / errcode 0` + 快登按钮（真实昵称），用户点一次即拿到授权 code，无 `oidc_error=state`。详见 [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) §9 |

### 13.2 下一步（按优先级）

1. ~~**先做落地路线的前置门**~~ —— **已完成（2026-12-03 22:18）**：最小 WebView2 宿主**两级判定全部通过**
   （`errcode 0` + 快登按钮 + 点一次拿到 code），**WebView2 宿主路线成立**，无需回到 §3.4 抓包比对。
   接下来的落地拆解见 [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) §9。
2. **Step 1–4**：宿主成型 → Electron 接入 → 打包 → 端到端回归（验收条目 A1–A8 见该文档 §10）。
3. **保留（不阻塞）**：§3.4 的两个矛盾仍未解释——桥放行规则的本体。若 WebView2 运行时升级后免扫码**静默失效**，
   这条就是唯一的排查线索（届时对比 WebView2 与 Edge 的 ClientHello 字节差异）。

### 13.3 与其它文档的关系

- [wechat-open-login.md](./wechat-open-login.md) —— 功能口径与「从这里继续」清单；本篇是它的**技术根因附录**。
- [diagnostics/wechat-quick-login/README.md](./diagnostics/wechat-quick-login/README.md) —— 新壳 Run1/Run2/Run3 的
  历史诊断（LNA 权限与 iframe allow 的教训）；本篇是 Run4 之后的**根因定位**。
- 知识库镜像：`C:\MyVault\16.商用项目情况\各项目进展情况\WeChatBridge\2026-12-03-微信本机桥准入机制与免扫码排查全记录.md`。
