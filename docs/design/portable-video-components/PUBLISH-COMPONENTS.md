---
title: 视频组件发布到 CNB 私有仓库（上传 + 下载链路）
status: verified
created: 2026-12-06
updated: 2026-12-09
---

# 视频组件发布到 CNB 私有仓库

> 实测通过的完整链路。**不需要公开仓库**——私有仓库的附件用 Bearer token 就能下载。

## 0. 当前口径：全部分发产品汇总到**一个** Release（2026-12-09 起）

三类分发产品原本分散在三个 Release，各自的清单附件都叫 `manifest.json`。
现已合并到**同一个 Release**，靠**不同的附件名**区分：

| 产品 | 清单附件名 | schema | 附件内容 |
|---|---|---|---|
| 视频组件 | `manifest.json` | `octop-video-components/1` | rea-video / capsule-cinema ZIP |
| Remotion 渲染器 | `manifest-remotion.json` | `octop-desktop-video-components/1` | core.zip / browser.zip |
| Python runtime 分片 | `manifest-runtime.json` | `octop-desktop-runtime-parts/1` | runtime / deps-core / app / deps-* tar.gz |

- **分发仓**：`mengxa.com/octop-electron-deploy`（私有，唯一）
- **Release tag**：`dist-2026-12-09`（id `2130487216298311680`，13 个附件，约 979 MB）
- ⚠️ **客户端按「后端下发的完整 URL」取清单** → 附件名可自由取，**客户端代码不用改**；
  但后端三个 setting 与 `electron.vite.config.ts` 的构建期兜底 URL **必须同步改**。
- **发布/更新/校验脚本**（仓库根 `scripts/`）：
  - `publish-dist-release.py` —— 改写三份清单的 `urls` → 上传 → 回读校验
  - `update-dist-settings.py` —— 改远程后端三个 setting（默认预览，`--apply` 才写）
  - `verify-dist-release.py` —— 用**只读分发令牌**做端到端校验

详见 [`docs/distribution-single-release.md`](../../distribution-single-release.md)。

## 0.1 组件版本锁（唯一来源：`component-locks.json`，2026-12-27 收敛）

- 仓库根 `component-locks.json`（schema `octop-component-locks/1`）是受管组件 commit 锁的唯一来源，记录 `rea-video` / `capsule-cinema` 的 `version`（40 位小写 hex）与 `repository`。当前 `rea-video` = `f7257dc07ec2cbf7d280cb46392b95eca9e604b3`、`capsule-cinema` = `0183ca02900043371805f8d7e18f4f9aa898475f`。
- `desktop/src/main/external-apps/managed-registry.ts` 直接 import 该 JSON 派生 `version` / `repository` / `source`；本目录所有打包/发布/校验脚本都从同一文件读取并校验，**不允许再手改多处硬编码提交**。
- 关键校验点：
  - `scripts/build-exe.ps1`、`scripts/stage-capsule-runtime.ps1`：装配与随包运行时目录名/清单版本取自该文件；
  - `scripts/install-rea-video-extras.ps1`：extras 包版本默认取自该文件的 `rea-video` 锁；
  - `scripts/zip-video-components.ps1`：staging 版本目录名必须等于锁，否则直接失败（防止旧版本代码打进新版本号的包）；
  - `scripts/publish-video-components.ps1`、`scripts/publish-dist-release.py`、`scripts/verify-dist-release.py`：清单 `version` 与该文件不一致即失败；
  - `scripts/check-video-component-locks.py [--json] [--require-checkouts]`：仓库内一致性自检（`--require-checkouts` 要求本地 `<repo>/<id>` 检出 `HEAD`==锁，打包前必跑）。
- **当前状态（2026-12-27）**：锁里的 `capsule-cinema` 已更新到 `0183ca0`（新增 `capsule_params.video_engine` H3 映射），但 CNB Release `dist-2026-12-09` 上的 ZIP 与 `manifest.json` 仍为 `71bef73`——本次 MVP 有意不重打/重发约 450MB 组件包。只有真机需要走受管安装时才按本文件发布，发布后让 `verify-dist-release.py` 对齐 `component-locks.json`。

## 1. 凭据

`~/.cnb_token` 里存的是 `cnb:<token>` 形式：

```
cnb:ay0MJXIiX…
└──┬─┘ └──┬────┘
  用户名   密码（= OpenAPI 的 bearer token）
```

- **git 访问**：`https://cnb:<密码>@cnb.cool/<slug>.git`
  （用户名固定 `cnb`，密码是冒号**后面**那段）
- **OpenAPI**：`Authorization: Bearer <密码>` + `Accept: application/json`
  （缺 `Accept` 会返回 **406**）
- 客户端已实现 `readCnbToken()`：读 `~/.cnb_token`，取冒号后的部分

## 2. 上传（三步）

### 2.1 创建 Release

```
POST https://api.cnb.cool/<slug>/-/releases
Authorization: Bearer <token>
Accept: application/json
Content-Type: application/json

{ "tag_name": "<tag>", "target_commitish": "<commit sha>", "name": "...", "body": "..." }
```

> `target_commitish` **必填**，否则报 `target_commitish is required`。

### 2.2 取上传地址

```
POST https://api.cnb.cool/<slug>/-/releases/<release_id>/asset-upload-url
{ "asset_name": "<文件名>", "size": <字节数>, "overwrite": true }
```

返回 `upload_url`（预签名 PUT 地址）与 `verify_url`。

> 端点是 `asset-upload-url`，不是 `assets/upload-url`。
> `size` 必须与文件实际字节数**完全一致**，否则 PUT 返回 400。

### 2.3 上传并确认

```
PUT  <upload_url>          ← 预签名地址，不需要额外鉴权头
POST <verify_url>          ← 需要带 Authorization 头
```

## 3. 下载（客户端走这条）

```
GET https://api.cnb.cool/<slug>/-/releases/download/<tag>/<文件名>
Authorization: Bearer <token>
```

- ✅ `api.cnb.cool` + Bearer → **200，内容正确**
- ❌ `cnb.cool/<slug>/-/releases/download/<tag>/<file>`（公开直链形式）→ **404**
  （那个形式 302 到 CDN，只对**公开**仓库有效；带 token 也一样 400）

## 4. 实测记录（2026-12-06）

| 步骤 | 结果 |
|---|---|
| `git ls-remote https://cnb:<pass>@cnb.cool/mengxa.com/rea-video.git` | ✅ 返回 HEAD `90271b38…` |
| `POST /-/releases`（带 `target_commitish`） | ✅ id=`2129563289730740224` |
| `POST /-/releases/<id>/asset-upload-url` | ✅ 拿到 upload_url / verify_url |
| `PUT upload_url` | ✅ 200 |
| `POST verify_url` | ✅ 200 |
| `GET api.cnb.cool/.../download/components-test/test-comp.zip` + Bearer | ✅ 200，27 字节，内容正确 |
| `GET cnb.cool/.../download/components-test/test-comp.zip` 匿名 | ❌ 404 |
| **完整往返：上传 7.3MB 组件 ZIP → 下载 → SHA256 比对** | ✅ **SHA 完全匹配** |

### 踩坑记录

1. **`~/.cnb_token` 是 `cnb:<token>` 形式**：用户名 `cnb`，密码是冒号**后面**那段。
   把整串当密码 → 报 `Repository Not Found`；把整串当用户名 → 认证通过但要密码。
2. **OpenAPI 必须带 `Accept: application/json`**，否则 406。
3. **`target_commitish` 必填**，否则 `target_commitish is required`。
4. **上传端点是 `asset-upload-url`**（不是 `assets/upload-url`）。
5. **`size` 必须与文件实际字节数完全一致**，否则 PUT 返回 400。
6. **CNB 的 SSH 端口 22 在本机不可达**（443/80 通）→ 只能走 HTTPS + token。
   GitHub 的 SSH 正常，可作对照。
7. **PowerShell 脚本含中文必须存 UTF-8 with BOM**，否则 PowerShell 5.1 按 GBK 读，中文变乱码导致语法错误。
8. `Invoke-WebRequest` 传 `Accept` 头会触发进度条刷屏 → 加 `$ProgressPreference = "SilentlyContinue"`。

## 5. 完整工作流（可复现）

> ⚠️ **当前口径是「三类产品汇总到一个 Release」**，用 `scripts/publish-dist-release.py`。
> 下面的 `scripts/publish-video-components.ps1` 是**只发组件**的旧脚本，
> 仍可用于「只更新组件、不动其它两类」，但**不要**用它发 `components-v2` 之类的旧 tag。

```powershell
# 1. 导出组件 ZIP + 清单（组件变了才需要跑）
cd D:\Octop-electron
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -ExportVideoComponents

# 2. 发布到统一 Release（改写三份清单的 urls → 上传 → 回读校验）
python scripts/publish-dist-release.py --publish

# 2b. 只更新清单（ZIP 没变时不必重传）
python scripts/publish-dist-release.py --prepare-only   # 只生成清单
python scripts/publish-dist-release.py --publish-only    # 只上传

# 3. 后端配三个 setting（见 §6.4）
python scripts/update-dist-settings.py --apply

# 4. 端到端校验
python scripts/verify-dist-release.py

# 5. 客户端开发期兜底（后端不可用时）
#    OCTOP_DESKTOP_VIDEO_COMPONENTS_URL=https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json
#    OCTOP_DESKTOP_VIDEO_COMPONENTS_TOKEN=<token>   （缺省回退到 ~/.cnb_token）
```

### 5.0 只发组件（不走统一 Release 时）

```powershell
# ⚠️ 清单文件必须叫 manifest.json（客户端按这个名字取）。
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\publish-video-components.ps1 `
    -Slug "mengxa.com/octop-electron-deploy" -Tag "<tag>" -Replace `
    -Files "desktop\src\release\video-components-dist\rea-video-<sha>.zip", `
           "desktop\src\release\video-components-dist\capsule-cinema-<sha>.zip", `
           "desktop\src\release\video-components-dist\manifest.json"

# 只更新清单（ZIP 没变时不必重传）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\publish-video-components.ps1 `
    -Slug "mengxa.com/octop-electron-deploy" -Tag "<tag>" -UpdateOnly `
    -Files "desktop\src\release\video-components-dist\manifest.json"
```

### 5.1 清单里的 `urls` 必须填（2026-12-08 修）

打包阶段（`build-exe.ps1`）只写版本、大小和 SHA256，`urls` 留空——那时还不知道
Release 的 tag 和附件名。**发布环节必须补上**，否则客户端拿到的清单里每个分片
都没有下载地址，`resolvePartURLs()` 返回空数组，安装必然失败。

`publish-video-components.ps1` 会在上传前把清单里每个 part 的 `urls` 写成该 ZIP 的
Release 直链：

```
https://api.cnb.cool/<slug>/-/releases/download/<tag>/<组件 id>-<版本>.zip
```

写全 URL 而不是相对文件名：清单可能被镜像到别的目录，相对路径会指错地方。
写回时用 **UTF-8 无 BOM**（打包阶段 `Set-Content -Encoding utf8` 会带 BOM，
不剥掉的话 `ConvertFrom-Json` 直接报「无效的 JSON 基元」）。

> ⚠️ `-Files` 里的清单文件名必须是 `manifest.json`，不能是 `release-manifest.json`
> ——客户端按 `manifest.json` 这个附件名取清单。

## 6. 决策：使用 CNB 私有仓库（已定，2026-12-06）

### 6.1 速度对比（本机实测，单连接）

| 渠道 | 速度 | 备注 |
|---|---|---|
| `api.cnb.cool`（CNB 附件） | **4.93 MB/s**（16.9MB / 3.44s） | 302 跳 `asset.cnb.cool` CDN |
| `dw.mengxa.com` | **0.34 MB/s**（10MB / 29.7s） | nginx 自建 |

CNB 约快 **14 倍**，且**支持 Range**（实测 `Accept-Ranges: bytes`，
`Range: bytes=0-1023` 返回 `206 Partial Content` + 正确 `Content-Range`）——
客户端的并行分块下载机制可以完整复用。

### 6.2 CNB 侧需要配合的事项

| # | 事项 | 说明 |
|---|---|---|
| 1 | **组件 Release 附件** | 统一发到 `mengxa.com/octop-electron-deploy`，一个 Release 装两个组件 ZIP |
| 2 | **清单作为 Release 附件** | 文件名 `manifest.json`，客户端用 `/-/releases/download/<tag>/manifest.json` 读 |
| 3 | **访问令牌要有 `repo-release:rw`** | 私有仓库的附件下载必须带 Bearer token |
| 4 | **token 的下发方式** | ✅ 已实现服务端下发，见 §6.4；运维在后端配置三个 setting 即可 |

**清单 URL 的坑（实测）**：

| URL | 结果 |
|---|---|
| `https://api.cnb.cool/<slug>/-/releases/download/<tag>/manifest.json` | ✅ 200 |
| `https://api.cnb.cool/<slug>/-/git/raw/main/manifest.json` | ❌ 404（main 分支里没有清单） |

**清单走 Release 附件，不走 `/-/git/raw/`**——main 分支是源码，附件才是发布产物。

### 6.3 体积与分片建议

| 组件 | 总计 | 代码 | Python 运行时 |
|---|---|---|---|
| rea-video | 386 MB | 2 MB | 383 MB |
| capsule-cinema | 1,232 MB | 31 MB | 1,201 MB |
| **合计** | **1,618 MB** | 33 MB | 1,584 MB |

单个附件最大 1,232MB，在 CNB 的 5GB 限制内，但**建议拆成两个 part**：

| part | 内容 | 目标 |
|---|---|---|
| `<id>-code` | 组件代码 | `components/<id>/<sha>/` |
| `<id>-python` | 该组件的 Python 运行时 | `components/<id>/<sha>/python/` |

拆分理由：运行时占 98% 体积，两块可独立并行下载、独立重试；代码部分小且几乎不变，
命中缓存后通常只需更新运行时。

### 6.4 token 的下发（✅ 已实现：服务端下发）

采用「登录后从后端换取」方案。后端已有登录态与模型配置下发
（`fetchRuntimeModelEnv`），组件凭据走的是同一条链路：**token 只从后端流向
本地 shell，不进浏览器、不打进安装包**。这样运维改一处配置就能让整个
客户端机群切换仓库或轮换 token，无需重新构建。

**运维要在后端配三个 setting**（2026-12-07：新增 Remotion 渲染器一份）：

| setting key | 值 |
|---|---|
| `component_download_manifest_url` | `https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json` |
| `remotion_download_manifest_url` | `https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-remotion.json` |
| `runtime_download_manifest_url` | `https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-runtime.json` |
| `component_download_token` | CNB 访问令牌的密码部分（冒号后那段） |

> **分发仓库只有一个**：`mengxa.com/octop-electron-deploy`（私有）。
> 组件包、Remotion 运行时、三份清单都在这个仓库里，
> **同一个 Release（`dist-2026-12-09`）、不同附件名**。
>
> ⚠️ **`dw.mengxa.com` 已冻结（2026-12-08）**，不再作为分发通道。
> 那个站上放的是 Remotion 渲染器清单（schema `octop-desktop-video-components/1`，
> core + browser），**不是** rea-video / capsule-cinema 的组件清单，
> 两者不能互换。组件清单只走 `api.cnb.cool` 的私有仓库 Release 附件。
> 仓库是私有的，网页匿名访问返回 404——这是设计如此，客户端用专用 token 下载。
> ⚠️ 不要用 `mengxa.com/rea-video`——那是组件**源码**仓库，不放分发产物，
> 而且下载专用令牌对它没有权限。
>
> ⚠️ **但 `dw.mengxa.com` 上的文件本身仍可访问（实测 200）**，
> 是 Remotion 与 runtime 产物的**取货源**——重建产物时从那里拉，
> 再发布进 CNB Release。**不是**客户端的分发通道。

**三份清单、十个产物附件（都已实测下载通过）**：

| 清单附件名 | schema | 产物附件 |
|---|---|---|
| `manifest.json` | `octop-video-components/1` | rea-video 154.6MB + capsule-cinema 454.1MB |
| `manifest-remotion.json` | `octop-desktop-video-components/1` | core 104.7MB + browser 120.1MB（`remotion-runtime-v1`） |
| `manifest-runtime.json` | `octop-desktop-runtime-parts/1` | runtime 20.7MB + deps-core 87.3MB + app 21.6MB + deps-google/boto/lark |

三份清单都在**同一个 Release**（`dist-2026-12-09`）里，按附件名区分，
用同一 token 下载。

**下发链路**（无需前端改动业务逻辑）：

```
前端 installManaged(id, getAuthToken())
  → preload 透传 token 给 IPC
  → 主进程 fetchComponentDownloadConfig(backendBase, token)
        GET /api/providers/component-download  (Bearer 登录 token)
        ← { manifest_url, remotion_manifest_url, token }
  → componentInstaller.configure({ manifestURL, token })  覆盖构建期配置
  → componentInstaller.install(id, expected)  用实时配置下载

# Remotion 渲染器（另一条链路，install 时同样拉一次下发）
前端 environment_install payload.token
  → VideoEnvironmentManager.applyServerCoordinates(token)
  → 同一个接口 ← remotion_manifest_url
  → configureManifest({ manifestURL, token })
  → startInstall() 拉清单 + 下载 core/browser（token 附到每个 part 请求）
```

**失败回退**：后端没配 URL / 无 providers 权限 / 网络不通时，接口返回 null，
安装器保留构建期配置（`VIDEO_COMPONENTS_URL` + 环境变量 / `~/.cnb_token`），
不影响本机开发。

**涉及文件**：

| 层 | 文件 |
|---|---|
| 后端接口 | `src/octop/api/routers/providers.py`（`get_component_download_config`） |
| 客户端读取 | `desktop/src/main/external-apps/component-download.ts` |
| 运行时覆盖 | `component-installer.ts` 的 `configure()` |
| IPC 接线 | `desktop/src/main/index.ts`、`preload/index.ts`、`desktopBridge.ts`、`ManagedComponentInstall.tsx` |

**不建议随包内置 token**（方案 B）：泄露即被滥用；内网环境变量（方案 C）
只作开发期回退保留。

### 6.5 集中 vs 各自发布（已定：集中）

组件 ZIP 放在**组件各自的源码仓库**里（`mengxa.com/rea-video`、`mengxa.com/capsule-cinema`），
还是集中到一个**分发仓库**？

| 方案 | 优点 | 代价 |
|---|---|---|
| A. 各组件仓库各发一份 | 组件自发布，版本天然对齐仓库 tag | 客户端要知道两个清单地址；组件仓库的 Release 会被组件制品占用 |
| B. 集中到一个仓库 | 客户端只读一个清单 | 需要一个专门的仓库（可以是私有的） |

**已定 B**：仓库 = `mengxa.com/octop-electron-deploy`（私有）。
组件**源码**仍在各自仓库，**分发产物**（ZIP + 清单）只进这一个仓库。
清单地址形如：

```
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json
```

> ⚠️ 2026-12-07 修正：早先误把产物发到 `mengxa.com/rea-video`（组件源码仓库），
> 而下载专用令牌对该仓库**没有权限**（403 `repo-code:r` 缺失），
> 且该仓库的 main 分支里没有清单。统一到 deploy 库后全部实测通过。

## 7. 客户端已支持的部分

| 能力 | 位置 |
|---|---|
| 读 `~/.cnb_token` | `external-apps/component-installer.ts` 的 `readCnbToken()` |
| 清单请求带 Bearer | `fetchManifestText(url, network, headers)` |
| 分片下载带 Bearer | `ComponentPart.headers` → `downloadSingle` / `downloadRange` |
| 相对 URL 对多镜像解析 | `resolvePartURLs()` |
| 服务端下发凭据（登录后） | `fetchComponentDownloadConfig()` → `installer.configure()`，见 §6.4 |
| 运行时覆盖清单/token | `component-installer.ts` 的 `configure()` |

**回退链**（优先级从高到低）：

1. 后端下发：`/api/providers/component-download`（登录后，运维配置）
2. 环境变量：`OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` / `OCTOP_DESKTOP_VIDEO_COMPONENTS_TOKEN`
   （Remotion 渲染器用 `OCTOP_DESKTOP_REMOTION_COMPONENTS_URL`）
3. 构建期：`VIDEO_COMPONENTS_URL` / `REMOTION_COMPONENTS_URL` + `~/.cnb_token`（仅本机开发）

**发布前仍需人工做**：把正式 ZIP 上传到 deploy 库的 Release、把清单作为附件传上去
（文件名 `manifest.json`）、在后端设置上面三个 setting。这三项是运维动作，非代码。

## 8. 清理

**2026-12-09 已清理完毕** —— 该仓现在只剩一个 Release：

| 旧 tag | 状态 |
|---|---|
| `component-dist-test-20261206`（测试） | 已删除 |
| `components-v2`（组件） | 已删除 |
| `video-components-1.4.4`（Remotion） | 已删除 |
| `runtime-shards-1.4.0`（runtime 分片） | 已删除 |
| **`dist-2026-12-09`** | ✅ **当前唯一**（13 个附件，约 979 MB） |

> ⚠️ **删 Release 的顺序**：先确认线上 setting 已指向新 tag，再删旧的。
> 反过来做 → 仍指向旧 tag 的客户端会拉不到清单。
