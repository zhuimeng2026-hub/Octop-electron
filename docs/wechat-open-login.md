# 微信开放平台（网站应用）登录

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-04

Octop 的 Dashboard 可以用**微信开放平台网站应用**的扫码登录代替账号密码登录：
浏览器打开微信官方的扫码页 → 用微信扫 → 授权后微信带 `code` 回调 Octop →
服务端换 `openid` → Octop 按 `openid` 找到或创建用户 → 正常签发 JWT。

参考实现：`/opt/WeChatBridge/server/internal/wechat/client.go`（同一套微信协议）。

## 前提：三套 AppID 别搞混

三个后台的 AppID 都是 `wx` 开头，长得一模一样，填错时**报错发生在浏览器那一步**，
不是填表单的时候：

| 体系 | 后台 | 能否用于本功能 | OAuth 端点 | scope |
|------|------|----------------|-----------|-------|
| 小程序 | `mp.weixin.qq.com` | ❌ | — | — |
| 公众号 / 服务号 | `mp.weixin.qq.com` | ❌ | `/connect/oauth2/authorize` | `snsapi_base` / `snsapi_userinfo` |
| **开放平台 网站应用** | `open.weixin.qq.com` | ✅ | `/connect/qrconnect` | `snsapi_login`（唯一） |

拿小程序或公众号的 AppID 去调 `qrconnect`，微信回
**errcode 10005「Scope 参数错误或没有 Scope 权限」**——因为 `snsapi_login`
只属于开放平台网站应用。

## 配置

1. 开放平台（`open.weixin.qq.com`）建**网站应用**，拿到 AppID / AppSecret。
2. 在「网站应用 → 授权回调域」填**域名**（不含协议、不含路径、不含端口），
   例如 `ocbot.aixifs.com`。Octop 实际回调的完整 URL 是
   `https://<域名>/<base_path>/api/auth/oauth/callback`，路径不用登记。
   微信只校验域名，所以 Octop 挂在子路径下（`OCTOP_BASE_PATH=/videogen`）不影响。
3. Octop 后台 → 用户 → SSO → **微信开放平台**，填 AppID / AppSecret，启用。
   或直接调 API：

   ```bash
   curl -X PUT https://host/api/auth/oauth/providers/wechat_open \
     -H "Authorization: Bearer <admin token>" \
     -H 'Content-Type: application/json' \
     -d '{"enabled":true,"display_name":"微信","client_id":"wx...","client_secret":"..."}'
   ```

4. 「测试连接」会拿 AppID/AppSecret 打一次 token 端点（用一个不可能存在的 code）：
   凭据正确时微信回 `errcode 40029 invalid code`，凭据错误时回
   `40013 invalid appid` / `40125 invalid appsecret`——**凭据正确才是 40029**。

## 实现要点（改代码前先读）

- **`scope` 固定 `snsapi_login`**，由协议规定，不能换成 `snsapi_userinfo`。
- **`#wechat_redirect` 片段必须有**。少了它微信渲染**白屏**而不是报错，症状是
  「扫了码没反应」。
- **只认 body 里的 `errcode`**，不看 HTTP 状态码。微信大量错误是 `200` + errcode。
- **用户资料取不到不算失败**。`/sns/userinfo` 经常被限流或回 `48001`，此时昵称头像
  为空，但登录照常成立——权限永远只认已验证的 `openid`。
- **AppSecret 在 query string 里**，所以错误信息不能回显请求 URL
  （httpx 的错误消息里带 URL）。本适配器只回错误类别，不回 URL。
- **code 一次性、约 5 分钟过期**，失败不能重试。
- **身份用 `openid`**，不是 `unionid`。`unionid` 只有在开放平台账号下绑定了公众号 /
  小程序时才有；`openid` 是网站应用内的唯一标识，也是权限依据。
- 自己渲染 qrconnect URL 的二维码**不能完成登录**：真正可扫的码
  （`open.weixin.qq.com/connect/qrcode/<uuid>`）嵌在微信官方页面的 HTML 里，
  只有真浏览器加载那个页面才有。本功能走官方页面，不自绘二维码。
- **免扫码还依赖浏览器直连本机微信桥**（`https://localhost.weixin.qq.com:14013`）。
  该桥对「谁打开 TCP 连接」和「谁发起 HTTP 请求」各有一道准入闸，协议细节、实测数据与
  新壳阻断点见 [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md)。
- **免扫码的前提是 PC 微信客户端「开着且已登录」**：本机桥由 `Weixin.exe` 提供，
  且只在**登录态**下才启动（未登录时连 `ilink` 组件都不起，端口无监听）。
  桌面壳因此在**开授权窗之前**先探桥：不通就在窗口里显示
  「请先打开并登录 PC 微信客户端」并每 2 秒重探，探到后**自行**继续，
  **不会**静默退化成二维码（新壳的实现规格见
  [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) §4.8）。

## 排错

| 现象 | 原因 |
|------|------|
| 扫码页白屏 | 少了 `#wechat_redirect` |
| `errcode 10005` | AppID 不属于开放平台网站应用（用了小程序/公众号的 AppID） |
| `errcode 40013` / `40125` | AppID / AppSecret 填错或不是同一应用的 |
| `errcode 40029` | code 过期（约 5 分钟）或已用过；重走一次扫码流程 |
| 回调后报 `state` 错误 | 登录态 cookie 丢了（跨站或被中间层剥掉），或超过 10 分钟有效期 |
| 回调 404 | Octop 的 `base_path` 与反向代理转发方式不一致（见 `docs/deployment-pitfalls.md`） |
| 登录成功但没有昵称 | `/sns/userinfo` 被限流，登录本身是成功的 |
| 桌面壳授权窗显示「请先打开并登录 PC 微信客户端」 | 本机微信桥未就绪：PC 微信客户端没开，或开了但**没登录**（桥由客户端进程提供，只在登录态下启动）。登录后窗口**自动**继续，不需要重新点 |
| 授权页只出现二维码、没有「微信快捷登录」按钮 | 桥没应答（同上一行）。桌面壳会先探桥并给出提示；浏览器 / Dashboard 走的是扫码路径，没有快登按钮 |

## 2026-12-01 develop 评估

评估仓库为 `zhuimeng2026-hub/Octop-electron`，基线为 `develop@bf0ae3c806db7c159b33fb148c6c6b7b8a490fbc`。以下结论基于源码、历史提交和聚焦测试。真机验收统一从 [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) 继续。

### 第一阶段 · 免扫码可行性

**能做成「点击微信登录 → 在电脑上确认 → 进入 Octop」。当前绿色版代码已包含接入，实际安装包是否能完成这条链路仍需验证。** 微信网站应用快速登录使用本机已登录、未锁定的 Windows 微信，由微信呈现确认或二维码。可用性受微信版本、环境及微信侧策略影响。公开说明记录的 Windows 版本起点为 3.9.11，实际支持范围以候选包实测为准。

| 入口 | 基线行为 |
|---|---|
| Windows 绿色执行版 | Dashboard 调用 preload 中的登录桥。目标路径由主进程打开隔离授权窗，加载后端同源页，再嵌入微信 `wxLogin.js`（`fast_login: 1`、`self_redirect: false`）。组件加载失败则跳转官方二维码页。该路径在 `aa1ff130` 引入。 |
| 浏览器及冻结的远程薄壳 | Dashboard 走普通 OAuth 弹窗，访问后端返回的 `qrconnect`。远程薄壳只注入视频桥。快捷确认能否出现由实际微信授权页和运行环境决定，不能沿用绿色版的代码结论。 |
| 桌面开发桥 | `main/dev-sso.ts` 维护另一条授权窗链路，直接打开 `qrconnect`。调试或新版打包前须确认 Dashboard 命中的实际 IPC。 |

微信授权后，原有外部 HTTPS 后台验证 OAuth state cookie、换取微信身份并按网站应用的 `openid` 建立 Octop 用户会话。绿色版 IPC 设计是交给 Dashboard 一个可向后台兑换的短效一次性登录码，再由 Dashboard 换取会话。该流程沿用现有网站应用 AppID、回调域与账号映射。Octop 快速登录要求用户明确确认。已有 Octop 会话仍然有效时可继续使用，远端绿色版的本地设备会话续期为禁用状态。

仓库旧版对照记录将 Wails 时的免扫码体验归于同一微信网站授权交互。此次没有旧 Wails 候选包、原机日志或账号条件，无法确认当时的具体渲染模式与可用范围。历史入口见 [旧版差距对照](./GAP-ANALYSIS-octop-vs-octop-electron.md)。

Windows 适配的源码证据见 [授权窗口](../desktop/src/main/sso/desktop-sso.ts#L197-L301)、[权限和 URL 辅助函数](../desktop/src/main/sso/sso-url.ts) 与 [外部 HTTPS 后台约束](./PRD.md#411-禁用本机后台s7的执行口径)。公开资料见 [微信开放平台网站应用登录文档](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)、[腾讯云社区的组件参数说明](https://developer.cloud.tencent.com/article/2434546?policyId=1004) 和 [Windows 快速登录公开记录](https://blog.boringhex.top/posts/3e7a1f899fa8/)。本次官方文档和组件地址无法直接读取，最低版本及适用条件按公开记录与候选包实测核对。

聚焦验证在 `desktop/src` 执行 `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/sso/desktop-sso.test.ts main/sso-validation.test.ts`，17 项通过。用例覆盖 URL、权限辅助判断和授权参数解析。Electron preload 执行、微信客户端探测、用户确认和后台真实回调仍需单独验证。

续做点为核对绿色执行版的 preload、IPC、授权窗和部署回调，再补真机验收判据。

### 第二阶段 · 登录代码质量与修复顺序

| 优先级 | 代码证据与影响 | 建议与验收 |
|---|---|---|
| P0 | [完整 preload](../desktop/src/preload/index.ts#L173-L184) 先把 `window.octopDevSso` 绑定到 `devSsoRequest`，[文件末尾](../desktop/src/preload/index.ts#L236-L244) 又尝试绑定到 `ssoRequest`。Dashboard 只读这个全局键。Electron 拒绝覆盖已有桥接键，因此绿色版可能仍命中直接打开 `qrconnect` 的开发路径，快登组件链路可能未被调用。 | 先保留单一对外桥方法，让生产绿色包明确调用快登授权路径。用真实 Electron 执行 preload，断言只注册一次、无 preload 异常，点击后命中预期 IPC 并进入组件链路。现有 Node helper 测试和打包字符串检查覆盖不到运行时选择。 |
| P0 | [权限请求回调](../desktop/src/main/sso/desktop-sso.ts#L59-L75) 优先用顶层 `webContents.getURL()`。嵌入模式顶层是 Octop HTTPS，实际申请权限的是微信 iframe。Electron 为子框架请求仍传顶层 WebContents，现有请求处理可能拒绝微信 iframe。纯函数测试只传入现成 URL。 | 权限判断使用 Electron 提供的实际请求方数据并限定可信微信 HTTPS origin 和隔离授权窗。补事件级测试，覆盖顶层 Octop 与微信 iframe 分属两个 origin 的情形，以及非授权来源被拒绝。Windows 中验证授权交互，保留二维码回退。 |
| P1 | [正式授权窗](../desktop/src/main/sso/desktop-sso.ts#L166-L195) 主要监听完成码，和 [开发授权窗](../desktop/src/main/dev-sso.ts#L40-L119) 的 IPC 发送者、精确路由、单次尝试及新窗口规则分叉。正式路径的授权 URL、回调路径与授权窗日志也需要更严格的一致性。 | 复用现有验证逻辑，统一可信主框架、提供方和回调路由校验、窗口导航及新窗口约束。对同一登录窗口只允许一个进行中的尝试，结束时清理会话。日志统一用阶段和脱敏错误类别。用测试证明正常回调能通过，过期、取消和重复点击可恢复。 |
| P1 | [正式授权窗](../desktop/src/main/sso/desktop-sso.ts#L197-L301) 运行时注入第三方组件，脚本构造成功即记录 `ok`，尚未证明 iframe 成功显示。回调的 `oidc_error` 也没有直接结束主窗口的等待。静态包、CSP、iframe、代理和远端授权域均会影响结果。 | 首轮保持现有 OAuth API，先区分组件加载、授权页就绪、回调错误和兑换结果。为组件失败提供可见且同窗口的二维码降级，回调错误立即通知主界面并允许重试。后续将授权页迁入专用同源页面再评估，避免把运行时脚本改造和接线修复放在同一批。 |

后端现有 [state cookie](../src/octop/api/common/sso_cookie.py#L32-L49)、[OAuth 回调](../src/octop/api/routers/auth_oauth.py#L126-L176) 和 [一次性兑换](../src/octop/infra/auth/sso/service.py#L267-L401) 给两种微信交互共用。现阶段优先改 Electron 接线与授权窗，后台沿用既有身份链路。保持授权回跳为顶层导航，验证带部署前缀的 SameSite=Lax cookie 随回调发送。

框架依据见 [Electron contextBridge 同名覆盖行为](https://github.com/electron/electron/issues/33460)、[Session 权限回调说明](https://www.electronjs.org/docs/latest/api/session) 和 [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)。

续做从本表两项 P0 开始。真机验证记录统一落在 [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)。在同一候选包确认免扫码和扫码都能进入 Octop 后，再以该候选 SHA 作为快登交付依据。

## 2026-12-03 Windows 真机调试断点

目标是在电脑微信已登录且未锁定时，点击「使用微信继续」，在电脑上确认后进入 Octop。当前仅复核 Windows 客户端、前端和本机微信探测，未检查后端。待完成的候选包验收见 [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验)。

### 已验证的现象

| 项目 | 证据与结果 |
|---|---|
| 调试基线 | 新版 `C:\Octop-electron` 为 `develop@f5b054b8`，Electron 45.0.0 / Chromium 156。旧版 `C:\Octop` 为 `main@0a30abfc`，对照使用已有的 Wails / WebView2 `desktop\src\bin\Octop.exe`。电脑微信版本为 4.2.0.13。 |
| 新版热加载启动慢 | `utils\dev-hot.ps1 -RebuildShell` 的 `logs\desktop.log`（北京时间 07:22:00 至 07:23:27）显示，Vite 报就绪后约 81 秒才开始 Dashboard 鉴权，之后约 6 秒进入登录页。窗口实际显示「使用微信继续」。本机 Vite 首页和入口脚本复测返回 200。具体耗时模块尚未定位。 |
| 新版授权与扫码 | 当前 preload 命中 `ssoRequest`，已调用隔离授权窗和微信 `wxLogin.js`，日志记录了 `fast_login=1` 和微信 iframe。上节两项历史 P0 所指的同名桥覆盖和请求方 URL 优先级，在本基线已分别改为单一桥和优先使用 `details.requestingUrl`。本次扫码取得兑换码并进入已登录状态。 |
| 快登失败位置 | 微信进程在 `127.0.0.1:14013` 和 `:14016` 监听，系统解析 `localhost.weixin.qq.com` 为 `127.0.0.1`。微信组件实际探测了 `14013`，未探测 `14016`。Chromium 网络日志显示 `14013` TCP 连接成功，两次各发送 1805 字节的 TLS 握手后都收到 0 字节，连接关闭并报 `ERR_CONNECTION_CLOSED`。同次 OPTIONS 预检失败，未获得可用探测响应。原始网络日志已删除，诊断实例的普通桌面日志仍在 Windows 临时目录 `octop-sso-net-trace\desktop.log`。 |
| 已排除的改动 | 在独立 Electron 验证实例中仅限制授权会话 TLS 上限为 1.2，仍复现同样的断连。系统 TLS 客户端默认设置可协商到 TLS 1.2，单独加大 ClientHello 至 1805 字节也能收到握手响应。具体不兼容的握手参数或客户端行为尚未确认。临时改动已撤回并重新构建。 |
| 旧壳对照进度 | 旧日志确认此前用本机 Vite 加远程授权地址。2026-12-03 08:02:59 启动的 PID `7728` 没读到远程目标，进入内置运行时分支。08:04:54 旧壳导航到了 `127.0.0.1:8088`，页面返回 JSON `Not Found`，本次尚未进入微信授权。旧版 `5183` 的 Vite 已启动，`/videogen/` 返回 200。自动启动旧 EXE 的命令曾被执行环境拦截，旧壳需要在用户的 PowerShell 中启动。 |
| **旧壳免扫码机制** | 旧壳（`C:\Octop`，Wails/WebView2）在开发模式给浏览器加一条 Chromium 参数：`--host-resolver-rules="MAP localhost.weixin.qq.com 127.0.0.1"`，把本机微信桥域名钉回回环——见 `desktop/src/dev_mode.go:86-94`，引入自提交 `7cd27884`（*fix(desktop): repair dev-mode blank screen and WeChat quick login*）。注释写明：解析不到 `127.0.0.1`（fake-IP 代理把该名字答成 `198.18.x.x`）时探测全失败，登录页只剩二维码。 |
| **旧壳真机成功记录** | `C:\Octop\desktop\src\bin\desktop-nav.log`：2026-12-03 10:16:35 以开发模式连 `http://127.0.0.1:5183/videogen/`（`:3680`），10:18:54 走通 `/api/auth/oauth/oidc/exchange`（`:3699`），10:19:00 进入 `/videogen/chat`（`:3701`）——**免扫码路径在旧壳上当天确实走通**。同刻本机系统代理为关闭态（`ProxyEnable=0`，`127.0.0.1:7897` 无监听），故该成功**不经过任何代理**。 |
| **本机微信桥现状** | 微信进程（`Weixin.exe`）同时监听 `127.0.0.1:14013` 与 `127.0.0.1:14016`。桥的证书是 DigiCert OV 真证（`CN=localhost.weixin.qq.com`，2026-11-18 至 2027-06-04），Node 校验 `authorized: true`。桥当前健康：Node 直连 `POST https://localhost.weixin.qq.com:14013/api/check-login` 返回 **HTTP 200**（响应体 `errcode 10057` 属业务层，非传输失败）。 |

### 2026-12-03 新壳直连失败：已排除项与决定性对照

新版 Electron 壳（`C:\Octop-electron`，Electron 45 / Chromium 156）在授权窗内**直连** `14013` 失败，表现为
`ERR_CONNECTION_ABORTED` / `ERR_CONNECTION_CLOSED`。以下均已用实测排除，**不要再重复**：

| 假设 | 实测 | 结论 |
|---|---|---|
| ALPN 协商 | Node 无 ALPN / `http/1.1` / `h2` 全部握手成功 | 排除 |
| 密钥交换组 | `X25519` / `P-256` / `X25519MLKEM768` 强制 TLS1.3 全部 `ECONNRESET`；强制 TLS1.2 全部成功 | 仅对 **node/OpenSSL 的 ClientHello** 成立；**Chromium 的 TLS1.3 握手完全正常**（见 [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md) §4） |
| ClientHello 内容 | 抓到 Chromium 的 CH 原样重放 → 桥回 5655 字节 | 排除 |
| TLS 记录分片 | 拆成 2 条记录 / 拆成 2 次 TCP 写 / 头体分开写，四种全部成功 | 排除 |
| 证书 | DigiCert 公信真证，Node 校验通过 | 排除 |
| Chromium 参数 | `--ssl-version-max=tls1_2`、`tls1_3`、`--disable-features=PostQuantumKeyAgreement` 全部无效 | 排除 |
| 解析 / 代理 | netlog 显示 `proxy_chain=[direct//]`、`address=127.0.0.1:14013`；系统代理关闭 | 排除 |

**决定性对照**（同一分钟、同一个 Electron 应用、同一 partition、同样 `setProxy({mode:"direct"})`）：

| 路径 | 结果 |
|---|---|
| 直连 `14013` | `FAILED`，11ms；netlog 为 `net_error -103 / os_error 10053`（`WSAECONNABORTED`，本机中止，非对端 RST） |
| 经 `127.0.0.1` TCP 中继转发到 `14013` | **`status=200`，317ms** |

即：**TLS 字节与握手过程都没问题，桥只在「Chromium 直连 14013」这一种情况下中止连接**。后续定位已把原因收敛到
**「谁打开到桥的 TCP 连接」**：桥在**建连后、任何 TLS 字节之前**就会掐断不属于放行名单的进程映像
（`electron.exe`、`powershell.exe`、未签名的自建 exe 均被掐；`node.exe`、`python.exe`、
`C:\Windows\System32\curl.exe`、`msedge.exe` 被放行，且**改名或复制都不改变判定**）。
完整实测表、否证项与结论见 [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md)。
旧壳用的是 WebView2 158（`msedgewebview2.exe`），在放行名单内，因此不受这条限制影响。

### 从这里继续

1. **「Electron 主进程内自建中继」已判定不可行**（2026-12-03 实测）：中继的 socket 由 `electron.exe` 打开，
   桥在**建连后、任何 TLS 字节之前**就掐断该进程映像（`ELECTRON_RUN_AS_NODE=1` 与改名副本同样被掐）；
   独立 `node.exe` 做中继则稳定成功。免扫码因此**不能在 Electron 壳内自举**，必须引入一个被放行的外部进程。
   完整实测、微信侧协议（`/api/check-login`、`/api/authorize`、端口表、CORS/PNA 预检头）与剩余阻断点见
   [wechat-local-bridge-gate.md](./wechat-local-bridge-gate.md)。断点续做的第一步是其中的**实验 K**：
   让 Chromium 的请求走「被放行进程打开的 socket」，确认业务层能否拿到 `errcode 0`。
2. **修复候选已换成独立的 WebView2 授权宿主**（Go/Wails，`desktop/sso-host/`），Step 0–Step 3 已落地：
   宿主侧两级判定（桥接 `errcode 0` + 回调拿到 code）已两轮复现，Windows x64 打包已带上宿主 exe。
   **仍未验证的是宿主与 Electron 串起来后的端到端走查**（快登按钮 → 电脑确认 → 拿到 JWT → 进主界面，
   以及宿主缺失 / 开假 IP 代理 / 关窗取消三种退化形态）——统一在
   [T-002](./todo.md#t-002--真实微信扫码--远程回调--桌面会话恢复--只读业务-api-复验) 里判定，
   实现与验收口径见 [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md)。
3. 旧壳（`C:\Octop`）免扫码当天已走通（见上表），可作为对照基准；需要复现旧壳时按 [旧版开发启动文档 §6.1](./develop-desktop-debug-env.md#61-直接启动已构建-exe推荐绕开-wails3-dev-的-build-阶段) 在管理员 PowerShell 中启动：

   ```powershell
   $env:OCTOP_DESKTOP_DEV = '1'
   $env:OCTOP_DESKTOP_DEVTOOLS = '0'
   $env:OCTOP_DESKTOP_URL = 'http://127.0.0.1:5183/videogen/'
   $env:OCTOP_DESKTOP_AUTH_URL = 'https://ocbot.aixifs.com/videogen'
   & 'C:\Octop\desktop\src\bin\Octop.exe'
   ```

本次 `desktop/src` 的 `node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/sso/desktop-sso.test.ts` 通过 23 项。撤回 TLS 试验后 `pnpm run build` 通过。旧壳同机免扫码结果已确认；新壳的免扫码承载已换成 WebView2 宿主（见上），端到端仍待真人走查。
