# Windows 桌面客户端构建说明

> 面向在 Windows 机器上出包的机器。本文档覆盖三种变体、完整命令、验证清单和常见坑。
>
> 背景：Gitee 单个 Release 附件上限 **100 MB**，完整客户端安装器是 200–340 MB
> （内嵌 Python 运行时），直接传不上去。Windows 侧要出的是 **< 100 MB** 的变体。
>
> **本轮范围：只做 Windows x64**（`windows-amd64`）。macOS、Linux 客户端与
> `windows-arm64` 本轮不构建、不发布 —— 平台冻结口径见
> [交付矩阵 §7](./RELEASE-MATRIX.md#7-支持平台矩阵与冻结口径2026-12-02-定)。
> 本文的 arm64 相关段落是**冻结前的历史记录**，解冻时按 §7.3 恢复。

---

## ⚠️ 架构现状（2026-11-30 复核，先读这段）

**桌面壳已从 Go/Wails 迁移到 Electron 45**（`desktop/src/main/index.ts`）。
本文档是迁移前的原文，**大量 `wails3 task` / `go build -ldflags` / `Taskfile.yml` 命令已不适用**。

| 章节 | 状态 |
|---|---|
| §3.5 组件打包（`windows:components:*`） | ❌ Go 时代的 task 已随 `desktop/src/build/` 一并移除；组件现由壳运行时下载安装 |
| §3.5.1 组件发布状态 / 节点表 | ✅ **仍然有效**，组件版本已更新到 1.4.4 |
| §3.6 绿色版打包（`wails3 task` + Go ldflags） | ❌ 已不适用，见 §3.6「当前 Electron 壳的烘焙方式」 |
| 组件 manifest URL / 多节点容灾 | ✅ **仍然有效**，且是当前壳的核心机制 |
| **Windows 安装器（NSIS 向导）** | ❌ **不再产出**（2026-12-01）：`nsis` 配置块与 `desktop/src/build/installer.nsh` 已删除，不写 Program Files / 注册表。✅ 2026-12-08 起 `build-exe.ps1 -Target exe` 额外产出**单文件 portable exe**（NSIS 自解压、双击即跑、非安装向导），与 zip 一起供用户自选 |
| 绿色包体积（CNB 单附件上限 5 GB） | ✅ **实测 1.1 GB，在限内**：绿色包打的是整个 Electron 应用目录（含内嵌 Dashboard 静态资源约 50 MB）。CNB 附件上限 5 GB，直接作为 Release 附件上传，无需外链兜底（见 `scripts/cnb-release/assets.py` 的 `is_small`） |

**当前可用的打包入口**（均在 `utils\` 目录）：

```powershell
# 准备本仓库的本机依赖。工具、依赖缓存和安装临时文件都在仓库内。
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\setup-local-deps.ps1 -NoBuild

# 绿色执行版（默认/唯一主推交付物，内嵌静态 Dashboard + 外部后台 + 本机渲染，免安装绿色包 zip）
#   pack-once.ps1 是 build-exe.ps1 -Mirror 的包装，等价
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\pack-once.ps1
#   或直接调 build-exe.ps1（可加 -DirOnly 出免安装目录验证）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Mirror
#   压缩档位（速度 vs 体积）：默认 5；只验证能不能生成可用 -ZipCompressionLevel 0
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Mirror -ZipCompressionLevel 0
#   产物形态：默认 both 同时出 zip + 单文件 portable exe；-Target 可只要一种
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Mirror -Target both
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Mirror -Target zip
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -Mirror -Target exe

# 远程薄壳（冻结形态，仅历史留存；直连远程后台，单文件 portable exe，不打包 runtime）
#   按 PRD §4.1.1.1 不再发版、不修缺陷
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-remote-exe.ps1 -Mirror

# 绿色薄壳服务包（裸目录，双击 start.bat 起本机后台对外服务；含 runtime，非桌面壳）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\pack-green.ps1
```

> **三种产物别混**：绿色执行版（`build-exe.ps1`/`pack-once.ps1`，主推）与远程薄壳
> （`build-remote-exe.ps1`，冻结）都是**桌面客户端**，都不含 Python runtime；
> 绿色服务端包（`pack-green.ps1`）含 runtime 是因为它要在服务端起后台，属 S7 允许范畴。

> **版本号有两个维度，别混**：
> - **产品版本** = `pyproject.toml` 的 `version`（当前 1.4.0），决定 exe / zip 文件名
> - **组件版本** = 视频渲染引擎包（当前 **1.4.4**），路径 `video-components/<组件版本>/win-x64/`
>
> 组件版本落后会**丢功能**：1.4.0 只能单目标渲染，1.4.4 才支持 PRD §3.2 要求的
> 「多输出一次性提交」。详见 §3.5.1。

---

---

## 一、三种变体，先选对

> ⚠️ 本节为 **Wails 时代历史记录**（`Taskfile.yml` / `DEFAULT_SERVER_URL` /
> `PORTABLE_RUNTIME_URL` 均已不适用）。当前 Electron 壳见本章首的「当前可用的打包入口」；
> 远程版按 PRD §4.1.1.1 已**冻结**，不再是默认交付物。

| 变体 | 命令里给什么 | 安装器体积 | 行为 | 适合 Gitee |
|---|---|---|---|---|
| **远程版**（thin，已冻结） | 什么都不给 | ~18 MB | 连已部署的 Octop 服务，本机不装运行时 | ✅（历史） |
| **本地版**（slim） | `PORTABLE_RUNTIME_URL=<地址>` | ~20 MB | 本机跑完整运行时，**首启**下载 ~290 MB 运行时 | ✅ |
| 完整版（full） | `DEFAULT_SERVER_URL=`（置空） | ~300 MB | 本机跑完整运行时，离线包 | ❌ 超 100 MB |

> 默认是远程版：`desktop/src/Taskfile.yml` 里全局 `DEFAULT_SERVER_URL` 默认指向
> `https://ocbot.aixifs.com/videogen`。要出本地版就传 `PORTABLE_RUNTIME_URL`，
> 它会自动盖掉远程地址（否则壳会直接连远程服务，运行时永远不会被下载）。

**选哪个**：绝大多数用户装完即用、要能连你的服务 → **远程版**（最省事，18MB）。
要给"自己本地跑一套"的用户 → **本地版**（首启要联网）。

---

## 一之二、本轮要交付的产物

| # | 产物 | 大小 | 传到哪 |
|---|---|---|---|
| 1 | `Octop-portable-windows-amd64-1.4.0.zip` | ~290 MB | GitHub Release（运行时下载源） |
| 2 | `Octop-portable-windows-arm64-1.4.0.zip` | ~290 MB | GitHub Release |
| 3 | `Octop-desktop-windows-amd64-1.4.0.zip`（免安装绿色包） | 以 CI 实测为准（需 < 100 MB） | Gitee Release（超限则只给 GitHub 外链） |
| 4 | `Octop-desktop-windows-arm64-1.4.0.zip`（免安装绿色包） | 以 CI 实测为准（需 < 100 MB） | Gitee Release（超限则只给 GitHub 外链） |
| 5 | `octop-1.4.0-py3-none-any.whl` / `octop-1.4.0.tar.gz` | ~22 / ~21 MB | Gitee Release |

**顺序**：先把 1、2 传到 GitHub Release（运行时必须先在），再分发客户端 3、4。

---

## 二、机器准备

| 依赖 | 版本 | Windows 上的装法 |
|---|---|---|
| Git Bash | 任意近期版本 | 装 Git for Windows 时勾选（脚本是 bash 写的） |
| Go | **1.25+** | https://go.dev/dl/ |
| Wails v3 CLI | **v3.0.0-beta.13**（必须一致） | `go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0-beta.13` |
| NSIS（makensis） | 3.x | `choco install nsis`，或 https://nsis.sourceforge.io/ |
| Node.js | 20 或 24 | https://nodejs.org/（脚本会自动尝试 `nvm use 24`） |
| uv | 任意 | https://docs.astral.sh/uv/ |

Windows 走 WebView2，**不需要** GTK / WebKit（那是 Linux/macOS 的事）。

自检：

```bash
go version
wails3 version          # 应为 v3.0.0-beta.13
makensis -VERSION       # 应有版本号
node -v
uv --version
```

---

## 三、构建

### 3.1 拉代码

```bash
git clone git@github.com:zhuimeng2026-hub/Octop.git
cd Octop
git checkout feat/desktop-slim-installer     # 或合并后的 develop / main
```

### 3.2 构建前端（必须，不能跳）

desktop 客户端的界面来自 dashboard，它被打进 octop wheel 里。**不构建前端就会得到一个
首屏白屏的客户端**。

```bash
make build-frontend
# 等价于：cd dashboard && npm ci && npm run build
# 产物落在 src/octop/dashboard/（该目录被 gitignore，是构建产物）
```

> 国内网络建议先设镜像：`npm config set registry https://registry.npmmirror.com`

### 3.3 构建 portable 运行时（只有本地版 slim 需要）

slim 客户端首启时要下载的就是这个 zip。**它必须在 Windows 上构建**——跨平台交叉组装
会失败（`aliyun-python-sdk-core` 只有源码包，没有 Windows wheel）：

```bash
bash desktop/portable/bootstrap-runtime.sh windows-amd64   # 下载便携 CPython
bash desktop/portable/package.sh windows-amd64              # 装依赖 + 打包
# 产物：desktop/portable/release/Octop-portable-windows-amd64-1.4.0.zip  (~290 MB)
```

ARM64 版同理，把平台换成 `windows-arm64`。

> 依赖源慢时可以走镜像：`PBS_BASE_URL=https://registry.npmmirror.com/-/binary/python-build-standalone/20251209`

### 3.4 打安装包

**远程版（thin，已冻结 —— 历史 Wails 命令，仅留存；实际请用本章首的 `build-remote-exe.ps1`）：**

```bash
cd desktop/src
wails3 task package ARCH=amd64 VERSION=1.4.0
# 产物：desktop/src/bin/Octop-desktop-windows-amd64-1.4.0.exe   (~6 MB)
```

**本地版（slim）：**

```bash
cd desktop/src
wails3 task package \
  ARCH=amd64 \
  VERSION=1.4.0 \
  PORTABLE_RUNTIME_URL="https://github.com/zhuimeng2026-hub/Octop/releases/download/v1.4.0-gitee.1/Octop-portable-windows-amd64-1.4.0.zip"
# 产物：desktop/src/bin/Octop-desktop-slim-windows-amd64-1.4.0.exe   (~6 MB)
```

ARM64：`ARCH=arm64`，其余不变。**arm64 只能出远程版**——`psycopg-binary` 与
`cryptography` 官方都没有 `win_arm64` wheel，portable 的 `packages/` 装不出来。

### 3.5 打视频组件安装包（两种客户端都要）

客户端**不带**视频渲染环境。不装组件，登录、产品库、方案编辑都正常，只是不能在本机出片。
组件复用已有的 `desktop/src/video-runtime/`（含 node.exe、node_modules、worker）：

```bash
cd desktop/src
wails3 task windows:components:installer VERSION=1.4.4 \
  MAKENSIS="C:\Users\huawei\AppData\Local\tauri\NSIS\makensis.exe"
# 产物：desktop/src/bin/Octop-video-components-windows-x64-1.4.4.exe  (~72 MB)
```

需要从零重建 runtime 时才用 `windows:components:package`（它会跑
`remotion/build-desktop-runtime.mjs`，要联网拉 Node 与 headless shell，慢很多）。

打客户端时把组件 **manifest.json** 地址编译进去，界面才会出现「下载视频环境」按钮并执行安装：

> ⚠️ **2026-11-30 架构变更：当前桌面壳已是 Electron（`desktop/src/main`），不再是 Go/Wails。**
> 下面 §3.6 的 `wails3 task` / `go build -ldflags` 命令属于**历史记录**，当前项目不适用。
> 现在组件 URL 通过**构建期环境变量**烘焙进壳（见 §3.6「当前 Electron 壳的烘焙方式」）。

**历史命令（Wails 时代，已不适用）**：

```bash
wails3 task package ARCH=amd64 VERSION=1.4.4 \
  VIDEO_COMPONENTS_URL="https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json"
```

> ⚠️ **2026-11-20 修正（曾导致「构建进去却报 NO_INSTALLER」）**：这里必须是
> `bootstrap.LoadManifest` 能解析的 **manifest.json URL**，不是 NSIS 安装包 `.exe` 链接。
> 旧文档里的 `Octop-video-components-*.exe` 直链是早期单文件安装器格式，代码已改为
> `manifest.json` + `parts[]` 分片下载（带断点续传与 SHA256），填 `.exe` 会解析失败。
> manifest URL **支持逗号分隔多节点**（主 + 镜像容灾），取不到时 `environment_install`
> 返回 `NO_INSTALLER`。

> ★ **2026-12-09 口径变更：分发已切到 CNB 私有仓，不再用 `dw.mengxa.com` 多节点**。
> `dw.mengxa.com` 已冻结（客户端不再从它下载），它现在的角色是
> **Remotion / runtime 产物的取货源**。
>
> **当前烘焙值**（`desktop/src/electron.vite.config.ts` 的构建期兜底，
> 与后端下发的坐标一致）：
>
> ```bash
> OCTOP_DESKTOP_VIDEO_COMPONENTS_URL="https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest.json"
> OCTOP_DESKTOP_REMOTION_COMPONENTS_URL="https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-remotion.json"
> OCTOP_DESKTOP_RUNTIME_MANIFEST_URL="https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/manifest-runtime.json"
> ```
>
> - **私有仓 → 必须带 Bearer token**（客户端从后端 `/api/providers/component-download`
>   拿到 `component_download_token` 后附加到清单与每个分片请求）。
>   构建期兜底只在**后端不可用**时生效，那时靠 `~/.cnb_token`。
> - **CNB 附件走 CDN**（302 到 `asset.cnb.cool`），支持 **Range**（实测 206）
>   → 并行分块下载机制完整可用。
> - **不再需要烘焙多节点 URL**：单 URL 即可，多 URL 仅作镜像容灾（`manifestURLs()` 支持逗号分隔）。
> - ⚠️ **换 Release tag 要同步改三处**：后端 settings、本节的环境变量、
>   三份清单里的 `urls`。漏一处就断链。
>   权威说明见 [distribution-single-release.md](./distribution-single-release.md)。

<details>
<summary>历史：`dw.mengxa.com` 多节点实测记录（2026-11-20，通道已冻结）</summary>

> ★ **2026-11-20 实测：manifest URL 必须烘焙多节点**。`dw.mengxa.com` 的 DNS 轮询到
> 四个 IP，各节点的 TLS/站点配置**并不一致**（实测复核结论）：
>
> | IP | HTTPS | HTTP | 说明 |
> |---|---|---|---|
> | `1.14.182.208` | ✅ 200（`CN=dw.mengxa.com`，Let's Encrypt YE1） | ✅ 206 | 正常节点，≈649 KB/s |
> | `175.178.33.107` | ✅ 200（同上，证书一致） | **301 → HTTPS** | HTTPS ≈287 KB/s；**HTTP 端口只做跳转，不直接供文件** |
> | `175.178.192.87` | ❌ SNI 不匹配（`tlsv1 unrecognized name`） | ✅ 206 | **只服务 HTTP**，nginx 没有 `dw.mengxa.com` 的 server 块，≈696 KB/s |
> | `8.134.147.195` | ❌ 证书为 `CN=ymxt.top` 且 2026-07-29 已过期 | 403 | **故意挂的故障节点**（验证容灾）：返回别的站点的过期证书 + 拦截页，客户端应探测并跳过 |
>
> ⚠️ **`175.178.33.107` 的 HTTP 端口只返回 301 跳转到 HTTPS**，不直接提供文件。
> 探测若跟随重定向就会把它误判为「HTTP 健康节点」—— 所以**探测不跟随重定向**，
> 3xx 直接算该节点在此 scheme 下不可用。
>
> ✅ **`8.134.147.195` 是故意挂进去的故障节点** —— 用来验证「某个节点失效时下载仍然有效」。
> 它返回 `ymxt.top` 的过期证书（HTTPS 握手失败）和 403 拦截页（HTTP），正是客户端
> 逐 IP 探测要排除的那种情况。**不要把它从 DNS 里摘掉**，摘了这套容灾验证就没了。
> 客户端的探测会识别并跳过它，下载照常走另外的节点。
>
> 同理，`http://dw.mengxa.com` 走默认 DNS 轮询有时会命中它、拿到 403 —— 这也是
> 预期行为：客户端的探测会逐 IP 找出真正供文件的节点，不依赖 DNS 碰运气。
>
> 客户端的 `componentsDownloadClient` 会逐 IP 探测并自动避开坏节点，所以只要 URL 列表里
> 含有可达节点即可。**推荐烘焙双 scheme（同域名）**：
> ```bash
> VIDEO_COMPONENTS_URL="https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json,http://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json"
> ```
>
> **探测按 (host, scheme) 分别进行**：只探 HTTPS 会把「只服务 HTTP」的好节点误判为死节点，
> 白丢一半带宽；客户端因此按 `host|scheme` 分组探测，并**按端口维护可用节点列表** ——
> HTTP-only 的节点不会被派给 :443 连接（它的 TLS 从未验证过）。

</details>

>
> **part 下载会并行开多个 Range 连接**（默认 4 路，见 `videoComponentConnections`），
> 连接轮询分配到不同的可达 IP，**各个分片轮流使用 part 的不同镜像**（两个镜像往往是两台不同的机器，
> 一台机器会把单连接限速在几百 KB/s）。实测总带宽从单连接的 ≈620 KB/s 提升到 ≈1.35 MB/s（**2.2 倍**）。
> manifest 里的 `connections` 字段可覆盖默认连接数（由 `pack_video_components.py --connections` 写入）。
>
> **两个容易踩的分配问题**（已修，勿回退）：
> - 节点轮询的计数器**必须按 host+port 隔离**。HTTPS 与 plain-HTTP 是两个连接池，
>   共用一个计数器会让两池互相抢槽位，最快的节点可能一次都没被选中。
> - **每个分片都要能回退到其它镜像**。镜像容灾不能只在单连接路径上生效 ——
>   一个节点挂掉不该拖垮整个 part。
>
> 实测（4 路并发拉 16MB）：全 HTTPS（2 台机器）≈1.10 MB/s；
> 2 路 HTTPS + 2 路 HTTP（3 台机器）≈1.66~1.96 MB/s；6 路反而更慢。
> **4 路是当前链路的上限**，且链路带宽本身在 0.5~2 MB/s 间波动。

### 3.5.1 已发布状态（2026-11-30 复核，当前版本 **1.4.4**）

| 项 | 值 |
|---|---|
| 组件目录 | `/opt/dw.mengxa.com/video-components/1.4.4/win-x64`（三台各自独立磁盘） |
| 节点 | `175.178.192.87` / `1.14.182.208` / `175.178.33.107` |
| core.zip | 104.7 MB（109801646 B），`sha256=addf39a13dde…`，`connections: 4` |
| browser.zip | 120.1 MB（125919250 B），`sha256=b75cdbf6ede0…`，`connections: 4` |
| manifest 镜像 | `https://dw.mengxa.com/…` + `http://dw.mengxa.com/…`（同域名双 scheme） |

> **1.4.0 → 1.4.4 差异**：17926 个文件中**仅 5 个不同**，browser 分片完全相同。
> core 分片 +1443 B，实质变更三处：
> ① **多目标输出渲染**（`desktop-worker.mjs` 新增 `--targets` + `validateTargets()`，
>    支持一次任务多 profile/尺寸，最长 32 个目标，含 id/filename/profile/宽高/fps 全量校验）；
> ② **渲染规格预设**（`render.mjs` 新增 `RENDER_PROFILES`：short_vertical 1080×1920@30、
>    landscape 1920×1080@30、square 1080×1080@30）；
> ③ **画面样式**（图片场景改全屏 cover、字幕改用 `MediaCaption`、转场加 `transitionMotion={false}`）。
> `runtime.json` 新增 `outputBatchVersion: 1` 标记批量输出能力。
> **1.4.4 是实现 PRD §3.2「多输出提交不回退」的前置条件** —— 1.4.0 只能单目标渲染。

发布命令（会逐台上传 + SSH 比对 sha256）：

```bash
bash scripts/release-video-components.sh \
  --base-url https://dw.mengxa.com/video-components/1.4.4/win-x64 \
  --mirror http://dw.mengxa.com/video-components/1.4.4/win-x64 \
  --connections 4 \
  --host 175.178.192.87 --host 1.14.182.208 --host 175.178.33.107 \
  --key "D:/.ssh/id_ed25519" --upload
```

> ⚠️ **重新发布前先确认 staged runtime 未变**。`desktop/src/video-runtime/` 里的
> `node_modules` 被 `npm ci` 重装过就会产出与线上不同的 `core.zip`，
> 而 manifest 的 sha256 必须与实际文件一致 —— 不一致时客户端会校验失败。
> 发布后务必核对三台 sha256 一致（脚本会自动做）。

### 3.6 打绿色版（默认交付物）

> ★ **对外发布的产物以 CI 为准**：打 tag 后 `.github/workflows/octop-desktop.yml`
> 从该 tag 现打 Windows 绿色 zip 并挂到 GitHub Release，再由 `gitee-release.yml`
> 镜像到 Gitee 下载页。**不要复用历史 exe**——壳侧能力（本机素材库桥接、文件对话框、
> 本地渲染、视频桥）都在壳里，改了不重打壳就会带着旧能力发版，用户看到的是
> "本机素材库仅在桌面客户端可用"这类"功能好像没生效"。下面是手工步骤，仅供本地排障参考。

（历史流程）thin 壳编译完后，用仓库脚本组装成**免安装绿色包**（裸 exe + README，无 NSIS）：

> ⚠️ **以下命令是 Go/Wails 时代的写法，当前项目（Electron 壳）已不适用。**
> 当前做法见下方「当前 Electron 壳的烘焙方式」。

**历史命令（Wails 时代，已不适用）**：

```bash
# 1) 先编译 thin 壳，烘焙后端地址与多节点 manifest URL
cd desktop/src
wails3 task windows:generate:syso ARCH=amd64 VERSION=1.4.1
GOOS=windows CGO_ENABLED=0 GOARCH=amd64 go build -tags production,thin -trimpath -buildvcs=false \
  -ldflags="-w -s -H windowsgui \
    -X main.defaultServerURL=https://ocbot.aixifs.com/videogen \
    -X main.defaultVideoComponentsURL=https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json,http://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json" \
  -o bin/Octop.exe .
```

> 原第 2 步「组装绿色包」用的 `scripts/pack_green_client.py` **已于 2026-12-01 删除**
> （打裸 exe 的 Python 脚本，职责被 `pack-green-desktop.ps1` 取代；当时的产物是
> `Octop-green-windows-amd64-1.4.1.zip` 5.3 MB 与 `.7z` 4.1 MB）。
> 这里保留 Wails 时代的完整形态供对照，但**没有任何一步可以照抄执行**。

#### 当前 Electron 壳的烘焙方式（2026-11-30 起适用）

Electron 壳不再用 Go 的 `-ldflags -X`。组件 URL 与远程后台地址改为**构建期环境变量**
→ `desktop/src/electron.vite.config.ts` 的 `define` → 固化进 `out/main/index.js`：

| 变量 | 作用 | 默认值 |
|---|---|---|
| `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` | 组件 manifest URL（逗号分隔多节点） | `https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json,http://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json` |
| `OCTOP_DESKTOP_URL` | 远程瘦壳加载的后台地址 | 空（空则走本地后端模式） |

运行时仍可用同名环境变量覆盖（`environment.ts` 里 `firstNonEmpty(process.env.OCTOP_DESKTOP_VIDEO_COMPONENTS_URL, VIDEO_COMPONENTS_URL)`）。

打包成远程薄壳单文件 exe：

```powershell
cd D:\Octop-electron
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-remote-exe.ps1 -Mirror
# 产物：desktop/src/release-remote/Octop-remote-windows-amd64-<版本>.exe
```

换组件版本时改 `desktop/src/electron.vite.config.ts` 里的默认值，或在打包前显式传环境变量：

```powershell
$env:OCTOP_DESKTOP_VIDEO_COMPONENTS_URL = "https://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json,http://dw.mengxa.com/video-components/1.4.4/win-x64/manifest.json"
```

> ⚠️ **测多节点域名时必须绕开本机代理**（`curl --noproxy '*'` 或直连）。
> 否则代理会重新解析 DNS，让 `--resolve` 失效，把所有节点误判为不可用。


> **绿色包里没有 `video-runtime/` 骨架，这是有意的**：已发布的 `core.zip` 本身就带
> Node、worker 和 Remotion 依赖。正式包的首次安装落在 `Octop.exe` 所在目录下的
> `data/video-runtime/`，兼容已存在的同级运行时。日志位于 `data/logs/desktop/desktop.log`。
> 用 Windows 实际产物验收时参照[绿色版目录契约](./windows-green-directory.md)。
>
> 打包时注意 **7-Zip 不能把归档写进正在被归档的目录**（会把自己越写越大，实测膨胀到
> 968 MB）；仓库脚本用临时目录做暂存区绕开这个坑。

> 也可以用仓库自带的发布脚本（它会串起前端 → portable → 校验 → 打包）：
> `bash desktop/package-release.sh windows-amd64`。
> 但它走的是远程版/完整版，**slim 变体目前只能直接调 `wails3 task package`**。

---

## 四、运行时 URL 是关键

slim 客户端把运行时地址**编译期写死**进 exe。地址必须在用户首次启动前就公开可达，
否则首启会下载失败（客户端会重试，但用户看到的是报错）。

运行时本体 **~290 MB**，放不进 Gitee 附件（100 MB 上限），所以留在 GitHub Release：

```
PORTABLE_RUNTIME_URL=https://github.com/zhuimeng2026-hub/Octop/releases/download/v1.4.0-gitee.1/Octop-portable-windows-amd64-1.4.0.zip
```

**这个 zip 必须先上传到该 Release，客户端才能用**——URL 里的 tag 和文件名要跟实际
上传的对得上。先传 zip，再打客户端（打客户端不用等 zip，但发布顺序要对）。

> 客户端支持逗号分隔的多个地址、按顺序 fallback（`main/runtime/download.ts` 的按序 fallback），
> 将来要加对象存储/CDN 镜像时再补第二个地址，不用改客户端。

> **如果只是想让国内用户用起来**：优先发**远程版**（thin）——它不下载运行时，
> 全部资源都在 Gitee 上，国内访问无障碍。slim 版首启要从 GitHub 拉 290 MB，
> 国内速度取决于 GitHub 的可达性。

下载会**断点续传**：中途断网或杀进程，下次启动从断点继续，不会从头再下。

**更稳的做法：给 manifest**

只给 zip 地址时客户端没有校验和，镜像给了坏包只能等下次重试。改用 manifest
（描述版本、分片、镜像、sha256）就能强校验：

```bash
cd desktop/src
wails3 task package \
  ARCH=amd64 \
  VERSION=1.4.0 \
  PORTABLE_RUNTIME_MANIFEST_URL="https://github.com/zhuimeng2026-hub/Octop/releases/download/v1.4.0-gitee.1/manifest.json"
```

manifest 长这样（`format` 是 `zip` 或 `tar.gz`，`urls` 是有序镜像列表）：

```json
{
  "version": "1.4.0",
  "parts": [
    {
      "id": "runtime",
      "urls": ["https://github.com/zhuimeng2026-hub/Octop/releases/download/v1.4.0-gitee.1/Octop-portable-windows-amd64-1.4.0.zip"],
      "size": 304087040,
      "sha256": "…",
      "format": "zip",
      "stripRoot": true,
      "required": true
    }
  ]
}
```

> manifest 和它描述的 zip 都得先传到 Release 上，客户端才能用；
> `PORTABLE_RUNTIME_MANIFEST_SHA256` 可以把 manifest 自身的校验和也写死进 exe。

详见 [desktop-bootstrap-installer.md §0.4](desktop-bootstrap-installer.md#04-怎么用)。

---

## 五、发布到 GitHub Release 与 CNB

### 5.1 先把产物传上 GitHub Release

`scripts/cnb-release/` 那条链路从 GitHub Release 拉附件，所以桌面发版要先完成。
上传脚本（GitHub Release 侧）在 `scripts/upload_release_asset.sh`：

```bash
# 在有 GitHub token 的机器上（token 放 ~/.github_token 首行，或设 $GH_TOKEN）
bash scripts/upload_release_asset.sh <release-id> desktop/portable/release/Octop-portable-windows-amd64-1.4.0.zip
bash scripts/upload_release_asset.sh <release-id> desktop/src/release/Octop-desktop-windows-amd64-1.4.0.zip
```

### 5.2 再发 CNB

```bash
export CNB_TOKEN=<CNB 访问令牌，对发布仓库有 repo-release:r/rw 权限>
bash scripts/cnb-release/publish_from_github.sh \
  --tag v1.6.0 \
  --source-repo zhuimeng2026-hub/Octop \
  --repo mengxa.com/ZHIYINGJIANG
```

它会：拉 GitHub Release 里**属于 Windows**的资产 → 生成 Release 说明 →
同步下载页 → 建 CNB Release 并上传。

> **CNB 单个 Release 附件上限 5 GB**，Windows 绿色包（约 1.1 GB）直接作为附件上传，
> 不再有「超限就只给 GitHub 外链」的兜底。详见 [cnb-release.md](./cnb-release.md)。

> 平台过滤是默认行为（`--platform windows`），跟"本轮只提供 Windows 版"一致；
> 要发全平台就传 `--platform all`。wheel / sdist / fnOS 包不带平台名，但也不分发。

> 也可以在 GitHub Actions 里 dispatch `CNB Release` 工作流（需要仓库 Secret
> `CNB_TOKEN`），但那个工作流目前因 fork 的 Actions 被禁用而跑不起来。

---

## 六、验证清单

出包后逐项确认：

- [ ] 测量 CI 产物 `Octop-desktop-windows-amd64-1.4.0.zip` 的体积（当前实测约 **1.1 GB**）；CNB 单附件上限 5 GB，**在限内**，直接作为 Release 附件上传
- [ ] 在一台干净 Windows 上解压 → 双击 `Octop.exe` 运行 → 状态栏出现"正在下载运行环境… N%" → 完成后 dashboard 能打开
- [ ] **断网再启**：已下载的运行时不再下载，直接可用（离线可用）
- [ ] 下载中断（杀进程）后重启：从断点继续，不是从头再下
- [ ] `Octop-portable-windows-amd64-1.4.0.zip` 已上传到 GitHub Release，**且 URL 可公开下载**（拿无痕窗口试）
- [ ] 解压后运行时落在 `~/.octop/portable`（即 `OCTOP_HOME` 下，不是 Program Files）

---

## 七、常见坑

> ⚠️ **打包前必读**：[desktop-build-exclude-list.md](./desktop-build-exclude-list.md)
> ——**哪些目录不该进发布版本**（`electron/dist/data` 1.29 GB、`release/video-components` 1.7 GB
> 等），以及压缩档位（`-ZipCompressionLevel`）的速度/体积权衡。
> 不看这份清单，打出来的包会是 3.4 GB / 70,632 个文件，压缩要 25 分钟。

| 现象 | 原因 | 处理 |
|---|---|---|
| `wails3: command not found` | 没装或不在 PATH | `go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0-beta.13`，确认 `%GOPATH%\bin` 在 PATH |
| 双击 `Octop.exe` 提示"Windows 已保护你的电脑" | 解压出来的文件仍带"来自互联网"标记（Mark of the Web） | 先运行绿色包目录里的 `Unblock.bat`；或右键 exe → 属性 → 勾选"解除锁定"；也可右键 zip → 属性 → 勾选"解除锁定"后重新解压 |
| 安装后首屏白屏 | 没构建前端 | 补 `make build-frontend` 再重打 |
| `aliyun-python-sdk-core has no usable wheels` | 在 Linux/macOS 上交叉构建 Windows portable | portable 必须在 Windows 上构建 |
| 装完提示找不到 `pywintypes` | pywin32 的 DLL 没就位 | `package.sh` 会自动拷；确认走的是 `package.sh` 而不是手工拼 staging |
| arm64 包打出 amd64 的内容 | x64 Git Bash 上把 arm64 误判成 amd64 | 用 arm64 机器，或显式设 `GREEN_HOST_PLAT=windows-arm64` |
| slim 客户端首启 404 | 运行时 URL 指向的 zip 还没发布 | 先传 zip 再分发客户端；URL 是编译期写死的，改地址要重打 |
| slim 客户端连了远程服务、没下载运行时 | 构建时没清掉 `DEFAULT_SERVER_URL` | 传 `PORTABLE_RUNTIME_URL` 时打包任务会自动置空远程地址；确认用的是 `package:slim` |
| **客户端只能出一个视频，选不了多平台** | **已发布的视频组件（staged runtime / CDN 上的 `core.zip`）是旧的** | `runtime.json` 缺 `outputBatchVersion: 1` → 壳侧批量能力恒为 false → 多平台面板整块不渲染。详见 §7.1 |
| **下载的 exe 与 zip 里的 exe 功能不一样**（一边有多平台、一边没有） | **两个下载入口 + 旧 tag 产物混用**：裸 exe 与 zip 内 exe 同名，用户比对的是不同批次的构建 | 只发绿色 zip 一个入口（下载页只留一个下载口），产物一律由 CI 从 tag 现打。详见 §7.2 |

### 7.1 多平台输出被静默关掉：`runtime.json` 缺 `outputBatchVersion`

**现象**：视频制作向导里选不了抖音 / 小红书 / B站 等多个平台，只能出一个视频。
界面不报错，只是**批量面板整块不出现**（前端拿到的 `batchSupported` 为 false）。

**根因**：批量能力由**运行时产物**的 `runtime.json` 声明，不是由代码声明：

| 位置 | 判据 | 不满足时的后果 |
|---|---|---|
| `desktop/src/main/video/environment.ts` `runtimeSupportsBatch()` | `runtime.json` 的 `schema` / `templateVersion` / `outputBatchVersion` 都对 | `environmentStatus.outputBatchSupported=false` → 前端隐藏批量面板 |
| `desktop/src/main/video/job-manager.ts` 批量渲染 | 同上 | 批量渲染直接返回 `BATCH_UNAVAILABLE` |
| `desktop/src/main/video/environment.ts`（Electron 壳） | `manifest.outputBatchVersion === 1` | 同上（Electron 侧同判据） |

前端还有第三道闸门 `supportsLocalRenderTargets()`（读 `window.octopDesktopLibrary.renderTargetsVersion`），
由壳注入、恒为 1——**所以问题一定出在 runtime 产物上，不在前端**。

**判据**：

```bash
# 期望看到 "outputBatchVersion": 1
cat desktop/src/video-runtime/runtime.json
```

缺这个字段说明 runtime 早于多平台功能。

**修复**：重建 staged runtime，再重新打包并发布组件（**只改 `runtime.json` 不够**——
`desktop-worker.mjs` 也必须是新版，否则 worker 不认 `--targets`，参数会被静默忽略）：

```bash
# 1) 在 Windows 主机上重新 stage runtime（会联网拉 Node 与 headless shell，慢）
#    （脚本会覆盖 desktop/src/video-runtime/）
./scripts/release-video-components.sh \
    --base-url https://dw.mengxa.com/video-components/<新版本>/win-x64 --build-runtime

# 2) 打包 + 上传组件（版本目录要换，否则用户拿到的还是旧包）
./scripts/release-video-components.sh \
    --base-url https://dw.mengxa.com/video-components/<新版本>/win-x64 \
    --host ... --upload

# 3) 重打客户端（manifest URL 写死在 exe 里，指向新版本目录）
```

> **增量更新（仅限本机自测，省掉浏览器重下载）**：全量重建会把 headless shell 重新下一遍，
> 而**浏览器与 `node_modules` 通常已经就位且没变**——只有 `desktop-worker.mjs` /
> `render.mjs` / `project.mjs` / `src/` 与 `runtime.json` 需要更新：

```bash
# 先确认依赖没变（变了才需要 npm ci）
diff remotion/package.json desktop/src/video-runtime/package.json && echo "依赖一致，可增量更新"

# 覆盖源码（保留 node_modules 与浏览器）
cp remotion/desktop-worker.mjs remotion/render.mjs remotion/project.mjs desktop/src/video-runtime/
cp -r remotion/src/. desktop/src/video-runtime/src/
```

> 增量更新**只适用于本机自测**。要发给用户，仍必须走全量重建 + 重新打包上传——
> 发布的 `core.zip` 里 `runtime.json` 与 `desktop-worker.mjs` 必须来自同一次构建。

**验证**（改完 runtime 后，三项判据缺一不可）：

```bash
cat desktop/src/video-runtime/runtime.json | grep outputBatchVersion   # → "outputBatchVersion": 1
grep -c -- '--targets' desktop/src/video-runtime/desktop-worker.mjs     # → > 0
```

再跑一次真实验证渲染刷新 `ready.json` 的指纹（worker 变了指纹就变，
否则自检会一直报 `ENV_NOT_VERIFIED`）：

```bash
cd desktop/src/video-runtime && ./node.exe desktop-worker.mjs --verify \
    --cache "$USERPROFILE/.octop/desktop-video-environment"
```

> ⚠️ **两个必须同步的产物**：`core.zip` 里的 `runtime.json` **和** `desktop-worker.mjs`
> 来自同一次 staged runtime 重建。从 CDN 下载的旧 `core.zip` 里两者都是旧的——
> **本机修好不等于用户修好**，组件必须重新发布，且必须发到**新的版本目录**
> （`--base-url` 里的 `<版本>/<target>` 换掉）；旧目录里的文件被原地覆盖会让已装
> 组件的客户端走缓存、拿不到新包。

### 7.2 同一个版本，裸 exe 有多平台、zip 里的没有

**现象**：从 Release 页直接下载 `Octop.exe`，客户端有多平台批量输出；从同一个
Release 下载 `Octop-green-*.zip` 解压，却只有单视频输出。两者看着是"同一版本的两个入口"。

**根因是两层叠加，都不是打包把 exe 改坏了**：

1. **两个下载入口 + 同名文件**。Release 同时挂裸 `Octop.exe` 和 zip，而 zip 里那个文件
   **也叫** `Octop.exe`。用户比对"我下载的 exe"和"zip 里的 exe"时，实际上是两个不同
   批次的构建，很容易把**更早 tag 的旧 zip**（本地存了几天的那种）当成当前版本，
   于是"同一版本功能不一样"。
2. **壳能力只由壳决定**。多平台面板的闸门是 `supportsLocalRenderTargets()`
   → `window.octopDesktopLibrary.renderTargetsVersion === 1`，这个对象由壳注入。
   **壳里没有本机素材库桥接就什么都没有**。

**判据**（拿两个文件对照，不要凭大小/日期猜）：

```bash
# 1) 两个文件的 sha256 是否相同 —— 不同就是两个批次，不用再往下看功能
sha256sum Octop.exe unzipped/Octop.exe

# 2) 壳里到底有没有桥接（0 = 缺，禁止发布）
strings -n 8 Octop.exe | grep -Fc octopDesktopLibrary        # 期望 >= 1
strings -n 8 Octop.exe | grep -Fc 'renderTargetsVersion'     # 期望 >= 1
```

另注：同一份源码在**不同目录**重新 `go build`，sha256 会有差别，但只差 PE 头的
Go build ID（约 40 字节，`-trimpath` 下前两段 nonce/路径哈希变、第三段内容哈希不变）。
**功能字符串计数一致就是同一个功能**；CI 产出的 sha256 与本地原地构建不同，属正常。

**处理**（已固化，别再手工发版）：

- **只发一个产物：绿色 zip**。下载页只留一个下载入口
  （`scripts/cnb-release/REPO_README*.md`），不再单独挂裸 exe。
- **产物一律由 CI 从 tag 现打**：`.github/workflows/octop-desktop.yml` 出 Windows 绿色 zip
  并挂到 GitHub Release，`cnb-release.yml` 再镜像到 CNB 下载页。
  **不要**"复用上次 release 的 exe"——纯前端改动才可能不用重打壳，本机素材库、
  文件对话框、本地渲染这类能力都在壳里。
- Release 正文里**不能**再写"前端远程加载，无需重打 exe"这种话，除非已确认本次改动
  完全在 `dashboard/` 内且不依赖新的壳侧 IPC。

### 7.3 桌面壳显示「本机视频制作仅在桌面客户端中可用」

**现象**：在 `release-remote` 打开「制作视频」，显示「本机视频制作仅在桌面客户端中可用。」
或「本机渲染需要桌面客户端」，本机素材库/本机出片不可用。

**先判形态：这多半不是缺陷**。产品口径见 [PRD §3.2.1](./PRD.md#321-pc-桌面端视频制作能力范围入口与打包义务2026-11-30-补入)：
- **远程 thin 壳**（`release-remote`）是既有且一直在用的 Web 路径产品，按设计只注入视频桥，
  显示该提示**符合预期**。不要改 `preload/video.ts`、不要补 `octopDesktopLibrary`、不要把它当故障修。
- **本地完整版**（`build-exe.ps1`）才承担本机出片；只有在这个形态上出现该提示才是缺陷。

**按顺序核对（先判形态，再谈修复）**：

1. **壳形态与注入的桥**。前端 `isLocalLibraryAvailable()` 只认 `window.octopDesktopLibrary?.request`。
   远程 thin 壳的 preload `desktop/src/preload/video.ts` 按设计**只暴露 `octopDesktopVideo`**
   （文件头注释："no octopDesktop, no local file/shell surface"）→ 必然 browserMode → 必然显示该提示。
   判定命令：
   ```bash
   # 无 octopDesktopLibrary 即为远程薄壳（符合预期，不是缺陷）
   strings -n 8 "release-remote/win-unpacked/resources/app.asar" | grep -o octopDesktopLibrary | head -1
   # 壳产物内固化了远程 URL = 远程壳
   strings -n 8 "release-remote/win-unpacked/resources/app.asar" | grep -o "https://ocbot.aixifs.com/videogen" | head -1
   ```
   **若用户要的是本机出片**：发**本地完整版**（`build-exe.ps1`），不要改远程壳。

2. **远程壳的前端 bundle 是否为最新**（仅在要更新远程壳 UI 时才做）。`build-remote-exe.ps1`
   只构建壳、**不构建/不同步前端**；远程壳加载 `https://ocbot.aixifs.com/videogen` 部署的
   `src/octop/dashboard/`。改了前端但 bundle 未部署，壳仍跑旧逻辑：
   ```bash
   cd dashboard && npm run build            # 生成 src/octop/dashboard/
   # 将 src/octop/dashboard/ 部署到 videogen 服务器，核对 index-*.js 指纹已更新
   ```
   **只重打 exe 不会带回新 UI**。这与本机出片能力无关。

3. **完整版是否被错打成远程壳**（本地完整版才适用）。`electron.vite.config.ts:35` 把
   `process.env.OCTOP_DESKTOP_URL` 固化为 `REMOTE_DASHBOARD_URL`。环境变量残留时，
   本地完整版会变成远程薄壳，于是出现本条现象。`build-exe.ps1` §2.5 已加「清空变量重建 +
   断言产物无 `typeof "https://..."` 残留」，打包时不得绕过。

**发版前真机验收**：只对**注入完整桥**的壳执行——左栏「视频制作」「本机素材库」「视频生成环境检测」
三入口可点 → 素材库能列本机素材 → 勾选素材进入向导 → 环境就绪时能提交本机渲染。
远程 thin 壳按 Web 路径验收，不以该提示作为失败判据。

### 7.4 桌面壳起了本机后台（违反 S7）

**现象**：桌面壳运行时本机出现 `python.exe` / `octop run` 进程；壳日志出现
`starting sidecar on 127.0.0.1:<port>`；桌面壳连的是 `127.0.0.1` 的 API 而不是外部后台。

**这是违反 S7**（[PRD §4.1 S7](./PRD.md#41-桌面壳启动登录形态与功能的硬约束红线)）：
桌面壳**调试与正式部署一律走外部后台，不启动本机后台**。本机只保留渲染 worker。

**当前代码里的触发条件与收口点**：

| 触发点 | 位置 | 收口方向 |
|---|---|---|
| 未设 `OCTOP_DESKTOP_URL` 时走本机 sidecar 分支 | `desktop/src/main/index.ts`（`startBackend()` / `SidecarSupervisor`） | 缺外部后台地址时**明确报错退出**，不再静默起本机后台 |
| 内嵌页面 `/api/*` 硬编码转发到本机 sidecar 端口 | `desktop/src/main/protocol/stream-proxy.ts`（`toBackendUrl()`） | 转发目标改为外部后台地址 |
| WebSocket 中继只连 `127.0.0.1:<backendPort>` | `desktop/src/main/protocol/ws-relay.ts` | 中继上游改为外部后台地址 |
| 调试脚本起本机后台 | `desktop/src/scripts/run-dev.sh`（`OCTOP_PORTABLE_DIR=.dev-runtime`）、`desktop/package-dev.sh`（`uv run octop run --reload`） | 统一走外部后台；本机后台如需调试，另开终端手工启动（属后端开发流程） |

**判定命令**：

```bash
# 1) 桌面壳运行期间不应有本机后台进程（Windows）
tasklist | findstr /I "python.exe"
# 2) 壳日志不应出现 sidecar 启动记录
grep -i "starting sidecar on" "$OCTOP_HOME/logs/"*.log
```

> **别把渲染 worker 当成本机后台**：渲染引擎（Node + Remotion + Chromium，落 `video-runtime/`）
> 是按需下载的**本机执行器**，进程形态是 `node.exe`，**允许且必须保留**（见 S4/S6）。
> 判据是「是否提供 `/api/*`、WebSocket、认证与业务数据」——**是后台则必须外部，是渲染则仍在本机**。

**打包注意事项（2026-11-30 已剥离 Python runtime）**：桌面壳产物**不再携带**便携 Python
runtime，`resources/portable` 下只有内嵌 Dashboard 静态前端。具体改动：

| 位置 | 剥离前 | 剥离后 |
|---|---|---|
| `build-exe.ps1` | 校验 `runtime\python.exe` / `launch.py`，把整个绿色目录压成 `Octop-portable-*.zip` 放进 `resources/portable` | 只把 `src/octop/dashboard` 同步到 `resources/portable/packages/octop/dashboard`；构建前清除旧 zip / `portable-version.json` / `resources/sidecar`；断言产物无 `python.exe` / `launch.py` / `start.*` |
| `electron-builder.config.ts` | `extraResources` 带整个 portable 树（含 zip）；NSIS `include` 注释提到 tar 解压 | `extraResources` 只带内嵌 Dashboard；`nsis` 块与 `include` 已删除，`win.target` 改为 `["zip"]`（只出免安装绿色包） |
| `installer.nsh` | `customInstall` 用 tar.exe 把 zip 解压到 `resources\sidecar` 并 `compileall` | **文件已删除**（随 NSIS 安装链一起移除，Windows 只交付免安装绿色包 zip） |
| `pack-green.ps1` | 桌面壳打包链路的一部分 | **不再调用**；它产出的绿色服务端包仍含 runtime（属服务端部署范畴，合法） |

**为什么这样做**：S7 收口后壳读 `<resources>/portable/packages/octop/dashboard`（展开目录），
而旧 NSIS 打包链只往该目录放 zip、靠 NSIS 解压到 `resources/sidecar`——路径已错位。剥离顺带
消除了这个错位：dashboard 直接以展开目录进包，壳无需任何解压即可读到。

**实测验证**（`build-exe.ps1 -DirOnly`）：`win-unpacked/resources/portable` 下仅
`packages/octop/dashboard`（50.1 MB 静态资源），全产物无 `python.exe` / `launch.py` /
`sidecar`，`BACKEND_URL` 已固化进 `app.asar`。

> 绿色**服务端**部署包（`pack-green.ps1` → `Octop-portable-*.zip`）仍含 runtime，
> 因为 `start.bat` 要起本机后台对外提供服务——这是 S7 允许的**服务端部署**，与桌面壳无关。
> 不要把这两种「绿色包」混为一谈。

> **本节不阻塞 S7 成立**：S7 的判定是「壳运行期间不出现本机后台进程」，
> 冗余文件在包里但不被启动，不违反 S7；但违反 §5 的「绿色版更小」目标，属后续优化项。

---

## 八、参考：CI 里对应做什么

`.github/workflows/octop-desktop.yml` 的 `package` job 就是上面这套的自动化版本
（`bootstrap-runtime.sh` → `package.sh` → `pnpm exec electron-builder --config electron-builder.config.ts --win --x64 --publish never` → 上传 `.zip` artifact →
挂到 GitHub Release）。它的矩阵 2026-12-02 起收敛为 **linux-amd64 +
windows-amd64**（PR 只跑 windows-amd64），见
[交付矩阵 §7](./RELEASE-MATRIX.md#7-支持平台矩阵与冻结口径2026-12-02-定)。
Windows 相关的两个额外动作：

1. 打包默认走 electron-builder 的 `win.target: ["zip"]`（CI 不变）；`build-exe.ps1 -Target both/exe` 可追加 portable 单文件 exe，两种都没有 NSIS 安装向导
2. 用 `windows-latest` 原生 runner（不能交叉；`windows-11-arm` 已随 arm64 冻结下线）

> 该工作流目前在本 fork 跑不起来：fork 的 Actions 在 GitHub 侧被禁用
> （`actions/permissions` 显示 enabled，但 dispatch 一律返回
> `422 Actions has been disabled for this repository`），需要在网页上重新启用。

---

## 相关文件

| 主题 | 位置 |
|---|---|
| 打包配置（Electron Builder） | `desktop/src/electron-builder.config.ts` |
| portable 运行时构建 | `desktop/portable/package.sh`、`bootstrap-runtime.sh` |
| 一键发布脚本 | `desktop/package-release.sh` |
| 运行时下载实现（客户端侧） | `desktop/src/main/runtime/`、`desktop/src/main/video/download.ts` |
| CNB 发布 | `docs/cnb-release.md`、`scripts/cnb-release/` |
| 瘦安装器方案与未实现项 | `docs/desktop-bootstrap-installer.md` |
