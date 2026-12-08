> 类型：需求
> 状态：M1–M4 客户端 + 服务端与发布流程已实现（本机冒烟验证；全量交 CI）
> 最新核实：2026-12-02
> 取代关系：无（新文档）——**不取代** PRD §4.1.1 对「远程 thin 壳」的冻结决定，理由见 §1

# 需求：桌面端 Dashboard 热更新（只换界面、不重下整包）

> **这份文档解决什么问题**：绿色版换一个界面小改动，现在必须重新下载 100 MB+ 的整包、退出应用、解压覆盖。
> 本次要做的是「只更新前端静态资源」：下载一个几 MB 的 zip，校验、落盘、原子切换，下次启动（或立即重载）
> 就是新界面。壳（main / preload）不在范围内 —— 那个只能整包更新。

---

## 0. 结论先行：当前**不支持**热更新

三条路径都查过了，结论是不能直接复用：

| 能力 | 现状 | 证据 |
|---|---|---|
| **整包自动更新** | ✅ 存在，但是「下载 zip → 替换 → 重启」 | `main/index.ts:957` `checkForUpdates`、`main/index.ts:975` `installUpdate`；`main/update/download.ts`、`main/update/installer.ts` |
| **远程加载线上前端** | ⚠️ 代码路径存在，但**发行版被硬短路** | `main/windows/chrome.ts:116` `if (packaged) return null;` —— 打包后永远返回 null，`REMOTE_DASHBOARD_URL` 形同废弃 |
| **开发期前端热更新** | ✅ 存在，但只是 Vite dev server | PRD §4.2 D5（`desktop/package-dev-remote.sh` / `.ps1`），不进发行包 |

所以：**发行版改一行界面文字，用户要重下整个包。** 这就是本需求要消除的成本。

另有两处与「热更新」容易混淆，**本次不做**：

- `UPDATE_ENDPOINT` 目前硬编码为 `https://octop.cloud/api/downloads`（`main/index.ts:145`），与本项目真实后台
  `https://ocbot.aixifs.com/videogen` 不是同一个域。整包更新的服务端是否还在维护，**本文档不做判断**，
  但热更新的清单**必须挂在真实后台域下**，不能继续指向 `octop.cloud`。
- 现有整包下载链路**没有做 sha256 校验**（`main/update/*.ts` 内无 `createHash` / `digest`）。
  热更新不能沿用这个缺口，见 §9。

---

## 1. 与 PRD §4.1.1 的关系（评审必看）

PRD §4.1.1 冻结的是**「远程 thin 壳」**：壳不内嵌前端，启动时 `loadURL` 线上地址。这种做法有两个硬伤 ——
首屏依赖网络、断网即白屏，且页面 origin 变成远端，`octop://` 下的能力（视频流、drop 附件）全部失效。
`chrome.ts:116` 的 `if (packaged) return null` 就是为堵这个。

**本需求不是那条路。** 区别在三处，评审时按这三点判：

| | 远程 thin 壳（已冻结） | 本次热更新（要做的） |
|---|---|---|
| 前端来源 | 每次启动 `loadURL` 远端 | **下载到本地磁盘**，从 `octop://app` 加载 |
| 断网 | 白屏 | 正常启动（用内置基线或上次激活版本） |
| origin | 远端 origin | 仍是 `octop://app`，所有既有桥不变 |

因此需要 **PRD 增补一节 §4.4「前端资源热更新」**，明确「冻结的是远程 thin 壳，不是本地资源热更」。

---

## 2. 目标 / 非目标

### 目标

1. **只替换前端静态资源**，不需要重新下载整包、不需要管理员权限、不丢登录态与本地数据。
2. **离线可启动**：任何情况下（断网、包损坏、契约不匹配）都能用内置前端正常启动。
3. **失败必回退**：热更失败不得让应用变成白屏或半坏状态。
4. **契约安全**：热更前端不得调用旧壳不存在的 IPC（这是最容易埋雷的地方，见 §7）。
5. **可观测**：全过程写 `logs/desktop/desktop.log`，用户报障时能定位到具体阶段。

### 非目标（明确不做）

| 不做 | 原因 |
|---|---|
| 壳（main / preload）热更新 | Electron 主进程代码无法在不重启、不替换文件的前提下生效；且 preload 直接持有桥能力，热替换等于给远程代码开后门（违反 §6.2 口径） |
| Python runtime 热更新 | 已有分层下载机制（`main/supervisor/`），与前端无关 |
| 远程 thin 壳（`loadURL` 线上） | PRD §4.1.1 已冻结，理由见 §1 |
| 增量差分（bsdiff 等） | 前端 zip 只有几 MB，差分收益远小于实现与维护成本 |
| 灰度 / A-B 分流 | 服务端能力，客户端只认清单给的版本 |
| 强制更新（不更不能用） | 热更新只换界面，没必要卡住用户；硬性要求属于整包更新的职责 |

---

## 3. 术语

| 词 | 含义 | 位置 |
|---|---|---|
| **壳** | Electron main + preload 打出的 bundle | `desktop/src/out/main/index.js`、`out/preload/index.js` |
| **内置基线** | 打包时进包的前端，永远存在、永远可用 | `resources/portable/packages/octop/dashboard` |
| **热更版本** | 从网络下载并已激活的前端目录 | `<OCTOP_HOME>/dashboard/<channel>/<version>/` |
| **激活** | 把某个热更版本置为「下次启动使用」 | 写 `state.json` |
| **契约版本** | 壳对前端暴露的 IPC 集合的整数版本号 | 新增，见 §7 |

---

## 4. 磁盘布局与状态机

```
<OCTOP_HOME>/                       # 绿色版即 <exeDir>/data
  dashboard/
    state.json                      # 当前激活 + 上一版本 + 失败计数
    stable/
      0.4.2/                        # 已激活过的版本（保留上一版用于回滚）
        index.html
        assets/...
      0.4.3/
    .staging-0.4.3/                 # 解压中的临时目录，完成后 rename
    .download-0.4.3.zip             # 下载中的临时文件，完成后删除
```

`state.json` schema：

```json
{
  "schema": 1,
  "channel": "stable",
  "active": {
    "version": "0.4.3",
    "contractVersion": 4,
    "activatedAt": "2026-12-02T05:10:00Z",
    "source": "https://ocbot.aixifs.com/videogen/api/desktop/dashboard/..."
  },
  "previous": {
    "version": "0.4.2",
    "contractVersion": 4,
    "activatedAt": "2026-11-28T09:00:00Z"
  },
  "consecutiveFailures": 0,
  "lastCheckAt": "2026-12-02T05:09:40Z"
}
```

规则：

- `active` 只在**校验全部通过**后才写入；写之前先把旧 `active` 挪进 `previous`。
- `consecutiveFailures` 在任一步失败时 +1，成功激活时归零；`>= 2` 时**停止自动检查**，直到用户手动触发。
- 目录名即版本号，`state.json` 里记录的版本找不到目录时视为失效 → 回退内置。

---

## 4.1 服务端落点与发布流程

清单协议（§5）由服务端实现，客户端只是消费方。三块落点：

| 关注点 | 落点 |
|---|---|
| 发布产物存储（descriptor 校验、sha256 自算、目录逃逸防护） | `src/octop/infra/control/desktop/dashboard_release.py` |
| 清单端点 + bundle 下载端点 | `src/octop/api/routers/desktop/dashboard_update.py` |
| 免鉴权放行（JWT 中间件 + 首次安装的 setup lockdown） | `src/octop/api/deps.py` `_JWT_EXEMPT_PREFIXES`；`src/octop/api/middleware/setup_lockdown.py` `_OPEN_PREFIXES` |

**为什么必须免鉴权**：壳在启动 30 秒后发起检查，那时用户可能还没登录；而 bundle 是公开的构建产物，
不是用户数据。401 会被壳当成「检查失败」，连续两次就会停掉自动检查 —— 所以这两个端点既要在 JWT
中间件放行，也要在首次安装的 503 熔断里放开，否则新装用户永远拿不到第一个热更包。

**发布目录**：`<OCTOP_HOME>/dashboard-releases/<channel>/`，内含 `dashboard-<version>.zip` 与
`release.json`。服务端读 descriptor 时会**重新计算** zip 的 sha256 并与 descriptor 比对，不一致视为
未发布 —— 半个 png 的复制过程不会把一份必然被壳丢弃的包发出去。

**发布流程**（`sha256` 必须与 zip 同时产生，不能手写）：

```bash
# 1. 前端产物必须来自桌面端口径（BASE_URL 留空，base=/）
powershell -File utils\build-exe.ps1 -NoDashboard        # 或让它完整重建
# 2. 发布
python3 scripts/publish-dashboard-bundle.py --notes "拆解结论面板支持取消任务"
#   → 打包 src/octop/dashboard → 算 sha256 → 写 release.json → 落到发布目录
```

- **版本以 `build-info.json` 为准**（脚本不另设真相来源）。发布出来的版本必须**高于**壳上已有的
  版本，否则壳什么都不做（§5）。
- `--version` 是**断言**，不是默认值：传了就要求与 `build-info.json` 的 `version` 一致，不一致直接
  报错。不传就原样用 `build-info.json` 的值。
  > 不要退回「默认取 `pyproject.toml`」：Python 包版本（`1.5.4`）与 dashboard 构建版本（`0.1.0`）
  > 是两套体系，默认路径会在一个完全合法的产物上直接失败 —— 而壳真正交叉校验的是
  > `build-info.json`，它才是唯一真相。
- `--tree` / `--root` / `--channel` 可覆盖，`--dry-run` 只打包不发布。

**发布前置检查（脚本已替你做）**：`publish-dashboard-bundle.py` 会校验 `src/octop/dashboard/index.html`
里的资源引用能否在产物树根解析到。解析不到（形如 `/videogen/assets/...`）说明产物带了部署前缀，
脚本**拒绝发布**并提示用 `BASE_URL` 留空重建（§4.1）。CI 的 wheel 构建产出的是带前缀的那份。

判据只看**多段**引用（`/videogen/assets/x.js` 这种）：单段的 `/favico.svg` 即使缺失也不作为依据，
因为构建本来就可能不产出它。而 `index.html` 只要全是单段引用（没有 `<script>` 走 rollup 的话），
这个守卫就无从判断 —— 所以人工确认仍是最后一道保险。

**产物内部的 `base` 必须是 `/`（不是部署前缀）**：桌面端从 `octop://app/` 加载**本地文件**，
壳把 `octop://app/<pathname>` 直接映射到 dashboard 目录（`desktop/src/main/index.ts` 的
`registerProtocol` → `protocol/static-handler.ts` 的 `resolveDashboardFile`），**不感知任何部署前缀**：

```
octop://app/assets/index.XXX.js   → pathname "/assets/index.XXX.js"
                                  → <dashboardDir>/assets/index.XXX.js
octop://app/videogen/assets/x.js  → <dashboardDir>/videogen/assets/x.js   ← 不存在，白屏
```

因此热更包必须与桌面端内置基线一样，用 **`base=/`** 构建（`BASE_URL` 留空，见 `build-exe.ps1:318`），
否则壳会去 `<dashboardDir>/videogen/assets/...` 找资源，落空即白屏 —— 症状是「下载成功、启动白屏」。

这与 `zip.url` 带不带 `/videogen` 前缀**无关**：`zip.url` 由 `request.base_url` 推导，决定的是
**从哪里下载**（子路径部署下必须带前缀，否则 404）；`base` 决定的是**产物内部**的资源路径。
两件独立的事。

**两套产物，两个 base，不要混用：**

| 产物 | `base` | 加载方 | 构建出处 |
|---|---|---|---|
| 后台直访的 dashboard（浏览器打开 `https://ocbot.aixifs.com/videogen/`） | `/videogen/` | 浏览器 | CI `.cnb.yml` 的 `BASE_URL: /videogen` |
| **桌面端用的（内置基线 + 热更包）** | **`/`** | `octop://app` | `build-exe.ps1:318` 的 `BASE_URL = ""` |

热更包替换的就是桌面端内置的那一份，所以跟着 `build-exe.ps1` 的口径走。把 `base=/videogen/` 的产物
当热更包发出去，壳会整包激活成功、启动却白屏 —— 上传和激活两端都不会报错，只有用户看到空白窗口。

> 这条约束**由发布脚本强制**：`publish-dashboard-bundle.py` 读 `index.html` 的资源引用，
> 判断它能否在产物树根解析 —— 能解析说明 base 是 `/`，解析不到说明带了前缀。
> 带前缀的产物会被**拒绝发布**并给出修复指引，不会流到壳上。

前缀产物坏的不止一处，白屏只是最先暴露的那个：它的 `BASE_PATH` 还会让前端去请求
`/videogen/api/...`，而壳只代理 `/api/...`（`protocol/stream-proxy.ts` 的 `isApiPath`
是 `pathname === "/api" || startsWith("/api/")`），连反代都不会命中；service worker 与
PWA manifest 的 scope 也跟着落在前缀下。所以「能加载」和「能用」是两个条件，守卫先拦第一个。

**实测（2026-12-02，`base=/` 构建的 523 文件产物）**：`src/octop/dashboard/index.html` 引用
`src="/assets/index.h6PYFZN9.js"`，`index.html` 内**没有任何** `videogen` 前缀。把同一份产物按
`BASE_URL=/videogen` 重建后引用变成 `/videogen/assets/...`。用 `static-handler.ts` 的
`resolveStaticPath` 逐字复跑两种 pathname：

```
html src="/assets/index.CzfVNow5.js"
  shell 解析: <dashboardDir>/assets/index.CzfVNow5.js        → 存在 ✅
html src="/videogen/assets/index.QQviSum2.js"
  shell 解析: <dashboardDir>/videogen/assets/index.QQviSum2.js → 不存在 ❌（白屏）
```

归档的复核报告（`docs/archive/desktop-dashboard-hot-update-review.md`）曾把这条写反，
已在本轮修正；那篇只作历史证据，规格以本文为准。

---

## 5. 清单协议（服务端契约）

请求（壳 → 真实后台，同域，复用 `octop://app/api/*` 的反代口径）：

```
GET {BACKEND_URL}/api/desktop/dashboard-manifest
    ?channel=stable
    &platform=win32-x64
    &contract=3
    &current=0.4.2
```

响应：

```json
{
  "channel": "stable",
  "version": "0.4.3",
  "minContract": 3,
  "maxContract": 3,
  "publishedAt": "2026-12-02T04:00:00Z",
  "notes": "拆解结论面板支持取消任务",
  "zip": {
    "url": "https://ocbot.aixifs.com/videogen/api/desktop/dashboard/0.4.3.zip",
    "sha256": "6f1c...（64 位小写 hex）",
    "bytes": 4123456
  }
}
```

约定：

- **`version` 必须是可比对的语义化版本**（`MAJOR.MINOR.PATCH`），与 `current` 相同或更低时不做任何事。
- `zip.url` 必须是 `https://`（`http://127.0.0.1` / `localhost` 例外，仅供开发联调）。
- `zip.sha256` **必填**。缺失或不合法 → 整个响应视为无效，不下载。
- `minContract` / `maxContract` 必填，判定见 §7。
- 服务端不可用（404 / 5xx / 超时）→ 静默跳过，不影响启动。

---

## 6. 启动加载与激活

### 6.1 启动时的根目录选择（改这一处即可）

当前 `main/index.ts:1734`：

```ts
const dashboardDir = resolveBundledDashboardDir(
  resourcesRoot(),
  strictWindowsGreen ? undefined : process.env.OCTOP_DASHBOARD_DIR,
);
```

改为「先问热更管理器要激活目录，拿不到再用内置」：

```ts
const dashboardDir = resolveActiveDashboardDir({
  bundled: resolveBundledDashboardDir(resourcesRoot(), devOverride),
  root: join(octopHome, "dashboard"),
  contractVersion: SHELL_CONTRACT_VERSION,
});
```

`resolveActiveDashboardDir` 的判定顺序（**每一步失败都静默降级到下一步，并写日志**）：

1. `state.json` 可读 && `schema === 1`
2. `active.version` 对应目录存在
3. 该目录有 `index.html`
4. 该目录的 `manifest.json` 里 `contractVersion` 与当前壳的 `SHELL_CONTRACT_VERSION` 兼容
5. 目录内文件数 ≥ 1（防空目录）

任一不满足 → 返回 `bundled`，并把 `consecutiveFailures` +1。

> 这一步必须是**纯同步、不做网络**的 —— 它在 `registerProtocol()` 之前执行，阻塞首屏。

### 6.2 激活流程

```
检查清单 → 版本更新？ → 下载 zip 到 .download-<ver>.zip
   → sha256 比对（不符则删文件、记失败）
   → 解压到 .staging-<ver>/（复用 extractPortableZip，含 zip-slip 防护）
   → 校验：index.html 存在、manifest.json 里的 version 与清单一致、文件数 ≥ 1、总大小 ≤ 上限
   → rename .staging-<ver> → <channel>/<ver>（同盘原子改名）
   → 写 state.json（旧 active 挪进 previous，failures 归零）
   → 清理：删 .download-*.zip；保留 previous，删更早的版本目录
```

**复用点（不要重写解压）**：`main/supervisor/runtime-extractor.ts` 已有
`extractPortableZip(zipPath, destDir)`（:181）、`isSafeEntryPath(entryPath)`（:115，防 zip-slip）、
`detectSingleRoot(entryNames)`（:126，处理「zip 里多包一层目录」）。这套逻辑已经被 Python runtime 的
分层下载用了很久，直接复用，只把扩展名白名单换成前端那套（§9）。

### 6.3 生效时机

| 时机 | 行为 | 默认 |
|---|---|---|
| 下次启动 | 激活已落盘的版本，无需重下 | ✅ |
| 立即生效 | `BrowserWindow.reload()` 当前窗口 | 可选（设置项），**默认关** |

「立即生效」默认关的理由：用户可能正在填表单或跑渲染，reload 会丢未保存状态。要做得先征得页面同意，
本期先只做「下次启动生效」，实现成本低且零风险。

---

## 7. 契约版本（**必做，不是优化**）

这是整件事最危险的地方：热更的前端可能调用壳里**还不存在**的 IPC。
比如前端新版加了 `octop:video:cancel`，而用户壳还是上个月的 —— 调用会 `ipcRenderer.invoke` 永不 resolve，
表现为按钮点了没反应、或者 spinner 永远转，**没有任何报错**。这种 bug 极难定位。

做法：

1. 在 `desktop/src/shared/ipc-contract.ts` 增加常量并在壳启动时挂到已有的 app-info 通道上：

```ts
/** 前端可依赖的 IPC 契约版本。前端新增对壳的调用时必须同步 +1。 */
export const SHELL_CONTRACT_VERSION = 4;
```

2. 每个前端构建产物里带 `manifest.json`：`{ "version": "0.4.3", "contractVersion": 4, "builtAt": "..." }`
   （构建脚本写入，见 §11）。
3. 清单的 `minContract` / `maxContract` 与当前壳的 `SHELL_CONTRACT_VERSION` 必须落在区间内；
   不匹配 → **不下载、不激活**，日志写 `contract mismatch: need 4..4, shell 3`，并在设置页展示一条
   「界面更新需要先升级客户端」，**不要**静默忽略（用户会以为功能坏了）。
4. 壳升级时 `SHELL_CONTRACT_VERSION` 只在「新增/改动 IPC 语义」时 +1；纯内部重构不动它。

---

## 8. 失败与回退矩阵

| 场景 | 行为 | 用户可见 |
|---|---|---|
| 断网 / DNS 失败 / 超时 | 跳过检查，记 `lastCheckAt` | 无感 |
| 清单 404 / 5xx / JSON 非法 | 跳过，不改任何状态 | 无感 |
| 清单 `sha256` 缺失 | 视为无效清单，不下载 | 无感 |
| 版本不高于当前 | 不做任何事 | 无感 |
| 下载中断 | 删临时文件，`failures+1` | 无感 |
| sha256 不符 | 删临时文件，`failures+1`，**不覆盖已有版本** | 无感（日志有） |
| 解压失败 / zip-slip 命中 | 删 staging，`failures+1` | 无感 |
| staging 校验失败（无 index.html） | 删 staging，`failures+1` | 无感 |
| **激活后启动校验失败** | 用内置基线启动，`active` 标记失效，回退 `previous` | 无感（日志有） |
| 连续失败 ≥ 2 次 | 停止自动检查 | 设置页可手动重试 |
| 契约不匹配 | 不下载 | 设置页提示「需升级客户端」 |

**铁律**：热更新链路的任何异常都**不得**让 `app.whenReady()` 之后的主流程抛错。所有入口包一层
`try/catch`，失败只记日志。

---

## 9. 安全约束

| 约束 | 要求 |
|---|---|
| 传输 | 只允许 `https://`；`http://127.0.0.1`、`http://localhost` 仅开发期放行 |
| 完整性 | **必须** sha256 比对，不通过一律丢弃（现有整包下载没有这一步，不要照抄） |
| 路径穿越 | 复用 `isSafeEntryPath()`；命中即整包拒绝，不是跳过该条目 |
| 符号链接 | 复用 `restoreSymlinks` 的既有判定，前端包内**不允许**出现符号链接，出现即拒绝 |
| 扩展名白名单 | `html htm js mjs css json map svg png jpg jpeg webp ico woff woff2 ttf otf txt webm ts`（`webm` 是吉祥物动画、`ts` 是 monaco 的 nls 语言包，都是真实构建产物；白名单按 `dashboard/` 实际产出的扩展名集合回归测试，见 `extract.test.ts`） |
| 禁止项 | 包内出现 `exe dll node bat cmd ps1 sh py msi` 等可执行/脚本 → 整包拒绝 |
| 体积上限 | 解压后总大小 ≤ 200 MB，条目数 ≤ 5000（防 zip bomb） |
| 权限边界 | 下载 URL 只由主进程从清单读取，**不接受渲染进程传入**（§6.2 口径） |
| 执行 | 下载内容**永不执行**，只作为 `octop://app` 的静态资源 |
| origin | 仍为 `octop://app`，不引入远端 origin（否则 §1 的冻结前提被破坏） |

---

## 10. 触发时机与开关

| 项 | 取值 | 说明 |
|---|---|---|
| 自动检查 | 启动后 **30 秒**，后台异步 | 不阻塞首屏；单实例锁保证只查一次 |
| 检查频率 | 每 24 小时最多一次 | 记 `lastCheckAt` |
| 设置项 | `dashboardAutoUpdate: boolean`，默认 `true` | 加进 `ClientSettings`（`main/storage/client-settings.ts` 的 `DEFAULTS` 与 `SETTING_KEYS`），注意它是 `Set(Object.keys(DEFAULTS))` 自动派生的，加字段即可 |
| 环境变量 | `OCTOP_DASHBOARD_UPDATE=0` 关闭 | 便于离线环境与排障 |
| 开发覆盖 | 沿用 `OCTOP_DASHBOARD_DIR` | 已有，非绿色版生效 |
| 手动入口 | 设置页「检查界面更新」按钮 | 可选 P2，见 §13 |

---

## 11. 构建侧配套

1. **前端构建写入 `manifest.json`**：`dashboard/vite.config.ts` 增加一个 plugin，在 `closeBundle` 时把
   `{version, contractVersion, builtAt}` 写进 outDir 根。`version` 取自 `desktop/src/package.json` 的
   `version`，`contractVersion` 从 `shared/ipc-contract.ts` 读取。
   > 注意：已存在 `rewriteManifestForBase()`（`vite.config.ts:66`）在处理 PWA manifest，**不要冲突**，
   > 建议命名为 `build-info.json` 以避免与 PWA 的 `manifest.json` 抢占同一文件名。
2. **打包校验**：`utils/build-green.ps1` 的六项验收里追加一条 —— 包内
   `resources/portable/packages/octop/dashboard/build-info.json` 必须存在且 `contractVersion` 与
   `out/main/index.js` 里的 `SHELL_CONTRACT_VERSION` 一致。不一致说明壳与前端不同批，直接 `Fail`。
3. **`build-green.ps1` 增加 `-NoDashboard` 开关**：跳过 `npm run build`，直接用现有
   `src/octop/dashboard` 产物。调试热更包时省一次前端构建（当前 `build-exe.ps1` 无条件重建，见其 :301）。
4. **不在 `build-green.ps1` 里默认启用热更新**：发行包永远带完整内置前端（离线可用是底线）。
   热更新是运行期行为，不是一个打包开关。
5. **`BASE_URL` 必须留空**：内置基线和热更包都从 `octop://app` 加载，`base` 只能是 `/`（§4.1）。
   `build-exe.ps1:318` 显式 `$env:BASE_URL = ""` 并在 :304 清理该变量 —— 不要为了「顺手发个包」
   改成 `/videogen`。热更包和内置基线是同一份东西的两个副本，`base` 必须一致。

---

## 12. 验收用例

本地只做冒烟（单文件用例 + 手工验一次启动），全量交 CI（`.cnb.yml`）。

| # | 用例 | 判定 |
|---|---|---|
| A1 | 无更新（清单版本 == 当前） | 启动用内置基线，日志含 `dashboard update: up-to-date`，无网络重试 |
| A2 | 有更新 → 下载 → 激活 → 重启 | 重启后加载热更目录；`state.json` 的 `active` 为新版本，`previous` 为旧版本 |
| A3 | sha256 不符 | 删临时文件，`failures+1`，重启仍用旧的内置/激活版本，日志含 `sha256 mismatch` |
| A4 | 契约不匹配（清单 `minContract=4`，壳为 3） | 不下载；设置页出现「需升级客户端」提示 |
| A5 | 断网启动 | 正常进首屏（≤ 8 秒），无报错弹窗 |
| A6 | 热更目录被手工删掉后启动 | 自动回退内置，`active` 标记失效，不白屏 |
| A7 | zip 内含 `../evil.js` | 整包拒绝，不产生任何文件，日志含 `unsafe entry` |
| A8 | zip 内含 `setup.exe` | 整包拒绝（扩展名白名单） |
| A9 | 唤醒：`<channel>/<ver>/index.html` 缺失 | 启动校验失败 → 回退内置，不白屏 |
| A10 | 连续两次失败 | 停止自动检查；设置页手动「检查界面更新」可重新触发 |
| A11 | 立即生效（若实现） | 窗口 reload 后加载新版本，未保存的表单有提示 |
| A12 | `OCTOP_DASHBOARD_UPDATE=0` | 完全不发请求 |

**性能约束**：热更检查与下载**不得**让首屏启动时间增加超过 200 ms（因为完全异步，正常应接近 0）。

---

## 13. 里程碑与工作量

| 里程碑 | 内容 | 落点 | 规模 |
|---|---|---|---|
| **M1** | 目录选择 + 状态机 + 回退（无网络） | 新增 `main/dashboard-update/manager.ts`、`state.ts`；改 `main/index.ts:1734` | ~350 行 |
| **M2** | 清单拉取 + 下载 + sha256 + 解压 + 原子激活 | `manifest.ts`、复用 `extractPortableZip` | ~300 行 |
| **M3** | 契约版本 + 设置项 + 日志 + 构建侧 `build-info.json` | `ipc-contract.ts`、`client-settings.ts`、`vite.config.ts`、`build-green.ps1` | ~180 行 |
| **M4（可选）** | 设置页「检查界面更新 / 立即生效」 | `dashboard/src/components/` 设置页 | ~150 行 |

测试：`manager.test.ts`（状态机与回退矩阵，纯函数化后好测）+ `manifest.test.ts`（清单校验）+
`state.test.ts`（schema 演进）。目标 ≥ 25 个用例。

**建议 M1 单独一次提交**：M1 做完即使不联网也有价值 —— 它让「本地手工放一个 dashboard 目录」就能换界面，
可以先在真机上验证目录选择与回退逻辑是否可靠，再往上叠网络部分。

---

## 14. 开放问题

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| Q1 | 清单挂哪个域？ | `octop.cloud`（现有整包更新域）/ 真实后台 `ocbot.aixifs.com` | **真实后台**。整包更新域与业务后台不同域，且本地实测 `octop.cloud` 是否维护不明；热更必须与 `BACKEND_URL` 同源才能复用现有反代 |
| Q2 | 生效时机 | 下次启动 / 立即 reload | **下次启动**。reload 会丢未保存状态，收益不足以抵风险 |
| Q3 | 是否保留旧版本目录 | 只留一个 / 留两个 / 全留 | **留一个**（`previous`），够回滚即可，避免磁盘无限增长 |
| Q4 | 契约版本起始值 | 从 1 开始 / 直接对齐当前能力 | 直接从 **3** 开始（前两版已隐含存在），避免与历史假设冲突 |
| Q5 | 是否要签名（公钥验签） | sha256 / Ed25519 签名 | 一期 **sha256 足够**（威胁模型是 CDN 出错而非恶意投毒）；若后续前端包含敏感逻辑再上签名 |

---

## 14.1 实现状态

| 条目 | 状态 | 落点 |
|---|---|---|
| §4 目录布局 + `state.json` 状态机 | 已实现·已验证 | `desktop/src/main/dashboard-update/state.ts` |
| §6.1 启动根目录选择与回退 | 已实现·已验证 | `desktop/src/main/dashboard-update/resolver.ts`，改 `main/index.ts` 的 `registerProtocol` 前一处 |
| §6.2 下载 → sha256 → 解压 → 原子激活 | 已实现·已验证 | `download.ts` / `extract.ts` / `manager.ts`；解压复用 `supervisor/runtime-extractor.ts` 的 `isSafeEntryPath` / `detectSingleRoot` |
| §7 契约版本 | 已实现·已验证 | `shared/ipc-contract.ts` 的 `SHELL_CONTRACT_VERSION = 4`（Q4）；两端校验 |
| §9 安全约束 | 已实现·已验证 | `manifest.ts`（https + sha256 必填）、`extract.ts`（zip-slip / 符号链接 / 扩展名 / 体积） |
| §10 触发与开关 | 已实现·已验证 | 启动后 30 s 异步、24 h 窗口、`dashboardAutoUpdate`、`OCTOP_DASHBOARD_UPDATE=0` |
| §4.1 服务端：发布产物存储 | 已实现·已验证 | `src/octop/infra/control/desktop/dashboard_release.py`；`tests/unit/desktop/test_dashboard_release.py` 26 用例 |
| §4.1 服务端：清单端点 + bundle 下载 | 已实现·已验证 | `src/octop/api/routers/desktop/dashboard_update.py`；`tests/unit/api/test_dashboard_update_exempt.py` 7 用例（含 `/videogen` 前缀） |
| §4.1 服务端：免鉴权放行 | 已实现·已验证 | `api/deps.py` 的 `_JWT_EXEMPT_PREFIXES`、`api/middleware/setup_lockdown.py` 的 `_OPEN_PREFIXES` |
| §4.1 发布流程 | 已实现·已验证 | `scripts/publish-dashboard-bundle.py`（打包 + sha256 + descriptor；`_asset_base` 守卫拒绝带部署前缀的产物，`tests/unit/test_publish_dashboard_bundle.py` 7 用例） |
| §11 构建侧配套 | 已实现·未验证（需 Windows 打包机） | `dashboard/vite.config.ts` 写 `build-info.json`；`utils/build-green.ps1` 追加验收 + `-NoDashboard` |
| §13 M4 设置页「检查界面更新」 | 已实现·已验证 | `dashboard/src/pages/Settings/AdvancedSettings/DesktopUpdatePanel.tsx` |
| §12 A1–A12 | 已覆盖（A11 见下行） | `manager.test.ts` / `manifest.test.ts` / `state.test.ts` / `resolver.test.ts` |
| §12 A11 立即生效 | **不做**（Q2 建议：下次启动生效） | 不实现 reload，故无对应代码路径 |

**测试覆盖**：`desktop/src/main/dashboard-update/` 下 78 个用例（`state.test.ts` 16、`resolver.test.ts` 16、
`manifest.test.ts` 20、`manager.test.ts` 25、`extract.test.ts` 6），逐条对应 §12 的 A1–A12；
`extract.test.ts` 另外把扩展名白名单与 `dashboard/` 实际产出的扩展名集合比对（产物不存在时该用例 skip）。

服务端：`tests/unit/desktop/test_dashboard_release.py`（26）+ `tests/unit/api/test_dashboard_update_exempt.py`（7）。

**与本机未跑的部分**：`utils/build-green.ps1` 的打包验收需要 Windows + 打包机，本地未执行；
全量测试与跨平台覆盖由 `.cnb.yml` 承担。

---

## 15. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | **修正 §4.1 的 `base` 约束（会导致白屏）**：原文要求热更包按 `BASE_URL=/videogen/` 构建，对桌面端是错的 —— 壳从 `octop://app` 加载本地文件，`registerProtocol` → `resolveDashboardFile` 把 pathname 直接拼到 dashboard 目录，不感知部署前缀；带前缀的产物会让壳去找 `<dashboardDir>/videogen/assets/...`，落空即白屏。改为「两套产物两个 base」：后台直访 `/videogen/`（CI）、桌面端 `/`（`build-exe.ps1:318`），并补发布前置人工检查。发布脚本版本来源改为以 `build-info.json` 为准、`--version` 降级为断言（`pyproject.toml` 的 `1.5.4` 与构建版本 `0.1.0` 是两套体系，原默认路径在合法产物上会直接失败）。 |
| 2026-12-02 | 补齐服务端与发布流程（§4.1）：发布产物存储、清单 + bundle 端点、JWT/setup 放行、`scripts/publish-dashboard-bundle.py`；白名单补 `.webm` / `.ts`（真实产物含 2 个 webm、13 个 `*.d.ts`，原白名单会让每次发布都被整包拒绝）；§9 白名单行同步；新增 §4.1 说明子路径部署下热更包必须面向该前缀构建。 |
| 2026-12-02 | 实施（M1–M4）：新增 §14.1 实现状态表，标注各项落点与验证情况；A11 按 Q2 不实现。 |
| 2026-12-02 | 发布脚本增加资源 base 守卫：`index.html` 的引用在产物树根解析不到即拒绝发布（§4.1）。判据用真实 `BASE_URL=/videogen/` 构建双向实测 —— vite 只给引用加前缀、不搬文件。 |
| 2026-12-02 | 初稿。核实「当前不支持热更新」的三条证据（远程前端被 `packaged` 短路、整包更新缺 sha256、dev HMR 不进发行包）；给出「本地资源热更」方案，明确与 PRD §4.1.1 冻结的远程 thin 壳不是同一条路；含目录布局、清单协议、契约版本、失败矩阵、安全约束与 A1–A12 验收用例 |
