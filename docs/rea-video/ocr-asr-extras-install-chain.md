# rea-video OCR/ASR 依赖安装链路（壳内从 cnb.cool 下载 → 解压安装）

> **文档目的**：把"桌面端一键安装 OCR/ASR"的完整实现链路写清楚，供独立会话复核与修复。
> **状态**：实现已完成并通过类型检查与单元测试，但**尚未实机端到端验证**（见 [§9 未闭环项](#9-未闭环项复核重点)）。
> **撰写时间**：2026-12-10
> **适用版本**：`rea-video` 锁定版本 `f7257dc07ec2cbf7d280cb46392b95eca9e604b3`

---

## 1. 背景：为什么不用 MCP 的 `install_extras`

原来的"一键安装"按钮调用 rea-video MCP 的 `install_extras` 工具，其实现（组件侧 `rea_video/api.py`）执行：

```bash
pip install -e ".[ocr,asr]"
```

这条链路有三个**已实测**的致命问题：

| 问题 | 实测证据 |
|---|---|
| 走公网 PyPI，与自建分发点无关 | `pip config list` 为空 → 默认源 `pypi.org`；extras 安装完全绕开 CNB 私有仓 |
| PEP 668 拒绝安装 | 打包内嵌的 uv Python 带 `EXTERNALLY-MANAGED` 标记，pip 报 `externally-managed-environment`，命令里**没有** `--break-system-packages` |
| 从设计上就没进打包范围 | `scripts/build-exe.ps1` 无任何 `[ocr]`/`[asr]` 安装步骤；组件自检只验 `requiredModules`（numpy/cv2/onnxruntime…），OCR/ASR 属 `capabilities`，不验 → 自检报 `DEPS_OK` 但 capabilities 依然 false |

**结论**：`capabilities` 报 `ocr:false / asr:false` 是**如实反映**，不是残留 bug。

## 2. 目标架构

绕开 pip 与公网，改为：**壳内下载一份已验证的依赖归档 → 直接解压进已装组件的 `site-packages/`**。

```
┌─────────────┐
│  Dashboard  │  「一键安装」按钮
│  (renderer) │
└──────┬──────┘
       │ invokeExternalApp / bridge.installReaVideoExtras(loginToken)
┌──────▼──────────────────────┐
│  Electron 主进程 (main)      │
│  IPC: externalAppsInstallExtras
└──────┬──────────────────────┘
       │ installReaVideoExtras()
       ├─► ① fetchComponentDownloadConfig(backendBase, loginToken)
       │      → GET {backend}/api/providers/component-download
       │      → { manifest_url, token, ... }   ← 服务端下发只读令牌，客户端零内置明文
       │
       ├─► ② resolvePartURLs(["rea-video-extras-<version>.zip"], [manifest_url])
       │      → 相对 manifest_url 所在目录解析出完整下载地址
       │
       ├─► ③ downloadToFile(url, zipPath, fetch)  ← 带 Authorization: Bearer <token>
       │
       ├─► ④ sha256File(zipPath) === EXTRAS_SHA256 ?   ← 硬编码校验值
       │
       └─► ⑤ extractSitePackages(zipPath, <component>/python/Lib)
              → 只写 site-packages/ 前缀条目，拒绝路径穿越/符号链接
```

**关键设计点**：

- **不走 pip** → 无 PEP 668 问题
- **不走公网** → 只访问服务端下发的分发地址
- **包内零明文令牌** → 每次安装都从服务端现取，可随时轮换/改仓库，无需重打包
- **sha256 硬校验** → 归档被篡改则拒绝安装

## 3. 分发点现状

| 项 | 值 |
|---|---|
| 仓库 | `mengxa.com/octop-electron-deploy`（CNB，私有） |
| Release tag | `dist-2026-12-09` |
| 归档名 | `rea-video-extras-f7257dc07ec2cbf7d280cb46392b95eca9e604b3.zip` |
| 体积 | 28,852,961 字节（≈28 MB），对比整包 156 MB（**18%**） |
| SHA-256 | `838cdfd61d8496795df5d2d82ffff3d45cb5f139b2f5d68e6f06e6015b552d6c` |
| 归档内结构 | 顶层 `site-packages/`，内含 10 个模块 |

归档内模块清单（**实测解压所得**）：

```
rapidocr_onnxruntime  + rapidocr_onnxruntime-1.4.4.dist-info
sherpa_onnx            + sherpa_onnx-2.0.4.dist-info
sherpa_onnx_core-2.0.4.dist-info
shapely                + shapely-2.2.0.dist-info + shapely.libs
pyclipper              + pyclipper-1.4.0.dist-info
```

**刻意排除**：

| 排除项 | 原因 |
|---|---|
| `opencv-python`（GUI 版，46 MB） | 会覆盖组件内已装的 headless `cv2`（这是 `install_skill.sh` 里 `dedupe_cv` 要删掉重装的东西） |
| `google/`（protobuf 命名空间） | 整包内**已有** `google`，覆盖会破坏既有 protobuf |
| `tqdm` / `six` | 整包内**已有**（实测 `tqdm-4.70.1.dist-info`、`six-1.17.0.dist-info` 均在），重复打入只撑大体积 |
| `sherpa_onnx_core-2.0.4.data/`（24 MB DLL） | 是 wheel 安装时投给 `Scripts/` 的原生库，`import sherpa_onnx` 不需要 |

> 注：`protobuf` 独立包也不需要——由整包内既有的 `google/` 提供。

## 4. 代码位置清单

### 4.1 新增文件

| 文件 | 作用 |
|---|---|
| `desktop/src/main/external-apps/rea-video-extras.ts` | 核心实现：坐标获取、URL 派生、下载、sha256 校验、安全解压 |
| `desktop/src/main/external-apps/rea-video-extras.test.ts` | 单元测试：URL 派生、路径穿越防护、解压写入 |
| `scripts/install-rea-video-extras.ps1` | 独立 PowerShell 安装脚本（不走服务端时给运维/客户用，凭据读 `~/.ssh/.cnb_token`） |

### 4.2 修改文件

| 文件 | 改动 |
|---|---|
| `desktop/src/shared/ipc-contract.ts` | 新增通道 `externalAppsInstallExtras` + 类型 `ReaVideoExtrasInstallResult` |
| `desktop/src/preload/index.ts` | 暴露 `externalApps.installReaVideoExtras(loginToken)` |
| `dashboard/src/utils/desktopBridge.ts` | bridge 接口加方法 + 镜像类型 |
| `desktop/src/main/index.ts` | 注册 IPC handler（`main/index.ts:1412` 附近） |
| `dashboard/src/api/reaVideo.ts` | `callInstallExtras()` 改为**优先**走新通道，失败降级旧 MCP 路径 |

### 4.3 提交状态

| 提交 | 内容 |
|---|---|
| `519be27b` | `build-exe.ps1`（随包预装）+ `publish-video-components.ps1`（凭据改造）+ `install-rea-video-extras.ps1`（新建） |
| **未提交** | 上述 4.2 的 5 个文件 + 4.1 的 `rea-video-extras.ts` / `rea-video-extras.test.ts` ——**壳内链路尚未进版本库** |

## 5. 核心实现细节

### 5.1 IPC handler（`desktop/src/main/index.ts`）

```ts
ipcMain.handle(
  IPC_CHANNELS.externalAppsInstallExtras,
  async (_event, token: unknown) => {
    return installReaVideoExtras({
      backendBase,
      loginToken: typeof token === "string" ? token : "",
      appDataDirectory: appDataDir,
      version: REA_VIDEO_COMPONENT_MANIFEST.version,
      fetchImpl: net.fetch as typeof fetch,
    });
  },
);
```

- `backendBase`：主进程启动时确定的后端地址（`https://ocbot.aixifs.com/videogen`）
- `loginToken`：**由 renderer 传入**（前端 `getAuthToken()`）——因为服务端的 `component_download_token` 需要用登录态去换
- `version`：取自 `REA_VIDEO_COMPONENT_MANIFEST.version`（版本锁）
- `fetchImpl`：`net.fetch`（Electron 的网络栈，避免 CORS/证书问题）

### 5.2 目标目录推导

```ts
const componentDir = join(options.appDataDirectory, "components", "rea-video", options.version);
const libDir = join(componentDir, "python", "Lib");
```

即解压根目录是 `<appData>/components/rea-video/<version>/python/Lib/`，
归档里的 `site-packages/<module>` 会被写成 `<appData>/components/rea-video/<version>/python/Lib/<module>`。

> ⚠️ **复核重点**：解压后模块落在 `Lib/` 而不是 `Lib/site-packages/`。
> Windows 的 site-packages 实际路径是 `Lib/site-packages`，而模块必须落进 `site-packages` 内才可被 import。
> 这一点在**开发态**（`python/Lib/site-packages`）已实测通过（见 §7），
> 但**打包态**的目录布局必须实机复核——见 [§9](#9-未闭环项复核重点)。

### 5.3 服务端坐标下发（`component-download.ts`）

```
GET {backendBase}/api/providers/component-download
Headers: Authorization: Bearer <用户登录 token>
→ { manifest_url, remotion_manifest_url, runtime_manifest_url, token }
```

- 服务端实现：`src/octop/api/routers/providers.py:538`
- 设置项 key：`component_download_manifest_url` / `component_download_token`
- 语义：token 是**只读、repo-scoped 的分发密钥**，注释明确写"任何登录用户都可安装组件，不需要模块权限"
- 失败时返回 `null` → 调用方回落到构建期内置坐标（**服务端不可达不应阻断安装**）

### 5.4 URL 派生（`resolvePartURLs`）

`component-installer.ts:126` 的现成函数：把相对文件名按 manifest_url **所在目录**解析。
因为 extras 归档与 `manifest.json` 同处一个 release 目录，派生结果即：

```
https://api.cnb.cool/mengxa.com/octop-electron-deploy/-/releases/download/dist-2026-12-09/rea-video-extras-f7257dc....zip
```

支持多镜像：第一个 URL 失败自动试下一个。

### 5.5 下载与校验

```ts
const authedFetch = (url, init) => fetchImpl(url, {
  ...init,
  headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${coordinates.token}` },
  signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),   // 120s
});
await downloadToFile(url, zipPath, authedFetch);
const digest = await sha256File(zipPath);
if (digest.toLowerCase() !== EXTRAS_SHA256) { /* 拒绝 */ }
```

- `EXTRAS_SHA256` **硬编码在源码里**（`rea-video-extras.ts:26`）→ 换版本归档时**必须同步改这个常量**，否则新包装不上。这是复核时要盯的点。
- 下载临时文件：`<appData>/components/.extras-tmp/`
- 失败会 `fs.rm` 清临时文件，可安全重试

### 5.6 安全解压（`extractSitePackages`）

两层防护：

1. **只写 `site-packages/` 前缀条目**，其余静默跳过
2. **拒绝危险条目**：含 `..` / 绝对路径 / 盘符前缀 / 符号链接（`entry.attr & 0o170000 === 0o120000`）
3. **目标逃逸检查**：`resolve(target)` 必须仍在 `resolve(componentLibDir) + sep` 之下
4. **解压膨胀上限**：`MAX_UNCOMPRESSED_BYTES = 256 MB`

### 5.7 前端接线（`dashboard/src/api/reaVideo.ts:1315`）

```ts
const bridge = getDesktopBridge()?.externalApps;
if (entry.source !== "manual" && bridge?.installReaVideoExtras) {
  try {
    const installed = await bridge.installReaVideoExtras(getAuthToken());
    if (installed.ok) {
      // MCP 会话在进程启动时缓存了模块列表；不关闭会话，
      // 下一次 capabilities 探测仍会报旧模块
      await closeExternalAppSession(entry.id).catch(() => undefined);
      return { ok: true };
    }
    if (installed.errorCode === "NO_COMPONENT" || installed.errorCode === "NO_COORDINATES") {
      return { ok: false, error: installed.message || installed.errorCode };  // 结构性问题，降级也修不好
    }
    // DOWNLOAD_FAILED 值得再走一次旧工具（老壳可能还有可用的 pip 路径）
  } catch { /* 通道不存在或传输错误 → 继续降级 */ }
}

// 降级：MCP install_extras（公网 pip，现状是坏的）
```

**判定分支**：

| 条件 | 行为 |
|---|---|
| `entry.source === "manual"` | 跳过新通道，直接走 MCP（手工条目没有受管目录可解压） |
| 新通道 `ok:true` | 关闭 MCP 会话（否则 capabilities 仍报旧值） |
| 新通道 `NO_COMPONENT` / `NO_COORDINATES` | 直接失败返回，不降级（结构性问题） |
| 新通道 `DOWNLOAD_FAILED` | 降级走旧 MCP `install_extras` |
| 新通道抛异常 / 通道不存在 | 降级走旧 MCP |

### 5.8 `entry.source` 判定（前端）

`reaVideo.ts` 约 380 行：

- **manual**：用户手工登记的外部应用条目（`source: "manual"`）
- **managed**：壳内受管组件（`source: "managed"`）
- 优先级：**manual 优先**（`manual ? manual : managedReady ? managed : null`）

> ⚠️ **复核重点**：截图显示"已安装 local checkout"，
> 说明壳内 `listManagedComponentInfo()` 把组件报成了 `version: "local checkout"`
> （`desktop/src/main/external-apps/manager.ts:244`：`item.developerOverride ? "local checkout" : ...`）。
> 若 `developerOverride` 为真，前端仍会把它当 `manual` 处理 → **新通道不会执行**。
> 需确认热加载启动时 `OCTOP_DEV_REA_VIDEO_DIR` / `OCTOP_DEV_REA_VIDEO_PYTHON` 是否被设置
> （`managed-registry.ts:170` 的 `readManagedComponentDeveloperOverrides`，仅 `isPackaged === false` 时生效）。

## 6. 错误码语义

`ReaVideoExtrasInstallResult.errorCode`：

| 错误码 | 触发条件 | 是否降级 |
|---|---|---|
| `NO_COMPONENT` | `<appData>/components/rea-video/<version>/python/Lib` 不存在 | ❌ 不降级 |
| `NO_COORDINATES` | 服务端未下发 `manifest_url` 或 `token`；或 URL 解析失败 | ❌ 不降级 |
| `DOWNLOAD_FAILED` | 下载失败 / 超时 / sha256 不匹配 / 解压失败 | ✅ 降级走 MCP |
| `null`（成功） | 安装完成 | — |

## 7. 已完成的验证

### 7.1 类型检查与单元测试（✅ 通过）

```
desktop  tsc --noEmit        → 0 error
dashboard tsc -b             → 0 error
desktop  node --test rea-video-extras.test.ts + component-download.test.ts → 11 passed
dashboard vitest run src/api/reaVideo.test.ts                              → 65 passed
```

### 7.2 归档本身的行为验证（✅ 通过，开发态路径）

用**发布归档本体**做的端到端验证（模拟"客户只缺 OCR/ASR"）：

```
① 从 staging 组件移走 10 个 OCR/ASR 模块
② 用组件自带 python 跑 capabilities → ocr=False asr=False   ← 复现客户缺依赖现场
③ 从归档解压 site-packages/* 到组件 python/Lib/
④ 再跑 capabilities → ocr=True asr=True ffmpeg=True           ← 归档确实管用
```

### 7.3 远程归档一致性（✅ 通过）

```
远程下载 dist-2026-12-09/rea-video-extras-f7257dc....zip
  → 字节数与本地一致
  → 实际 sha256 = 838cdfd6... == 清单值 == 源码硬编码值
```

## 8. 已知缺陷与设计权衡

### 8.1 硬编码 sha256 需手工同步

`EXTRAS_SHA256` 写死在 `rea-video-extras.ts:26`。换组件版本 → 必须同时：
1. 重新打归档
2. 更新 `EXTRAS_SHA256` 常量
3. 更新文件名（由 `version` 参数自动派生，无需手改）

**改进建议**：把 sha256 放进服务端 `component-download` 响应里，随坐标一起下发，避免硬编码漂移。

### 8.2 只支持受管组件，不支持本地 checkout

`entry.source === "manual"` 时不执行新通道（无受管目录可解压）。
开发者本地 checkout 场景下，OCR/ASR 仍需手工装进自己的 `.venv`。

### 8.3 覆盖式安装，不做依赖回滚

重复执行只是覆盖同名模块文件，不会清理旧版本残留的模块目录。属幂等但非事务性。

### 8.4 未做真实 Electron 端到端

§7.2 的验证是**用组件自带 python 直接跑**，绕过了壳内 IPC、令牌下发、URL 派生这三段。
这三段的组合行为**尚未在真实 Electron 里跑通**。

## 9. 未闭环项（复核重点）

按优先级排列，复核会话请逐项确认：

| # | 待确认项 | 为什么重要 | 建议验证方式 |
|---|---|---|---|
| 1 | **解压落点 `python/Lib/` vs `python/Lib/site-packages/`** | 模块必须落在 `site-packages` 内才能被 import。开发态实测通过，但打包态目录布局必须实机确认（见 §5.2） | 装包后在客户机上看 `<appData>/components/rea-video/<ver>/python/Lib/site-packages/` 是否出现 `rapidocr_onnxruntime` |
| 2 | **热加载下 `developerOverride` 是否为真** | 若为真，组件被报成 `local checkout`，前端判为 manual → **新通道整个不执行**（§5.8） | 启动 dev 壳后看 `<octopHome>/logs/desktop/desktop.log`，或直接查进程环境变量 `OCTOP_DEV_REA_VIDEO_DIR` / `OCTOP_DEV_REA_VIDEO_PYTHON` |
| 3 | **服务端 `component_download_token` 是否已配置** | 没配则 `NO_COORDINATES` → 安装直接失败 | 调 `GET /api/providers/component-download` 看 `token` 是否非空 |
| 4 | **真实 Electron 端到端** | §8.4 —— 壳内 IPC → 令牌下发 → URL 派生 → 下载 → 解压 → capabilities 变 true | 打包后实机点「一键安装」，同时看 `desktop.log` 的 `[extras]` 行 |
| 5 | **MCP 会话关闭后 capabilities 是否真刷新** | 若不刷新，UI 仍显示"未安装"（用户截图的表象） | 安装后点「重新检测」，看 UI 是否变绿 |
| 6 | **`EXTRAS_SHA256` 与远程归档一致性** | 漂移则静默拒绝安装 | 见 §7.3 的对比方式 |
| 7 | **下载 URL 的实际形态** | 派生地址若 404，说明 tag 或文件名与 release 不符 | 看 `desktop.log` 里 `[extras] download/extract failed from <basename>` 的 basename |

### 9.1 日志观测点

壳内日志：`<octopHome>/logs/desktop/desktop.log`，其中 `<octopHome>` 默认 `C:\Users\Admin\.octop`。

关键日志行：

```
[extras] download/extract failed from <basename>: <错误>      ← 失败路径
[extras] <basename> sha256 不匹配：<前12位>                       ← 校验失败
[extras] installed OCR/ASR extras from <basename>                ← 成功路径
```

> 注：`desktop.log` 有轮转，历史在 `desktop.<日期>.log`。

### 9.2 复现"缺依赖现场"的推荐做法

不要用 `pip uninstall`（会撞 PEP 668，且只删包不删依赖，反而制造更混乱的半残状态）。
**直接移走 `site-packages` 下的模块目录**最贴近"客户只缺这两个组件"的真实情况：

```powershell
$SP = "<appData>\components\rea-video\<version>\python\Lib\site-packages"
foreach ($M in @(
  "rapidocr_onnxruntime","rapidocr_onnxruntime-1.4.4.dist-info",
  "sherpa_onnx","sherpa_onnx-2.0.4.dist-info","sherpa_onnx_core-2.0.4.dist-info",
  "shapely","shapely-2.2.0.dist-info","shapely.libs",
  "pyclipper","pyclipper-1.4.0.dist-info"
)) { if (Test-Path "$SP\$M") { Move-Item "$SP\$M" "$SP\..\_removed_\$M" } }
```

移走后再点「重新检测」，应看到 OCR/ASR 变为"未安装"——这就复现了截图里的现场。

## 10. 附：相关脚本

### 10.1 `scripts/install-rea-video-extras.ps1`（独立安装路径）

不走服务端、直接从 CNB 下载归档并解压。适合运维批量处理或无 GUI 场景。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\install-rea-video-extras.ps1
```

- 凭据来源：调用 `scripts/cnb_npc_token.py` 的 `resolve_cnb_token()` → 读 `~/.ssh/.cnb_token`
- 已实测：本地 zip 路径、CNB 自动下载路径，均干跑通过
- ⚠️ 该脚本需**自带 UTF-8 BOM**（PowerShell 5.1 无 BOM 时按 ANSI 读，中文乱码）

### 10.2 归档重新打包流程

1. 从 wheel 目录解包合并为 `site-packages/` 镜像（8 个 wheel → 10 个模块条目）
2. 排除 `opencv-python` / `google/` / `tqdm` / `six` / `.data`
3. 打成 `rea-video-extras-<version>.zip`
4. 上传：`publish-video-components.ps1 -UpdateOnly -Files @(<zip路径>)`
5. **同步更新** `rea-video-extras.ts` 的 `EXTRAS_SHA256`

wheel 归档目录（本机）：`utils/video-extras-wheels/`（8 个 wheel，37 MB）

---

## 附录：相关文件速查

```
# 核心实现
desktop/src/main/external-apps/rea-video-extras.ts          ← 主逻辑
desktop/src/main/external-apps/rea-video-extras.test.ts     ← 单测
desktop/src/main/external-apps/component-download.ts         ← 服务端坐标下发
desktop/src/main/external-apps/component-installer.ts       ← resolvePartURLs / 组件目录解析
desktop/src/main/external-apps/managed-registry.ts           ← developerOverride 判定
desktop/src/main/external-apps/manager.ts                    ← listManagedComponentInfo

# IPC 四层
desktop/src/shared/ipc-contract.ts
desktop/src/preload/index.ts
desktop/src/main/index.ts
dashboard/src/utils/desktopBridge.ts

# 前端
dashboard/src/api/reaVideo.ts                                ← callInstallExtras
dashboard/src/components/VideoBreakdownModal.tsx            ← 按钮接线

# 服务端
src/octop/api/routers/providers.py                           ← /api/providers/component-download

# 打包与发布
scripts/build-exe.ps1                                          ← 随包预装 OCR/ASR
scripts/publish-video-components.ps1                           ← 发布 + 凭据
scripts/install-rea-video-extras.ps1                          ← 独立安装脚本
scripts/cnb_npc_token.py                                     ← 令牌解析
```

## 11. 修复记录（2026-12-10 18:20）

截图现象（`local checkout` + OCR/ASR ❌）已定位并修复，涉及 §5.8 / §9-#2：

| 问题 | 修复 |
|---|---|
| 安装目标写死为 `<appData>/components/rea-video/<version>/python/Lib`，开发热加载下组件实际在 `OCTOP_DEV_REA_VIDEO_DIR` 指向的源码 checkout，目录不存在 → `NO_COMPONENT`，依赖永远装不进正在运行的解释器 | `rea-video-extras.ts` 新增 `resolveExtrasTargetDir()`：主进程从当前生效的受管注册项取 `componentDirectory/runtimePath/developerOverride`；开发源码解压到该 checkout venv 的 `Lib/site-packages`（POSIX 走 `lib/pythonX.Y/site-packages`），打包组件仍用既有 `python/Lib` |
| `local checkout` 被版本锁比较判为"组件过旧"，提示重新下载；但重新下载不会替换 shell 正在用的源码 checkout | `ManagedComponentInfo` / `ReaVideoManagedState` 增加 `developerOverride`：本地源码不算 stale，隐藏"重新下载组件"，改为显示"正在使用：本地开发源码"和"一键安装装进该源码虚拟环境"的提示 |

验证：desktop `tsc --noEmit` 0 error；dashboard `tsc -b` 0 error；
`rea-video-extras.test.ts + component-download.test.ts` 13 passed；`reaVideo.test.ts` 66 passed。
本机用发布归档本体（sha256 `838cdfd6…`）把 219 个文件装进 `rea-video/.venv/Lib/site-packages`，
以新进程跑 `capabilities` → `ocr=True asr=True ffmpeg=True`。

> 注意：「重新检测」只调用 MCP 的 `capabilities`，不会安装依赖。改完代码后仍需点一次「一键安装」
> （成功路径会关闭 MCP 会话），或直接重启壳后再检测；否则旧会话里缓存的导入结果仍是 ❌。
