# 微信登录延迟诊断脚本

这四个脚本是 [docs/diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md](../../docs/diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md)
的配套工具。只用标准库，复制到别处也能跑。

| 脚本 | 用途 |
|---|---|
| `host-timeline.mjs` | 跑 WebView2 宿主，逐轮打时间线（bridge / 后端文档 / oauth / 微信页 / 快登按钮） |
| `net-latency.mjs` | 分层测冷热延迟：后端握手、登录页成本、SPA 下载是否拖慢微信页 |
| `slow-proxy.mjs` | 本地慢代理（默认 +1200 ms），复刻「系统代理开着」的环境 |
| `electron-proxy-matrix.cjs` | Chromium 代理矩阵：直连 / 走代理 / 走代理+域名绕过 |

## 用法

```bash
# 宿主时间线（需要微信客户端已登录，127.0.0.1:14013 在监听）
node scripts/wechat-login/host-timeline.mjs --rounds 3

# 延迟分层
node scripts/wechat-login/net-latency.mjs https://ocbot.aixifs.com/videogen 3

# 代理矩阵（两个终端）
node scripts/wechat-login/slow-proxy.mjs 7898 1200
desktop/src/node_modules/electron/dist/electron.exe scripts/wechat-login/electron-proxy-matrix.cjs
```

## 判读口径

- `blank-window`（宿主）：后端首个文档到达前的等待 —— 今天基本等于**一次冷 TLS 握手**。
- `login->btn`（宿主）：微信侧的时间，不在我方代码里。
- `net-latency` 的「with-spa」列：如果它和「alone」没有稳定差距，说明 SPA 首屏**不是**瓶颈，
  也就没必要新增轻量引导页。

## 纪律

- 诊断 curl 一律加 `--noproxy '*'`；Node 侧 undici 默认不走系统代理。
- 日志里的 OAuth code 一律 `<redacted>`，只记 host + path。
- 不要在真实生产机上打印完整的 `authorization_url`（含 state）。
