---
title: Python runtime 分片的分发契约与当前状态
status: verified
created: 2026-12-07
updated: 2026-12-09
---

# Python runtime 分片：分发契约与当前状态

> **本文记录分片的实际契约与当前发布状态**（原「迁移到 CNB 的 bot 交接说明」已完成并归档，
> 结论全部并入本文）。分发口径的权威文档是
> [`docs/distribution-single-release.md`](../../distribution-single-release.md)。

## 0. 当前状态（2026-12-09 实测）

| 项 | 值 |
|---|---|
| 分发仓 | `mengxa.com/octop-electron-deploy`（私有，唯一） |
| Release | `dist-2026-12-09`（id `2130487216298311680`）—— **三类产品合并在这一个 Release** |
| 清单附件名 | `manifest-runtime.json` |
| 清单 schema | `octop-desktop-runtime-parts/1` |
| 分片数 | 6（3 个 required + 3 个 optional） |

**下载地址**：

```
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-runtime.json
```

私有仓库 → **必须带 Bearer token**（客户端拿后端下发的 `component_download_token`）。

## 1. 分片清单

schema `octop-desktop-runtime-parts/1`，version `1.4.0`，platform `windows-amd64`，
python `3.12.12`，pbsTag `20251209`。

| part | 大小 | target | append | required | 说明 |
|---|---|---|---|---|---|
| `runtime` | 20.7 MB | `""`（根） | false | ✅ | Python 运行时核心 |
| `deps-core` | 87.3 MB | `packages` | false | ✅ | 核心依赖 |
| `app` | 21.6 MB | `packages` | **true** | ✅ | Octop 应用 + 前端 |
| `deps-google` | 0.5 MB | `packages` | true | ❌ | 可选，按需装 |
| `deps-boto` | 13.4 MB | `packages` | true | ❌ | 可选 |
| `deps-lark` | 2.5 MB | `packages` | true | ❌ | 可选 |

- 全部 `format: "tar.gz"`。
- ⚠️ **`append: true` 的 part 写同一个 `packages` 目录** →
  解包器**不能**清空目标目录（`unpackPart` 已按 `part.append` 区分）。
- ⚠️ 清单里**没有** `deps-tencent`（线上存在一个 62 字节的空 gzip，不发布）。

## 2. 客户端怎么用

```
后端 GET /api/providers/component-download
  → { runtime_manifest_url, token }
→ 桌面壳 runtime/manager.ts：configure({ manifestURL, token })
→ 拉清单 → Range 并行分块下载 → sha256 校验 → tar 解包
```

关键实现位置：

| 层 | 文件 | 要点 |
|---|---|---|
| 后端 | `src/octop/api/routers/providers.py` | `RUNTIME_MANIFEST_URL_SETTINGS_KEY` + `runtime_manifest_url` 字段 |
| 桌面 | `main/external-apps/component-download.ts` | 解析 `runtime_manifest_url` |
| 桌面 | `main/runtime/manager.ts` | `configure()` / `authHeaders()`；清单请求与**每个分片请求**都带 Bearer |
| 桌面 | `main/video/download.ts` | `extractArchive()` 按 `part.format` 分流：`zip` → AdmZip，**`tar.gz` → tar** |
| 桌面 | `main/package.json` | `tar` 从传递依赖升为**直接依赖** `^7.5.22` |
| 前端 | `dashboard/src/api/runtimeDeps.ts` | `installRuntimePart(part, token?)` 带登录 token |

### 2.1 两个必须记住的实现坑

1. **必须支持 tar.gz**：原解包器只支持 ZIP（`AdmZip`），而分片是 `.tar.gz`。
   光加 token 还解不开。
2. **token 要出现在两个地方**：清单请求 + 每个分片请求。少一处 → 401。

### 2.2 `tar` 依赖为什么要升成直接依赖

`tar` v7.5.22 之前是 `electron-builder` 的**传递依赖**。本仓库
`pnpm-workspace.yaml` 设 `nodeLinker: hoisted` + `hoistPattern: "*"`，
所以运行时能 `require("tar")`——但**这依赖运气**，pnpm 升级可能让它消失。

## 3. 产物从哪来

⚠️ **不必重建**：服务器上完整存在，`https://dw.mengxa.com` 实测仍返回 200。

```
ssh ocdev.aixifs.com
/opt/dw.mengxa.com/runtime-shards/1.4.0/windows-amd64/
    runtime.tar.gz  deps-core.tar.gz  app.tar.gz
    deps-google.tar.gz  deps-boto.tar.gz  deps-lark.tar.gz
    deps-tencent.tar.gz   ← 62 字节空包，不在清单里，不发布
    manifest.json
```

→ 下载 → 逐个校验 SHA256 与清单一致 → 改写 `urls` → 发布进统一 Release。

**`dw.mengxa.com` 是取货源，不是客户端的分发通道**（分发只走 CNB 私有仓）。

## 4. 后端 setting

```sql
INSERT OR REPLACE INTO settings(key, value) VALUES(
  'runtime_download_manifest_url',
  'https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-runtime.json'
);
```

令牌复用已有的 `component_download_token`，**不需要新增**。

更新用 `scripts/update-dist-settings.py`（默认预览，`--apply` 才写）。

## 5. 令牌权限边界

> 明文令牌**不写进文档**——CNB 令牌会轮换/过期，写死的值第二天可能就是废值。
> 这里只记令牌名、位置、权限；查值看 `~/.ssh/.cnb_token`（多段三行，按令牌名定位段）。

| 令牌（按名引用） | 位置 | 权限 |
|---|---|---|
| `octop-deploy-key` | `~/.ssh/.cnb_token` 第 2 段 | **只能读** deploy 库的 Release 附件；对未授权仓库 `403 errcode=10024 resource does not match` |
| `octop-electron-three-git-repo-npc-start` | `~/.ssh/.cnb_token` 第 1 段 | 仓库读写 + `repo-pr`；⚠️ **无 Release scope**（实测 2026-12-09） |
| 发布用令牌（`cnb:<token>` 一行） | `~/.cnb_token`（= `~/.git-credentials` 的 cnb.cool 行，**同一把**） | main+deploy 仓 Release 读写 200；**无** `repo-cnb-history:r` |

**客户端下发给用户的是 `octop-deploy-key`**（下载专用、只读）。

## 6. 常见坑

| 现象 | 原因 | 处理 |
|---|---|---|
| 401 Unauthorized | 没带 Bearer | token 必须同时出现在**清单请求**和**每个分片请求**上 |
| 解包后目录多一层 | `stripRoot` 与 tar 的 `strip` 不匹配 | manifest 里 `stripRoot` 与 zip 分支语义一致，tar 分支用 `strip: 1` |
| `deps-core` 装完 `app` 覆盖了它 | `append` 没生效 | `unpackPart` 按 `part.append` 决定是否清空目录，**不要改** |
| `Cannot find module 'tar'` | worktree 没有 node_modules | 建 junction（见 `session-handoff-2026-12-09-video-relay-agent.md` §6.2） |
| pytest 全部 ERROR | `.pytest-tmp` 目录累积触发本机批量删除保护 | `find .pytest-tmp -mindepth 1 -maxdepth 1 -exec rm -rf {} +` |

## 7. 已验证（2026-12-09）

- ✅ 6 个分片的 **CNB 记录 `hash_value` == 本地文件 SHA256**（逐个一致）
- ✅ 清单线上可下载，schema 正确，`urls` 指向新 tag
- ✅ 全部 6 个分片 `Range: bytes=0-1048575` → **HTTP 206**（并行分块下载可用）

## 相关文档

- [distribution-single-release.md](../../distribution-single-release.md) —— **分发口径权威文档**
- [PUBLISH-COMPONENTS.md](./PUBLISH-COMPONENTS.md) —— 上传 + 下载链路
- [desktop-component-download-post-deploy-check.md](../../desktop-component-download-post-deploy-check.md) —— 部署后复核方法
