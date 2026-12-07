---
title: Python runtime 分片切到 CNB 私有仓库（鉴权 + tar.gz 解包）
status: ready-for-review
created: 2026-12-07
---

# Python runtime 分片切到 CNB 私有仓库

> 本文档是**给执行 bot 的交接说明**。所有事实均在 2026-12-07 实测确认，
> 请勿重新猜测或改动已定决策。

## 0. 任务边界（只做这些，不要扩大）

本任务只解决一件事：**让桌面壳能从 CNB 私有仓库下载并安装 Python runtime 分片**。

已完成的改动在 `feature/runtime-cnb-auth` 分支上（见 §2）。
**bot 的任务是：验证 → 合并到 develop**，不是重新实现。

若发现实现有 bug，**修 bug 并补测试**，不要重构架构、不要改分发仓库方案。

## 1. 背景与已定决策

### 1.1 为什么必须做

`dw.mengxa.com` **已完全不可达**（实测 `URLError`，不是 404），
所以 runtime 分片安装路径当前是**坏的**。分片必须搬到 CNB。

### 1.2 唯一分发仓库

**只有一个分发仓库：`mengxa.com/octop-electron-deploy`（私有）**。

- 组件包：`components-v2` Release
- Remotion 渲染器：`video-components-1.4.4` Release
- **Python runtime 分片：`runtime-shards-1.4.0` Release**

⚠️ **不要用 `mengxa.com/rea-video`**——那是组件**源码**仓库，不放分发产物，
且下载专用令牌对它没有权限（403 `repo-code:r` 缺失）。

### 1.3 令牌权限边界（实测，勿搞混）

| 令牌 | 位置 | 权限 |
|---|---|---|
| `octop-deploy-key` `7OQjhTVc1533rOu5wk68L6Oa1wB` | `~/.ssh/cnb.cool.txt` 第 2 段 | **只能读** deploy 库的 Release 附件 |
| `npc-start` `9UbypkBDL81d39eUU1CzPFhfZsM` | `~/.ssh/cnb.cool.txt` 第 1 段 | deploy 库读写（含 `repo-code:r`） |
| `~/.cnb_token` `ay0MJXIiUYf10894X9rjqNba6fD` | `~/.cnb_token`（`cnb:<token>` 一整行） | 也能读写 deploy 库 |

**客户端下发给用户的令牌是 `7OQjhTVc1533rOu5wk68L6Oa1wB`**（下载专用）。
另外两个是运维/发布用令牌，**不要写进代码或配置**。

### 1.4 已定方案（1-A + 2-A + 3-A）

| 决策 | 选择 | 落地方式 |
|---|---|---|
| 1-A | 后端加**第三个 setting** | `runtime_download_manifest_url` |
| 2-A | **复用** `component_download_token` | 同仓库同令牌，不再单配 |
| 3-A | **IPC 传登录 token** | dashboard → preload → 主进程 → 主进程向服务端换凭据 |

### 1.5 架构角色（别搞混）

```
后端（远程 ocbot.aixifs.com/videogen）
  只存 + 下发三个坐标：manifest_url / remotion_manifest_url / runtime_manifest_url + token
  ❌ 零下载逻辑、零解包、零存储

桌面客户端（GUI）
  每次安装前向远程后端 GET /api/providers/component-download
  → 拿坐标 → 拉清单 → Range 分块下载 → sha256 校验 → 解包
```

**桌面端本地数据库不存这三个坐标**，它们只在远程后端的库里。

## 2. 已完成的改动（分支 `feature/runtime-cnb-auth`）

| 层 | 文件 | 改动 |
|---|---|---|
| dashboard | `src/api/runtimeDeps.ts` | `installRuntimePart(part, token?)` 带登录 token |
| dashboard | `src/api/request.ts` | 调 `installRuntimePart(part, getAuthToken())` |
| dashboard | `src/api/request.runtimeParts.test.ts` | 断言 token 真的传到了 shell |
| 后端 | `src/octop/api/routers/providers.py` | 加 `RUNTIME_MANIFEST_URL_SETTINGS_KEY` + `runtime_manifest_url` 字段 |
| 后端 | `tests/integration/test_component_download_api.py` | 6 个用例（含「只配 runtime 清单」） |
| 桌面 | `main/external-apps/component-download.ts` | 解析 `runtime_manifest_url` |
| 桌面 | `main/runtime/manager.ts` | 加 `token` 选项、`configure()`、`authHeaders()`；清单请求与每个分片请求都带 Bearer |
| 桌面 | `main/runtime/types.ts` | `RuntimePart` 加 `headers` |
| 桌面 | `main/video/download.ts` | `extractArchive()` 按 `part.format` 分流：`zip` → AdmZip，**`tar.gz` → tar 包** |
| 桌面 | `main/package.json` | `tar` 从传递依赖升为**直接依赖** `^7.5.22` |
| 桌面 | `electron.vite.config.ts` | `RUNTIME_MANIFEST_URL` 默认值 → CNB 的 `runtime-shards-1.4.0/manifest.json` |
| 桌面 | `main/index.ts` | runtime IPC handler 收 token → 拉服务端坐标 → `configure()` |

### 2.1 为什么必须加 tar.gz 支持

**这是比鉴权更大的阻碍**：原来的解包器 `extractArchive()` **只支持 ZIP**（`AdmZip`），
而 runtime 附件是 `.tar.gz`。光加 token 还解不开。

### 2.2 tar 依赖的坑

`tar` v7.5.22 之前是 `electron-builder` 的**传递依赖**。
本仓库 `pnpm-workspace.yaml` 设了 `nodeLinker: hoisted` + `hoistPattern: "*"`，
所以运行时能 `require("tar")`——但这**依赖运气**，pnpm 升级可能让它消失。
已加进 `package.json` 的 `dependencies` 变成直接依赖。

## 3. 实测数据（bot 可直接复验，不必重新探索）

### 3.1 runtime 清单

`https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/runtime-shards-1.4.0/manifest.json`

- schema `octop-desktop-runtime-parts/1`，version `1.4.0`，platform `windows-amd64`
- 6 个 part，全部 `format: "tar.gz"`：

| part | 大小 | target | append | required |
|---|---|---|---|---|
| runtime | 21,723,906 | `""`（根） | false | ✅ |
| deps-core | 91,549,689 | `packages` | false | ✅ |
| app | 22,661,774 | `packages` | **true** | ✅ |
| deps-google | 529,059 | `packages` | true | ❌ |
| deps-boto | 14,031,052 | `packages` | true | ❌ |
| deps-lark | 2,607,242 | `packages` | true | ❌ |

⚠️ **注意 `append: true`**——多个 part 写同一个 `packages` 目录，
解包器**不能**清空目标目录（`unpackPart` 已按 `part.append` 区分）。

### 3.2 下载与解包实测

- Bearer 访问附件 → **200**，匿名 → **401**
- `Range: bytes=0-1023` → **206** + 正确 `Content-Range`（并行分块可用）
- gzip 魔数 `1f8b` 正确
- `cnb-rt-runtime.tar.gz` 内部顶层是 `runtime/`（对应 manifest 的 `target: ""`）

### 3.3 线上后端现状

- 远程后端 `https://ocbot.aixifs.com/videogen`（PID 926712，库 `/opt/octop-data/octop.db`）
- **已配**：`component_download_manifest_url` / `remotion_download_manifest_url` / `component_download_token`
- **待配**：`runtime_download_manifest_url`（运维动作，见 §6）

## 4. bot 的执行步骤

### 步骤 1：拉分支并验证

```bash
git fetch origin feature/runtime-cnb-auth
git checkout feature/runtime-cnb-auth
```

**注意**：本仓库的 `origin` 是 CNB 镜像，`github` 是主干源。

### 步骤 2：本地编译验证（必须全绿）

按 `AGENTS.md` §1 的**本地验证表**，只跑最小的冒烟检查：

```bash
# 后端
make format && make lint && make typecheck
uv run pytest tests/integration/test_component_download_api.py -q   # 单文件，6 个用例

# dashboard
cd dashboard && npx tsc -b
npx vitest run src/api/request.runtimeParts.test.ts

# 桌面端
cd desktop/src && ./node_modules/.bin/tsc --noEmit
node --experimental-strip-types --import ./scripts/register-extensionless-ts.mjs --test \
  "main/runtime/manager.test.ts" "main/video/download.test.ts" \
  "main/external-apps/component-download.test.ts" "main/external-apps/component-installer.test.ts" \
  "main/video/environment.test.ts"
```

> ⚠️ **本地不跑全量测试**（AGENTS.md §1 + `AGENTS.md` 的本地验证规则）。
> 全量测试由 CI 负责。仓库的 pre-commit 钩子在 `SKIP_TESTS=1` 时跳过 `make test-smoke`。

> ⚠️ **worktree 里没有 node_modules**。本机做法是建 junction：
> ```powershell
> New-Item -ItemType Junction -Path "<worktree>\desktop\src\node_modules" -Target "D:\Octop-electron\desktop\src\node_modules"
> New-Item -ItemType Junction -Path "<worktree>\dashboard\node_modules" -Target "D:\Octop-electron\dashboard\node_modules"
> ```

### 步骤 3：合并到 develop

```bash
git fetch origin develop
git checkout develop
git merge --ff-only origin/develop        # 先确认没有分叉
git merge --no-ff feature/runtime-cnb-auth -m "feat(runtime): Python 分片切到 CNB 私有仓库（鉴权 + tar.gz 解包）"
```

⚠️ **不要 force push**。若 `develop` 已被别人推进，用 `git merge`（不是 reset）解决。

### 步骤 4：推送并回报

```bash
git push origin develop
git log origin/develop -3
```

**完成的定义 = 改动在远端分支可见**。
回报必须包含：**commit hash + push 完整输出 + `git log origin/develop`**。

## 5. 提交要求（AGENTS.md §10）

- 一个逻辑变更 = 一个 commit，message 用中文说明「做了什么、为什么」
- 不夹带无关改动
- pre-commit 钩子会跑 format + lint + typecheck，**不要 `--no-verify`**

## 6. 运维动作（**不是代码，bot 不需要做，但要写进回报**）

合并后，运维要在远程后端补一个 setting：

```sql
-- 在 /opt/octop-data/octop.db 执行
INSERT INTO settings(key, value) VALUES(
  'runtime_download_manifest_url',
  'https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/runtime-shards-1.4.0/manifest.json'
) ON CONFLICT(key) DO UPDATE SET value = excluded.value;
```

令牌复用已有的 `component_download_token`，**不需要新增**。

## 7. 已知未做的事（不要顺手改）

- **Python runtime 的 Python 依赖分片**仍在 deploy 库同一个 Release 里，
  `runtime/manager.ts` 的鉴权已加，**这一项已完成**。
- `RUNTIME_MANIFEST_URL` 的**构建期兜底**已切到 CNB；
  运行时优先用服务端下发的坐标。
- 旧测试 Release `component-dist-test-20261206` 的清理是运维动作，不在本任务范围。

## 8. 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| `git push` 报 `non-fast-forward` | CNB 侧有别人的提交 | `git fetch` + `git merge`，**绝不 force push** |
| `Cannot find module 'tar'` | worktree 没有 node_modules | 建 junction（步骤 2） |
| 解包后目录多一层 | `stripRoot` 与 tar 的 `strip` 不匹配 | manifest 里 `stripRoot` 与 zip 分支语义一致，tar 分支用 `strip: 1` |
| `deps-core` 装完 `app` 覆盖了它 | `append` 没生效 | `unpackPart` 按 `part.append` 决定是否清空目录，**不要改** |
| 401 Unauthorized | 没带 Bearer | token 必须同时出现在**清单请求**和**每个分片请求**上 |
| pytest 全部 ERROR | `.pytest-tmp` 目录累积触发本机批量删除保护 | `find .pytest-tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} +` |

## 相关文档

- [PUBLISH-COMPONENTS.md](./PUBLISH-COMPONENTS.md) —— 组件分发与 token 下发全流程
- [desktop-component-download-post-deploy-check.md](../../desktop-component-download-post-deploy-check.md) —— 部署后复核方法
