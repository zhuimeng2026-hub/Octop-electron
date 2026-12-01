# 微信开放平台（网站应用）登录

> 类型：参考
> 状态：活文档
> 最新核实：2026-12-01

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
