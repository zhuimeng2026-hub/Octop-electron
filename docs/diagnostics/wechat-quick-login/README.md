# 微信免扫码登录 — 真机诊断日志

本目录保存「微信快速登录（免扫码）」问题的真机运行日志，供接手排查的 Agent 分析。

## 日志清单

| 文件 | 时间（本地） | 构建版本 | 说明 |
|---|---|---|---|
| `desktop-2026-12-01-1625-run1-old-build.log` | 2026-12-01 16:24–16:25 | 1.5.3 **旧包**（仅含桥修复，无 LNA 权限名修复、无 iframe allow 诊断） | 第一轮真机测试。**探测全部失败 → 仍显示二维码 → 用户扫码登录成功** |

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

## 已知背景与结论（截至本分支提交时）

- 根因假设：Electron 45 / Chromium 156 把 `local-network-access` 拆成 `local-network` + `loopback-network`；
  微信 check-login 探测 `localhost.weixin.qq.com`（loopback 空间），但 wxLogin.js 生成的 iframe 只带
  `allow="local-network-access"`，导致 Permissions-Policy 层拒绝，请求不进 `setPermissionCheckHandler`。
- 已做修复（见分支提交 a2c99abb）：权限名集合兼容三个名字；注入后给 iframe 补
  `allow="local-network-access; local-network; loopback-network"`；加日志 override 与 iframe 诊断。
- **未完成**：真机第二轮仍显示 "not found" 白屏，根因未定位。需用上述新日志定位。
- 分支：`feature/wechat-quick-login-lna-fix`（commit a2c99abb，基于 c809704c）。
