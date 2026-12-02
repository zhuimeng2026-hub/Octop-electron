# Run 3（2026-12-01 20:53）— 登录链路打通，探测卡在 Chromium ↔ 微信 TLS 不兼容

> 本轮使用 `feature/wechat-quick-login-lna-fix` 合入后的 `develop@a07b3423`，
> 以 portable 单文件 exe 构建（1.5.4）。**登录成功**，但**免扫码探测仍失败**。
> 日志：[`desktop-2026-12-01-2053-run3-portable-lna-tls-blocked.log`](desktop-2026-12-01-2053-run3-portable-lna-tls-blocked.log)

## 一句话结论

LNA / Permissions-Policy 那一层**已经修好了**（探测第一次真的发出去了），
现在挡路的是**微信 loopback 服务器的嵌入式 TLS 实现与 Chromium(BoringSSL) 不兼容**。
本轮是**扫码**登录（探测全失败 53 秒后回调），免扫码仍未验证通过。

## 时间线

```
12:53:04  [sso] request kind=wechat_open backend=https://ocbot.aixifs.com
12:53:04  [sso] session proxy = direct              ← 代理旁路生效
12:53:04  [sso] LNA permissions-policy injected resource=mainFrame  ← 响应头注入生效
12:53:06  [sso] wxLogin.js embedded: jssdk + fast_login=1 + LNA iframe
12:53:07  [sso] wechat local probe SENT ×14          ← 探测真的发出了（历史两轮为 0）
12:53:07  [sso] wechat local probe FAILED ×14        ← 14013=CLOSED，其余=REFUSED
12:54:00  [sso] navigation .../login/oidc/complete
12:54:00  [sso] oidc-complete code captured; resolving   ← 扫码登录成功
```

### LNA 修复确实生效

`probe SENT` 埋点由 `76036c96` 引入，所以 run1/run2 两份日志里 0 行 **不代表没发出**
（当时根本没有这个埋点）。本轮 14 条 `SENT` + 14 条 `FAILED` 说明：

**请求已经越过 Permissions-Policy 层进入网络栈，卡在网络/TLS 层。**

| 日志 | probe SENT | 结论 |
|---|---|---|
| run1 16:25 旧包 | 0（无埋点） | 被权限层挡住 |
| run2 17:41 LNA allow | 0（无埋点） | 仍被挡住 |
| **run3 20:53 本轮** | **14** | **已放行** |

## 根因定位（netlog + 抓包重放）

### 现象

微信 4.x 正在运行，`14013/14016/14019/14022/14023` 全部由 `Weixin.exe` 监听，
`localhost.weixin.qq.com` 解析到 `127.0.0.1`，hosts 无干扰项。

| 客户端 | 结果 |
|---|---|
| curl | **HTTP 200** |
| Node.js https | **HTTP 200**（cipher=ECDHE-RSA-AES256-GCM-SHA384, TLS1.2） |
| Chromium / Electron | **net::ERR_CONNECTION_ABORTED (-103)** |

### 证据链

1. **服务端只支持 TLS 1.2**：Node 逐版本探测 → TLS1.2 OK，TLS1.3 `ECONNRESET`。
2. **证书完全合法**：DigiCert Secure Site OV G5 签发，`CN=localhost.weixin.qq.com`，
   SAN 恰好 `DNS:localhost.weixin.qq.com`，Node 校验 `authorized: true`。
3. **netlog**：Chromium 发出 ClientHello(1837B) 后 **0ms 内** `type=88 net_error=-103`，
   对应在握手中断（`os_error=10053` = WSAECONNABORTED）。
4. **抓包重放（关键）**：把 Chromium 的 ClientHello 原样重放给服务器，
   服务器**正常回应** ServerHello(TLS1.2, cipher=0xc030) + Certificate + ServerKeyExchange + ServerHelloDone。
   → **服务器接受这个 ClientHello，是 Chromium 收到 ServerHello 之后自己中止。**
5. **对照实验**：Chromium 连本地自签 **TLS1.2-only** 服务器 → **HTTP 200 成功**；
   连本地 TLS1.3 服务器 → 正常。
   → Chromium 的 loopback TLS 本身没问题，**问题专属于微信那个嵌入式 TLS 服务器**。

### 已排除的原因（都实测过）

| 假设 | 实测 | 结论 |
|---|---|---|
| 环境代理劫持 | `resolveProxy` = DIRECT，`setProxy({mode:"direct"})` 生效 | 排除 |
| 权限层拦截 | 14 条 `probe SENT` 已发出 | 排除 |
| 并发连接被拒 | 微信服务器 8 并发 TLS 握手全部 OK | 排除 |
| ClientHello 太大 | 手工构造 115B–1919B hello 全部被静默关闭（服务器只认真实浏览器格式，无法做阈值实验） | 排除 |
| 证书不受信 | `--ignore-certificate-errors`、`setCertificateVerifyProc(cb(0))` 均无效 | 排除 |
| TLS 版本过高 | `--ssl-version-max=tls1_2`（Electron/BoringSSL 不认此开关）、`--disable-features=TLS13`、`PostQuantumKeyAgreement`、`UseQuantumSafeKeyAgreement`、ECH、ALPN、QUIC 全试过 | 排除 |

Chromium 的 ClientHello 特征（供后续参考）：
`key_share` 含 `0x11ec X25519Kyber768Draft00`(1216B 后量子混合组) + `0x1d x25519`(32B)；
`supported_versions` 含 TLS1.3；`supported_groups` = `0xfafa(GREASE), 0x11ec, 0x1d, 0x17, 0x18`。

## 可行的规避方向（未实施）

1. **绕开 Chromium 网络栈做探测**：桌面端用 Node `https` 客户端替 Chromium 打
   `https://localhost.weixin.qq.com:14013/api/check-login`（已验证 200），
   把结果喂给 wxLogin.js。
2. **换授权方式**：不再依赖 wxLogin.js 的 loopback 探测。
3. 继续深挖 Chromium 侧中止的具体原因（目前只定位到"收到 ServerHello 之后"，
   尚未确定是 BoringSSL 的哪一步拒绝）。

## 复现本轮环境

- portable exe 日志跟随 NSIS 自解压目录：
  `%TEMP%\<随机>\data\logs\desktop\desktop.log`（**不在 exe 同级，退出后可能丢**）
- 诊断时务必设 `OCTOP_LOG_DIR` 指向已知目录（它直接写 `<dir>\desktop.log`，无 `logs/desktop/` 子目录）
- 本机跑 Electron/GUI exe 前必须清掉 WorkBuddy 注入的 `ELECTRON_RUN_AS_NODE=1`，
  否则 Electron 退化成纯 Node 进程、秒退且无日志
