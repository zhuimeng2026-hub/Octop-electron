# 微信免扫码登录日志复核与修复方案

## 当前证据

分析基线为 `76036c968fe30794dac45c70f3bc3d9d1a00d5ad`，目标分支为 `feature/wechat-quick-login-lna-fix`。修复归属 Octop-electron 的桌面 SSO。

| 证据 | 结论 |
| --- | --- |
| [Run 1，08:24–08:25 UTC](desktop-2026-12-01-1625-run1-old-build.log) | 微信授权 iframe 正常打开，本机探测失败，随后扫码进入回调并捕获一次性兑换码。 |
| [Run 2，09:41 UTC](desktop-2026-12-01-1741-run2-lna-allow.log) | 前一批探测在 iframe 导航前发出，来自后台登录页的诊断脚本。iframe 导航后，微信组件自己的 14013 探测仍出现 `ERR_CONNECTION_CLOSED`，随后扫码成功。 |
| [真机记录](README.md) | Run 2 所在机器的微信 4.x 正在监听，独立直连返回 HTTP 200，记录的允许源为微信授权站点。当时环境存在代理。curl 的结果可以证明监听与直连能力，无法证明 Electron 采用了相同路由，也无法证明微信确认登录已可用。 |

Run 2 的 `allow` 日志来自延时 DOM 快照。权限回调只有 `background-sync`，没有 LNA 事件。现有记录无法单独区分代理、浏览器策略、CORS 或 iframe 挂载时机。两轮日志都早于最新修复，需给新构建标注 Git SHA，再看它的行为。后台页的权限查询与请求也无法代替微信 iframe 的结果。

代码明确显示最新提交新增的 `webRequest.onBeforeRequest` 监听器在命中和未命中探测时都没有调用 Electron 的继续回调。监听器未限定范围，初次加载远程后台页面也会被拦截。这是当前代码中的独立回归，不用于解释更新前的 Run 1/2。另有以 `void` 启动的异步代理配置和覆盖全会话文档的 LNA 响应策略，需在复测前收敛。参考 [Electron WebRequest](https://www.electronjs.org/docs/latest/api/web-request) 和 [本地网络访问权限策略](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Local_network_access)。

## 阶段与验收

| 阶段 | 实施 | 验收 |
| --- | --- | --- |
| 0 日志和方案 | 提交本文，记录基线与复测条件。 | 目标分支可直接读取本文。 |
| 1 恢复请求与清理诊断 | 请求日志必须使用非阻塞监听，或在全部路径恰好调用一次继续回调。取消后台页自行发起的多端口探测和权限查询，保留微信组件请求的观测。日志必须只含诊断所需的来源、请求路径、方法、状态与错误类别，不含查询参数、片段、授权码、状态令牌或响应正文。 | 覆盖后端首个请求和微信本机请求均得到继续处理的回归用例（若改为纯观测则验证使用非阻塞 API），并通过桌面 SSO 定向测试。 |
| 2 收紧并确定启动顺序 | 必须在 SSO 首次加载前完成代理配置。保留现有隔离分区直连方式，并记录失败时沿平台现有设置继续尝试扫码的行为。将头部策略限制在配置的 HTTPS 后台登录页，精确委派 `https://open.weixin.qq.com`，保留其他指令。避免覆写任意子帧的响应策略，iframe 的 allow 必须在微信组件同步创建期间设置并及时恢复原生 DOM 方法。保留 Electron 的安全设置和扫码回退。 | 定向测试覆盖策略作用范围、同站点其他路径、第三方子帧、既有无关指令和显式权限边界。通过桌面类型检查。 |
| 3 真机复测 | 在 Windows 上用阶段 2 的同一构建，记录源码 SHA、Electron/Chromium/微信版本、代理模式及脱敏日志。 | 已登录微信时必须出现微信确认入口，确认后必须完成 Octop 登录，全程未扫码。微信未登录或本机探测不可用时必须仍能扫码登录。代理环境需复测远程后台可达性。 |

如果官方组件的实际请求仍失败，优先用日志区分启动请求是否完成、微信 iframe 是否创建、微信 iframe 是否发出探测，以及探测是网络错误、HTTP 错误还是成功后未显示确认入口。仅在真机证据能定位失败环节时继续修改策略。若环境必须经代理访问外网，分区全直连可能影响后台或微信授权站点，记录代理路由验证结果后再决定是否改用精确的本机域名旁路。

## 断点续接

按阶段 0 → 1 → 2 分别提交并推送同一分支。每阶段的提交正文或本文进度表应记录实际运行命令、结果及未验证项。接手时查看远端最新提交与矩阵，接续第一个未完成阶段。目标分支相对于 `develop` 已分叉，本轮在指定分支内实施，后续集成单独处理。

| 阶段 | 进度 |
| --- | --- |
| 0 | 已推送 `f0b7305`，记录两轮日志和当前代码分析。 |
| 1 | 已推送 `cadf6ea`。已修复请求拦截回调，移除后台页主动探测。SSO 定向测试 22 项通过，`tsc --noEmit` 通过。用 Electron API 模拟运行验证后台首个请求及微信探测均恰好放行一次。 |
| 2 | 本提交收紧权限与启动顺序。定向测试 23 项通过，`tsc --noEmit` 与 `git diff --check` 通过。模拟验证了配置代理成功或失败时的启动顺序、头部策略隔离，以及微信组件追加 iframe 前设置 allow 并恢复原方法。 |
| 3 | 待 Windows 真机验收。当前验证使用 Linux 上的 Node 与模拟 Electron API，实际微信确认、扫码回退和代理网络可达性需按下列步骤复测。 |

桌面定向测试从 `desktop/src` 运行：

```sh
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test main/sso/desktop-sso.test.ts
pnpm run typecheck
```

本轮执行定向测试命令，并通过 `./node_modules/.bin/tsc --noEmit` 运行相同的 TypeScript 检查。

## Windows 真机复测步骤

1. 从目标分支检出阶段 2 的提交，用 `git rev-parse HEAD` 记录构建来源。在 Windows 仓库根目录运行以下命令，生成固定目录里的本次测试客户端。

   ```powershell
   Push-Location dashboard
   npm ci
   npm run build
   Pop-Location
   Push-Location desktop/src
   pnpm install --frozen-lockfile
   pnpm run build
   Pop-Location
   powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -DirOnly
   ```

2. 给本轮进程指定新的 `OCTOP_LOG_DIR`，用 `OCTOP_DESKTOP_BACKEND_URL` 选定已配置微信开放平台的 HTTPS 后台，从 `desktop/src/release/win-unpacked/` 启动本次构建。记录 Electron、Chromium 和桌面微信版本、登录状态、代理配置及时间。完成测试后只归档脱敏日志。
3. 已登录桌面微信时，从 Octop 点击微信登录，观察微信确认入口，点击确认并检查 Octop 已进入登录后的页面。记录微信组件探测的 HTTP 状态或网络错误、回调和最终登录结果。
4. 完全退出桌面微信后重复，确认二维码可见，手机扫码后能登录。另在日常代理设置下验证授权窗口可加载远程后台和微信授权站点。仅看到探测返回 200 或收到 OAuth 回调时，仍须记录实际是确认还是扫码。
