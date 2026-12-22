# 桌面端登录全链路日志

把「登录失败」从最难诊断的问题变成一条可读的链路。

## 1. 为什么需要它

登录失败是桌面端最难查的一类问题：

- 页面只转圈，或弹一句「登录失败」，**没有任何上下文**；
- 壳（Electron 主进程）与页面（Dashboard 渲染进程）**是两个进程、两套日志**，
  渲染进程的 console 输出随窗口关闭而消失；
- 失败点在链路的哪一环（前置自检 / 拿 token / 换 token / 校验 / 过期），
  页面上**看不出来**。

结果就是：日志散在两处、都不完整、都不持久。

本方案把**登录链路**收敛进壳的 `desktop.log` —— 一个文件，按写入顺序讲完
一次登录尝试的完整故事。

**范围是刻意收窄的**：只覆盖登录全链路与常见异常，**不做全量日志**。

---

## 2. 架构：渲染进程 → IPC → 壳日志

```
┌─────────────────────────┐
│ Dashboard 渲染进程      │
│  AuthGuard / Login 页   │
│  request.ts (401/503)   │
└───────────┬─────────────┘
            │  window.octop.log(level, message)
            │  ← preload 暴露
            ▼
┌─────────────────────────┐
│ preload                 │  window.octop.log()
└───────────┬─────────────┘
            │  ipcRenderer.invoke("octop:log:write")
            ▼
┌─────────────────────────┐
│ 壳主进程                │  净化 → desktopLog()[level]
│  ipcMain.handle(...)    │
└───────────┬─────────────┘
            ▼
     desktop.log
```

### 为什么必须过 IPC

渲染进程**不能直接写**壳的日志文件：

- 壳的日志路径（`OCTOP_HOME/logs/desktop/desktop.log`）是主进程私有的目录约定；
- 渲染进程拿不到 `fs` 权限（contextIsolation + 无 nodeIntegration）；
- 而渲染进程自己的 `console` 输出**随窗口一起消失**，事后无法复盘。

所以只能由主进程代写 —— 这条链路也顺带解决了「浏览器模式（服务端部署）
没有壳」的情况：桥不存在时退回 `console`。

---

## 3. 组件

### 3.1 IPC 通道 `octop:log:write`

`desktop/src/shared/ipc-contract.ts`：

```ts
/**
 * Renderer → shell log line.
 *
 * The renderer cannot write to the shell's log file itself, and its own
 * console output dies with the window. This channel lets the login chain
 * report its steps into the same `desktop.log` the shell writes, so one
 * file tells the whole story of a sign-in.
 *
 * The shell sanitises the message: it is a log line, not a command, and a
 * compromised page must not be able to forge log levels or smuggle newlines.
 */
logWrite: "octop:log:write",
```

### 3.2 壳侧处理器（净化）

净化规则本身放在 `desktop/src/main/log/renderer-log.ts` 的 `sanitizeRendererLog()`
—— 它是这条链路里唯一与安全有关的部分，抽出来才能在**不启动 Electron** 的
前提下用 `node --test` 覆盖。`desktop/src/main/index.ts` 只负责注册：

```ts
import { sanitizeRendererLog } from "./log/renderer-log";

ipcMain.handle(IPC_CHANNELS.logWrite, (_event, level: unknown, message: unknown): void => {
  const line = sanitizeRendererLog(level, message);
  if (!line) return;
  desktopLog()[line.level](line.message);
});
```

`sanitizeRendererLog()` 返回 `{ level, message }` 或 `null`（空消息直接丢掉，
不写空行），并在消息前统一加 `[renderer] ` 前缀：

```ts
export const RENDERER_LOG_MAX_CHARS = 2000;

export function sanitizeRendererLog(level: unknown, message: unknown) {
  const safeLevel = level === "error" ? "error" : "info";
  const text = typeof message === "string" ? message : String(message ?? "");
  if (!text) return null;
  const collapsed = text.replace(/[\r\n]+/g, " ").trim().slice(0, RENDERER_LOG_MAX_CHARS);
  if (!collapsed) return null;
  return { level: safeLevel, message: `[renderer] ${collapsed}` };
}
```

净化有三条，缺一不可：

| 净化 | 防的是 |
|---|---|
| 级别只认 `info` / `error` | 页面伪造 `warn` / 任意字符串，污染日志语义 |
| 换行折叠成空格 | 一条日志被拆成多条，**伪装成另一条日志**（日志注入） |
| 长度截断 2000 | 页面无限撑大日志文件（拒绝服务） |

日志行统一加 `[renderer]` 前缀，与壳自身的行区分开。

### 3.3 preload 桥

`desktop/src/preload/index.ts`：

```ts
log(level: "info" | "error", message: string): void {
  void ipcRenderer.invoke(IPC_CHANNELS.logWrite, level, message);
},
```

**fire-and-forget**：页面不等待写入，写入失败也绝不打扰页面。

### 3.4 页面侧封装 `loginLog.ts`

`dashboard/src/utils/loginLog.ts`（新增）。薄封装，两个关键性质：

```ts
export function logLoginEvent(event: LoginLogEvent): void {
  try {
    const level: LoginLogLevel = event.level === "error" ? "error" : "info";
    const message = `[login] ${event.step}${formatDetail(event.detail, event.data)}`;
    const bridge = getDesktopBridge();
    if (bridge?.log) {
      bridge.log(level, message);
      return;
    }
    if (level === "error") console.error(message);
    else console.info(message);
  } catch {
    // A logger must never be the reason a sign-in fails.
  }
}
```

1. **桥存在 → 写壳的 `desktop.log`；桥不存在（浏览器模式）→ 写 `console`**；
2. **整个函数包在 try/catch 里** —— 一个把页面搞崩的日志器比没有日志器更糟。

`data` 只接受**基本类型**（`string | number | boolean | null | undefined`），
非基本类型直接丢弃 —— 一条日志里塞一个完整对象，没人看得下去。

这条规则在 `formatDetail()` 里**真的执行**，不只是类型标注：调用点常拿到
`Record<string, unknown>`（来自接口响应），TypeScript 只校验声明的形状，
类型通不过不代表运行时干净。所以格式化时逐个值判 `string | number | boolean`，
数组 / 对象 / 函数一律跳过。

### 3.5 Dashboard 侧桥类型

`dashboard/src/utils/desktopBridge.ts`：

```ts
/**
 * Write a line into the shell's `desktop.log`.
 *
 * Absent on a shell from before this channel existed. Fire-and-forget: the
 * page must not wait on the write, and a failure must not disturb it.
 */
log?(level: "info" | "error", message: string): void;
```

**可选方法**（`log?`）—— 旧版本壳没有这个通道时，页面照常工作。

---

## 4. 埋点覆盖

### 4.1 启动自检（`AuthGuard.tsx`）

| 埋点 | 含义 |
|---|---|
| `guard.check.start` | 自检开始 |
| `guard.status` | `/auth/status` 返回：`setup_required` / `setup_done` / `database_bound` |
| `guard.setup_required` | 走安装向导，清 token |
| `guard.devLogin.ok` / `guard.devLogin.failed` | 开发态免密登录 |
| `guard.noToken` | setup 已完成但**本地无 token** → 落到登录页 |
| `guard.me.ok` | `/auth/me` 成功：`user` / `role` |
| `guard.me.failed` | `/auth/me` 失败（含网络不可达） |
| `guard.status.failed` | `/auth/status` 失败 → 离线面板 |

### 4.2 登录页（`Login/index.tsx`）

| 埋点 | 含义 |
|---|---|
| `sso.start` | 开始 SSO：`kind`（wechat / oidc）、`desktop`（是否走桌面桥） |
| `sso.desktop.code` | 桌面桥拿到授权码 |
| `sso.token.set` | code 换 token 成功并写入：`kind` / `remember` |
| `sso.desktop.failed` | 桌面桥失败：`kind` / `raw` |
| `sso.authorization_url` | 浏览器模式拿到授权地址 |
| `sso.popup.blocked` | 弹窗被拦或被关 |
| `sso.start.failed` | 起 OAuth 失败 |

### 4.3 请求层（`request.ts`）

| 埋点 | 含义 |
|---|---|
| `session.setup_locked` | 503 → setup 锁定，`path` |
| `session.expired` | 401 → 会话过期，`path` / `code` |

### 4.4 壳侧（主进程）

| 埋点 | 位置 |
|---|---|
| `[sso] request kind=… backend=…` | `sso/desktop-sso.ts` |
| `[sso] rejected: …` | 同上（空 base / 不支持的 kind） |
| `[sso] auth window created / shown` | 同上 |
| `[sso] timeout after …ms` | 同上 |
| `[sso] auth window closed before code capture → cancelled` | 同上 |
| `[sso] oidc-complete code captured; resolving` | 同上 |
| `[login] device session registered` | `session/device-session.ts` |
| `[login] device session renewed` | 同上 |

> 壳侧 SSO 的日志本来就比较完整，本次**不重复加**；本次只补**渲染进程 → 壳**
> 这段跨进程链路（此前是断的）。

### 4.5 渲染进程崩溃与未捕获异常

壳侧记录的是**壳**看见的事��；渲染进程自己崩了、抛了异常，壳一开始什么都不知道。
这条链路上原来有一个断口：渲染进程一死，窗口跟着销毁，最后一个窗口关闭触发
`app.quit()`，进程在 `render-process-gone` 事件送达前就退出了 —— **崩溃原因
从来没被记录过**，用户只能说「闪退」。

| 埋点 | 位置 |
|---|---|
| `[crash] renderer gone: <原因> (reason=… exitCode=…)` | `windows/crash-watch.ts`（壳侧） |
| `[crash] renderer unresponsive: …` / `[crash] renderer recovered` | 同上 |
| `[crash] preload=… error=…` | 同上（preload 挂了，页面就没有桥） |
| `[crash] document failed to load: code=… description=… url=…` | 同上 |
| `[crash] the last window closed after a renderer crash — staying alive` | `main/index.ts` |
| `[renderer-crash] error \| unhandledrejection \| react` | `dashboard/src/utils/rendererErrorReporter.ts`（页面侧，转发到壳） |

壳侧的监听挂在**绿色版真正使用的那个窗口**上（`windows/early-window.ts` 的
`createEarlyWindow`）。远程薄壳走 `createMainWindow`，两个窗口都挂了监听。

页面侧的三个来源：

- `window.addEventListener("error")` —— 事件处理函数里同步抛出的异常；
- `window.addEventListener("unhandledrejection")` —— 没人接的 Promise 拒绝，
  这是最常见的一种（`useEffect` 里的 `await` 没人 catch）；
- `GlobalErrorBoundary.componentDidCatch` —— React 渲染期抛出的异常，带组件栈。

**验证方式**：设 `OCTOP_DEBUG_CRASH_RENDERER=1` 会在窗口打开 8 秒后主动
`forcefullyCrashRenderer()`，用来在真机上确认崩溃链路确实落盘（该开关只用于
诊断，默认关闭）。

### 4.6 外部应用（壳侧）

外部应用是**独立的进程**（MCP server 或 CLI），它启动失败、卡住、或自己
退出，壳一概看不见，除非壳把它记下来。

| 埋点 | 位置 |
|---|---|
| `[external-apps] list entries=<n> ids=<id:kind:on/off,…]` | `main/index.ts` |
| `[external-apps] managed components: <id>=<state> (<message>); …` | 同上 |
| `[external-apps] invoke id=… tool=… timeoutMs=…` | 同上（调用前） |
| `[external-apps] invoke done id=… tool=… ok=<bool>` | 同上（调用后） |
| `[external-apps] invoke failed id=… tool=… error=…` | 同上（失败） |

`list` 那条尤其有用：「未找到 XX 外部应用」的提示框里，**到底装了哪些条目**
（id / kind / 是否启用）会直接写进日志，不必再猜。

**受管组件走的是另一条通道**：`externalAppsManaged`（`listManagedComponents`），
不在 `externalApps.list()` 里 —— 壳自己注册、版本化、可以回滚，不属于
「用户配置的条目」。所以查「某个功能为什么说找不到组件」时，两条通道都要看：
`list` 看用户配的，`managed components` 看壳托管的。

### 4.7 后端侧（远程后台自己的日志，与壳的 `desktop.log` 分开）

微信登录的失败大多发生在**后端**——状态校验、provider 配置、code 交换。
这些日志在后台的 `octop.log` 里，不在壳的 `desktop.log` 里。

| 埋点 | 位置 |
|---|---|
| `SSO callback rejected: state mismatch (query_state=… cookie_state=… code=… error=…)` | `api/routers/auth_oauth.py` |
| `SSO callback accepted (code=… error=…)` | 同上 |
| `SSO login started (kind=… redirect_uri=…)` | `infra/auth/sso/service.py` |
| `SSO callback: the provider returned an error (…)` | 同上 |
| `SSO callback: the provider sent no state` | 同上 |
| `SSO callback: no login state matched (expired, already used, or the state cookie did not survive the round trip)` | 同上 |
| `SSO callback: the provider row is missing or disabled (kind=…)` | 同上 |
| `SSO callback: no adapter for kind=…` | 同上 |
| `SSO callback: incomplete exchange (kind=… configured=… code=…)` | 同上 |
| `SSO callback returned an invalid token (kind=…)` | 同上（`logger.exception`） |
| `SSO callback exchange failed (kind=…)` | 同上（`logger.exception`） |
| `SSO login refused (kind=… subject=… code=…)` | 同上（用户禁用 / 身份已占用） |
| `SSO login failed (kind=… subject=…)` | 同上（`logger.exception`） |
| `SSO login succeeded (kind=… subject=… user_id=… bound=…)` | 同上 |
| `WeChat authorize URL built (appid=… scope=… redirect_uri=…)` | `infra/auth/sso/providers/wechat_open.py` |
| `WeChat credential probe returned errcode=…` | 同上 |
| `WeChat profile lookup returned errcode=… (the sign-in itself is unaffected)` | 同上 |
| `WeChat profile lookup ok (nickname=… avatar=… unionid=…)` | 同上 |

**`state mismatch` 是微信登录最常见的一类失败**：state cookie 没活过往返
（重启了后台、剥掉了 base path、跨域写 cookie 失败）都会落到这里。日志里
同时打了 `query_state` / `cookie_state` / `code` 三个布尔值，足够区分
「后端没发 state」「cookie 丢了」「用户拒了授权」。

**已知缺口**：`api/routers/auth.py` 的**密码登录**（`POST /auth/login`）
没有失败日志 —— `invalid credentials`、账号锁定、验证码失败都是静默的。
微信登录链路不经过这里，所以不影响桌面端；但浏览器模式下用密码登录时，
后端日志里看不到失败原因。

---

## 5. 日志长什么样

```
2026-12-02T10:24:31.482Z INFO [login] guard.check.start
2026-12-02T10:24:31.590Z INFO [login] guard.status setup_required=false setup_done=true database_bound=true
2026-12-02T10:24:31.612Z INFO [login] guard.noToken
2026-12-02T10:24:38.221Z INFO [login] sso.start kind=wechat desktop=true
2026-12-02T10:24:41.804Z INFO [login] sso.desktop.code
2026-12-02T10:24:42.150Z INFO [login] sso.token.set kind=wechat remember=true
2026-12-02T10:24:42.151Z INFO [renderer] [login] guard.me.ok user=zhangsan role=admin
```

出问题时：

```
2026-12-02T10:24:33.019Z ERROR [login] guard.me.failed Failed to fetch
2026-12-02T10:24:33.020Z ERROR [login] session.expired path=/api/auth/me code=401
```

**一条链路读完，不用在两个进程间来回跳。**

---

## 6. 日志落在哪

### 6.1 默认位置

```
<OCTOP_HOME>/logs/desktop/desktop.log
```

由 `desktop/src/main/log/desktop-log.ts` 的 `desktopLogPath()` 决定。
轮转策略与 Python 的 `octop.log` 一致：本地午夜与 100 MiB 触发轮转、
保留 14 天、旧文件 gzip。

### 6.2 `OCTOP_LOG_DIR` 覆盖

```bash
OCTOP_LOG_DIR=/path/to/dir   # → /path/to/dir/desktop.log
```

用途：一次诊断运行把日志钉到已知目录，而不是便携版自解压的临时目录
（那个目录随退出消失）。

### 6.3 ⚠️ 打包版会强制清除这个变量

`desktop/src/main/index.ts` 的 green 分支：

```ts
delete process.env.OCTOP_LOG_DIR;
installDesktopLog(strictGreen.data);
```

Windows 绿色版（`app.isPackaged && win32`）**强制**把日志写到应用目录旁的
`data/logs/desktop/desktop.log`，忽略 `OCTOP_LOG_DIR`。

**所以「日志存到当前目录」只能走未打包的 Electron**（开发模式或
`electron.exe .`），这就是一键脚本用未打包方式启动的原因。

---

## 7. 一键启动（热更新版）

`scripts/dev-hot.ps1` + `scripts/dev-hot.cmd`。启动**未打包**的 Electron +
Vite HMR 的 Dashboard，并把日志钉在仓库的 `logs/` 下。

```bash
# 检查环境是否齐全（不启动）
powershell -NoProfile -ExecutionPolicy Bypass -File ./utils/dev-hot.ps1 -Check

# 启动
powershell -NoProfile -ExecutionPolicy Bypass -File ./utils/dev-hot.ps1
```

或直接双击 `scripts/dev-hot.cmd`。脚本路径按自身位置推导，不依赖当前工作目录。

**为什么必须是未打包版**：壳代码写死了
`app.isPackaged ? null : readDashboardDev(...)` —— Vite HMR **只在未打包**的
Electron 里生效。所以这个脚本启动的是 `node_modules` 里的 `electron.exe` +
`desktop/src` 源码目录，**不是**打出来的 exe。

**环境变量**（脚本已固化）：

| 变量 | 值 |
|---|---|
| `OCTOP_HOME` | `<repo>\.octop` |
| `OCTOP_PORTABLE_DIR` | `<repo>\.octop\portable` |
| `OCTOP_DASHBOARD_DEV` | `1` |
| `OCTOP_DASHBOARD_SOURCE` | `<repo>\dashboard` |
| `OCTOP_DASHBOARD_DEV_PORT` | `5173`（可 `-Port` 改） |
| `OCTOP_LOG_DIR` | `<repo>\logs` ← **日志钉在当前仓库** |
| `ELECTRON_RUN_AS_NODE` | 清除（否则 Electron 退化成 node） |

**可选项**：

| 开关 | 作用 |
|---|---|
| `-Check` | 只做前置检查，不启动 |
| `-SyncBackend` | 把 `src/octop` 的 Python 改动同步到绿色运行时包 |
| `-RebuildShell` | 改了 `desktop/src/main` 后重建壳（`electron-vite build`） |
| `-Port` | 换 Vite 端口（默认 5173） |

---

## 8. 验证

| 项 | 结果 |
|---|---|
| 桌面端类型检查 | `tsc --noEmit` → **0 错误** |
| Dashboard 类型检查 | `tsc -b` → **0 错误** |
| 桌面端热更相关单测 | `main/dashboard-update/*.test.ts` → **83 passed / 0 failed** |
| 净化规则单测 | `node --test main/log/renderer-log.test.ts` → **4 passed / 0 failed** |
| 页面日志器单测 | `npx vitest run src/utils/loginLog.test.ts` → **5 passed / 0 failed** |

两条新单测对应验收里的 C7–C10：

| 用例 | 落在哪 |
|---|---|
| C7 换行不产生第二条 | `renderer-log.test.ts`「collapses newlines…」 |
| C8 超长截断 2000 | `renderer-log.test.ts`「truncates to the cap…」 |
| C9 浏览器模式退回 console | `loginLog.test.ts`「falls back to the console…」 |
| C10 旧壳无此通道照常工作 | `loginLog.test.ts`「works against an old shell…」 |

C1–C6 是端到端行为（要真机起壳 + 起后端），本地只能验证埋点确实被调用；
判定仍按 Issue 的清单在真机上跑一遍。

**本地只做冒烟**（导入不报错、类型通过、相关单测过）。
**全量测试交 `.cnb.yml`**，本地不跑。

---

## 9. 边界与后续

| 现状 | 说明 |
|---|---|
| 只覆盖登录链路 | 按需求收敛，**不做全量日志**。热更、渲染等其它链路暂不埋点 |
| 壳侧 SSO 日志已完整 | 本次只补渲染进程那一段，没有重复埋 |
| `log?` 是可选方法 | 旧壳无此通道时页面照常工作 |
| 消息截断 2000 字符 | 单行超长会被截断，够用且防文件膨胀 |
| 未做日志轮转测试 | 沿用 `desktop-log.ts` 既有逻辑，本次未改动 |
| 净化只挡「一条日志」层面的攻击 | 页面仍能写任意**内容**（这是日志器的本职）；它挡的是伪造级别、拆行、撑大文件 |
| 崩溃日志只覆盖壳侧可见的部分 | 渲染进程**死**之前的最后一行 JS 日志仍拿不到（浏览器不保留崩溃时的 console）；能拿到的是异常本身与它的堆栈 |
| 崩溃后没有界面反馈 | 壳留在托盘里，日志里有原因；用户看不到提示页 |

**可能的后续**（如需再提 Issue 给 Bot）：

1. 把热更链路的 manifest / 下载 / 解压 / 激活结果也接进同一个文件；
2. ~~渲染进程的**未捕获异常**（`window.onerror` / `unhandledrejection`）转发到壳~~ —— **已实现**，见 §4.5；
3. 桌面端设置页加一个「打开日志目录」按钮；
4. 崩溃后给用户一个可读的提示页（现在是壳留在托盘里，日志里有原因，但没有界面反馈）。

---

## 10. 关联文档

- [desktop-dashboard-hot-update.md](./desktop-dashboard-hot-update.md) —— 热更新协议与发布流程
- [cnb-issue-bot-workflow.md](./cnb-issue-bot-workflow.md) —— 向 CNB 提需求让 Bot 承接的流程
- [cnb-openapi.md](./cnb-openapi.md) —— CNB Open API 调用约定
- `desktop/src/main/log/desktop-log.ts` —— 壳日志实现与轮转
