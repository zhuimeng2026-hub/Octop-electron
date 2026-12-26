# 桌面端 Dashboard 热更新 —— 环境验证与代码复核报告（已归档）

> 类型：历史
> 状态：已归档 —— **不得作为实现依据**
> 核实日期：2026-12-02
> 取代关系：**被 [../desktop-dashboard-hot-update.md](../desktop-dashboard-hot-update.md) 取代**。
> 本报告记录的复核结论与实测数据已吸收进该需求文档（§2 环境验证、§4.1 服务端与发布、
> §14.1 实现状态）；行为口径一律以该文档为准。
> 复核对象：`origin/feature/dashboard-hot-update-impl`（合并提交 `11221f1e`，PR #20）+ 后续服务端整改 `32d60030`
> 关联 issue：#19「[F9] 桌面端 Dashboard 热更新」

> **归档说明（2026-12-02）**：本报告的全部缺陷已修复并被主需求文档吸收，按
> `docs/README.md` §文档维护规范第 10 条（d）移入 `archive/`。保留它是因为 §2 的实测数据
> （端到端闭环、产物扩展名分布、子路径验证）与 §7 的开放问题决策过程属于一次性证据，
> 不适合塞进「规格」性质的需求文档。**下文所有「缺失 / 必失败」结论描述的是归档时点的状态，
> 现在均已解决** —— 读现状请看主需求文档。

---

## 0. 结论先行

**客户端实现基本完整且质量可靠，缺的是服务端。** 客户端 M1–M4 已实现，本机端到端跑通全链路；
但**远程后台从未实现清单端点**，且**存在一个会导致打包必失败的客户端缺陷**。

| 项 | 结论 |
|---|---|
| 客户端实现（M1–M4） | ✅ 逻辑完整，安全边界到位，本机端到端跑通 |
| 客户端缺陷 | ⚠️ **1 个阻断级**：扩展名白名单漏了真实产物用到的 `.webm` / `.ts`，打包必被整包拒绝 |
| 服务端清单端点 | ❌ **完全缺失**，远程后台实测 401（无该路由） |
| 服务端认证豁免 | ❌ **缺失**，全局 JWT 中间件会拦掉壳的无凭证清单请求 |
| 部署形态适配 | ⚠️ 远程后台挂在 `/videogen` 子路径，URL 构造必须带前缀（已验证正确） |

> **一句话**：壳会向 `{BACKEND_URL}/api/desktop/dashboard-manifest` 发一个**不带 Authorization 头**的请求。
> 远程后台现在既没有这个路由，也没有任何东西能让这个请求免于 JWT 拦截 —— 所以热更新**目前一次都不会成功**。

---

## 1. 架构定位复核（避免做偏）

先澄清一个容易做错的前提，**本热更新是纯桌面端功能**：

| 事实 | 证据 |
|---|---|
| 壳**不托管后台** | `desktop/src/main/windows/chrome.ts:140-146` 注释：*"The green build hosts no backend of its own: its API and WebSocket traffic goes to this external service."* |
| 后台地址**构建期烘焙** | `desktop/src/electron.vite.config.ts:40` 注入 `BACKEND_URL`；`scripts/build-green.ps1:10` 默认 `https://ocbot.aixifs.com/videogen` |
| 壳**只换前端静态资源** | 热更目录 `<OCTOP_HOME>/dashboard/<channel>/<version>/`，origin 仍是 `octop://app` |

**因此**：

- 本地 `src/octop/` 的后端代码**不是**壳运行时用的服务 —— 它是**后台服务的代码**，需要**部署到远程后台**才生效。
- 但**必须在这里实现**：本仓库就是后台服务的代码仓库，远程后台跑的是这份代码。
- 复核时**不应**在本机起后台来"模拟生产" —— 真实链路是壳 → 远程后台。

---

## 2. 环境验证结果

### 2.1 本机环境

| 项 | 结果 |
|---|---|
| Node | v22.22.2 ✅ |
| pnpm | 12.15.0 ✅（与 `desktop/src/package.json` 的 `packageManager` 一致） |
| `desktop/src/node_modules` | 已安装（291 项）✅ |
| `dashboard/node_modules` | 已安装（763 项）✅ |
| Python / uv | 可用 ✅ |

### 2.2 前端构建

```bash
cd dashboard && npm run build     # ✓ built in 1m 17s
```

产物落到 `src/octop/dashboard/`。**`build-info.json` 正确生成**（`dashboard/vite.config.ts` 的插件生效）：

```json
{ "version": "0.1.0", "contractVersion": 3, "builtAt": "2026-12-02T07:43:05.025Z" }
```

`contractVersion: 3` 与 `desktop/src/shared/ipc-contract.ts` 的 `SHELL_CONTRACT_VERSION = 3` 一致 ✅

### 2.3 桌面端类型检查

```bash
cd desktop/src && pnpm run typecheck     # tsc --noEmit，通过，0 错误
```

### 2.4 热更新模块单测

```bash
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test "main/dashboard-update/*.test.ts"
# tests 77 / pass 77 / fail 0
```

（按项目约定**未跑全量**，全量交 `.cnb.yml`。）

### 2.5 端到端实测（本机用 loopback 模拟后台清单端点）

用**真实构建产物**（17.2 MB zip，298 个 js + 70 个 svg + 39 个 png + …）跑完整链路：

```
=== 1) 首次检查（应为 updated）===
  [log] dashboard update: activated 0.4.3
  outcome: {"status":"updated","version":"0.4.3"}

=== 2) state.json ===
{ "schema": 1, "channel": "stable",
  "active": { "version": "0.4.3", "contractVersion": 3,
              "activatedAt": "2026-12-02T07:45:46.496Z",
              "source": "http://127.0.0.1:8899/bundle.zip" },
  "previous": null, "consecutiveFailures": 0, "lastCheckAt": "..." }

=== 3) 落盘目录 ===
  version dir exists: true
  index.html exists: true
  build-info.json: true

=== 4) 下次启动解析（应为 hot）===
  source: hot | version: 0.4.3 | reason: null

=== 5) 二次检查（应为 up-to-date）===
  outcome: {"status":"up-to-date","version":"0.4.3"}
```

**结论：清单 → 下载 → sha256 → 解压 → 原子激活 → 下次启动加载 hot 目录 → 幂等复查，全链路通。**

---

## 3. 复核发现的缺陷

### 3.1 【阻断级】扩展名白名单漏项 —— 真实产物打包必被拒

**位置**：`desktop/src/main/dashboard-update/extract.ts:18-21`

原白名单：

```ts
export const DASHBOARD_ALLOWED_EXTENSIONS: readonly string[] = [
  ".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".svg",
  ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".txt",
];
```

**实测真实产物扩展名分布**（`src/octop/dashboard/`，vite 构建后）：

| 扩展名 | 数量 | 原白名单 | 说明 |
|---|---|---|---|
| `.js` | 298 | ✅ | |
| `.svg` | 70 | ✅ | |
| `.png` | 39 | ✅ | |
| `.css` | 33 | ✅ | |
| `.ttf` | 21 | ✅ | |
| `.woff` / `.woff2` | 20 / 19 | ✅ | |
| **`.ts`** | **13** | ❌ **缺** | monaco 的 nls 语言包（`*.d.ts`，内容为 `export {};`），是合法静态资源 |
| `.webp` | 3 | ✅ | |
| **`.webm`** | **2** | ❌ **缺** | 吉祥物动画 `octop-mascot-peek.webm` / `octop-mascot-type.webm` |
| `.json` / `.html` / `.mjs` | 2 / 2 / 1 | ✅ | |

**后果**：`extract.ts:104` 命中即**整包拒绝**（不是跳过该条目）→ 真实产物打成的 zip **100% 无法激活**，
热更新在生产上必然全量失败。这不是"边界情况"，是**每一次发布都会踩**。

**已修复**（本地已改，等交付）：

```ts
export const DASHBOARD_ALLOWED_EXTENSIONS: readonly string[] = [
  ".html", ".htm", ".js", ".mjs", ".css", ".json", ".map", ".svg",
  ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".txt",
  // `.webm` — the mascot animations under `assets/` are real build output, so a
  // bundle without them in the allow-list can never be shipped.
  ".webm",
  // `.ts` — monaco ships its nls catalogues as `*.d.ts` (empty ES modules). They
  // are inert static assets; the browser never executes them.
  ".ts",
];
```

修复后复测：**全部扩展名通过**（`.ts` 13 个、`.webm` 2 个转 OK）。

> 补测试建议：加一条用例，断言 `DASHBOARD_ALLOWED_EXTENSIONS` 覆盖 `dashboard/` 真实产物的扩展名集合。
> 否则下次 vite 升级引入新扩展名会再次静默炸掉。

### 3.2 【阻断级】服务端清单端点完全缺失

**实测远程后台**（`https://ocbot.aixifs.com/videogen`）：

```
GET /api/desktop/dashboard-manifest   -> 401 {"errcode":16,"errmsg":"The task will not run because the user is not logged in."}
GET /api/desktop/nonexistent           -> 401   ← 连不存在的路径也是 401
GET /api/health                        -> 200
GET /api/setup/status                  -> 200
```

**读法**：401 来自**全局 JWT 中间件**，它在路由匹配**之前**就拒绝（所以不存在的路径也是 401）。
`/api/health`、`/api/setup/status` 是 200，说明它们在豁免名单里。

**结论**：远程后台既没有清单路由，也没有让这个路由免于拦截的机制。壳发出的清单请求会稳定收到 401，
被 `manager.ts:145` 当作 "manifest unavailable" 静默跳过 —— **用户看不到任何提示，也永远更新不了**。

**需要实现**（规格 §5 已定义协议）：

```
GET {BACKEND_URL}/api/desktop/dashboard-manifest
    ?channel=stable &platform=win32-x64 &contract=3 &current=0.4.2

200 →
{ "channel": "stable", "version": "0.4.3",
  "minContract": 3, "maxContract": 3,
  "publishedAt": "...", "notes": "...",
  "zip": { "url": "<绝对 https URL>", "sha256": "<64 位小写 hex>", "bytes": 4123456 } }
```

客户端校验点（`manifest.ts:84-142`）**全部要求**：

- `version` 必须是可比对语义化版本（`MAJOR.MINOR.PATCH`）
- `zip.sha256` 必填且须 `/^[0-9a-f]{64}$/`
- `zip.url` 必须是 `https:`（`http://127.0.0.1` / `localhost` 例外）
- `minContract` / `maxContract` 必填且 `min <= max`
- 壳的 `SHELL_CONTRACT_VERSION` 必须落在 `[minContract, maxContract]` 区间内，否则**不下载不激活**

### 3.3 【阻断级】清单端点必须加入 JWT 豁免名单

**位置**：`src/octop/api/deps.py:41-53`（`_JWT_EXEMPT_PREFIXES`）

壳的清单请求**不带 Authorization 头** —— `manager.ts:142` 只传了 `cache: "no-store"`。
这不是遗漏，是刻意的：检查在启动后 30 秒触发（`INITIAL_CHECK_DELAY_MS = 30_000`），
用户可能还没登录；而且热更产物是公开构建产物，不是用户数据。

**但 `src/octop/api/middleware/jwt_auth.py` 会拦掉一切非豁免的 `/api/*`**。
所以清单端点与 bundle 下载端点**必须**进豁免名单，否则永远拿不到。

**已修复**（本地已改，等交付）：

```python
    # Desktop Dashboard hot-update: the shell checks for a new front-end 30 s
    # after launch, before the user has signed in, so it carries no token.
    # The bundle is public build output, not user data.
    "/api/desktop/dashboard-manifest",
    "/api/desktop/dashboard-bundle/",
```

### 3.4 【需注意】setup lockdown 会把清单端点也锁掉

**位置**：`src/octop/api/middleware/setup_lockdown.py:36-43`

当 `user_manager.count() == 0`（首次运行、还没建管理员）时，**所有**非 `/api/setup/`、`/api/health` 端点
一律返回 503 `{"setup_required": true}`。

**这对生产无影响**（生产后台早就有用户），但有两个后果值得记录：

1. **首次安装的桌面端会先收到 503** —— 壳会当成 "manifest unavailable" 静默跳过。这是可接受的
   （后台没建管理员时也没人发布热更），但**建议**把清单端点也加进 `setup_lockdown` 的 `_OPEN_PREFIXES`，
   这样至少不会让壳"检查失败"。
2. **测试必须先建用户** —— 写后端用例时若直接 GET 会拿到 503 而不是 404，容易误判。
   本报告的用例用 `tests.support.auth.bootstrap_admin` 绕过。

### 3.5 【已验证正确】`/videogen` 子路径部署的 URL 构造

远程后台挂在 `https://ocbot.aixifs.com/videogen`（子路径部署，`config.base_path = "/videogen"`）。
清单里的 `zip.url` 必须是**绝对 URL**，且**必须带 `/videogen` 前缀** —— 否则壳会从
`https://ocbot.aixifs.com/api/desktop/dashboard-bundle/...` 下载，直接 404。

实现要点：**从请求推导 base_url**，而不是硬编码或从配置读：

```python
def _bundle_url(request: Request, channel: str, version: str) -> str:
    base = str(request.base_url).rstrip("/")
    return f"{base}/api/desktop/dashboard-bundle/{channel}/{version}"
```

`request.base_url` 在 `BasePathApp` 下会带上 `/videogen`，已用集成测试验证：

```
GET /videogen/api/desktop/dashboard-manifest?channel=stable
  -> 200, zip.url = ".../videogen/api/desktop/dashboard-bundle/stable/0.4.3"
  -> 该 URL 实际下载 -> 200，sha256 与清单一致 ✅
```

### 3.6 【已验证正确】其余客户端实现复核结论

| 复核项 | 位置 | 结论 |
|---|---|---|
| 失败必回退 | `manager.ts:186-200` | ✅ `fail()` 统一清 zip + staging、记 `consecutiveFailures`、只写日志，不抛 |
| sha256 必校验 | `download.ts:118-124` | ✅ 流式哈希，边下边算，不符即删文件 |
| 权限边界 | `main/index.ts:977` | ✅ IPC 处理**不接收任何参数**，URL 只由主进程从清单读，渲染进程无法指定下载源 |
| 契约版本双端校验 | `manifest.ts:120-127` + `resolver.ts:113` | ✅ 清单侧比对区间，激活侧再比对 `build-info.json` |
| zip-slip 防护 | `extract.ts` 复用 `isSafeEntryPath` | ✅ 命中整包拒绝 |
| 原子激活 | `manager.ts:245-249` | ✅ `renameSync(staging, dest)` 同盘改名 |
| 离线可启动 | `resolver.ts:143` | ✅ 纯同步、无网络、每步失败静默降级到内置 |
| 幂等 | `manager.ts:102` | ✅ 24 h 窗口 + 版本比对，二次检查返回 `up-to-date` |
| 自动检查不阻塞首屏 | `main/index.ts:1903-1921` | ✅ 30 s 后 `setTimeout` + `timer.unref()` |
| kill switch | `main/index.ts:1907` | ✅ `OCTOP_DASHBOARD_UPDATE=0` 完全不发请求 |
| 设置项 | `client-settings.ts:16` | ✅ `dashboardAutoUpdate: true`，`SETTING_KEYS` 自动派生 |
| M4 设置页 | `DesktopUpdatePanel.tsx` | ✅ 有"检查界面更新"入口与状态展示 |
| 目录清理 | `manager.ts:278-296` | ✅ 保留 active + previous，其余删除（Q3） |
| 体积/条目上限 | `extract.ts` | ✅ 200 MB / 5000 条，防 zip bomb |

---

## 4. 实现热更新需要的完整条件清单

按"谁负责"分三段。**每一项都必须齐备，缺任何一项热更新都不会生效**。

### 4.1 客户端（已完成 ✅）

| # | 条件 | 状态 | 落点 |
|---|---|---|---|
| C1 | 目录选择 + 状态机 + 回退 | ✅ | `desktop/src/main/dashboard-update/{resolver,state}.ts` |
| C2 | 清单拉取 + 下载 + sha256 + 解压 + 原子激活 | ✅ | `desktop/src/main/dashboard-update/{manifest,download,extract,manager}.ts` |
| C3 | 契约版本 `SHELL_CONTRACT_VERSION = 3` | ✅ | `desktop/src/shared/ipc-contract.ts` |
| C4 | 构建侧写 `build-info.json` | ✅ | `dashboard/vite.config.ts` |
| C5 | 设置项 + 24 h 窗口 + kill switch | ✅ | `client-settings.ts` / `manager.ts` |
| C6 | M4 设置页入口 | ✅ | `dashboard/src/pages/Settings/AdvancedSettings/DesktopUpdatePanel.tsx` |
| C7 | **扩展名白名单补 `.webm` / `.ts`** | ⚠️ **待修** | `desktop/src/main/dashboard-update/extract.ts` |

### 4.2 后台服务端（**几乎全部缺失 ❌**）

| # | 条件 | 状态 | 说明 |
|---|---|---|---|
| S1 | `GET /api/desktop/dashboard-manifest` 路由 | ❌ **缺** | 规格 §5 已定义协议，后端从未实现 |
| S2 | 清单内容来源（发布产物 + sha256 + 版本 + 契约范围） | ❌ **缺** | 需要一个"发布目录"：`~/.octop/dashboard-releases/<channel>/{release.json, dashboard-<ver>.zip}` |
| S3 | `GET /api/desktop/dashboard-bundle/{channel}/{version}` 提供 zip | ❌ **缺** | 清单里的 `zip.url` 必须指向它 |
| S4 | 两个端点加入 **JWT 豁免** | ⚠️ **待修** | 否则壳的请求被中间件 401 |
| S5 | 两个端点加入 **setup lockdown 的 open 列表**（可选） | ❌ **缺** | 避免首次安装时 503 被壳当成失败 |
| S6 | `zip.url` 带 `/videogen` 前缀 | ⚠️ **待修** | 必须从 `request.base_url` 推导 |
| S7 | 后台**部署**这份代码 | ❌ **缺** | 代码改了不部署 = 白改 |

### 4.3 发布流程（**完全缺失 ❌**）

| # | 条件 | 状态 | 说明 |
|---|---|---|---|
| R1 | 把 `src/octop/dashboard/` 打成 zip | ❌ **缺** | 注意顶层目录结构：不能多包一层，否则 `detectSingleRoot` 会剥掉（这点是 OK 的），但要确保 `index.html` 在根 |
| R2 | 计算 sha256 并写入 `release.json` | ❌ **缺** | **必须与 zip 一致**，否则壳会拒（这是设计意图） |
| R3 | 把 zip + `release.json` 放进发布目录 | ❌ **缺** | |
| R4 | 版本号语义化、可比对、且**高于**壳上已有的 | ❌ **缺** | `version <= current` 时壳什么都不做 |
| R5 | `contractVersion` 与壳的 `SHELL_CONTRACT_VERSION` 一致 | ⚠️ **部分** | 当前两边都是 3；但**改前端不改壳**时必须同步 bump，否则前端调新 IPC 会永不 resolve 且无报错（规格 §7） |

### 4.4 联调验证（**缺失 ❌**）

| # | 条件 | 状态 |
|---|---|---|
| V1 | 壳能拿到清单（200，不是 401/404） | ❌ 待后台部署后验证 |
| V2 | 壳能下载 zip 且 sha256 通过 | ❌ |
| V3 | 激活后重启，壳加载 hot 目录而非内置 | ⚠️ **本机已用 loopback 验证通过** ✅ |
| V4 | 设置页「检查界面更新」能触发并显示结果 | ❌ 待验证 |
| V5 | 契约不匹配时设置页提示「需升级客户端」 | ❌ 待验证 |

---

## 5. 建议的交付拆分

按依赖顺序，后端与客户端可以并行，但**发布流程**必须在后端就绪之后。

### 5.1 立刻可做（客户端 + 后端代码）

| 任务 | 文件 |
|---|---|
| 修白名单 | `desktop/src/main/dashboard-update/extract.ts` |
| 补白名单回归测试 | `desktop/src/main/dashboard-update/*.test.ts` |
| 实现发布产物存储 | `src/octop/infra/control/desktop/dashboard_release.py`（新建） |
| 实现清单 + bundle 端点 | `src/octop/api/routers/desktop/dashboard_update.py`（新建） |
| JWT 豁免 | `src/octop/api/deps.py` |
| setup lockdown 开放 | `src/octop/api/middleware/setup_lockdown.py` |
| 注册路由 | `src/octop/api/routers/desktop/__init__.py` |
| 后端用例 | `tests/unit/desktop/test_dashboard_release.py`、`tests/unit/api/test_dashboard_update_exempt.py`（新建） |

> 本报告随附的这几项**已在本地实现并通过测试**（见 §6），可直接采纳或由开发侧重写。

### 5.2 后台部署后

- 部署含 S1–S7 的后台版本
- 在发布目录放入第一个 bundle
- 用壳做 V1–V5 联调

### 5.3 打包链路的连带确认

- `scripts/build-green.ps1` 的六项验收已加了一条"包内 `build-info.json` 的 `contractVersion` 与
  `out/main/index.js` 里的 `SHELL_CONTRACT_VERSION` 一致"（规格 §11）—— **需在 Windows 打包机上实测**
  （本机未执行 `build-green.ps1`）
- 绿色版**必须始终带完整内置前端**（离线可启动是底线）；热更新是运行期行为，不是打包开关

---

## 6. 本次复核随附的改动

以下改动**已在本机实现并验证**，供开发侧直接采纳（也可按本报告的结论重写）：

| 文件 | 改动 | 验证 |
|---|---|---|
| `desktop/src/main/dashboard-update/extract.ts` | 白名单补 `.webm`、`.ts` | ✅ 真实产物扩展名复测全部通过 |
| `src/octop/api/deps.py` | 清单 + bundle 端点加 JWT 豁免 | ✅ 后端用例通过 |
| `src/octop/api/routers/desktop/__init__.py` | 注册新路由 | ✅ |
| `src/octop/api/routers/desktop/dashboard_update.py` | 新建：清单 + bundle 端点 | ✅ 6 个用例通过 |
| `src/octop/infra/control/desktop/dashboard_release.py` | 新建：发布产物存储（sha256 自算、descriptor 校验） | ✅ 9 个用例通过 |
| `tests/unit/desktop/test_dashboard_release.py` | 新建：发布存储用例 | ✅ 9 passed |
| `tests/unit/api/test_dashboard_update_exempt.py` | 新建：端点用例（含 `/videogen` 前缀场景） | ✅ 6 passed |

**本地验证命令**（均为冒烟，未跑全量）：

```bash
cd desktop/src && pnpm run typecheck                                    # tsc --noEmit，0 错误
cd desktop/src && node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs \
  --test "main/dashboard-update/*.test.ts"                               # 77 passed
cd dashboard && npm run build                                            # ✓ 产出 build-info.json
uv run pytest tests/unit/desktop/test_dashboard_release.py \
                tests/unit/api/test_dashboard_update_exempt.py -q          # 15 passed
```

---

## 7. 开放问题

| # | 问题 | 建议 |
|---|---|---|
| Q1 | 发布产物放哪？ | `~/.octop/dashboard-releases/<channel>/` —— 跟 `~/.octop` 同级，运维直接 scp 即可。若要用对象存储，需另做 |
| Q2 | 清单端点要不要鉴权？ | **不要**。壳在登录前就检查，带凭证做不到；热更产物是公开构建产物 |
| Q3 | 谁来打 zip、算 sha256？ | 发布脚本或 CI。**sha256 必须与 zip 同时产生**，不能手写进 descriptor |
| Q4 | 壳的 `SHELL_CONTRACT_VERSION` 何时 bump？ | 只在"新增/改动 IPC 语义"时 +1。前端加新 IPC 调用**必须**同步 bump 并同步发布壳，否则调用永不 resolve 且无任何报错（规格 §7 的核心风险） |
| Q5 | 前端版本号从哪来？ | `dashboard/vite.config.ts` 现在取 `desktop/src/package.json` 的 `version`（当前 `0.1.0`）。发布前应确认这个值**随每次发布递增**，否则壳会认为"没有新版本"而什么都不做 |
| Q6 | 要不要做签名？ | 一期 sha256 足够（威胁模型是 CDN 出错而非恶意投毒）。前端若后续含敏感逻辑再上 Ed25519 |

---

## 8. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-02 | 初稿。复核 `origin/feature/dashboard-hot-update-impl`（已合入 develop / PR #20）：本机端到端跑通热更全链路；发现 1 个阻断级客户端缺陷（扩展名白名单漏 `.webm`/`.ts`）与 3 类服务端缺口（清单端点缺失、JWT 豁免缺失、发布流程缺失）；确认远程后台 `/videogen` 子路径部署对 URL 构造的要求；给出完整条件清单与交付拆分 |
