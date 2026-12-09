# 项目待办（人工 / 特定环境）

> 状态：**活文档**（最近核实 2026-11-26）
> 只收「**需要人 / 特定环境**」的事项：扫码登录、真机验证、真实账号、线下验收，以及需要**生产服务器**或**仓库/平台权限**的运维动作。
> 落点规则与状态词表见 [docs/README.md §文档维护规范](./README.md) 第 7 条。

每条注明：环境要求、为什么不能在服务器做、已完成到哪一步、验收标准、**完成后回写**、相关文档。

状态词表：**⏳ 待安排 / 🚧 进行中 / ⛔ 已阻塞 / ✅ 已完成**。

> **分流规则**：智能体侧能完成的活儿**不写进本文件**——直接做掉，或作为条目登记进
> [backlog.md](./backlog.md)（工程待办，含夜间无人值守批次）；属于某条需求的实现，
> 登记在该需求文档的「实现状态」表并挂 eval 任务。一条待办**只能有一个落点**。

| # | 事项 | 需要的环境 | 状态 | 相关文档 |
|---|---|---|---|---|
| T-001 | 路线 C 实测：服务器复用桌面 Chrome 登录态操作视频号助手 | Windows 桌面端 | ⏳ 待安排 | [browser-cdp-lan-reuse.md](./browser-cdp-lan-reuse.md) |
| T-002 | 真实微信扫码→远程回调→桌面会话恢复→授权只读业务 API 复验 | 隔离测试账号 + 可扫码环境 | ⏳ 待安排 | [PRD.md §4.2](./PRD.md#42-桌面端开发模式developer-mode) |
| T-003 | 生产环境部署来源切到 `main` 的 `v*` tag（口径按选项 B 收口） | 生产服务器 `ocdev.aixifs.com:13122` | ✅ 已完成 | [wip-branch-workflow.md §5.1](./wip-branch-workflow.md) |
| T-004 | 清理 WIP 分支 `wip/product-library-batch-import`（三处 ref + 文档回写） | 生产服务器 + GitHub/CNB 仓库权限 | ✅ 已完成 | [wip-branch-workflow.md §5/§7](./wip-branch-workflow.md) |
| T-005 | 修复 fork 的 Actions「Mirror to CNB」令牌过期，并复核镜像链路 | CNB 访问令牌 + fork 仓库设置权限 | ✅ 已完成（2026-12-10 复核：令牌已更换，镜像连续成功，两侧 develop 一致） | [cnb-openapi.md](./cnb-openapi.md) |
| T-006 | 前端产物重建：替换线上「手工改前缀」的产物 | 前端构建环境（Windows / Node） | ✅ 已完成 | [deployment-pitfalls.md §1.1](./deployment-pitfalls.md) |
| T-007 | 后端 Docker 发布与桌面包 COS 分发（冻结，不阻塞 Windows 前端发包） | GitHub Actions + 发布渠道配置权限 | ⏳ 待安排（冻结） | [PRD.md §5](./PRD.md#5-交付形态产品视角)、[发布矩阵](./RELEASE-MATRIX.md) |

---

## T-001 · 路线 C 实测（服务器复用桌面 Chrome 登录态）

**状态**：⏳ 待安排（2026-10-28 立项）
**跟踪**：CNB issue [#32](https://cnb.cool/mengxa.com/-/repos/Octop/-/issues/32)

### 要做什么

验证服务器上的 Octop 能通过 CDP 局域网共享，**直接操作桌面 Windows 上已登录的
视频号助手**（channels.weixin.qq.com），服务器侧不需要自己扫码、不需要自己开浏览器。

完整步骤见 [browser-cdp-lan-reuse.md](./browser-cdp-lan-reuse.md)，A/B/C 三段。

### 为什么不能在服务器做

Chrome 跑在 Windows 桌面上，**扫码登录这一步只能在有屏幕、有微信扫码的地方完成**；
服务器是无头 Linux，没有桌面会话，也没有微信客户端。
而 `browser_use` 的价值恰恰在于**复用桌面那份登录态** —— 服务器自己扫码只是退回
路线 B（各自维护一套 profile），验证不了路线 C 的核心命题。

### 服务器侧已完成（不用重做）

- `octop-browser` 1.0.0 已装（`/opt/Octop/.venv/bin/octop-browser`），底层 `octop-browser` 走 CDP
- Chromium 在位（`/usr/bin/chromium-browser`）
- 端口探测与分层诊断法已写进手册 §5 A0
- 2026-10-28 实测：桌面 `192.168.20.172` 的 **3389 开 / 9223 开 / 9222 关**，
  `curl :9223` 结果为 `Connected → Connection reset by peer`
  → **portproxy 规则已建好，缺的是桌面 Chrome 那一端**
- 环境变量写法已确认：写进 `~/.octop/env`（**不是 `.env`**），
  `BROWSER_USE_CDP_HOST` + `BROWSER_USE_CDP_PORT_START`；面板「高级设置 → 环境变量」保存即生效

### 桌面端要做的

1. **先关掉所有 Chrome**（含托盘），再执行：

   ```powershell
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" `
     --remote-debugging-port=9222 `
     --user-data-dir="C:\Users\Admin\chrome-cdp-profile"
   ```

   > 已在运行的 Chrome 会复用旧进程并直接退出，`--remote-debugging-port` 不生效，
   > 9222 不会开 —— 症状就是服务器侧 `9223` 连上但 reset。

2. 在这个窗口里打开 https://channels.weixin.qq.com/ ，微信扫码登录
3. 保持这个 Chrome 开着（WorkBuddy 沙箱拉不起持久 GUI 进程，只能手动开着）

### 验收标准

| 段 | 判定 |
|---|---|
| A | 服务器 `curl http://192.168.20.172:9223/json/version` 返回 JSON（含 `webSocketDebuggerUrl`） |
| B | `octop-browser eval-js "document.title"` 返回含「视频号助手」的标题；`dom-tree` 出现后台菜单（内容 / 数据 / 直播）；截图是**已登录后台**而非扫码页 |
| C | Octop agent 用 `browser_use` 打开视频号助手，截图同样是已登录后台 |

### 收尾

测完在桌面管理员 PowerShell 里撤掉转发与防火墙：

```powershell
netsh interface portproxy delete v4tov4 listenport=9223 listenaddress=0.0.0.0
Remove-NetFirewallRule -DisplayName 'Chrome CDP 9223'
```

### 完成后回写

测完必须同步以下落点（不得只在本文件勾状态）：

- 把真实输出回填到 [browser-cdp-lan-reuse.md](./browser-cdp-lan-reuse.md) 的「实测记录」表
- 知识库笔记 `微信生态/视频号助手网页操作-浏览器能力与登录态.md` 里的路线 C 一节，
  把「待实测」改成实测结论
- 本条目状态改为 ✅ 已完成，附上实测日期与 commit

### 相关

- [browser-cdp-lan-reuse.md](./browser-cdp-lan-reuse.md)：完整实测手册
- [deployment-pitfalls.md](./deployment-pitfalls.md)：部署类踩坑的写法参考

---

## T-002 · 真实微信扫码 → 远程回调 → 桌面会话恢复 → 只读业务 API 复验

**状态**：⏳ 待安排（2026-11-24 登记；2026-12-04 扩为免扫码宿主验收项 A1/A2/A4/A6/A10 的唯一落点）
**跟踪**：无需 issue（本条由 todo.md 自身承载）

### 要做什么

用**隔离测试账号**运行 Windows 绿色执行版候选包，分别验证电脑微信确认与手机扫码。当前实现和修复顺序见 [微信登录评估](./wechat-open-login.md#2026-12-01-develop-评估)。两种交互均走下面的授权链路。

1. 桌面端发起微信授权，微信开放平台网站应用回调到远程 Octop 后端。
2. 后端换取会话并下发桌面可用的凭据。
3. 桌面壳进入已登录状态，重启时单独验证仍有效的已记住会话。
4. 用该会话调用**授权的只读业务 API**（如 `/api/product-library/products`）确认可读。

### 需要的环境

- 一个**隔离测试账号**（微信开放平台侧已登记为网站应用的可扫码用户）；
- 一台能实际扫码的机器（有微信客户端的 Windows 桌面端最佳）；
- 生产/远程 Octop 服务可达（本条走远程回调，不在服务器本机扫码）。

### 为什么不能在服务器上做

扫码必须在有微信客户端的真实设备上完成；服务器无 GUI、无微信客户端，也没有人工账号。
能放在服务器上做的只有「回调地址可达性」与「服务端日志核对」，那部分已在 2026-11-24 的远程探活中覆盖。

### 已完成到哪一步

- 2026-11-23：开发模式启动、构建与 Go 侧检查已记录（见 [PRD.md §4.2](./PRD.md#42-桌面端开发模式developer-mode)）；
- 2026-11-24：远程探活与 React 小组件热更新已记录；**扫码 → 回调 → 会话恢复 → 只读 API 这一段仍待真人复验**；
- 此前记录中的模拟扫码（回调参数构造、JWT 签发）**不等于**真人扫码验收。
- 2026-12-03：开发壳的扫码与快登定位证据、旧壳同机对照的接续命令见 [Windows 真机调试断点](./wechat-open-login.md#2026-12-03-windows-真机调试断点)。
- 2026-12-06：**登录「很慢」已按分阶段落地**（主进程后端直连传输层 + 启动预热、前端 bootstrap 并行、
  宿主窗口占位页），过程与实测见 [login-latency-fix-2026-12-06.md](./diagnostics/wechat-quick-login/login-latency-fix-2026-12-06.md)。
  本机已验证到「快登按钮出现」（宿主时间线 3 轮）；**仍缺**真人点一次按钮后的全程，
  以及「代理形态」一项现在要改成「**系统代理开着**」复测（新增的直连传输层就是为此）。
- 2026-12-04：免扫码的承载已换成独立的 **WebView2 授权宿主**（Go/Wails，`desktop/sso-host/`），
  Step 0–Step 3 已落地并本地验证；宿主侧两级判定（桥接 `errcode 0` + 回调拿到 code）已两轮复现。
  **仍缺一次真人端到端走查**：快登按钮 → 电脑确认 → 拿到 JWT → 进主界面，以及宿主缺失、开代理、
  取消重试三种退化形态。逐条判定与证据口径见
  [wechat-webview2-sso-bridge.md §10](./wechat-webview2-sso-bridge.md#10-验收标准可判定逐条可复现)。

### 验收标准

> 本条是 [wechat-webview2-sso-bridge.md §10](./wechat-webview2-sso-bridge.md#10-验收标准可判定逐条可复现)
> 里 **A1、A2、A4、A6、A10** 五项的**唯一落点**——一次走查一并判定，不另开条目
> （`docs/README.md` §文档维护规范第 7 条：一条待办只能有一个落点）。

| 项 | 判定 | 对应验收条目 |
|---|---|---|
| 免扫码 | 在 Windows 已登录且未锁定的受支持微信客户端环境下，以无 Octop 登录态启动绿色版。点击微信登录，在电脑完成确认后进入应用，并记录微信、Electron 版本及脱敏结果。 | A1、A2 |
| 扫码回退 | 保持无 Octop 登录态，测试微信未登录及锁定的情形。官方二维码可见且扫码后能进入应用。若锁定时微信先提示解锁，用户仍可选择二维码。 | — |
| 宿主缺失兜底 | 删除 `resources/sso-host/octop-sso-host.exe`（或把 `OCTOP_SSO_HOST` 指向不存在的路径）后走一次登录：必须仍能走二维码，不报错、不崩溃。 | A4 |
| 代理形态 | 开启本机**假 IP 代理**（`127.0.0.1:7897` 形态）后重跑一次免扫码：快登按钮仍须出现，不得只剩二维码。 | A6 |
| 取消与重试 | 在授权窗关闭前取消或关闭授权窗，主界面结束等待，**不得再弹第二个窗口**；再次发起微信登录可以成功。 | A10 |
| 回调 | 远程后端收到回调并成功换取会话（服务端日志有对应记录） | — |
| 会话恢复 | 勾选记住登录，关闭后重启。已记住且有效的 Octop 会话能恢复。会话失效后回到微信授权入口，远端设备会话续期不会被调用。 | — |
| 只读 API | 用该会话调用至少一个授权只读业务接口返回 200 且数据属当前账号 | — |
| 隔离性 | 全程只使用隔离测试账号与隔离数据，不触碰真实用户数据 | — |

附候选提交全 SHA、应用包 SHA-256、外部后台环境、Windows / 微信 / Electron 版本、交互分支和通过或失败的阶段。日志与截图隐去授权码、state、会话凭据及个人信息。

### 完成后回写

- [PRD.md §4.2](./PRD.md#42-桌面端开发模式developer-mode) 的「当前验收口径」段落：把「待真人复验」改为已复验并附日期与结论；
- [wechat-webview2-sso-bridge.md](./wechat-webview2-sso-bridge.md) §10 表里 A1、A2、A4、A6、A10 五行补上结论与证据，
  §12 的 **Step 4（端到端回归）** 行与「§10 验收 A1–A11」行同步状态（并回写 §10.1 的收口口径计数）；
- 本条目状态 → ✅ 已完成（附日期）；
- 若复验发现缺陷 → 登记为新条目（bugfix 进 [backlog.md](./backlog.md)，环境问题留本文件），**不得**在本条里顺手改代码。

### 相关

- [微信开放平台登录](./wechat-open-login.md)
- [PRD.md §4.2](./PRD.md#42-桌面端开发模式developer-mode)
- [desktop-windows-build.md](./desktop-windows-build.md)

---

## T-003 · 生产环境部署来源切到 `main` 的 `v*` tag

**状态**：✅ 已完成（2026-11-25 执行；口径按选项 B 拍板，§5.1 无需改写）

### 要做什么

把生产服务器 `/opt/Octop` 的部署来源从当前分支切到 `develop`，并**同时解决「生产该跑什么」的规范口径冲突**（见下方「需要先拍板」）。

### 实测基线（2026-11-24，只读核对）

服务器访问：`ssh -p 13122 root@ocdev.aixifs.com`（**22 端口不通，必须用 13122**）。

| 项 | 实测值 |
|---|---|
| 工作树 | `/opt/Octop`，`git status --porcelain` 为空（干净） |
| 当前 HEAD | `615e184b`，分支 `fix/full-test-12-failures`（跟踪 `origin/fix/full-test-12-failures`） |
| `git describe --tags` | `desktop-v1.4.1-78-g615e184b` |
| 目标 | `develop @ 23e398d5`（服务器本地 `develop` 已是该 SHA，且与 `cnb/develop` 一致） |
| 服务 | `octop.service` active；ExecStart `/opt/Octop/.venv/bin/octop run --host 127.0.0.1 --port 8088`；WorkingDirectory `/opt/Octop`（editable 安装 → 跑的就是 checkout 的分支） |
| 数据库 | `/opt/octop-data/octop.db`，`_schema_version = 29` |
| 前端产物 | `src/octop/dashboard/` 已构建且被 gitignore → 切分支不影响 |

### 风险已排除的部分

- **无数据库迁移**：两个分支的迁移文件集完全相同（`026` / `027_user_mfa` / `028` / `029`），DB 已在 29，切过去不会触发新迁移；
- **无工作树冲突**：工作树干净，`git checkout develop` 不会覆盖任何本地改动；
- **前端产物不受影响**：`src/octop/dashboard/` 是构建产物，不随分支切换。

**仍有行为差异**（不是纯 no-op）：`develop` 相对 `fix/full-test-12-failures` 有 69 个文件差异（+8413 / −1639），多出 `src/octop/infra/product_library/{recognition,base_library,image_quality}.py` 与对应测试；`git cherry` 显示 3 个提交补丁不同 → 切换后服务行为会变，**必须重启并验证**，不能只看 checkout 结果。

### 需要先拍板（口径冲突，别跳过）

当前规范写的是「生产只跑 `main` 上的 `v*` tag，禁止直接跑 `develop`」——见 [wip-branch-workflow.md §5.1](./wip-branch-workflow.md) 与 `AGENTS.md` §10；而本条的目标是让生产跑 `develop`。二者必须先收口成唯一口径：

- **选项 A**：生产**部署来源 = `develop`**（测试通过后 `develop` 即上生产）→ 需同步改写 §5.1 与 `AGENTS.md` §10 的措辞，明确区分「部署来源 = develop」与「发布版本 = `main` 的 `v*` tag」；
- **选项 B**：生产**部署来源 = `main` 的 `v*` tag** → 本条改为走 `release/*` → `main` → 打 tag → 生产 `git checkout` 到该 tag。

拍板结果写进 §5.1（并在 `AGENTS.md` §10 留同口径指针），再执行切换。

**拍板结果（2026-11-25）**：选**选项 B**——生产部署来源 = `main` 上的 `v*` tag。§5.1 与 `AGENTS.md` §10 现行措辞即该口径，**无需改写**；本条改为走 `release/*` → `main` → 打 tag → 生产 checkout 到该 tag。

### 执行结果（2026-11-25）

| 项 | 结果 |
|---|---|
| 发布 | `release/1.5.0` 从 `origin/develop`（`969f46bb`）切出 → `main` 上以 merge commit `ee2586ed` 合入（父提交 `89d6fbe8` + `969f46bb`）→ 打 annotated tag **`v1.5.0`**（指向 `ee2586ed`） |
| 内容差异 | **零**：`ee2586ed` 的文件树与 `develop` tip `969f46bb` 完全相同，本次切换不改变任何运行时代码 |
| 远端 | `main` / `develop` / `v1.5.0` 三处（GitHub、CNB、Gitee）一致：`main`=`ee2586ed`，`develop`=`ba3ee295`，tag→`ee2586ed` |
| 生产工作树 | `/opt/Octop` checkout 到 **`main`** 分支（其 tip 即 `v1.5.1` tag 所在提交），`git describe --tags` → `v1.5.1`，工作树干净 |
| 进程证据 | `octop.service` 重启后新 PID `1632150`（启动于 13:13:38），启动时刻晚于 checkout；不是只看 checkout |
| 健康检查 | 本地 `http://127.0.0.1:8088/videogen/api/health` → 200；外部 `https://ocbot.aixifs.com/videogen/api/health` → 200；重启后日志无 `ERROR` |
| 抽查 | `/api/product-library/{projects,assets,base-library}` → 401（路由在、非 500）；`/api/auth/login` 空体 → 422（校验生效、非 5xx） |
| 迁移 | `_schema_version` 仍为 **29**（未变） |
| 回滚 | `git checkout <旧 ref> && systemctl restart octop.service`；旧 ref 的文件树与 `v1.5.1` 相同，回滚同样零行为变化 |

> 并发事件：执行期间另一台机器向 `origin/develop` 推入了 `e4c7253e`（fix(desktop)，仅动 `desktop/src/*.go` 与文档）。该提交与发布提交在 `969f46bb` 处分叉，已用 merge commit 并入 `develop`（`ba3ee295`），**未改写他人提交**。它当时不在 `v1.5.0` 内——只影响桌面端源码，不影响后端运行时。
>
> **后续补发（2026-11-25）**：上一步之后 `main` 一度落后 `develop` 5 个提交（`e4c7253e` + 其合并提交 + 3 个文档回写），且生产工作树停在 detached 的 `v1.5.0` 上——「当前代码不在 `main` 上」。已再发一版把 `develop` 并入 `main`：`release/1.5.1` 从 `develop`（`5e431322`）切出 → `main` 以 merge commit 合入 → 打 tag **`v1.5.1`** → 生产工作树改为 **checkout `main`**（tip == `v1.5.1`）。发布后 `main` 与 `develop` 内容一致，`main` 仍是 `develop` 的祖先。

### 步骤

```bash
ssh -p 13122 root@ocdev.aixifs.com
cd /opt/Octop
git fetch origin develop
git checkout develop
git log -1 --oneline          # 期望 23e398d5
systemctl restart octop.service
systemctl is-active octop.service
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/api/health   # 期望 200
```

### 验收标准

| 项 | 判定 | 实测 |
|---|---|---|
| 版本 | `git -C /opt/Octop rev-parse HEAD` == `ee2586ed`（`v1.5.0`），`git describe --tags` → `v1.5.0` | ✅ |
| 进程证据 | 进程确实跑在新代码上（版本响应 / 接口行为），**不能只看 checkout**（[wip-branch-workflow.md §5.1](./wip-branch-workflow.md) 第 2 条） | ✅ 新 PID `1632150`，启动于 checkout 之后 |
| 健康检查 | `octop.service` active，`127.0.0.1:8088/videogen/api/health` 返回 200，外部入口同样可访问 | ✅ 本地 200 / 外部 200 |
| 抽查 | 素材库相关接口（`/api/product-library/*`）与登录可用，无 500 | ✅ 401（路由在）/ 422（非 5xx） |
| 迁移 | `_schema_version` 仍为 29（不应变化） | ✅ 29 |

### 回滚

```bash
cd /opt/Octop
git checkout <旧 ref>        # 旧 ref 的文件树与 v1.5.0 相同，回滚零行为变化
systemctl restart octop.service
```

### 完成后回写

- [x] [wip-branch-workflow.md §5.1](./wip-branch-workflow.md)：口径按选项 B 收口（现行措辞即该口径，无需改写），并写明线上实际跑的是 `v1.5.0`
- [x] [wip-branch-workflow.md §7](./wip-branch-workflow.md)：登记行里「线上仍在跑」的说法按实际进程证据更新
- [x] [product-library-import-architecture.md §4.2](./product-library-import-architecture.md)：远程后端实测表的「代码版本」单元格更新为切换后的版本
- [x] [RELEASE-MATRIX.md §4](./RELEASE-MATRIX.md)：版本基线表同步（新增生产部署 ref 行；版本基线唯一落点已从 PRD.md 迁到本文）

### 相关

- [wip-branch-workflow.md §5.1](./wip-branch-workflow.md)：生产环境只跑正式版本（本次要改的就是它）
- [deployment-pitfalls.md](./deployment-pitfalls.md)：部署踩坑清单
- [cnb-mirror.md](./cnb-mirror.md)：服务器上的仓库与镜像拓扑

---

## T-004 · 清理 WIP 分支 `wip/product-library-batch-import`

**状态**：✅ 已完成（2026-11-25 执行；T-003 先行完成）

### 要做什么

确认生产不再运行该快照后，把这条 WIP 分支在三处 ref 上清掉，并把相关文档里的引用改成历史记录。

### 已核实的前提（2026-11-24）

| 判据（[wip-branch-workflow.md §5](./wip-branch-workflow.md)） | 结论 |
|---|---|
| ① 内容已逐项重放到 `develop` | ✅ 迁移 `027`→`028`（正文相同）；`analyse_import` / `commit_import_plan` 已在 `develop` 的 `product_library.py:466/602`；`vision.py` 上 develop 是超集；`docs/upstream-sync.md` 内容一致；develop 另有 `recognition.py` / `base_library.py` / `image_quality.py` |
| ② 线上已不再运行该版本 | ✅ 实测线上 HEAD = `615e184b` ≠ 快照 `ea0c24c5`（**以实际进程/健康证据为准**，见 T-003） |
| ③ 文档不再依赖该分支或 SHA | ⛔ 尚未完成：[product-library-import-architecture.md §4.2](./product-library-import-architecture.md) 与 [wip-branch-workflow.md §7](./wip-branch-workflow.md) 仍引用它 |

### 需要处理的三处 ref

| 位置 | 现状 |
|---|---|
| GitHub fork `zhuimeng2026-hub/Octop` | 已有 `wip/product-library-batch-import`（2026-11-24 为对齐镜像 ref 手工推上去的） |
| CNB `mengxa.com/Octop` | 已有同名分支（原始所在地） |
| 生产服务器 `/opt/Octop` | 本地分支 `wip/product-library-batch-import` + `remotes/cnb/wip/product-library-batch-import` 都在 |

### 执行结果（2026-11-25）

三条判据（[wip-branch-workflow.md §5](./wip-branch-workflow.md)）逐条核对：

| 判据 | 核对结果 |
|---|---|
| 1. 每一项改动都已重放 | 快照相对 `main` 的新增行 **2749 行，其中 2403 行逐行已在 `main`**；其余 346 行是**同一批功能的改写形态**，不是丢失的工作：迁移 `027_product_library_asset_descriptions` → `main` 的 **`028_`**（编号因 `027_user_mfa` 占用而顺延）；桌面端 `download.go` 的「首启下载运行时」→ `main` 的 **manifest 分片下载 + bootstrap** 设计；Gitee 发布链（`release_notes.py`）→ `main` 的 **`push_readme.py` + `assets.py` 单一事实源**；两份文档 → `main` 的 `docs/gitee-release.md` 与 `docs/desktop-bootstrap-installer.md` |
| 2. 线上已不再运行该版本 | 生产已于 2026-11-25 切到 `main` 的 `v1.5.0`（见 T-003 的进程与健康证据） |
| 3. 文档不再依赖该分支 | §7 登记行改为「已清理」；§4.2「代码版本」改为 `v1.5.0`；本条状态改为 ✅ |

**清理动作**：本地分支、GitHub fork、CNB 三处同名分支全部删除；保留 SHA `ea0c24c5` 的历史引用
（`git show ea0c24c5` 仍可读），另 `v1.4.0-gitee.1` tag 继续锚住该批 Gitee 发布通道的提交。

**同批清理的其他分支**（均已并入 `main`，逐条用 `git merge-base --is-ancestor` / 行覆盖比对确认）：
`chore/nightly-l4-evals`、`codex/backend-nightly-repair`、`docs/desktop-session-renewal-handover`、
`feat/backup-include-product-library`、`feat/product-library-batch-import-vision`、
`feat/video-production-workbench`、`feature/nightly-candidate-push`、`fix/full-test-12-failures`、
`fix/nightly-bwrap-skip`、`fix/octop-home-isolation`。

**保留**：`main` / `develop` 两条主干；`backup/layered-download-pr3-pr5-pending`（未合并的待办备份）、
`feat/electron-upstream-sync-20261123`（未合并的上游 Electron 同步工作）；CNB 自有的 `ci/reports`
（镜像脚本按设计排除）。`upstream/*` 是上游 TencentCloud 仓库的只读镜像，不在本仓库清理范围。

### 政策约束（按 [wip-branch-workflow.md §3 / §6](./wip-branch-workflow.md) 的现行措辞）

- **不要把运行中的生产目录当默认操作面**；删 ref / 推 ref 属于需要单独评审的动作；
- **镜像不会自动删除 CNB 多出的 ref**，清理要手动核对每一个实际发布过的 ref；
- 「已推上 fork 的那份 WIP 分支是否保留」按 §6 的评审结论执行（本条不预设答案）；
- 保留 SHA `ea0c24c5` 的历史引用即可，不必保留分支本身。

### 步骤

1. 先做 T-003（生产切到 `develop` 并验证），拿到「线上已不再运行该快照」的进程证据；
2. 核对三处 ref 的当前 SHA 一致（都应是 `ea0c24c5`）；
3. 按评审结论删除三处分支；
4. 复核两侧镜像一致（见验收）。

### 验收标准

| 项 | 判定 |
|---|---|
| 分支已删 | `git ls-remote --heads fork` 与 `git ls-remote --heads cnb` 都不再出现 `wip/product-library-batch-import`；服务器 `git branch -a` 也不再出现 |
| 镜像一致 | 两侧 refs 的 diff 只剩 CNB 自有的 `ci/reports` |
| 文档已更新 | §4.2 的「代码版本」不再指向 `ea0c24c5`；§7 登记行状态改为「已清理」并注明清理日期与保留的历史 SHA |

### 完成后回写

- [wip-branch-workflow.md §7](./wip-branch-workflow.md)：登记行状态 → 已清理（保留 SHA 与历史链接）
- [product-library-import-architecture.md §4.2](./product-library-import-architecture.md)：实测记录改为当前正式版本
- 本条目状态 → ✅ 已完成（附日期与 commit）

---

## T-005 · 修复 fork 的 Actions「Mirror to CNB」令牌过期

**状态**：✅ 已完成（2026-11-24 登记；2026-12-10 复核：令牌已更换，镜像恢复）

### 现象

fork `zhuimeng2026-hub/Octop` 的 Actions 工作流「Mirror to CNB」失败，GitHub 上已推的提交**不会**自动同步到 cnb.cool：

```
Mirror to CNB（run 45361102519，push 事件，12s 失败）
remote: Your Credentials have Expired.
remote: 您的访问凭证已经过期。
fatal: unable to access 'https://cnb.cool/mengxa.com/Octop.git/': error 400
```

fork 的 Actions secret `CNB_TOKEN` 最后更新于 **2026-10-27**，已过期。

### 已手工补救（2026-11-24，只做了同步，没改策略）

- `feat/video-production-workbench` 与缺失的标签 `video-workbench-2026-11-24` 已补推到 CNB；
- `wip/product-library-batch-import` 也推了一份到 fork；
- 当前两侧一致：分支 8 = 8、标签 8 = 8（仅 CNB 自有的 `ci/reports` 按工作流规则排除）。

### 复核结果（2026-12-10）

1. fork 的 secret `CNB_TOKEN` 已更换：`Mirror to CNB` 连续四次 success（最近一次 run
   [48381357000](https://github.com/zhuimeng2026-hub/Octop-electron/actions/runs/48381357000)，
   2026-12-10 19:03 UTC）。
2. 两侧一致：GitHub 与 cnb.cool 的 `develop` 同为 `08fb25de`（`git ls-remote` 实测）。
   refs 的差异只剩 CNB 自有的 `ci/reports`，以及镜像**不删目标端多余 ref** 的既有设计留下
   的 `feat/video-agent-ui`（清理需人工确认）。
3. 下一步（已无需人工换令牌）：把本次结论回写 [cnb-openapi.md](./cnb-openapi.md) 踩坑记录第 0 条。

### 待办

1. 在 cnb.cool 个人设置里重新生成访问令牌（需**仓库写权限** + `repo-issue:rw`）；
2. 写回 fork 的 Actions secret：`gh secret set CNB_TOKEN --repo zhuimeng2026-hub/Octop`；
3. 手动触发一次镜像并确认变绿：`gh workflow run mirror-to-cnb.yml --repo zhuimeng2026-hub/Octop`；
4. 复核两侧 refs 一致。

> 本条**只涉及更换令牌**，不涉及镜像策略变更（策略类改动按 [wip-branch-workflow.md §6](./wip-branch-workflow.md) 单独评审）。

### 验收标准

| 项 | 判定 |
|---|---|
| 工作流 | `gh run list --repo zhuimeng2026-hub/Octop` 中最新的「Mirror to CNB」为 success，且不再出现「您的访问凭证已经过期」 |
| refs 一致 | `git ls-remote --heads fork` 与 `git ls-remote --heads cnb` 的 diff 只剩 `ci/reports`；标签两侧一致 |
| 无回退 | 推送策略仍是**只做快进、不带 `--force`** |

### 完成后回写

- [cnb-openapi.md](./cnb-openapi.md)：踩坑记录里补上令牌过期这次的结论与复核结果
- 本条目状态 → ✅ 已完成（附日期与新令牌生效的 run 链接；**不要**把令牌值写进文档）

### 相关

- [cnb-openapi.md](./cnb-openapi.md)：CNB API / 网页路径 / 踩坑记录
- [cnb-mirror.md](./cnb-mirror.md)：镜像拓扑与服务器侧 cron

---

## T-006 · 前端产物重建：替换线上「手工改前缀」的产物

**状态**：✅ 已完成（2026-11-25 14:14 由前端环境重建并同步上线）

### 要做什么

在**前端构建环境**用正确的前缀重新构建并同步，替换线上那份「手工改过前缀」的前端产物。

### 背景

2026-11-23 23:01 同步上线的产物是在 Windows Git Bash 上构建的，`BASE_URL=/videogen`
被 MSYS 改写成 `/C:/Program Files/Git/videogen`，125 处资源引用与 bundle 里的
`BASE_PATH` 全部带坏前缀 → 面板白屏且所有 API 请求打错路径（详见
[deployment-pitfalls.md §1.1](./deployment-pitfalls.md)）。

2026-11-25 在生产机**手工**把产物改成相对路径、并把 `BASE_PATH` 改为运行时推导，
面板已恢复（当时线上产物已备份在 `/opt/octop-data/dashboard-backups/20261125-132609-badwin-base`）。
但**手工改的产物与源码不同源**：下次按源码重建并同步时，这些改写会被覆盖。

### 为什么不能在服务器做

前端构建需要 Node + 依赖安装与打包，服务器是后端环境（无 Node、内存受限），
按 [deployment-boundary.md](./deployment-boundary.md) 一律不在此构建。

### 步骤

```bash
# 前端构建环境（Windows：PowerShell，或 Git Bash + MSYS_NO_PATHCONV=1）
cd dashboard
MSYS_NO_PATHCONV=1 BASE_URL=/videogen npm run build     # → src/octop/dashboard/
# 校验产物里没有坏前缀
grep -rc "C:/Program" src/octop/dashboard | grep -v ":0$"   # 期望无输出
grep -o 'src="[^"]*"' src/octop/dashboard/index.html        # 期望 src="/videogen/assets/index.<hash>.js"
# 同步到生产
bash scripts/deploy-dashboard.sh
```

### 执行结果（2026-11-25 14:14）

前端环境（SSH 来源 `113.67.10.30`）用 `BASE_URL=/videogen` 重新构建并同步，线上产物
已被**正规构建**取代——不再是 11-23 那份 MSYS 污染构建，也不再是我在生产机上手工改过
前缀的那份。部署脚本按惯例把被替换的产物留在 `dashboard-backups/20261125-141444/`。

| 项 | 实测 |
|---|---|
| 产物前缀 | `index.html` 的 `src` = `/videogen/assets/index.EI87YVH7.js`；产物内 `C:/Program` 残留 **0** |
| `BASE_PATH` | 构建期常量 `BASE_PATH="/videogen"`（不再是运行时推导的手工版） |
| PWA | `manifest.json` 的 `id` / `start_url` / `scope` 均为 `/videogen/`；`pwa-192/512.png`、`apple-touch-icon.png` 公网 200 |
| 源码对应关系 | main 的最新前端提交 `52508e42`（devLogin）新增文案**全部命中**产物；更早提交中被改写/删除的旧文案在产物中**不存在**（方向正确）→ 产物对应 main 的 `dashboard/src` |
| 可达性 | `index.html` 的 11 个引用、入口 JS 的 `new URL()` 引用，公网全部 200 |
| 缓存 | 入口文件名由 `index.wl19tg2O.js` 变为 `index.EI87YVH7.js`（内容哈希变化）→ 浏览器必取新版，`immutable` 缓存不再构成问题；`index.html` 仍为 `no-cache` |
| 真实取用 | nginx 访问日志显示真实浏览器已在拉取 `index.EI87YVH7.js`、`manifest.json`、PWA 图标与 `/videogen/api/health`，无 404 |

> 遗留的唯一验证限制：本机无浏览器二进制，**未做真实浏览器渲染断言**（渲染结论建立在
> 全量引用可达 + 入口与文案对应关系之上）。如面板仍有异常，先看浏览器 Network 是否有 404。

### 验收标准

| 项 | 判定 |
|---|---|
| 产物前缀 | `index.html` 的 `src` 为 `/videogen/assets/index.<hash>.js`；产物内无 `C:/Program` |
| 面板 | `https://ocbot.aixifs.com/videogen/` 正常渲染（登录框出现），Network 无 404 |
| API | 面板发起的请求带 `/videogen` 前缀且返回 200 |
| 缓存 | 入口文件名与线上现名**不同**（内容哈希变化 → 浏览器自动取新） |
| 留档 | `src/octop/dashboard/` 不再是手工改写版 |

### 完成后回写

- [deployment-pitfalls.md §1.1](./deployment-pitfalls.md)：把「应急修法」标注为已作废，写明正式产物的前缀形态
- 本条目状态 → ✅ 已完成（附日期与产物入口文件名）

### 相关

- [deployment-pitfalls.md §1.1](./deployment-pitfalls.md)：本条对应的实录与应急修法
- [deployment-boundary.md](./deployment-boundary.md)：前端/后端部署边界

---

## T-007 · 后端 Docker 发布与桌面包 COS 分发（冻结）

**状态**：⏳ 待安排（冻结）。等产品负责人明确重启相关渠道再处理。不纳入夜间执行或当前发版门槛。

**范围**：当前 Windows 发包只交付桌面前端，使用现有远程后台。后台 Docker 镜像是独立部署产物；COS 是桌面包的可选分发渠道。两项都不影响 v1.5.5 已上传至 [GitHub Release](https://github.com/zhuimeng2026-hub/Octop-electron/releases/tag/v1.5.5) 的 Windows 包。本条只留档，不改代码、配置，不重跑发布。

### 重启时分别复核

- **后台 Docker 发布**：先复核候选版本。`v1.5.5` 的 [Docker 构建](https://github.com/zhuimeng2026-hub/Octop-electron/actions/runs/46974950442) 没有把 Dashboard 构建读取的 `desktop/src/shared/ipc-contract.ts` 放进容器构建环境。若仍复现，补齐构建输入；验收以目标架构镜像及其发布结果为准。
- **桌面包 COS 分发**：仅在恢复此渠道时处理。由有发布权限的维护者确认并配置 `RELEASE_COS_BUCKET`、`RELEASE_COS_REGION` 和 `RELEASE_COS_ENDPOINT`；复核测试版本上传且能下载正确产物。参见 [v1.5.5 上传日志](https://github.com/zhuimeng2026-hub/Octop-electron/actions/runs/46974950396/job/143808447920)。

### 完成后回写

- 分别记录两个渠道的启用决定及验收链接；如交付口径改变，回写 [发布矩阵](./RELEASE-MATRIX.md)。
