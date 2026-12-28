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
| T-008 | 政务 AI 微短剧双机开发与验收 | 华为笔记本 A + 台式机 B | ⏳ R2 待认领 | [第二轮任务与口令](#r2-双机并行整改与生产接入) |
| T-009 | 对话式制作支持「文生图」意图：生成图片并预览/导出（当前所有输入都按视频分镜处理） | 开发版桌面端 + 已登录账号/授权积分 | ✅ 已完成（2026-12-28，见 §16.5–16.6） | [capsule-conversation-implementation.md §16.5](./capsule-conversation-implementation.md#16-对话式制作文生图图片模式2026-12-28-落地) |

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

---

## T-008 政务 AI 微短剧双机开发与验收

**2026-12-22 · 第二轮待认领**　第一轮 [B #84](https://github.com/zhuimeng2026-hub/Octop-electron/pull/84) 和 [A #85](https://github.com/zhuimeng2026-hub/Octop-electron/pull/85) 已合并，评审基线 `f3515dbe`。下文保留首轮记录。**本轮只执行 [R2 双机任务](#r2-双机并行整改与生产接入)**，分支、开工指令和审核顺序以 R2 为准。

**首轮设计 · 2026-12-22**　起点领航对接方案。先做政务服务大厅双角色样片，内部试验值为 60 秒、10 镜、普通话、1080×1920 MP4。商务条件待确认。两台 Windows 设备分别验证交互和本地渲染，服务器无法代替真机验收。

### 0. 先冻结 v1 契约

本节即两机共同基线，开工无需等待另一分支。以下为 12 秒双人接口样例，扩展到样片时改为 10 个各 6 秒的镜头，镜头时长之和必须等于总时长。

```json
{
  "project_id": "prj_demo_001",
  "series_id": "ser_demo_001",
  "episode_id": "ep_001",
  "kind": "episode",
  "title": "政策服务一分钟",
  "aspect_ratio": "9:16",
  "duration_sec": 12,
  "characters": [
    {
      "id": "c1",
      "name": "小周",
      "voice_id": "voice_a"
    },
    {
      "id": "c2",
      "name": "李老师",
      "voice_id": "voice_b"
    }
  ],
  "scenes": [
    {
      "id": "s1",
      "duration_sec": 12,
      "location": "服务大厅",
      "dialogue": [
        {
          "character_id": "c1",
          "text": "我想了解办理条件。"
        },
        {
          "character_id": "c2",
          "text": "我们先核对一下材料。"
        }
      ]
    }
  ],
  "status": "draft",
  "render": {
    "provider": "minimax",
    "job_id": null,
    "attempt": 0
  },
  "cost": {
    "currency": "CNY",
    "quoted": null,
    "actual": null
  },
  "revision": 1,
  "width": 1080,
  "height": 1920,
  "fps": 25
}
```

独立短片用 `kind=standalone` 和空 `series_id`，系列共用角色库及包装，逐集审核。主流程为  `draft → fact_pending → script_pending → review_pending → approved → queued → rendering → rendered → final_review → delivered`，另有 `rejected/cancelled/failed`。局部返工必须回到指定场景的 `script_pending`  并递增 `revision`，使旧审核失效，禁止静默重渲全片。错误码至少冻结 `INVALID_CONTRACT`、`FACT_UNVERIFIED`、`REVIEW_REQUIRED`、`ADAPTER_UNAVAILABLE`、`QUEUE_BUSY`、`DUPLICATE_CHARGE_GUARD`、`RENDER_FAILED`、`ASSET_LICENSE_REQUIRED`、`DELIVERY_FAILED`；响应统一含稳定 `code/message/retryable/trace_id`，日志不得含密钥、token 或客户敏感资料。

A 模拟、B 实现同名桌面桥 `dramaV1`。约定 `save(project)`、`load({project_id,episode_id})` 返回上述对象，`submit(project)`、`getJob({job_id})`、`cancel({job_id})` 返回 `{job_id,status,revision,progress,output_id}`，进度 0～1，产物可空。失败返回 `{error:{code,message,retryable,trace_id}}`。草稿提交应返回 REVIEW_REQUIRED。模拟通过时把样例设为 approved 并附已确认清单、审核记录，真实入口由主进程复核保存的版本与批准状态。报价未知用 null，禁止当免费。

### 1. 两台机器分工和所有权

**A＝华为笔记本**，负责独立入口、政策事实追溯、剧本、角色/场景、系列/部集、审核和 UI。要有来源 URL 或文件指纹、引用片段、核验人/时间；事实未确认只能停在 `fact_pending`，不能排渲染。A 不假定后端已有政策库、真实渲染服务或登录能力，先接本地 fixture/mock。

**B＝台式机**，负责桌面生产、MiniMax/Capsule 适配、持久化队列、单渲染槽、不重复付费、局部返工、成本和交付，并负责专业机/真机联调。队列记录 job/attempt/event，断电可恢复；同一设备同时仅一个真实渲染。

公共后台归 `octop_blender`，两个开发分支不改公共后台；远程后端只按已确认 API 调用，本地绿色版只用已存在能力。未提交代码、未确认 endpoint 和参考文档都不能写成“已上线”。

> **公共后台边界执行记录（2026-12-22）**：A 组 PR #85 曾为 `/micro-drama` 侧栏入口在公共后台 `src/octop/infra/users/preferences.py` 的 `SIDEBAR_NAV_KEYS` 中增加 `"micro-drama"` 一行（合并提交 `076952b3`）。该例外已在 `feature/t008-integration` 收口：侧栏布局改为前端本机存储（按用户 id 隔离，`sidebarNavStorage.ts`），后端白名单**冻结为旧版远程布局兼容读**——保留既有条目（含 `"micro-drama"`）以便历史布局能被读出并一次性迁移，但不再为新侧栏 key 增加条目。后续 T-008 工作不得直接修改公共后台，确需配合须先与 `octop_blender` 确认。详见 [PRD §4.1.1.3](./PRD.md#41113-双机开发任务的公共后台边界t-0082026-12-22-记录)。

| 编号 | 唯一负责人和文件范围 | 独立完成标准 |
|---|---|---|
| A1 | A · `dashboard/src/pages/MicroDrama/`、路由、侧栏、双语 locales | 新入口可选独立片或系列，保存规格模板，原商品向导不变 |
| A2 | A · 同页内容编辑器、模拟桥和示例数据 | 从群众问题写故事，输出提纲、分集对白和镜头。政策断言关联来源、适用范围、生效日期及原文，不能自行补金额或期限。角色锁定参考图、服装和音色，镜头关联场景、动作、运镜与字幕 |
| A3 | A · 审核页及 `dashboard/src/utils/desktopBridge.ts` | 业务口径、剧本分镜、样片、发布版逐级签核，记录版本、意见、轮次和签字时间。模拟拒绝、修改、重审，样片未通过禁批量。模拟模式仅用于开发 |
| B1 | B · `desktop/src/main/micro-drama/`、main 注册、preload、`desktop/src/shared/ipc-contract.ts` | 本机便携数据目录按账号隔离，保存项目版本和任务。模拟器重启恢复，复用 `video/render-slot.ts`，槽忙排队，支持暂停、取消、续作 |
| B2 | B · 同目录供应商适配和计费记录 | 模拟首帧比例校验、图生视频、多音色配音、Capsule 分镜传递与合成。按供应商限流，单镜头失败不拖累其他集 |
| B3 | B · 同目录交付与质检 | 按集导出成片、字幕、封面、预告及清单，检查码率、分辨率、音画同步和授权。指定对白返工只更新相关音轨、字幕及受影响的合成 |

A 负责维护本文接口定义，B 独占桌面类型及实现。A 在页面内隔离模拟桥，B 直接使用上方样例。公共模型中转及非 LLM 计费分别核验，缺接口时标为阻塞，禁止把密钥写入客户端。付费操作以账号、项目、集、镜头、步骤及输入版本作为稳定去重键，落盘后再发请求。超时先按供应商任务号对账，无法确认时暂停人工核对，禁止盲重发。相同输入复用缓存，按镜头、集、系列汇总预估和实付。

### 2. 原始 6+8 项改成门禁

**样片前 P0**　①画幅和首帧像素，②单集时长与镜头数（28 秒、38 秒、2 分 25 秒为案例），③普通话或方言、配音角色及音色试听，④交付分辨率和码率，⑤按集或分钟报价、结算及超轮返工费用，⑥审核节点、轮次上限及签字人。先明确 30～50 部独立作品还是同系列 30～50 集，确认全 AI 或实拍混剪。未定只做内部模拟。

**样片定稿后 P1**　⑦字幕字体、字号、双语与烧录方式，⑧配乐来源与授权，⑨实拍占比和拍摄排期，⑩预告条数与长度，⑪封面数量与尺寸，⑫水印和统一片头片尾，⑬素材归属与二次使用权，⑭文件格式与传输方式。每项记录确认值或不适用及确认人，批量制作前锁定并可导出。

### 3. 分支、合并和依赖

A 用 `feature/t008-content`，B 用 `feature/t008-production`。A1→A2→A3 与 B1→B2→B3 并行。B 的桌面桥先通过独立验收并合入 develop，A 再同步 develop，切换真实桥并通过 PR 合入。B 从合并后的 develop 拉出 `feature/t008-integration` 完成联调与验收回写，问题按文件归属交回。两机不直接向 develop 推送业务代码。

### 双机认领与断点续作

每台机器只启动一个负责本组的 LLM。按下面的设备口令认领，设备身份由操作者指定。两机无需互相等待，也无需共享本地盘符。下面两段分别发送，连同本节规则一起执行。

**华为笔记本 · A 组**

> 你在华为笔记本，认领 Octop-electron 的 T-008 A 组。先从 GitHub 读取最新 develop 的 docs/todo.md 中 T-008 全文，按“双机认领与断点续作”登记并执行。只做 A 组，先用固定样例和模拟接口跑通剧本、分镜及审核界面。按任务顺序持续推进，遇到 B 组依赖就记录并继续独立项。每阶段推送本组分支，完成后提 PR 到 develop，汇报验收结果与未验证项。

**台式机 · B 组**

> 你在台式机，认领 Octop-electron 的 T-008 B 组。先从 GitHub 读取最新 develop 的 docs/todo.md 中 T-008 全文，按“双机认领与断点续作”登记并执行。只做 B 组，直接用固定样例驱动生产和恢复流程，无需等待界面。先模拟供应商，不发起未获授权的付费调用。每阶段推送本组分支，完成后提 PR 到 develop，按合并顺序负责真机联调并报告结果。

**两组都执行以下规则**

1. 核对 origin 仓库名，执行 `git fetch origin`。首次从含 T-008 的 `origin/develop` 新建本组分支，当前目录有其他改动时另建干净 worktree。已有分支先读远端进度，确认是自己续作再继续，遇其他执行者占用时停下核对。禁止强推、重置他人工作或改另一组分支。
2. A 只写 `docs/progress/T008-A.md`，B 只写 `docs/progress/T008-B.md` 记录进度。首次提交仅登记认领并推送本组分支，远端可见才算认领成功。两机不同时勾改本 TODO。查看对方进度读对方远端分支，不能只看 develop。
3. 进度格式为「设备 / 分支 / 基线 SHA / 任务编号 / 状态 / 已完成及验证证据 / 阻塞与接口请求 / 下一步 / 更新时间」。中断后按本组进度和最近提交恢复。接口变更先在本组进度写清差异，双方确认后由契约负责人统一更新。联调通过后由 B 汇总验收记录，统一回写 T-008。


### 4. 检查点与验收

CP0：契约 JSON、错误表、fixture、敏感字段脱敏通过。CP1：60 秒双角色竖屏样片从事实卡进入剧本、审核、排队、渲染、交付，并能恢复。CP2：重试、断电恢复、取消、失败重放不重复付费；局部返工只重做指定场景并留下 revision。CP3：MiniMax/Capsule 各自通过独立 fake 验收，再用沙箱凭证做一次最小真实调用；不可用时归一为 `failed`。CP4：专业机验收看证据包：政策引用、审核记录、输入输出 hash、字幕/音频/画面规格、费用流水、job event、可下载且可复现的交付文件。

本机只做编译检查。A 在 `dashboard` 运行 `npx tsc -b`，B 在 `desktop/src` 运行 `pnpm exec tsc --noEmit`。功能场景交专业机验证，不在后台构建 Dashboard。真实调用须有授权及预算。B 回写样片版本、审核结论、耗时、费用、脱敏证据位置和未通过项。

### 5. 产能与风险

以实测而非宣传并发数评估：记录每集准备/审核时间、场景渲染 P50/P95、失败率、人工返工比例、每集 API 成本、单槽吞吐和交付成功率。原案例为 10 集合计 15 分钟，另有 50 件馆藏每集约 3 分钟。假设 50 集 × 90 秒 ÷ 5 秒/镜 × 平均 1.5 次生成，共 1,350 次，10 个工作日每天需完成 135 次。用连续多集试产对照审核、供应商和本地合成三个环节的实际吞吐，材料、规格、审核未定前不承诺 1～2 周。

政策过期/引用不全、模型幻觉、角色一致性、口型和字幕错位、BGM/肖像权、供应商限流、网络抖动、回调丢失、重复扣费、单槽卡死、磁盘不足和专业机编码差异都必须有日志、重试、人工接管和回滚路径。业务方需逐项确认 P0/P1、样片画面和交付规格；未确认项保持待办，不得用“预计完成”替代验收。

### R2 双机并行整改与生产接入

第一轮 PR #84、#85 已合并，但第一轮仅完成模拟链路，不能视为生产接入或真实设备验收。第二轮由两台设备在同一轮次独立进行代码修复与功能研发：华为笔记本执行内容与审核侧，台式机执行生产与交付侧。两边都以当前 T-008 约定为基线，复用已有组件、状态模型、日志和凭证结构，禁止各自另起一套实现。真机接入、真实账号和最终合并后的端到端验收统一放到两边成果合并之后进行；在此之前不得把模拟通过写成真实可用。

#### A：华为笔记本 / `feature/t008-r2-content`

A 负责内容审核、账号隔离和真实剧本来源，文件所有权集中在现有 `dashboard/src/pages/MicroDrama/`、页面 hooks 与 locales、`dashboard/src/utils/desktopBridge.ts` 及直接测试；不得侵入 B 所有的 `desktop/src/main/micro-drama/`、渲染队列、媒体适配器和交付工具。A 只写 Dashboard 类型，桌面共享类型由 B 独占维护，不能以页面私有字段绕过主进程校验。

- A4 审核顺序：必须先生成样片，再允许签审；签审绑定样片版本、脚本 revision、审核人和时间。改版或重新生成后旧审核立即失效，不能沿用旧签名。最终交付必须带可追溯的交付凭证，能回到最终样片、审核记录和版本。
- A5 账号隔离：每个账号的项目、审核状态和 localStorage 命名空间必须隔离；切换账号时清理或重建相关缓存。异步请求返回时校验账号、项目和 revision，旧账号或旧版本响应不得覆盖当前页面，尤其覆盖快速切换、重复打开和失败重试。
- A6 真实 LLM：政策剧本必须记录来源 URL 或文件指纹、生成时间、来源版本和校验结果；来源缺失、不可验证或与当前政策版本不符时只能停留在 `fact_pending`，不得进入审核或渲染。模拟供应商只用于开发，不能伪造真实政策来源。
- A7 真实预览：接入真实生成结果后，预览必须播放实际输出并显示对应版本、时长、比例和状态；禁止用占位图、旧缓存或成功文本冒充真实预览。失败、取消和过期结果要明确呈现，并能回到可审计的 job/output 记录。
- A8 批量业务操作：批量提交、审核、改版、取消和导出必须逐项返回结果，部分失败不能被汇总成全部成功；每项均带项目/集数、revision、状态和可重试原因。重复点击应幂等，批量操作不得跨账号或跨版本串写。

A 的独立验收是逐项验收 A4—A8：每项均需有可重复的页面操作、成功与失败证据、账号/版本边界证据和测试记录。A 只确认内容侧行为，不替 B 代验真实渲染、Capsule 合成或 MP4 交付。

#### B：台式机 / `feature/t008-r2-production`

B 负责主进程生产链、队列、供应商适配、合成、恢复和媒体质检，文件所有权集中在 `desktop/src/main/micro-drama/`、main/preload、视频队列与媒体工具、`desktop/src/shared/ipc-contract.ts` 及直接测试；不得改写 A 的页面业务规则、审核 UI 或账号缓存。B 应复用现有 render-slot、job/event、资产记录和输出校验组件，所有生产状态仍由主进程持有。

- B4 单槽控制：同一设备同一生产槽只允许一个有效作业。取消、暂停、恢复要有明确状态转换和可恢复边界；取消后不得被迟到回调改回渲染中，暂停后只能从已保存检查点恢复。停止执行后才释放槽，暂停不得丢队列项。任一必要镜头失败，整集标 failed 并保留成功片段；全部成功且整集合成通过才能标 rendered。禁止把最后一镜当整集。
- B5 并发与对账：用唯一键原子占用，禁止先查再异步写。同版重复提交返回已有 job，失败后可对账续作。提交、取消、重试和恢复均须幂等；超时要进入对账流程，不能直接重复扣费或重复创建 job。对账结果必须区分未知、失败、已完成和可重试，并以同一版本的事件恢复状态。进程重启后按 job/attempt/event 恢复，禁止用内存默认值覆盖持久化状态。
- B6 MiniMax 视频与多角色配音：真实适配需保留角色、声线、片段顺序、时长和供应商 job 标识，失败时按角色/片段定位；模拟适配只用于开发，不能声称已完成真实供应商接入。只记录脱敏的任务标识、费用和错误，禁止记录凭证及响应原文。
- B7 Capsule 整集合成与局部返工：支持全片合成和单场景/单片段返工，局部返工只能更新目标资产及其依赖，不能悄悄改变已审核的其他版本。合成前校验素材版本、授权、音画时长和字幕轨；合成失败必须保留中间产物与可重试信息。
- B8 真实交付质检：真实输出至少包括 MP4、封面、预告和 SRT，并用 ffprobe 检查容器、编码、分辨率、帧率、时长、音轨，另解析 SRT 检查序号、时间轴及文本。质检不通过不得进入 delivered；交付凭证记录文件 hash、尺寸、版本、job event 和失败原因，不能以文件存在代替内容有效。

B 的独立验收是逐项验收 B4—B8：每项分别提供状态转移、重启/超时/部分失败证据、模拟调用轨迹与待联调项，以及产物质检结果。B 不替 A 认定政策事实、审核顺序或账号隔离通过。

#### 共同边界与生产接入门槛

两机同轮开发期间只使用模拟供应商、fixture 或本地假数据；模拟通过仅说明代码和功能可开发，明确不等于已接入真实 MiniMax、Capsule、LLM、真实账号或真实设备。凡缺少供应商授权、endpoint、账号、策略来源或设备条件，必须登记为阻塞项，不得硬编码密钥、伪造 job、伪造政策来源或把假输出包装成交付物。B 在本仓库实现 generateStory 的 IPC 与授权中转调用、视频和配音适配及本地合成，A 负责 LLM 提示、结构校验和编辑回填。公共后台和密钥由 `octop_blender` 维护，本仓库不复制后台实现，也不绕过其授权边界。

B 在本轮编码时就要在提交与交付入口复核三类事实：运行版本与项目版本是否一致，审核签名是否对应最终样片和 revision，账号/项目/输出是否在正确租户范围内。任一复核失败都不得进入真实设备验收。最终真机验收必须覆盖双账号隔离、改版失效、取消暂停恢复、超时对账、重启恢复、局部返工以及 音视频探测、封面解码和字幕校验，并保留可回放的 job event、审核和交付凭证。不因本轮任务顺手重构无关代码、替换现有组件或修改其他工作区内容。

#### 两组共同的接口约定

沿用 `window.octopDesktop.dramaV1` 及原错误信封。旧的五个方法继续兼容。以下为本轮新增约定，A 在页面内写开发用模拟实现，B 按相同输入独立实现主进程与 preload。任何字段变更先同步两组进度记录。

| 调用 | 成功返回与约束 |
|---|---|
| `capabilities()` | `{mode,account_scope,story,video,tts,compose,probe}`，mode 为 live/mock/unavailable，后五项为布尔值。账号范围为不含凭据的稳定标识，未认证时为空。界面分别显示连接状态和真实能力 |
| `generateStory({project,question})` | `{revision,outline,scenes}`，镜头附 `fact_ids`。仅回填当前账号、项目、集和版本的草稿，过时结果丢弃 |
| `submit(project)` | 新增 `project.purpose` 为 sample 或 production。脚本审核通过可生成样片，同系列量产须关联已签样片的 `sample_job_id` 和相同规格版本。批量按集逐一调用，返回沿用原任务结构。旧客户端缺 purpose 只能走样片且须复核脚本签核 |
| `getJob({job_id})` | 增补 `mode,failed_scene_ids`。运行状态增加 paused、reconciling，沿用 cancel，新增 `pause({job_id})`、`resume({job_id})`，均返回任务。对账未明时禁重发 |
| `preview({job_id,revision})`、`deliver({job_id,revision})` | 前者返回 `{playback_url,output_id}`，只读授权播放地址。后者要求发布签核和质检通过，返回 `{manifest_id,files}`，files 为相对文件名数组。无真实交付凭证不得置 delivered |

独立联调用第一轮 12 秒样例。分别覆盖剧本已签但样片未签、量产未签样片、第二镜失败、重启后账单未知、交付缺文件。第二镜失败用例把原镜头拆为两个不同 ID 的 6 秒镜头。预期依次为允许生成样片、拒绝量产、整集失败、仅对账、拒绝交付。两边各自提交契约测试，模拟数据不计入真机通过记录。

#### 认领口令与合并安排

**华为笔记本直接发送**

> 在 Octop-electron 读取最新 origin/develop 的 docs/todo.md 中 T-008 的 R2 全文。你是华为笔记本 A，认领 A4–A8，在 feature/t008-r2-content 按本轮规则登记，独立完成修复和开发。用开发模拟桥先行，按阶段更新 docs/progress/T008-A.md 并推送，完成后提 PR 到 develop。遇外部阻塞继续其他独立项，列明未验证项。

**台式机直接发送**

> 在 Octop-electron 读取最新 origin/develop 的 docs/todo.md 中 T-008 的 R2 全文。你是台式机 B，认领 B4–B8，在 feature/t008-r2-production 按本轮规则登记，独立完成修复和真实适配代码。用固定输入及替身先行，按阶段更新 docs/progress/T008-B.md 并推送，完成后提 PR 到 develop。合并后负责联调，未获授权不发起付费调用。

1. 两台机器先 fetch，确认基线含 R2。新分支从最新 origin/develop 建，脏目录另开干净 worktree。已有同名分支核对认领记录后续作。首次仅向本组原进度文件追加 R2、设备、基线 SHA 和任务状态，推送可见即认领，不覆盖首轮记录。两组不同时编辑 TODO。
2. 各阶段记录提交、编译结果、阻塞及下一步。A 在 dashboard 跑 `npx tsc -b`，B 在 desktop/src 跑 `pnpm exec tsc --noEmit`。本机只编译，测试用例交专业机执行。两边可同时提 PR，先合 B，再由 A 同步 develop 核对接口后合入。禁止沿用首轮免审授权。
3. 两组均合并后，B 从最新 develop 开 `feature/t008-r2-integration`。先验证账号切换、取消、异常重启、重复提交与失败恢复，再在授权预算内跑 60 秒双角色样片、单镜返工和多集试产。记录实际文件、探测结果、任务轨迹、耗时与费用，回写 T-008。缺凭据、额度或外部服务的项目标待验证，不据此承诺产能或发布。

---

## T-009 · 对话式制作支持「文生图」意图：生成图片并预览/导出

**状态**：✅ 已完成（2026-12-28；提交 `79839efd`，PR #102 免审合并到 `develop`；落地记录见 [capsule-conversation-implementation.md §16.5–16.7](./capsule-conversation-implementation.md#16-对话式制作文生图图片模式2026-12-28-落地)）
**跟踪**：无需 issue（本条由 todo.md 自身承载）

### 要做什么

当前「对话式制作」工作台（`dashboard/src/pages/CapsuleConversation/`）只有视频链路：用户输入「生成一个皮卡丘的图片」，仍会被当成视频简报，规划器强约束 `kind` 只能是 `video`/`still` 且 `Include at least one video shot`，最终结算并走 `produce_video` 出 MP4。需求是让客户端能识别「文生图」意图，走生图链路，并在右侧预览区显示生成图片、支持导出图片。

后台已打通（无需改动）：
- 服务端 `octop_server` `src/octop/api/routers/runtime_media.py` 已有 `POST /api/llm/media/images/generations` 中继、`GET /api/llm/media/config` 下发 `image_enabled`/`image_model`。
- 桌面 loopback adaptor `desktop/src/main/billing/loopback-adaptor.ts` 已放行并转发 `/images/generations`，模型校验用 `media.imageModel`。

需要改的客户端（Electron 主进程 + dashboard，**不是**仅改页面文案）：
1. **规划层**：给 `Draft` 增加输出类型（图片/视频，缺省按视频兼容旧项目）；planner 在纯图片需求下产出图片提示词与张数，不再强制至少一个 video 镜头。
2. **生产层**：图片模式只走 `/images/generations`，不调 `produce_video`、不生成 MP4；media 放行条件对图片模式只要求 `imageEnabled`；`Production` 增加图片产物字段（本地路径留在主进程，渲染进程只拿到 `octop://app/video/creation-image/<capability>` 能力令牌 URL）。
3. **页面层**：`CapsuleConversation/index.tsx` 右栏在图片模式下渲染生成图片预览；导出按钮改为导出图片；视频模式行为不动。
4. **文案层**：`dashboard/src/locales/{zh,en}.json` 的 `capsuleConversation.*` 按模式切换欢迎语、标题、生产确认语、按钮、导出文案，zh/en 同步。

### 已拍板（2026-12-28 实现时决定）

- 意图识别：**自动识别为主 + 用户显式可选**——新简报按确定性规则自动判定（视频关键词优先，其次图片关键词，其余按视频）；页面提供「自动识别 / 视频 / 图片」三选一。
- 生成张数：由 LLM 规划决定 **1–4 个提示词**，每个提示词一次 `/images/generations` 调用（`n=1`）；多张靠多提示词拆分，而非单次请求大 `n`。

### 验收标准

| 项 | 判定 | 结论（2026-12-28） |
|---|---|---|
| 图片意图 | 在对话式工作台输入「生成一张 XXX 图片」并确认报价后，不产生 `produce_video` 调用，走 `/images/generations` | ✅ 通过：`capsule-create-images.test.ts` 断言 studio 零调用、请求走 `/images/generations`；真机「生成一张皮卡丘的图片」出图成功 |
| 图片预览 | 右侧预览区显示生成图片，不以文字分镜卡片代替 | ✅ 通过：`index.test.tsx` 断言 `<img>` 渲染并带 capability URL |
| 图片导出 | 导出按钮导出图片文件而非 MP4 | ✅ 通过：图片模式导出走 `exportImage` 逐张保存，测试断言 `export` op 调用 |
| 视频不回归 | 现有视频简报仍按原分镜 → `produce_video` → MP4 链路完成 | ✅ 通过：既有视频测试（117 项）未回归；`creationRequest` 视频模式测试通过 |
| 计费 | 报价/确认/结算走现有 LLM 报价与任务预算链路，不新增未计费调用 | ✅ 通过：沿用 `prepare`/`confirm` 链路，未新增计费入口 |

### 完成后回写

- [x] [capsule-conversation-implementation.md](./capsule-conversation-implementation.md) §16 补图片模式口径与落点（§16.5–16.7）；
- [x] 本条目状态改为 ✅ 已完成（附日期与 commit `79839efd` / PR #102）；
- [x] 约束同步到 `AGENTS.md` §13、`CLAUDE.md`、`docs/PRD.md` §3.2.5.2、`docs/README.md` 索引（2026-12-28）。

### 相关

- [capsule-conversation-implementation.md](./capsule-conversation-implementation.md)
- [PRD.md §3.2.4 / §3.2.5 / §3.2.5.2](./PRD.md#3252-对话式制作文生图图片模式t-0092026-12-28-落地)
- `desktop/src/main/video/capsule-create-planner.ts`、`capsule-create-production.ts`、`dashboard/src/pages/CapsuleConversation/index.tsx`
