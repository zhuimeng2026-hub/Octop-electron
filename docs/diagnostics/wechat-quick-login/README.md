# 微信免扫码登录 — 真机诊断日志

> 这是 Run 1/2 的历史诊断记录。后续代码复核、修复状态及 Windows 验收步骤见 [修复方案](remediation.md)。
> Run 3（2026-12-01 20:53）的结论与根因分析见 [Run 3 诊断](run3-tls-blocker.md)。
> **性能问题（「点微信登录很慢」）的分阶段定位见 [宿主耗时报告](sso-host-latency-2026-12-06.md)**，
> **修复过程（分阶段、含实测与验收）见 [登录延迟修复记录](login-latency-fix-2026-12-06.md)**——
> 那条路已经跑通；卡的不是链路，而是**冷 TLS 握手 + 系统代理跳数**（首屏 1.6 MB 不是主因，已被实测推翻）。
> 配套诊断脚本在 [scripts/wechat-login/](../../../scripts/wechat-login/)。

本目录保存「微信快速登录（免扫码）」问题的真机运行日志，供接手排查的 Agent 分析。

## 日志清单

| 文件 | 时间（本地） | 构建版本 | 说明 |
|---|---|---|---|
| `desktop-2026-12-01-1625-run1-old-build.log` | 2026-12-01 16:24–16:25 | 1.5.3 **旧包**（仅含桥修复，无 LNA 权限名修复、无 iframe allow 诊断） | 第一轮真机测试。**探测全部失败 → 仍显示二维码 → 用户扫码登录成功** |
| `desktop-2026-12-01-1741-run2-lna-allow.log` | 2026-12-01 17:41 | 1.5.3 含 iframe allow 修复 | 第二轮真机测试。allow 已生效，但探测仍失败 |
| `desktop-2026-12-01-2053-run3-portable-lna-tls-blocked.log` | 2026-12-01 20:53 | 1.5.4 portable exe，`develop@a07b3423`（含完整 LNA 修复） | 第三轮真机测试。**探测首次真的发出（14 条 SENT）→ 卡在 Chromium↔微信 TLS 不兼容 → 扫码登录成功** |

## 关键证据（run1）

```
08:24:48.550 INFO [sso] frame navigation https://open.weixin.qq.com/connect/qrconnect
08:24:48.551 INFO [sso] wxLogin.js embedded: jssdk + fast_login=1 + LNA iframe
08:24:48.979 WARN [sso] wechat local probe FAILED net::ERR_CONNECTION_REFUSED /api/check-login   ×5
08:24:48.982 WARN [sso] wechat local probe FAILED net::ERR_CONNECTION_CLOSED  /api/check-login
08:25:00.466 INFO [sso] frame navigation .../oauth/callback        ← 扫码后回调
08:25:01.003 INFO [sso] oidc-complete code captured; resolving      ← 扫码登录成功（非免扫码）
```

结论：**wxLogin.js 注入成功、iframe 也正常导航到 qrconnect，但本机微信探测（check-login）全部失败**，
所以快登没出现，用户是扫码登录的。这正是需要修复的目标。

注意这份日志是旧包，没有 `wx=3.x/4.x` 端口标注、没有 `permission check` LNA 行、没有 `wx iframe state` 行——
这些诊断是后续版本才加的，见分支 `feature/wechat-quick-login-lna-fix`。

## 后续日志去哪找

新版 exe（`D:/Octop-sso-test/Octop-SSO-Test.exe`）通过 `OCTOP_LOG_DIR` 环境变量把日志固定落盘：

- 双击 `D:/Octop-sso-test/启动.cmd`（设了 `OCTOP_LOG_DIR=D:\Octop-sso-test`、清代理变量）
- 日志固定在 `D:\Octop-sso-test\desktop.log`
- 跑完后把该文件复制进本目录，命名 `desktop-YYYY-MM-DD-HHMM-runN-<描述>.log`

## 排查时的关键日志行

```
[sso] permission check <perm> origin=... granted=?     ← LNA 权限是否授予（loopback-network）
[sso] wechat port probe port=... status=/error=...     ← 页面内探测微信各端口的结果
[sso] wx iframe state src=... allow=... size=... body=... ← iframe 实际渲染状态（定位 "not found" 白屏）
[sso] wechat local probe OK/FAILED wx=3.x|4.x ...      ← wxLogin.js 的 check-login 探测结果
```

## 根因确认（2026-12-01 第二轮日志 + 本机直连验证）

第二轮日志 `D:/Octop-sso-test/desktop.log`（17:41 本地）关键行：

```
09:41:31.150 WARN wechat local probe FAILED ... net::ERR_CONNECTION_REFUSED 13014
09:41:31.157 WARN wechat local probe FAILED ... net::ERR_CONNECTION_CLOSED  14022
09:41:31.177 INFO wxLogin.js embedded: jssdk + fast_login=1 + LNA iframe
09:41:33.643 INFO wx iframe state ... allow=local-network-access; local-network; loopback-network
09:41:57.842 INFO frame navigation .../oauth/callback        ← 仍是用户扫码
```

本机独立验证（排除环境问题）：

- `Get-Process Weixin`：微信 4.x 在运行；`Get-NetTCPConnection -State Listen`：
  **14013 / 14016 / 14019 / 14022 / 14023 全部由 Weixin.exe 监听**。
- `curl --noproxy '*' -X POST https://localhost.weixin.qq.com:14013/api/check-login`
  → **HTTP 200**，证书有效，响应头 `Access-Control-Allow-Origin: https://open.weixin.qq.com`。
- 环境代理 `https_proxy=http://127.0.0.1:50767` 的 NO_PROXY **不含** `localhost.weixin.qq.com`。

结论（三个叠加问题）：

1. **微信客户端和服务端都正常**，卡点全在 Electron 请求路径。
2. **Permissions-Policy 注入时机错了**：iframe 的 `allow` 在导航提交时就解析冻结，
   旧代码在 `new WxLogin()` 之后才 `setAttribute("allow", ...)` —— 太晚。
   而且顶层 backend 文档响应头没有 LNA 策略，iframe 的 `allow` 无法委派父文档没有的能力。
   所以探测在 Permissions-Policy 层就被拒，日志里**完全没有 LNA permission check 回调**。
3. **环境变量代理劫持 loopback**：Electron SSO session 继承 `http(s)_proxy`，
   把 `localhost.weixin.qq.com` 探测送进沙箱代理，得到 `ERR_CONNECTION_ABORTED/CLOSED`。

## 本轮修复（feature/wechat-quick-login-lna-fix）

- `sso-url.ts`：新增 `LNA_IFRAME_ALLOW`、`LNA_RESPONSE_POLICY`、`withLnaResponsePolicy()`，
  注入 Permissions-Policy 时保留其他指令、去掉旧的 LNA 声明。
- `desktop-sso.ts`：
  - SSO session `setProxy({ mode: "direct" })`，强制直连，绕过 env 代理；
  - `webRequest.onHeadersReceived` 在 mainFrame/subFrame 文档上注入
    `Permissions-Policy: local-network-access=*, local-network=*, loopback-network=*`；
  - 在加载 wxLogin.js **之前** patch `document.createElement("iframe")`，
    让 iframe 一创建就带完整 allow（`local-network-access; local-network; loopback-network`）；
  - 新增诊断行：`wechat local probe SENT`、`LNA permission state`、
    `LNA permissions-policy injected`、session proxy 状态。
- 聚焦单测 21 项全绿，`tsc --noEmit` 通过；全量测试交 CI。

## 下一步验证

重跑 `D:/Octop-sso-test/启动.cmd`，看新 `desktop.log` 是否出现：

```
[sso] session proxy = direct
[sso] LNA permissions-policy injected resource=mainFrame ...
[sso] LNA permission state local-network=granted | loopback-network=granted | ...
[sso] wechat local probe OK wx=4.x 200 POST 14013 /api/check-login
```

若出现 `probe OK` 但仍二维码 → 问题在 wxLogin.js 与微信客户端握手，不在 Electron 权限层。
若 `LNA permission state` 仍 `prompt/denied` → 需进一步在 session 层预授权限。

分支：`feature/wechat-quick-login-lna-fix`。
