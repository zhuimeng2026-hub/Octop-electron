# 视频组件 MCP 调用链：排查结论与运行手册

> **本文回答一个问题**：桌面端要通过 MCP 调起 `rea-video`（逐镜头视频拆解）和
> `capsule-cinema`（胶囊影棚），这条链路上哪些环节曾经是断的、为什么断、
> 现在怎么修怎么验。
>
> 权威排障手册另有其文：[desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)
> （症状 → 根因判定表）。本文只记录**本次排查的实证结论**与**两套 Python 运行时
> 的隔离约束**，二者不重复。
>
> 排查日期：2026-12-07。环境：Windows 10 19045 x64。

---

## 0. 一句话结论

**两个组件不能共用一个 Python 环境**（MCP 主版本冲突），**必须各用各的解释器**。
这是本次排查发现的唯一真实缺陷，已修复并加了回归用例守着。

其余六处问题是「路径指向不存在的目录」或「环境根本没装」，修完即可。

---

## 1. 唯一的设计约束：MCP 主版本冲突

| 组件 | 需要的 MCP 主版本 | 导入的符号 |
|---|---|---|
| `capsule-cinema` | mcp **1.x**（当前 1.28.1 / 1.30.0） | `mcp.server.fastmcp.FastMCP` |
| `rea-video` | mcp **2.x**（当前 2.3.0） | `mcp.server.MCPServer` |

mcp 2.x **删除了** `mcp.server.fastmcp` 模块，1.x 里**没有** `MCPServer`。实测：

```
mcp 1.28.1 → ImportError: cannot import name 'MCPServer' from 'mcp.server'
mcp 2.3.0  → ModuleNotFoundError: No module named 'mcp.server.fastmcp'
```

所以**同一份 site-packages 装不下两者**。次生问题：`pydantic_core` 等二进制扩展
只认一套，混装会在 import 阶段整体崩。

> 这条约束与 [portable-video-components PRD](./design/portable-video-components/PRD.md) §5
> 一致：「FFmpeg、Node、Python 是否共用，必须以依赖版本和真机测试为依据；默认允许
> 组件独立运行时，避免主应用升级造成组件回归」。本条就是那次真机测试的结论。

### 1.1 两套运行时的目录布局**不同**，不可互换

这是最容易踩的一处 —— 两者都是「Python 运行时」，但布局不一样：

| 运行时 | 类型 | 解释器位置 |
|---|---|---|
| `runtime/python/` | **独立便携解释器** | `runtime/python/python.exe`（在**目录根**） |
| `runtime/python-rea-video/` | **虚拟环境** | `runtime/python-rea-video/Scripts/python.exe`（在 `Scripts/` 下） |

POSIX 下分别是 `runtime/python/bin/python3` 与 `runtime/python-rea-video/bin/python`。

`utils/fix-green-capsule-cinema.ps1` 负责建好这两套运行时（它用便携解释器当基座
`uv venv`，而不是用组件自带的 `.venv` —— 后者是 Python 3.13，与便携运行时的 3.12
二进制扩展不兼容，会报 `cannot import name 'ArgsKwargs' from 'pydantic_core._pydantic_core'`）。

### 1.2 修复：受管清单按组件声明各自的解释器

`desktop/src/main/external-apps/managed-registry.ts` 里两个 manifest 的
`runtime.executable` 原本**都写** `runtime/python/python.exe`。这意味着受管注册表
给 rea-video 生成的条目会用共享解释器启动 —— 而共享解释器没有 mcp 2.x，
`from mcp.server import MCPServer` 必然失败。

**症状极不对称**：capsule 正常、rea-video 挂，报「MCP 服务启动失败」。
（受管条目的 `state` 仍是 `ready`，因为校验只检查文件存在，不检查能否 import。）

修复后：

```ts
// rea-video：虚拟环境，解释器在 Scripts/bin 下
executable: process.platform === "win32"
  ? "runtime/python-rea-video/Scripts/python.exe"
  : "runtime/python-rea-video/bin/python",

// capsule-cinema：独立便携解释器，python.exe 在目录根
executable: process.platform === "win32"
  ? "runtime/python/python.exe"
  : "runtime/python/bin/python3",
```

回归用例：`managed-registry.test.ts` 里的
`the two video components declare different interpreters` —— 断言两个 manifest 的
`runtime.executable` **不相等**，防止将来被改回共享解释器。

---

## 2. 其余六处问题的性质

除上面的设计缺陷外，其余都是「配置指向了不存在的目录」或「环境没装」：

| # | 问题 | 性质 | 处置 |
|---|---|---|---|
| 1 | `external-apps.json` 两条目指向 `C:\rea-video` / `C:\capsule-cinema` | 目录不存在 | 由 `fix-green-capsule-cinema.ps1` 重写到应用目录内部 |
| 2 | `rea-video` 没有 `.venv`（整个目录缺失） | 环境没装 | `uv venv --python 3.12` + `uv pip install -e ".[mcp]"` |
| 3 | WorkBuddy 的 rea-video / capsule-cinema / breakout 三条条目 | 命令与脚本路径都失效 | 指向真实 checkout 与各自 venv，并启用 |
| 4 | Claude Code 侧完全没有这两个 MCP | 未注册 | 注册进 `~/.claude.json` |
| 5 | 绿色版受管组件从未安装 | `components-data/` 全盘不存在 | 跑安装脚本 |
| 6 | `origin` 缺 `.git` 后缀；全局 `credential.helper` 指向已删除的 WorkBuddy PortableGit | 配置漂移 | 规范化 URL；清除失效 helper，回落到系统级 `manager` |

### 2.1 附带确认：cnb.cool 凭据可用

`~/.ssh/cnb.cool.txt` 里的 token **有效**：

```
带认证访问 https://cnb.cool/mengxa.com/rea-video.git/info/refs  → 200
匿名访问同一地址                                          → 401
```

即仓库为私有，凭据必需且可用。SSH 侧**没有** cnb.cool 的 Host 配置，走 HTTPS 更省事。

### 2.2 GCM 是什么

`credential.helper = manager` 里的 **GCM（Git Credential Manager）** 是 Git 的
凭据存储管家，本身既不是 PAT 也不是 cnb 特有的东西：Git 需要用户名/密码时向它索取，
它把结果存进 Windows 凭据管理器（`git:https://...` 条目）。

**GCM ≠ cnb 的 PAT**。准确说：GCM 是存放凭据的容器，PAT 是可能被存进去的内容。
走 SSH（`fork` 远程）则完全不经过 GCM。

---

## 3. 实测验收

| 检查 | 命令 | 结果 |
|---|---|---|
| rea-video 工具列表 | `probe_video / start_breakdown / get_job / …` | **19 个** ✅ |
| capsule-cinema 工具列表 | `check_environment / list_capsules / produce_capsule / …` | **15 个** ✅ |
| 受管条目就绪 | `registry.resolve()` | 两个均 `ready` ✅ |
| 端到端工具调用 | `manager.invoke()` 调 `capabilities` / `check_environment` | 均 `ok: true` ✅ |
| 受管注册表单测 | `node --test main/external-apps/managed-registry.test.ts` | 13/13 ✅ |
| 外部应用单测 | `node --test main/external-apps/*.test.ts` | 111/111 ✅ |
| 桌面端类型检查 | `tsc --noEmit`（`desktop/src`） | 通过 ✅ |
| 绿色版启动 | `utils\start-green.cmd` | 首屏 260 ms，到达登录界面 ✅ |

### 3.1 一个容易误判的现象：冷启动超时

首次经桌面端 manager 调 capsule-cinema 会报「MCP 服务启动失败」，但**第二次就正常**。

原因不是配置错误，是**冷启动超时**：共享便携解释器首次 import 整棵依赖树
（crewai / agno / pandas 等）超过了 20 秒的握手预算（`HANDSHAKE_TIMEOUT_MS`），
字节码缓存热起来后启动约 1 秒。

判据：手动跑一次 `runtime/python/python.exe <entry>` 预热后即可恢复。
排查时**先看是不是冷启动**，别急着改配置。

### 3.2 本机不需要的 MCP

- `openmontage`（`http://192.168.20.173:8900/mcp`）—— 内网地址，本机不可达；保持禁用。
- `wechat-clawbot-push`、`kali-mcp` —— 保持禁用，与本次链路无关。

---

## 4. 日常操作

```powershell
# 启动绿色版并跟随日志到首屏
utils\start-green.cmd -Tail

# 停止（释放打包产物的文件锁）
utils\stop-green.cmd
```

`start-green.ps1` 会在启动前做三件事：清掉 `ELECTRON_RUN_AS_NODE`（它会让 Electron
以纯 Node 模式静默退出）、检查两套运行时与 `external-apps.json` 是否就位、可选跟随
`data\logs\desktop\desktop.log`。它不构建、不安装组件、不改配置。

装 / 修组件用：

```powershell
powershell -NoProfile -File utils\fix-green-capsule-cinema.ps1 -SkipBuild -NoRun
```

---

## 5. 排查这类问题的通用顺序

1. **先确认目录存在**。`external-apps.json` 里的 `path` / `command` 指向的目录
   不存在，是这类问题里最高频的一种 —— 症状统一是「入口在，点了没用」。
2. **再看解释器有没有装、装的是哪一版**。目录在但 `.venv` 缺失同样表现为启动失败。
3. **最后才怀疑配置格式**。JSON 反斜杠没转义、`command` 写了裸名（GUI 应用继承的
   `PATH` 往往和交互式终端不同）也会导致同样的症状。
4. **区分「受管条目」与「手工条目」**。界面优先读 `external-apps.json` 的手工条目，
   手工条目缺失才回落到受管注册表 —— 两条路径指向的解释器可能不同。

完整判定表见 [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md) §0。

---

## 6. CI 上的两个红点：都不是本改动引入的

PR 的 CI 出现过两项失败，逐项核对后确认**都与本次改动无关**，其中一项已由
另一个 agent 独立修复：

| 失败项 | 判定 | 依据 |
|---|---|---|
| `Desktop compile`：`every PATH candidate is listed` | 存量 Windows 大小写断言，**已修** | §6.1 |
| `Desktop shell checks`：`终端进程组 SIGINT 不会中断独立进程组中的 ps 检查` | **偶发失败（flaky）** | §6.2 |

### 6.1 Windows 大小写断言（已修）

`tool-paths.ts` 的 `findAllOnPath` 用 `PATHEXT` 原样拼候选名，Windows 上是 `.EXE`
（大写），而测试 stub 落盘是小写 `ffmpeg.exe`。Windows 文件系统不区分大小写，
文件**找得到**，但返回的路径字符串带大写，与断言的小写不符。

**这是测试断言的问题，不是生产代码的 bug**：生产侧把候选路径直接交给 spawn，
Windows 下大小写不敏感，运行时行为正确。修法是让断言跟随文件系统忽略大小写 ——
Windows 上比较，其他平台保持原样：

```ts
const spell = (path: string) =>
  process.platform === "win32" ? path.toLowerCase() : path;
assert.deepEqual(
  onPath.map((candidate) => spell(candidate.path)),
  [spell(stub)],
  "every PATH entry for the tool is listed",
);
```

### 6.2 POSIX 进程组信号测试（偶发失败）

`dev-process.test.mjs` 里那个用例在 CI 的 Linux runner 上偶发失败，退出码 1、
stderr 报 `[dev] cleanup failed: ps exited SIGINT`。判定「与本次改动无关」的四条证据：

1. **代码未变**：该测试与其实现（`dev-process.mjs` / `dev-process.test.mjs`）和上一个
   **CI 全绿** 的 develop 提交完全相同，本次改动没有触碰任何 dev 文件。
2. **真实 Linux 下可复现绿**：在 WSL 里对同一个 develop 检出**连跑三次**，全部 20/20 通过。
3. **耗时相近**：绿点 run 里该用例 418 ms 通过，失败 run 里 405 ms 失败 —— 同量级，
   说明是信号投递时序竞态，在 runner 负载高时被触发，而非逻辑缺陷。
4. **同一 run 内相邻的同类用例全绿**（735 个 ✔ 对 1 个 ✖），指向偶发而非系统性。

结论：偶发失败，与改动无关。处理方式是**重跑 CI**，不必改代码；若反复出现，再
单独开 issue —— 该用例依赖 `spawn({detached: true})` 的进程组隔离，在共享 runner
上的信号投递时序不稳定。
