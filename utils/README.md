# utils/

运维/自测用脚本。与 `scripts/` 的分工：`scripts/` 是产品与部署链路的一部分
（安装、发版、同步）；`utils/` 放本地自测工具、**唯一打绿色执行版的入口**，
以及**夜间定时作业**（`utils/nightly/`，见下）。

## nightly/ —— 三条夜间定时作业

00:30 后端、Dashboard 和 Electron 三组件检查、01:15 上游增量巡检、02:30 PyPI 镜像预热。
脚本住在仓库里（**唯一出处**），crond 经启动器 `utils/nightly/run-from-develop.sh`
从 `cnb/develop` 的工作树调起——被测版本永远是最新的 develop，且不受主工作区分支影响。
设计原理与运维口径见 [docs/nightly-jobs.md](../docs/nightly-jobs.md)。

## release_preflight.py —— 发布前证据检查

检查 `develop` 全量报告、发布分支继承关系和候选 SHA 的全量报告。命令示例、退出结果及人工验收见
[发布分支与验收流程](../docs/release-readiness.md)。

## bootstrap-local.ps1 —— 一键自举本机依赖（打包前的入口）

依赖坏掉（node_modules 被换成占位文件、系统找不到 Node/npm/pnpm/uv）时先跑它。
所有依赖、工具与缓存都落在**应用目录内** `<repo>\.tools\`，不写全局、不依赖系统 PATH / 注册表：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -Check  # 只检测，不改任何文件
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1         # 一键修复+安装+验证
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -NoBuild # 只装依赖，跳过前端/壳构建
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -UseSystemNode  # 复用系统 Node（默认用项目内）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -ForceNode     # 强制重下项目内 Node
```

它做四件事：① 把“文件形态/断链”的 `node_modules` 隔离到 `.tools\quarantine\<时间戳>\`
（包管理器不会自己清理这类文件，这是此前失败的根源）；② 项目内自举 Node 24 + uv；
③ 把所有缓存（npm/uv/Electron/electron-builder/Playwright）重定向到应用目录；
④ 复用根目录 `setup-local-deps.ps1` 完成安装，最后用 `build-green.ps1 -Check` 验证。
只准备依赖，不打包不启动。

## dev-hot.ps1 / dev-hot.cmd —— 热加载调试启动器

启动**未打包**的 Electron 直跑 `desktop/src` 源码，Dashboard 走本地 Vite HMR：
改 dashboard 源码浏览器即时更新，无需 build / 重新打包。日志落在 `<repo>\logs\desktop.log`。

**保存即生效，不用再手动停止再启动**，两条链路各管一段：

| 改哪里 | 会发生什么 | 要等多久 |
|--------|-----------|----------|
| `dashboard/` 源码 | Vite HMR 原地热更新，**不**重启 Electron | 浏览器即时 |
| `desktop/src/{main,preload,shared,renderer}` | `electron-vite build` 重建 → 自动重启 Electron（PID 变化） | 1.5 s debounce 后 |

「已生效」的判据是 **Electron 进程 PID 换了**——main 代码没法在不重启进程时换掉，所以
不做原地替换。重启前启动器先让旧实例自己退出（`utils/dev-hot.ps1` 落 `logs\.dev-restart`
marker，壳轮询到就以退出码 3 走正常关闭路径），单实例锁随之释放，再拉起新进程；
所以不会出现第二个实例或第二个托盘图标。

> **构建退出码的坑（已修）**：`electron-vite build` 会往 stdout 写一堆 vite 日志。
> 在 PowerShell 里，函数体内的原生命令输出会被当成**函数返回值**收集，和退出码
> 一起变成数组；此时 `$rc -ne 0` 走的是数组比较语义（非空即真），于是**构建成功
> 也会被判成失败**，报出一大段 vite 日志后 `exit 1`。`Rebuild-Shell` 现在把 stdout
> 接到 `| Out-Host`（写回控制台、不进管道），函数只返回退出码这一个值。
> 改这个函数时别把 `| Out-Host` 去掉。

监听范围只有源码目录：`desktop/src/out`、`node_modules`、`logs/`、`.octop/`、`release/`
一律不监听——写产物/写日志若被监听，就会「重建→写 out→再重建」无限重启。
判定规则（触发/忽略/debounce）在 `desktop/src/scripts/dev-watch-rules.mjs`，
单测 `node --test scripts/dev-watch-rules.test.mjs`。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -Check  # 只查前置，不启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1         # 启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -SyncBackend -RebuildShell
# 或直接双击 utils\dev-hot.cmd
```

可选参数：`-SyncBackend`（改了 `src/octop` 后同步到绿色 runtime）、`-RebuildShell`
（改了 `desktop/src/main` 后先 `electron-vite build`）、`-Port 5174`（换 Vite 端口，默认 5173）、
`-NoWatch`（只启动不监听，等价于改造前的行为）、`-DebounceMs 1500`（debounce 窗口，允许 1000–2000）。

> **必须是未打包模式**：壳里写死了 `app.isPackaged ? null : readDashboardDev(...)`，
> Vite HMR 只在未打包的 Electron 里生效。
> **后台仍是远程**：壳不自托 Python 后台，`https://ocbot.aixifs.com/videogen` 在构建时
> 烘焙进 `BACKEND_URL`，Vite dev server 的 `VITE_API_TARGET` 也指向同一地址。
> 脚本路径按自身位置推导（`$repo` = 脚本目录的上一级），不依赖当前工作目录。
> 日志说明见 [docs/desktop-login-logging.md](../docs/desktop-login-logging.md) §7。

## build-green.ps1 —— 打绿色版的唯一入口

S7 口径（PRD §4.1.1.1）：MVP 只有一个桌面形态 = 绿色执行版；本仓库所有
「打绿色客户端」需求都走这一个脚本，不再另起 `build-*.ps1` / `pack-*.ps1`。
它复用根目录 `build-exe.ps1`（唯一底层打包实现），在其上加固化后台与验收闸门：

```powershell
# 仓库根目录执行
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1
  # ↑ 默认一步到位：国内镜像打包 + 打完直接启动（六项验收通过后拉起 Octop.exe）

powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -Check     # 只查前置，不构建
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -Verify    # 只验收现有产物（只读，不启动）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -NoRun     # 打完不启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -NoMirror  # 不走镜像
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -Full      # 加打 NSIS 安装包
```

> `-Run` / `-Mirror` 仍兼容（默认已开启，显式写等价）。`-Check` / `-Verify` 是只读模式，永不启动 exe。

默认参数即满足六项能力，且逐条做进包校验（缺一即失败）：

| 能力 | 实现 / 校验点 |
|------|------|
| 绿色直接运行 | `release\win-unpacked\Octop.exe`（免安装、双击即跑、不写注册表）+ PE 头断言 |
| 连远程真实后台 | 构建期把 `BACKEND_URL` 烘焙为 `https://ocbot.aixifs.com/videogen`（`-BackendUrl` 可覆盖），并校验字符串进 main bundle；S7 禁壳内本机后台 |
| 本机视频渲染 | `octopDesktopVideo` + `octop:video-bridge:request` + runtime 分片通道全部进包 |
| 本机素材管理 | `octopDesktopLibrary` + `octop:library-bridge:request` 进包 |
| 微信开放平台登录 | `octopDevSso` + `octop:sso:request` + code 回调拦截进包；桌面桥 code 交换，登录页只显示微信一种途径。快速登录按官方 `wxLogin.js` 内嵌 iframe 接入（`login_type=jssdk` + `fast_login=1` + iframe `allow=local-network-access`），授权窗伪装标准 Chrome UA，并授予 `local-network-access`；本机已登录微信时免扫码。SSO 全流程写入 `%USERPROFILE%\.octop\logs\desktop\desktop.log`（授权窗、导航、权限授予、`localhost.weixin.qq.com` 探测结果、关闭原因），登录异常先查此日志 |
| 不误打远程 thin 壳 | 只走 `build-exe.ps1`；后台必须 `https://`；Dashboard 首屏 + S7 红线校验 |

后台地址默认值与覆盖优先级：`-BackendUrl` → 壳内 `OCTOP_DESKTOP_BACKEND_URL` → 固化默认
（见 `desktop/src/electron.vite.config.ts`）。完整构建交 Windows 打包机 / CI，本地只跑 `-Check`。

> 边界：`build-remote-exe.ps1`（远程 thin 壳，冻结）与 `pack-green.ps1`（绿色服务端包，
> 含 Python runtime 起本机后台）**不是**本脚本产物，不要拿它们的验收标准要求绿色执行版。

## publish-green-release.ps1 —— 最新生产代码 → portable exe → CNB Release

一键发布 Windows 绿色执行版：fetch 并快进到 `origin/main`（默认自动 stash 当前工作区），
临时把 `win.target` 改成 `portable`，调 `build-exe.ps1` 产出**单文件可直接运行的 exe**
（非 zip、非 NSIS 安装器），验收后经 CNB OpenAPI 建/复用 Release 并上传附件；
`finally` 里还原配置、切回原分支、恢复 stash。

```powershell
.\utils\publish-green-release.ps1              # 拉最新 main → 构建 → 发布，零参数一条命令
.\utils\publish-green-release.ps1 -DryRun      # 只读预演，不构建、不发请求
.\utils\publish-green-release.ps1 -SkipBuild   # 复用已有同版本 exe，只补发布
.\utils\publish-green-release.ps1 -CheckToken  # 只读自检令牌
```

直接以相对路径执行即可，不需要再套 `powershell -NoProfile -ExecutionPolicy Bypass -File`：
本机 CurrentUser 执行策略为 RemoteSigned，仓库内本地脚本可直接运行；脚本路径按自身位置推导，
不依赖当前目录，也已在开头 `Set-StrictMode -Off` 以免 profile 设置影响。

产物：`desktop/src/release/Octop-desktop-windows-amd64-<version>.exe`。
token 候选顺序：`-Token` → `CNB_TOKEN` → `~/.git-credentials` → `~/.cnb_token`；
逐个用只读接口探测，自动跳过失效/跨仓库的令牌（本机 `~/.cnb_token` 就是失效的那个，
git 凭据实测可用），需 `repo-release:r/rw`；接口约定见 [docs/cnb-openapi.md](../docs/cnb-openapi.md)。
后台地址通过 `OCTOP_DESKTOP_BACKEND_URL` 烘焙（`-BackendUrl` 只是它的便捷入口）。
全程日志追加到 `utils/logs/publish-green-release.log`（含 git/构建/CNB 响应原文），
出错时直接回传该文件即可复盘。日志目录已被 `.gitignore` 忽略。
本地只跑 `-DryRun` 冒烟，真实构建与发布在 Windows 打包机上执行。

## linux_full_test_llm_review.py

在 **Linux** 上跑一遍完整门禁，并用**当前默认 LLM** 复核测试结果。

```bash
uv run utils/linux_full_test_llm_review.py               # 环境 + lint + typecheck + pytest + LLM 复核
uv run utils/linux_full_test_llm_review.py --dry-run     # 只解析环境与默认模型
uv run utils/linux_full_test_llm_review.py --test-only   # 只跑测试，不复核
uv run utils/linux_full_test_llm_review.py -k tests/unit # 透传 pytest 目标（调试用）
uv run utils/linux_full_test_llm_review.py --no-sync     # 依赖已装好，跳过 uv sync
```

用 `uv run`（需要 python>=3.12）：系统自带的 python 3.11 连 `octop` 都 import 不进来。

做什么：

1. `uv sync --frozen` + 钉版本的门禁工具（ruff / mypy 与 CI 一致）。
2. `ruff check` → `ruff format --check` → `mypy src/octop` → 全量 `pytest -m "not live"`，
   每段单独计时、单独留日志，任一段失败不影响后面继续跑（一次拿全所有红点）。
3. 从本地 Octop 数据目录读**当前生效的默认模型**（`settings.active_model`，不可用就退到
   第一个可用 provider 的可用模型），直连 `POST {base_url}/chat/completions` 把结果交给它
   复核：真回归 / 既有红点 / 环境噪声三类归因 + 排序后的建议。
4. Markdown + JSON 报告落到 `utils/.test-reports/`（git 忽略）。

默认模型的覆盖方式（`OCTOP_HOME` 里没配 provider 时用）：

| 变量 | 作用 |
|------|------|
| `TEST_MODEL_REF` | `<provider>/<model>`，优先于数据目录里的 active_model |
| `TEST_MODEL_API_KEY` | 该 provider 的 key |
| `TEST_MODEL_BASE_URL` | OpenAI 兼容根地址，如 `https://api.openai.com/v1` |

其它可调：`TEST_PYTEST_ARGS`、`TEST_TIMEOUT`（pytest 超时，默认 7200s）、
`TEST_LLM_TIMEOUT`（默认 600s）、`TEST_JOBS`（并行进程数，默认自动，上限 4）。

> `TEST_PYTEST_ARGS` **必须给 marker 加引号**：`-m "not live" -q`。
> 这串会被 `shlex.split` 切开再交给 pytest，写成 `-m not live -q` 会被切成
> `["-m", "not", "live", "-q"]` —— marker 变成 `not`、`live` 被当成路径，
> 结果 pytest 退出码 5 且一条测试都收集不到。

退出码：`0` 全绿且复核未点出真回归；`1` 有失败用例或复核判定有真回归；
`2` 跑不起来（环境、依赖、模型不可用）。

安全边界：测试跑在 `utils/.test-reports/sandbox/` 下的沙箱 HOME / `OCTOP_HOME`，
外部数据库配置在子进程环境里被摘掉——全量套件里有 `octop clean --all` /
`octop init --force` 这类会删数据的用例，绝不能落到真实数据目录上。
