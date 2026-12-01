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
