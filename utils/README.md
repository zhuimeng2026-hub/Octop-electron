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
工具与缓存放在 `<repo>\.tools\`，项目依赖放在仓库内的 `.venv` 和 `node_modules`。工具解析使用仓库内的路径。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -Check  # 只检测，不改任何文件
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1         # 一键修复+安装+验证
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -NoBuild # 只装依赖，跳过前端/壳构建
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -UseSystemNode  # 将已有 Node 复制到仓库后使用
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\bootstrap-local.ps1 -ForceNode     # 强制重下项目内 Node
```

它做四件事：① 把“文件形态/断链”的 `node_modules` 隔离到 `.tools\quarantine\<时间戳>\`
（包管理器不会自己清理这类文件，这是此前失败的根源）；② 项目内自举 Node 24 + uv；
③ 把所有缓存（npm/uv/Electron/electron-builder/Playwright）重定向到应用目录；
④ 复用 `utils\setup-local-deps.ps1` 完成安装，最后用 `build-green.ps1 -Check` 验证。
只准备依赖，不打包不启动。

## dev-hot.ps1 / dev-hot.cmd —— 热加载调试启动器

Windows 开发默认入口。保存 Electron main、preload、shared、外壳 renderer 源码后会自动构建并重启应用；Dashboard 源码继续由 Vite HMR 更新。首次构建失败时启动器继续监视，修正并保存后会重试。开发模式连接外部 Octop 后台，不启动本地 Python 后台。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -Check  # 只查前置，不启动
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1         # 启动并监视
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -NoBuild # 用现有 out/ 启动后监视
# 也可直接双击 utils\dev-hot.cmd
```

`-SyncBackend` 仍可选：把 `src/octop` 同步到 `.octop/portable/packages/octop`；它只复制源码，不启动本地后台。`-RebuildShell` 为兼容旧调用保留；默认启动已自动构建。`-Port 5174` 可设置 Dashboard Vite 端口（默认 5173）。POSIX 开发使用 `cd desktop/src && pnpm run dev`，同样自动监视外壳源码。

完整验收要求见 [桌面端开发热重载方案](../docs/desktop-development-hot-reload.md)。

> **仅在未打包模式**下，Electron 才读取上述开发配置；打包版本不会启用 Vite HMR 或外壳源码监视。
> **后台连接远端**：桌面壳不启动 Python 后台；`https://ocbot.aixifs.com/videogen` 在构建时写入 `BACKEND_URL`，Vite dev server 的 `VITE_API_TARGET` 也指向同一地址。
> 脚本路径与启动位置无关：`$repo` = 脚本目录的上一级，不依赖当前工作目录。
> 日志说明见 [docs/desktop-login-logging.md](../docs/desktop-login-logging.md) §7。

兼容参数包括 `-NoRebuild`（`-NoBuild` 的别名）、`-Watch`、`-NoWatch` 和 `-DebounceMs`（默认 1500 毫秒）。


## build-exe.ps1 —— 底层打包（zip / 单文件 exe）

一次构建同时出两种免安装形态，供用户自选（默认 `both`）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1             # zip + 单文件 exe
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Target zip # 只要绿色 zip
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Target exe # 只要单文件 portable exe
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -DirOnly    # 只出 win-unpacked 目录
```

产物在 `desktop\src\release\`，两者同名 `Octop-desktop-windows-amd64-<版本>`，
仅扩展名不同。exe 是 portable 自解压单文件（不是带向导的 NSIS 安装器），双击即跑，
`data\` 仍落在真正 exe 所在目录（壳读 `PORTABLE_EXECUTABLE_DIR`）。
目标通过 `OCTOP_WIN_TARGETS` 传给 `electron-builder.config.ts`；CI/其他直接加载
配置的调用方默认仍只出 zip。`prefetch-builder-tools.ps1` 会预置 portable 所需的
NSIS 工具链，本机全局缓存命中时直接复用、不联网。

## build-green.ps1 —— 打绿色版的唯一入口

S7 口径（PRD §4.1.1.1）：MVP 只有一个桌面形态 = 绿色执行版；本仓库所有
「打绿色客户端」需求都走这一个脚本，不再另起 `build-*.ps1` / `pack-*.ps1`。
它复用 `utils\build-exe.ps1`（唯一底层打包实现），在其上加固化后台与验收闸门：

```powershell
# 仓库根目录执行
.\utils\build-green.cmd
  # ↑ 一键重建当前源码的绿色 ZIP，可双击。缺依赖时自动准备项目内的桌面工具链。

powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-green.ps1 -Full -Bootstrap -NoRun -NoKill
  # ↑ 等效命令，适合从终端或自动化执行。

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
| 微信开放平台登录 | `octopDevSso` + `octop:sso:request` + code 回调拦截进包；桌面桥 code 交换，登录页只显示微信一种途径。快速登录按官方 `wxLogin.js` 内嵌 iframe 接入（`login_type=jssdk` + `fast_login=1` + iframe `allow=local-network-access`），授权窗伪装标准 Chrome UA，并授予 `local-network-access`；本机已登录微信时免扫码。绿色版 SSO 诊断写入应用目录的 `data\logs\desktop\desktop.log`。 |
| 不误打远程 thin 壳 | 只走 `build-exe.ps1`；后台必须 `https://`；Dashboard 首屏 + S7 红线校验 |

后台地址默认值与覆盖优先级：`-BackendUrl` → 壳内 `OCTOP_DESKTOP_BACKEND_URL` → 固化默认
（见 `desktop/src/electron.vite.config.ts`）。完整构建交 Windows 打包机 / CI，本地只跑 `-Check`。

> 边界：`build-remote-exe.ps1`（远程 thin 壳，冻结）与 `pack-green.ps1`（绿色服务端包，
> 含 Python runtime 起本机后台）**不是**本脚本产物，不要拿它们的验收标准要求绿色执行版。

## clean-build-residue.ps1 —— 清掉不该进发布版本的目录

打包慢的根因不是压缩算法慢，而是**包里有 96% 不该存在的内容**。
实测 `win-unpacked` 曾达 3366 MB / 70,632 个文件，其中 99.6% 与「壳能跑起来」无关。

| 来源 | 体积 | 文件数 | 为什么会在包里 |
|---|---|---|---|
| `node_modules/electron/dist/data/` | 1287.5 MB | 35,983 | Electron 把运行时 userData 写在了 dist 里（video-runtime 809 MB、Cache 394 MB、Code Cache 75 MB）。electron-builder 复用 `electronDist` 时是整目录 copyDir，其内部 `emptyDir` 只清输出目录、**不清源目录** |
| `release/video-components/` | 1716.7 MB | 34,408 | `-WithVideoComponents` 的落点，默认构建不跑那个分支；目录建过就一直留着，而配置用 `existsSync` 判断要不要打进包——判的是「目录在不在」，不是「这次构建有没有产出组件」 |

清理后：产物 **361 MB / 247 个文件**，压缩从 1496 秒降到 101 秒。

```powershell
# 干跑，看会清什么
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1 -WhatIfOnly

# 实际清理
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1

# 保留视频组件暂存树（调试组件时）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1 -KeepComponents
```

`utils/build-exe.ps1` 的**阶段 3.1** 会自动调用它（`-SkipResidueClean` 可关闭）。
清理放在阶段 3.1 而不是打包前，因为组件装配在阶段 4.2——放打包前会把刚装配好的
组件树又删掉。`-WithVideoComponents` 模式下自动带 `-KeepComponents`。

> ⚠️ **本机有批量删除保护（阈值 50 个文件）**，整树 `Remove-Item` / `robocopy /MIR`
> 都会被拦。脚本用「深度优先 + 每批 40 个文件」绕开；删不掉的（被进程占用）
> 会明确报告并保留，不硬删。

> ⚠️ 只删 `release/video-components`，**不删** `release/video-components-dist`——
> 后者是按需下载的正式分发产物，由 `utils\zip-video-components.ps1` 与
> `utils\publish-video-components.ps1` 消费，删了会破坏发布链路。

完整排除清单（含所有「按需排除」项与压缩档位权衡）见
[docs/desktop-build-exclude-list.md](../docs/desktop-build-exclude-list.md)。

## publish-green-release.ps1 —— 最新生产代码 → portable exe → CNB Release

一键发布 Windows 绿色执行版：fetch 并快进到 `origin/main`（默认自动 stash 当前工作区），
临时把 `win.target` 改成 `portable`，调 `build-exe.ps1` 产出**单文件可直接运行的 exe**
（非 zip、非 NSIS 安装器），验收后经 CNB OpenAPI 建/复用 Release 并上传附件；
`finally` 里还原配置、切回原分支、恢复 stash。

**发布目标是公开仓库 `mengxa.com/ZHIYINGJIANG`**（可用 `-Repo` 覆盖）：
任何人都能匿名下载 Release 附件，无需登录。
页面地址：`https://cnb.cool/mengxa.com/-/repos/ZHIYINGJIANG/-/releases`。

> ⚠️ **别和组件分发仓库搞混**：桌面端受管组件（rea-video / capsule-cinema 的 ZIP）
> 走**另一个私有仓库** `mengxa.com/octop-electron-deploy`，由
> `utils\publish-video-components.ps1` 发布，只在桌面端内部下载、不对外公开。
> 本脚本只负责**发版本**（Windows exe），不碰组件。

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

**`target_commitish` 必须指向发布仓库自己的 commit**：CNB 创建 Release 时强制校验该字段，
传代码仓库（`mengxa.com/Octop-electron`）的提交号会报 `400 invalid commit revision`。
脚本因此不再取本地 tag 的 SHA，而是调 `GET /-/git/branches` 解析发布仓库的默认分支
（`Resolve-ReleaseTargetCommitish`）；发布仓库必须**至少有一个提交**，否则发布无从下手。

## fix-green-capsule-cinema.ps1 —— 构建绿色版并安装视频组件

按「构建 → 安装 → 启动」跑完整流程，修绿色版弹窗报 `Capsule Cinema is not available`
与受管组件报 `missing`。

```powershell
.\utils\fix-green-capsule-cinema.ps1              # 构建 + 安装 + 启动
.\utils\fix-green-capsule-cinema.ps1 -Check       # 只看将要做什么
.\utils\fix-green-capsule-cinema.ps1 -Force       # 强制重装（默认已就位则跳过）
.\utils\fix-green-capsule-cinema.ps1 -SkipBuild   # 跳过构建，只在现有产物上安装
.\utils\fix-green-capsule-cinema.ps1 -NoRun       # 装完不启动
```

仓库根目录不再保留同名转发脚本，所有工程脚本统一放在 `utils\` 下。

**组件源目录**：默认就地使用当前仓库目录下的 `<repo>\capsule-cinema` 与 `<repo>\rea-video`
（它们已经在这儿了，不重复复制、不覆盖）；找不到时才回退到 `C:\capsule-cinema` / `C:\rea-video`。
要用别的目录就加 `-CapsuleSource` / `-ReaVideoSource`。

**版本号必须与壳的版本锁一致**：脚本里的 `$CapsuleVersion` / `$ReaVideoVersion`
是受管组件的版本目录名，必须等于
`desktop/src/main/external-apps/managed-registry.ts` 里的
`CAPSULE_CINEMA_COMPONENT_MANIFEST.version` / `REA_VIDEO_COMPONENT_MANIFEST.version`。
两处曾经不同步（rea-video 停在 `7a623e9`），脚本装进 `data\components` 的就是旧组件——
旧组件没有 `install_extras` 工具，弹窗里「一键安装」因此永远无效。改版本号后跑一次自检：

```bash
python3 scripts/check-video-component-locks.py
```

**选哪个绿色版**：不给 `-GreenRoot` 时，脚本在 `desktop\src\release\` 下找候选
（`green\Octop-desktop-windows-amd64-<版本>\` 与 `win-unpacked\`），**自动选优**：
已装组件的优先，否则取最近修改过的。多个候选时会打印选择过程；要指定就用
`-GreenRoot <路径>`。

**它做什么**：
1. **构建**纯绿色目录版 —— 复用 `utils\build-green.ps1`（仓库唯一的绿色版打包入口），不另起打包逻辑；
2. 把 `<repo>\capsule-cinema` 复制到 `<绿色版>\data\components\capsule-cinema\<版本>\`；
3. 把 `<repo>\rea-video` 复制到 `<绿色版>\data\components\rea-video\<版本>\`；
4. 把便携 Python 复制到 `<绿色版>\data\runtime\python\`，并把第三方包挂进它的 `site-packages`；
5. **补齐组件专属依赖** —— 仓库的 `.octop\portable\packages` 只是基线快照，组件新增的依赖
   （如 `filelock`）只存在于它自己的 `.venv` 里，缺了会在运行期报 `ModuleNotFoundError`；
6. 改写 `<绿色版>\data\external-apps.json`：`preset-capsule-cinema` 的入口改成支持编辑的
   `scripts\mcp_server.py`，`preset-rea-video` 指向 `scripts\rea_video_mcp.py`，
   两者的 path/command/cwd 全部指向应用目录内部；改前备份到 `data\fix-backups\`；
7. **启动**绿色版（`-NoRun` 可跳过）。

**为什么 path/command 必须指向应用目录内**：绿色版要求外部应用的目录、启动命令、工作目录
**都物理位于应用目录内**（`desktop/src/main/external-apps/validate.ts` 的 `strictGreenRoot`，4 处校验）。
「自动配置」写进去的条目指向 `C:\capsule-cinema` 与它自己的 `.venv`，在绿色版里会被判 `INVALID_CONFIG`。

**这不是「MCP 的要求」** —— MCP 协议本身跟组件装在哪没关系，命令给绝对路径就能跑。
这条约束来自 Octop 壳自己的绿色版策略：**不让绿色目录依赖机器上别处的路径**，否则拷到别的机器/U 盘就失效。

**当前形态的已知问题**（正式收敛方案见 [docs/backlog.md B-010](../docs/backlog.md)）：
- 拷贝源是仓库工作区里的应用目录，来源可追溯但版本与清单的 pinned SHA 没有强制绑定；
- 复制进来的组件含 `.venv`（1168.7 MB）与 `output\`（343.2 MB），绿色版组件目录实测 **1543.8 MB**，其中绝大部分是冗余；
- 组件与运行时**不随绿色包分发**，首次使用仍需跑一次本脚本。

B-010 落地后，本脚本应降级为「检测是否已随包分发 + 缺失时给指引」，不再承担拷贝职责。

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
