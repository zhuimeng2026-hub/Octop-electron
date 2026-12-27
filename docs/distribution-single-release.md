---
title: 分发产物汇总到单一 CNB Release
status: verified
created: 2026-12-09
updated: 2026-12-09 10:55
---

# 分发产物汇总到单一 CNB Release

> **本文件是当前分发口径的权威文档。**
> 旧的三 Release 口径（`components-v2` / `video-components-1.4.4` / `runtime-shards-1.4.0`）
> 已于 2026-12-09 全部废弃 —— 三个 Release 均已删除。

> **给接手者**：接手本任务先读完本文件，不要重新分析。
> §2.1 是哈希基准，§7 是实测结论，**§9 是踩过的坑**（含真实发生过的事故与自检命令）。

## 0. 一句话现状

三类分发产品（视频组件 / Remotion 渲染器 / Python runtime 分片）合并到**同一个** CNB Release，
三份清单用**不同附件名**区分。后端三个 setting 与客户端构建期兜底 URL 均已同步。

| 项 | 值 |
|---|---|
| 分发仓 | `mengxa.com/octop-electron-deploy`（私有，唯一） |
| Release tag | `dist-2026-12-09` |
| Release id | `2130487216298311680` |
| 附件数 | **13** 个，合计约 **979 MB** |
| 发布时刻 | 2026-12-09 10:21（全部上传 + 回读校验通过） |

> ⚠️ **当前状态（2026-12-27）**：仓库根 `component-locks.json` 中 `capsule-cinema` 已指向 `0183ca0`，但本 Release 上的组件 ZIP 与 `manifest.json` 仍是上次发布的 `capsule-cinema-71bef73`。本次 MVP 未重打/重发组件包（按需再发；发布时 `publish-dist-release.py` / `verify-dist-release.py` 会校验清单 version == `component-locks.json`，不再读取已删除的 TS 内硬编码）。

## 1. 为什么能合并到一张 Release

### 1.1 客户端按「URL」取清单，不认「哪个 Release」

三条链路取清单的方式完全一致 —— 拿一个**完整 URL**去 GET：

```
后端 GET /api/providers/component-download
  → { manifest_url, remotion_manifest_url, runtime_manifest_url, token }
  → 桌面壳 componentInstaller.configure({ manifestURL, token })
```

`src/octop/api/routers/providers.py` 的 `get_component_download_config()`
把三个 setting 原样下发；桌面端 `desktop/src/main/external-apps/component-installer.ts`
的 `configure()` 直接覆盖构建期配置。

→ **清单在哪个 Release、叫什么附件名，客户端一概不关心。**
所以合并 Release **不需要改任何客户端逻辑**，只要后端下发的 URL 改对。

### 1.2 三份清单原本同名 —— 这才是合并要解决的真问题

| 产品 | 原 Release | 原清单附件名 |
|---|---|---|
| 视频组件 | `components-v2` | `manifest.json` |
| Remotion 渲染器 | `video-components-1.4.4` | `manifest.json` |
| Python runtime 分片 | `runtime-shards-1.4.0` | `manifest.json` |

同名意味着：**一个 Release 里放不下三份都叫 `manifest.json` 的附件**（CNB 按附件名索引）。
解决方式 = **按用途分名**：

| 产品 | 新清单附件名 |
|---|---|
| 视频组件 | `manifest.json` |
| Remotion 渲染器 | `manifest-remotion.json` |
| Python runtime 分片 | `manifest-runtime.json` |

组件那份保留 `manifest.json`（向后兼容，旧的 URL 语义最接近）。

### 1.3 三份清单的结构不同（但互不干扰）

| 产品 | schema | 顶层键 |
|---|---|---|
| 视频组件 | `octop-video-components/1` | `components[]`，每个 component 自带 `parts[]` |
| Remotion 渲染器 | `octop-desktop-video-components/1` | `parts[]` |
| Python runtime 分片 | `octop-desktop-runtime-parts/1` | `parts[]` |

三份清单由**三个不同的解析器**分别消费，互不通用也不需要通用：

- 组件 → `parseComponentCatalog()`（`component-installer.ts`），要求
  `component.version === 注册表版本锁`，否则 `PACKAGE_INVALID`
- Remotion → `loadComponentManifest()`（`video/download.ts`），要求 `parts[]` 非空且每片有合法 SHA256
- runtime → `runtime/manager.ts` 自己的解析

## 2. 附件清单（13 个）

| 附件 | 大小 | 所属 | CNB asset id |
|---|---|---|---|
| `manifest.json` | 1,440 B | 组件清单 | `2130487716129329152` |
| `rea-video-f3665d0bbcc401adfed9c1f4e5b24cc3923a416e.zip` | 154.6 MB | 组件 | `2130487341028524032` |
| `capsule-cinema-55bf4b848c174513d68aacae948955639526d8d4.zip` | 454.1 MB | 组件 | `2130487712681611264` |
| `manifest-remotion.json` | 1,067 B | Remotion 清单 | `2130487903740547072` |
| `core.zip` | 104.7 MB | Remotion | `2130487800187371520` |
| `browser.zip` | 120.1 MB | Remotion | `2130487899739176960` |
| `manifest-runtime.json` | 2,712 B | runtime 清单 | `2130488026755289088` |
| `runtime.tar.gz` | 20.7 MB | runtime | `2130487918907150336` |
| `deps-core.tar.gz` | 87.3 MB | runtime | `2130487989807661056` |
| `app.tar.gz` | 21.6 MB | runtime | `2130488005993484288` |
| `deps-google.tar.gz` | 0.5 MB | runtime（可选） | `2130488009722216448` |
| `deps-boto.tar.gz` | 13.4 MB | runtime（可选） | `2130488019171987456` |
| `deps-lark.tar.gz` | 2.5 MB | runtime（可选） | `2130488023278206976` |

> ⚠️ 组件 ZIP 的**文件名带版本锁 SHA**（客户端按 `target` 目录名安装，
> 且校验 `version` 与壳里编译进去的锁一致）→ 换版本必须换文件名。

### 2.1 哈希基准（2026-12-09 10:50 实测，CNB `hash_value`）

复核或比对用。⚠️ **组件 ZIP 被重打包一次哈希就会变**（打包非确定性：时间戳/条目顺序），
下次核对请**现取线上 manifest 再比**，不要拿这张表当硬基准。

| 附件 | sha256 |
|---|---|
| `manifest.json` | `9defbcf19a230e84096429d7404e53aaa2f0629d4cfec5455f865ed6cfc87730` |
| `rea-video-f3665d0….zip` | `8812a8df2760a4e01d274618b221a8825a712b193e5c39dee7682ed10a3f40ed` |
| `capsule-cinema-55bf4b8….zip` | `caff48e32263c8851015063c304fe20419d77cec2fe6a4b9e114888d8e8be311` |
| `manifest-remotion.json` | `0c502926bb3b7985ee390bdb1c5d225551552c5dd05fd8d766e4476df541a826` |
| `core.zip` | `addf39a13dde3aa047316b00090f16375c6109d1e994cd832ac2116e9ddf9720` |
| `browser.zip` | `b75cdbf6ede0acd7a1356405ed5059c5477c05aab0565956eac24e510fbbc968` |
| `manifest-runtime.json` | `5438084e6c82f8c1923296a16a763eecd4dfca72bbaee9c994dba28caadf46ef` |
| `runtime.tar.gz` | `5287f444a246db97962c5fb4ae5f7e41b8fe2522637639f96eb606f1261f0769` |
| `deps-core.tar.gz` | `389a18bcc0c164c3bd5b85b11121ba8d1fe3956ac96ccce18310b1001d733f34` |
| `app.tar.gz` | `823f8c36a621d9e08bc1f5f0b67d7c6b29fe87fafb7d7679e26b3bfcd629a1bd` |
| `deps-google.tar.gz` | `aba8326a6d30d6c5e937e0797c2af7af075e8a57923e1d5cce387d41a6668261` |
| `deps-boto.tar.gz` | `239ab87c05943db3833b14825e606bb8febc39d8408399ecf529331480c2e914` |
| `deps-lark.tar.gz` | `d2b27e07bd919258c1a7ffbf908aba51cb54ee776062765f1ccfcddbd3a1608b` |

## 3. 三个下载地址

```
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-remotion.json
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-runtime.json
```

私有仓库，**必须带 Bearer token**（客户端拿后端下发的 `component_download_token`）。

## 4. 必须同步改的三处（漏一处就断链）

| # | 位置 | 内容 |
|---|---|---|
| 1 | 远程后端 `settings` 表 | `component_download_manifest_url` / `remotion_download_manifest_url` / `runtime_download_manifest_url` |
| 2 | `desktop/src/electron.vite.config.ts` | `VIDEO_COMPONENTS_URL` / `REMOTION_COMPONENTS_URL` / `RUNTIME_MANIFEST_URL` 的构建期兜底默认值 |
| 3 | 每份清单里的 `parts[].urls` | 改成新 Release 的完整直链 |

> ⚠️ 第 3 项最隐蔽：三份清单原本指向 `dw.mengxa.com` 或旧 tag，
> **不改的话客户端会去拉旧地址**（域名还活着 → 不报错，但拿到的是旧清单）。
> `publish-dist-release.py` 会在上传前自动改写并重算 sha256/size。
>
> 组件版本锁已收敛为唯一来源 `component-locks.json`（见 §9.2）；发布脚本会在上传前校验
> 清单 `version` 必须等于该文件，不再需要手改多处声明。

## 5. 脚本

| 脚本 | 作用 |
|---|---|
| `scripts/publish-dist-release.py` | 改写三份清单的 urls → 上传 → 回读校验 |
| `scripts/update-dist-settings.py` | 改远程后端三个 setting（默认预览，`--apply` 才写） |
| `scripts/verify-dist-release.py` | 用**只读分发令牌**做端到端校验 |
| `scripts/verify-managed-components.py` | 本机自检：已装组件的版本目录 vs 版本锁（含升级残留目录） |

### 5.1 发布

```bash
cd D:/Octop-electron
python scripts/publish-dist-release.py --prepare-only    # 只生成清单
python scripts/publish-dist-release.py --publish          # 生成 + 上传 + 回读校验
python scripts/publish-dist-release.py --publish-only     # 只上传（复用已生成的清单）
```

### 5.2 更新后端 settings

```bash
python scripts/update-dist-settings.py            # 预览
python scripts/update-dist-settings.py --apply    # 写入
```

### 5.3 端到端校验

```bash
python scripts/verify-dist-release.py
```

校验项：三份清单可下载 + schema 正确 + 每个分片 `Range` 返回 206 +
清单 sha256/size == 本地产物 + **组件 version == `component-locks.json` 版本锁**。

## 6. 产物来源：不必重建

⚠️ **Remotion 与 runtime 的产物本地没有，但服务器上完整存在**：

```
ssh ocdev.aixifs.com
/opt/dw.mengxa.com/runtime-shards/1.4.0/windows-amd64/   # 7 个 tar.gz + manifest
/opt/dw.mengxa.com/video-components/1.4.4/win-x64/        # core.zip + browser.zip + manifest
```

`https://dw.mengxa.com` 实测仍返回 **200** → 直接下载即可，**不需要重新构建**。

本次做法：下载 → 逐个校验 SHA256 与线上 manifest 一致 → 改写 urls → 发布。

> ⚠️ `deps-tencent.tar.gz` 线上本身只有 **62 字节**（空 gzip），
> 且**不在 runtime 清单里** → 不发布。
>
> ⚠️ `dw.mengxa.com` 是**取货源**，不是客户端的分发通道（分发只走 CNB 私有仓）。

## 7. 已验证（2026-12-09 实测）

- ✅ 13 个附件的 **CNB 记录 `hash_value` == 本地文件 SHA256**（逐个比对，全部一致）
- ✅ 三份清单线上可下载，schema 正确，分片 `urls` 均指向新 tag
- ✅ 全部 10 个分片 `Range: bytes=0-1048575` → **HTTP 206**（客户端并行分块下载可用）
- ✅ 组件 `manifest.version` == `component-locks.json` 的版本锁（壳的 `managed-registry.ts` 从该文件派生）
  （`f3665d0b…` / `55bf4b8…`）→ 不会触发 `PACKAGE_INVALID`
- ✅ 远程后端三个 setting 已更新并复核
- ✅ 桌面端 `tsc --noEmit` 通过（改了 `electron.vite.config.ts` 的兜底 URL）
- ✅ **未被任何清单引用的附件 = 只有三份清单文件本身**（无孤儿附件）
- ✅ 旧的三个 Release tag（`components-v2` / `video-components-1.4.4` / `runtime-shards-1.4.0`）
  **均已删除（HTTP 404）**，不存在"旧包被误取"的可能

### 7.1 组件内容与版本锁的逐字节核对

组件 ZIP 的**顶层目录名**和**内部文件内容**都必须与版本锁对应，
否则会出现「文件名是 A、内容是 B」的错配（历史上真实发生过，详见 §9）。

```bash
cd /tmp && rm -rf vcheck && mkdir vcheck && cd vcheck
Z=/d/Octop-electron/desktop/src/release/video-components-dist
"C:/Windows/system32/tar.exe" -xf $Z/rea-video-f3665d0bbcc401adfed9c1f4e5b24cc3923a416e.zip \
  "f3665d0bbcc401adfed9c1f4e5b24cc3923a416e/video-component-deps.json"
"C:/Windows/system32/tar.exe" -xf $Z/capsule-cinema-55bf4b848c174513d68aacae948955639526d8d4.zip \
  "55bf4b848c174513d68aacae948955639526d8d4/lib/src/remake_assembly.py"
# 归一化换行后与 git 里的同一提交比（工作区是 CRLF，git 检出是 LF）
tr -d '\r' < f3665d0*/video-component-deps.json > a.json
git -C /d/Octop-electron/rea-video show f3665d0bbcc401adfed9c1f4e5b24cc3923a416e:video-component-deps.json | tr -d '\r' > b.json
cmp -s a.json b.json && echo "✅ rea-video 内容 == f3665d0"
tr -d '\r' < 55bf4b84*/lib/src/remake_assembly.py > c.py
git -C /d/Octop-electron/capsule-cinema show 55bf4b848c174513d68aacae948955639526d8d4:lib/src/remake_assembly.py | tr -d '\r' > d.py
cmp -s c.py d.py && echo "✅ capsule 内容 == 55bf4b8"
```

**当前结果（10:50 实测）：两个组件都 MATCH**，且新包内容 ≠ 旧 `ffbd2788` 内容。

### 7.2 拆解模块的 OCR / ASR 与「联网下载安装」功能

**结论：OCR ✅ ASR ✅ 都已预装在组件里；联网一键安装功能也在发布包里。**

随包 runtime 实测（`staging/components/rea-video/f3665d0…/python/python.exe`）：

```
ocr: OK via rapidocr          # rapidocr_onnxruntime 不在是对的：Py3.13 上 ocr extra 就是 rapidocr 3.x
asr: OK via sherpa_onnx
```

| 项 | 位置 | 状态 |
|---|---|---|
| 随包预装 | `rapidocr` / `sherpa_onnx` / `onnxruntime` 都在组件的 `python/Lib/site-packages` | ✅ 开箱即用 |
| MCP 工具 | 发布包 `rea_video/api.py:1231` `op_install_extras` + `:1624` 注册 `"install_extras"` | ✅ |
| 联网安装 | `ensurepip --upgrade` 自举（打包剔了 pip）→ `pip install -e .[ocr,asr]`（900s）→ 复核 | ✅ |
| 前端 API | `dashboard/src/api/reaVideo.ts:971` `installReaVideoExtras()` | ✅ |
| 弹窗入口 | `dashboard/src/components/VideoBreakdownModal.tsx:333` | ✅ |
| 超时 | `REA_VIDEO_INSTALL_TIMEOUT_MS = 15 * 60_000`（15 分钟，pip 装大 wheel 需要） | ✅ |
| 依赖清单 | `video-component-deps.json` 也在发布包里（`api.py` 读它拿能力别名组） | ✅ |

- 发布包内 `api.py` 与 `git show f3665d0:rea_video/api.py` **逐字节一致**；
  `f3665d0` 是 `83011c0d`（引入 `install_extras`）的**直接子提交** → 功能必然包含。
- 参数白名单只收 `ocr` / `asr`（不让模型拼 pip 命令字符串）。
- ⚠️ **旧组件没有该工具** → MCP SDK 抛 `Unknown tool` → `isStaleComponentError()`
  （`/unknown\s+tool/i` + `/install_extras/`）→ 归类 `stale-component` → 提示升级组件，
  而不是给一条没用的 pip 命令。

### 7.3 ⚠️ 绿色包（`ZHIYINGJIANG` / `v1.6.1`）里**没有** OCR/ASR，也没有组件

用户容易误解「纯绿色包自带 OCR/ASR」。实测（2026-12-09 下载
`ZHIYINGJIANG` 的 `v1.6.1` zip 逐项检查）：

| 检查项 | 结果 |
|---|---|
| 包内顶层结构 | `Octop.exe` + `resources/` + `locales/` + `ffmpeg.dll` … **无 `data/` 目录** |
| `resources/portable/` 内容 | **只有** `packages/octop/dashboard/`（前端静态资源） |
| 组件（`components/`、`site-packages`、`python.exe`） | ❌ **完全没有** |
| OCR / ASR 模块（`rapidocr` / `sherpa_onnx` / `onnxruntime`） | ❌ **完全没有** |

**原因**：`publish-green-release.ps1` 调的是 `build-exe.ps1 -Target both`，
**不带 `-WithVideoComponents`** → 组件不进包（组件树 1.7 GB，
`build-exe.ps1` 注释明确写「正式版应走按需下载」）。
`electron-builder.config.ts:92` 判的是
`existsSync(release/video-components/data)` —— 目录不存在就不塞。

### 7.4 ⚠️ 而且线上那个 v1.6.1 绿色包是**旧版**（12-08 打的）

| 项 | 线上 v1.6.1 绿色包里的值 | 当前应有值 |
|---|---|---|
| 构建时刻 | **2026-12-08 10:17**（`created_at 02:17:05Z`） | — |
| 构建基线 | `github/main @ 31b30879` | — |
| 组件版本锁 | `ffbd2788`（2 处） | `f3665d0` / `55bf4b8` |
| 兜底 URL（组件） | `.../components-v2/manifest.json` → **404 已删** | `.../dist-2026-12-09/manifest.json` |
| 兜底 URL（Remotion） | `.../video-components-1.4.4/manifest.json` → **404 已删** | `.../dist-2026-12-09/manifest-remotion.json` |
| 兜底 URL（runtime） | `.../runtime-shards-1.4.0/manifest.json` → **404 已删** | `.../dist-2026-12-09/manifest-runtime.json` |

→ **它既不带组件，三个兜底 URL 又全部指向已删除的 Release**。
兜底失效不致命：壳在安装前会调后端 `/api/providers/component-download`
拿实时坐标（后端那份已指向 `dist-2026-12-09`），所以只要能连上后端就能装。
但**没有后端时**这个包彻底装不上组件 → 需要重出壳。

### 7.5 所以「OCR/ASR 从哪来」的完整答案

| 场景 | OCR/ASR 来源 |
|---|---|
| 用**组件包**（当前分发链路） | ✅ **随组件预装** —— 组件 zip 内的 `python/Lib/site-packages` 已含 `rapidocr` / `sherpa_onnx` / `onnxruntime`，开箱即用，**不需要任何安装** |
| 组件缺失或装的是旧版 | 拆解弹窗里点「一键安装」→ 走 MCP `install_extras` → **联网** `pip install -e .[ocr,asr]`（组件自带 `ensurepip` 先自举 pip） |
| 旧组件**没有** `install_extras` 工具 | MCP SDK 抛 `Unknown tool` → 前端归类 `stale-component` → 提示**升级组件**（而不是给一条没用的 pip 命令） |
| 绿色包本身 | ❌ **不含** OCR/ASR，也不含组件 —— 它只是壳 + 前端 |

**结论**：正常路径是「装组件 → OCR/ASR 已经在里面了」。
「一键安装」是**兜底**（组件在但依赖没装上 / 旧组件场景），不是常规必走步骤。

### 7.6 ⚠️ 「装了旧组件」是**两条**独立的成因，别只修一条

实测（2026-12-10，本机 `data/components/rea-video/` 下是
`7a623e92cae35b21879423d14092c95eba006317`，而版本锁已经是 `f3665d0`）：

| # | 成因 | 症状 | 修在哪 |
|---|---|---|---|
| C1 | `scripts/fix-green-capsule-cinema.ps1` 自己写死了**旧版本号**（rea-video 是 `7a623e9`）→ 本脚本装进 `data\components` 的就是旧组件 | 旧组件 19 个工具，**没有** `install_extras` | 版本号已同步为 `f3665d0` / `55bf4b8`；自检脚本见 §9.2 |
| C2 | 组件 zip **不带** OCR/ASR 依赖（§7.3 / §7.5：绿色包不含组件，组件依赖靠联网 `pip install`） | 升级到 `f3665d0` 之后仍要真跑一次安装 | 「一键安装」走 `install_extras`，前端在组件过旧时会**自动升级再重试** |

C1 是最阴的一条：**没有任何代码路径会让这台机器装到版本锁里的那一版**，
所以「升级就好」永远升不上去 —— 用户点一百次升级，装进去的还是 `7a623e9`。

两者**缺一不可**：只升级组件不装依赖，`capabilities` 仍报
`ocr:false / asr:false`；只装依赖不升级，旧组件根本没有这个工具。

**代码合并不会升级用户机器上的组件**：合并 + 发版之后，还得重跑一次
`scripts/fix-green-capsule-cinema.ps1`（或重新下载组件），本机 `data/components`
里才会真的换成新版本。发版说明里必须写清这一步。

**组件升级后必须让 MCP 会话失效**：壳会复用存活的 stdio 会话
（`desktop/src/main/external-apps/manager.ts` 的 `sessionFor()`），旧的
`rea-video` 进程仍持有旧代码，`capabilities` 会继续返回旧结果。新增的
`externalAppsCloseSession` 通道就是为这一步准备的：装完 → 关会话 → 再探测。

### 7.7 旧版本组件目录的保留策略

组件按版本平铺在 `<appData>/components/<id>/<version>/`
（`managed-components.ts:45` `resolveManagedComponentPaths`），因此**升级不会
覆盖旧目录，而是并存一个新目录**：

```
<appData>/components/rea-video/
  f3665d0bbcc401adfed9c1f4e5b24cc3923a416e   ← 版本锁要的那一份
  7a623e92cae35b21879423d14092c95eba006317   ← 升级前的残留，仍在盘上
```

- 组件**目录是否被使用，只由版本锁决定** —— 壳只解析
  `<id>/<版本锁 version>/`，旧目录不会被任何代码路径加载。
- **不自动删除**：删目录时组件的 venv / `python/` 可能正被一个残留进程占用
  （Windows 上直接 `EBUSY`），在安装流程里顺手删会把「升级成功」变成
  「升级失败」；而旧目录里也可能还有用户手工 `pip install -e .[ocr,asr]`
  装进去的依赖，删错要重新联网下 450 MB+。回滚也只需要把版本锁改回旧 SHA，
  文件还在就能立刻生效。
- 因此旧目录**保留**，仅做人工清理：确认新版本工作正常后，可手动删除
  `<appData>/components/<id>/` 下**不等于版本锁**的子目录释放空间。
  手工清理的判定口径：目录名 ≠ 组件注册表（`managed-registry.ts`）里的
  `version` 即可删；不要删别的。

两个自检脚本职责不同，都要跑：

```bash
# 仓库内一致性：四处版本声明（注册表 / build-exe.ps1 / fix-green-capsule-cinema.ps1 / manifest）
python3 scripts/check-video-component-locks.py

# 本机已装版本 vs 版本锁，顺带列出升级残留目录
python3 scripts/verify-managed-components.py --root <appData>
```

判据是**版本号比对**（`已装 == 版本锁`），不是「某个工具在不在」：旧版缺了某个工具
只能说明这一份旧，推不出锁里那一版也缺 —— `install_extras` 正是这个例子
（引入它的 `83011c0` 是版本锁 `f3665d0` 的祖先）。

## 8. 下次发布要改什么

1. **组件 ZIP 变了** → 走 `scripts/build-exe.ps1 -ExportVideoComponents` 重打包，
   然后 `publish-dist-release.py --publish`。
   ⚠️ 打包前必须确认「组件工作区 HEAD == 版本锁 SHA」，否则新代码会打进旧版本号的包（见 §9）。
2. **换 Release tag** → 三处（settings / 构建期兜底 / 清单 urls）一起换。
   ⚠️ `publish-dist-release.py` 只改清单 urls，**settings 与构建期兜底要手工同步**。
3. **清单 urls 写全 URL**（不是相对名）→ 漏填 → `resolvePartURLs()` 返回空数组 → **安装必失败**。

## 9. 踩过的坑（真实发生过，勿重演）

### 9.1 「文件名是 A、内容是 B」的版本错配

**症状**：线上 `capsule-cinema-ffbd2788….zip` 的文件名和清单都标 `ffbd2788`，
但解包后 `lib/src/remake_assembly.py` 实际是 `55bf4b8` 的代码。

**根因**：`build-exe.ps1` 用**硬编码的 version 字符串**决定装配目录名，
而打包时工作区 HEAD 已经是 `55bf4b8` → **新代码被打进了旧版本号的包**。
后果：锁升到 `55bf4b8` 后，客户端按 `target` 目录名解压会找不到预期内容；
而按 `ffbd2788` 解析又拿不到 `55bf4b8` 的修复（R3 路线可达性）。

**已修**：capsule 版本锁升到 `55bf4b8`，`managed-registry.ts` 与 `build-exe.ps1` 两处同步。

### 9.2 版本锁唯一来源 `component-locks.json`（2026-12-27 收敛）

**历史症状**：本机 `data\components\rea-video/` 是 `7a623e9`，版本锁是 `f3665d0`
→ 弹窗里点「一键安装」永远停在「组件版本过旧」。根因是同一个 commit 号手写在
`managed-registry.ts` / `build-exe.ps1` / `fix-green-capsule-cinema.ps1` / 分发清单
等多处，改漏一处就装到旧组件（§7.6 C1）。

**现行机制**：
- 唯一来源是仓库根 `component-locks.json`（schema `octop-component-locks/1`），
  每个组件记录 `version`（40 位小写 hex commit）与 `repository`；当前
  `rea-video` = `f7257dc07ec2cbf7d280cb46392b95eca9e604b3`、
  `capsule-cinema` = `0183ca02900043371805f8d7e18f4f9aa898475f`。
- `desktop/src/main/external-apps/managed-registry.ts` 直接 import 该 JSON 派生
  `version` / `repository` / `source`；`build-exe.ps1`、`fix-green-capsule-cinema.ps1`、
  `stage-capsule-runtime.ps1`、`zip-video-components.ps1`、`publish-video-components.ps1`、
  `publish-dist-release.py`、`verify-dist-release.py`、`verify-managed-components.py`、
  `publish-green-release.ps1`、`install-rea-video-extras.ps1` 都从同一文件读取并在版本不一致时报错；
  `zip-video-components.ps1` 还要求 staging 版本目录名等于锁。
- **改版本锁只改 `component-locks.json` 一处**，不要再改上述脚本。

**自检脚本**：

```bash
python3 scripts/check-video-component-locks.py          # 人读
python3 scripts/check-video-component-locks.py --json   # CI / 工具读
python3 scripts/check-video-component-locks.py --require-checkouts  # 打包前：本地源码 HEAD 必须等于锁
```

它校验 `component-locks.json` 格式、所有消费者脚本是否引用该文件且无硬编码提交、
本地 `<repo>/<id>` 检出 HEAD（默认 WARN；`--require-checkouts` 升级为失败）以及已有
分发清单版本；不一致即非零退出。**改版本锁时先跑它**，打包前加 `--require-checkouts`。

仓库内一致 ≠ 机器上装对了。另一半是本机实测：

```bash
python3 scripts/verify-managed-components.py --root <appData>/data
```

它比对「`components/<id>/` 下已装的目录」与 `component-locks.json` 的版本锁，并列出
升级残留的旧目录（§7.7）。两个脚本职责不同，**发布前两个都要 PASS**。

**下次打包前的自检**（两条都要过）：
```bash
# ① 版本锁与本地组件检出 HEAD 一致（打印每个组件 HEAD 与锁是否一致，不一致即失败）
python3 scripts/check-video-component-locks.py --require-checkouts
git -C rea-video status --porcelain        # 只允许 ?? uv.lock 这类无害项
# ② 打完后核对包内内容（见 §7.1 的解包比对法）
```

### 9.3 打包脚本的 PS 5.1 解析错误（整个脚本一步都没跑）

**症状**：
```
build-exe.ps1:841 字符: 13
for mods in $groupsLiteral:
变量引用无效。':' 后面的变量名称字符无效。
```
**根因**：PS 5.1 把冒号紧跟的 `$groupsLiteral` 当成**驱动器限定变量**（`C:` 那种）解析。
修复：`${groupsLiteral}:`（花括号界定变量名边界）。

⚠️ 这是**解析期**错误 → PowerShell 先解析整个文件 → **脚本一步都没跑**，连装配都没开始。
所以「脚本从没被本地跑过」的那类改动会直接让整条链路瘫掉。

**改完 `.ps1` 立刻验**（不要等跑完整构建才发现）：
```powershell
$t=$null;$e=$null
[void][System.Management.Automation.Language.Parser]::ParseFile($f,[ref]$t,[ref]$e)
$e.Count   # 必须 = 0
```
全目录扫一遍：
```powershell
Get-ChildItem 'D:\Octop-electron\utils' -Filter *.ps1 | ForEach-Object {
  $t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName,[ref]$t,[ref]$e)
  if ($e.Count) { "$($_.Name): $($e.Count) error(s)" }
}
```

### 9.4 远程后端的 base path 前缀（loopback 直连会 404）

远程后台 `https://ocbot.aixifs.com/videogen` 由 nginx 反代到
`127.0.0.1:8088`，且 **`OCTOP_BASE_PATH=/videogen`（后端自己剥前缀）**。

→ 在服务器上用 loopback 直连调试时**必须带 `/videogen` 前缀**：
```
http://127.0.0.1:8088/api/providers/component-download          → 404（少了前缀）
http://127.0.0.1:8088/videogen/api/providers/component-download → 401（路由存在，要鉴权）
```

远程环境速查：
| 项 | 值 |
|---|---|
| SSH | `ssh ocdev.aixifs.com`（`~/.ssh/config`，**端口 13122**，root，`D:/.ssh/id_ed25519`） |
| 服务 | `octop.service` → `/opt/Octop-electron/.venv/bin/octop run --host 127.0.0.1 --port 8088` |
| DB | `/opt/octop-data/octop.db`（WAL；读用 `file:/opt/octop-data/octop.db?mode=ro`） |
| 路由挂载 | `src/octop/api/app.py` 的 `_RouterMount(...)`；`providers` → `/api/providers` |
| 取货源（不是分发通道） | `/opt/dw.mengxa.com/runtime-shards/1.4.0/windows-amd64/`、`/opt/dw.mengxa.com/video-components/1.4.4/win-x64/` |

⚠️ **两支令牌不同**：
- 远程 `component_download_token` = `7OQjhT…`（= `octop-deploy-key`，**只读**分发密钥）
- 本机 `~/.cnb_token` = `ay0MJX…`（**有写权限**，发布用）

### 9.5 远程后端本来就配好了（别误判）

⚠️ 查后端 setting 要查**远程**的 DB，不是本机 `~/.octop/octop.db`。
本机那份是空的（本地后台没跑分发），但那**不影响远程后台**——
远程的四个 setting 早就配好，客户端走的是远程。

核实命令见 `scripts/verify-dist-release.py`，或：
```bash
ssh ocdev.aixifs.com "cd /opt/octop-data && /opt/Octop-electron/.venv/bin/python -c \"
import sqlite3
c=sqlite3.connect('file:/opt/octop-data/octop.db?mode=ro',uri=True)
r=dict(c.execute('select key,value from settings').fetchall())
for k in ['component_download_manifest_url','component_download_token','remotion_download_manifest_url','runtime_download_manifest_url']:
    print(k,'=',r.get(k))\""
```

### 9.6 两份旧交接文档（已删除，勿再找）

- `docs/handoff-video-component-republish.md` —— 本次重构前的组件分发交接文档，
  描述的是**三 Release**口径，已随架构变更删除。相关内容已并入本文档。
- `docs/handoff-green-prebuilt-video-components.md` —— 「纯绿色折中方案」那条线的交接文档，
  同样已删除。
