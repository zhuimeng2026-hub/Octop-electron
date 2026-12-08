---
title: 绿色包随包自包含视频组件（-WithVideoComponents）实施记录
status: in-progress
created: 2026-12-06
baseline: develop @ a4123386
---

# 绿色包随包自包含视频组件（`-WithVideoComponents`）实施记录

> **本文是实施进度与断点记录。** 中断后请从 §5「进度状态」与 §6「下一步」继续，不要从头重做调研。

---

## 1. 目标

让 Windows 绿色包（免安装 ZIP）**自带** rea-video 与 capsule-cinema 两个视频组件及共享 Python 运行时，
使打包版开箱即用「视频拆解」与「重新渲染视频」，无需用户手工配置外部应用目录。

对应已有的受管组件机制：`desktop/src/main/external-apps/managed-registry.ts` 里的
`REA_VIDEO_COMPONENT_MANIFEST` / `CAPSULE_CINEMA_COMPONENT_MANIFEST`。

---

## 2. 现状（调研结论，2026-12-06）

### 2.1 组件源码不在本仓库

全仓库搜索 `rea_video` / `capsule-cinema` / `rea_video_mcp.py` / `run_concat.py` / `remake_reference.py`：**零命中**。
两个组件是独立仓库（`zhuimeng2026-hub/rea-video`、`capsule-cinema`），本仓库只保留清单、注册器、校验与调用适配层。

### 2.2 打包链路完全不涉及组件

| 环节 | 文件 | 结论 |
|---|---|---|
| electron-builder 资源 | `desktop/src/electron-builder.config.ts` | `extraResources` 只有 icon / `portable`(dashboard) / 可选 `resources/tools` / SSO host；**无 components 条目** |
| 打包排除 | 同上 `files` | 明确 `!video-runtime/**` |
| 本地 EXE 打包 | `build-exe.ps1` | 「随包媒体工具」只处理 ffmpeg/ffprobe/字体（默认不随包，体积约束） |
| 服务端绿色包 | `pack-green.ps1` | 只装服务端 Python runtime，与桌面组件无关 |
| CI | `.cnb.yml` / `.github/workflows/` | 搜不到任何 component 步骤 |

### 2.3 组件「安装」这一步在产品里没接线

`ManagedComponentInstaller.installFromDirectory()` **只被 `managed-installer.test.ts` 引用，生产代码零引用**；
`desktop/src/main/index.ts` 只 import 了 `managed-registry`，**没有 import `managed-installer`**。

即：清单锁定版本 ✅ / 路径解析注册校验 ✅ / **安装 ❌** / **下载器 ❌** / 调用适配 ✅。

`docs/design/portable-video-components/P0A-AUDIT.md` 自述：「本批不包含下载器」。

### 2.4 打包版为什么认不到 `D:\rea-video`

`desktop/src/main/index.ts:273`：

```ts
const strictWindowsGreen = app.isPackaged && process.platform === "win32";
```

打包版启用**严格绿色模式**后，`external-apps/preset-paths.ts` 的 `resolvePreset()` **不再回退**到
`D:\rea-video` 这类 legacy 手工路径，只认应用目录内的 `components/` 与 `runtime/python/python.exe`。
这是设计（`docs/windows-green-directory.md`），不是 bug。

### 2.5 本机组件现状

| 项 | 值 |
|---|---|
| rea-video 源码 | ⚠️ **`D:\Octop-electron\rea-video`**（在 Octop-electron 仓库内，git 远端 `github.com/zhuimeng2026-hub/rea-video`，上游 `github.com/JuneYaooo/rea-video`）；HEAD `d7f0149`，venv 411.8MB |
| rea-video 清单 SHA | `d7f01491e7a53286b6c224c71025e8215e147ce2`（2026-12-07 提交），**与当前 HEAD 一致** |
| capsule-cinema 源码 | `D:\capsule-cinema`（git 远端同上），`.venv` 1.3GB |
| 便携 Python | `desktop/portable/runtimes/windows-amd64`（67MB，**Python 3.12.12**） |
| Python 3.13 base | `C:\Users\huawei\.workbuddy\binaries\python\versions\3.13.12`（48.2MB，完整含 DLLs/Lib/Scripts/libs） |
| 已构建产物 | `desktop/src/release/win-unpacked/data/` 下**无** `components/`、**无** `components-data/` |
| 手工配置 | `desktop/src/release/win-unpacked/data/external-apps.json` = `[]` |

> ⚠️ 早期记录里的 `D:\rea-video` 路径**已失效**（目录已不在 D 盘根）。
> 权威路径以本节为准。

---

## 3. 目标目录契约

打包版（`app.isPackaged && win32`）的应用数据目录 = `<Octop.exe 同级>/data`（`index.ts:1894`），
受管组件根 = 该目录（`managed-components.ts` 的 `resolveManagedComponentPaths`）：

```
<Octop.exe 同级>/data/
├── components/
│   ├── rea-video/7a623e92cae35b21879423d14092c95eba006317/
│   │   ├── scripts/rea_video_mcp.py     ← 清单 entry
│   │   ├── rea_video/                   ← 包体
│   │   └── .venv/                       ← 该组件的依赖
│   └── capsule-cinema/5cae00e854a6b7940a6f0a172c7e5232dc9285ae/
│       ├── scripts/run_concat.py        ← 清单 entry
│       ├── lib/  capsules/  scripts/
│       └── .venv/                       ← 该组件的依赖
├── components-data/{rea-video,capsule-cinema}/   ← 运行时可写数据
├── cache/{rea-video,capsule-cinema}/
└── runtime/python/python.exe            ← 清单 runtime.executable
```

版本目录名**必须**等于清单里的 `version`（SHA），否则 `resolveManagedComponentPaths` 解析出的路径与清单不符。

---

## 4. 实施设计（已定）

### 4.1 方案：随包自包含（方案 A）

给 `build-exe.ps1` 加 `-WithVideoComponents`，在打包阶段把组件裁剪后放进绿色包的 `data/` 树。

**为什么不用「装进 venv 再改 pyvenv.cfg」**：两个组件各自带 `.venv`（431MB + 1.3GB），
且 `pyvenv.cfg` 的 `home` 指向构建机的绝对路径（rea-video 指向 WorkBuddy 内置 Python 3.13，
capsule 指向 uv 的 3.12），换机必失效。需在构建时把 base python 一起带进包并重写 `home`。

### 4.2 `build-exe.ps1` 新增参数

```powershell
[switch]$WithVideoComponents                       # 开关
[string]$ReaVideoSource = "D:\rea-video"           # 组件源码目录
[string]$CapsuleCinemaSource = "D:\capsule-cinema"
[string]$ComponentsPythonSource = ""               # 共享 base python；默认取 desktop\portable\runtimes\<plat>
```

### 4.3 需要复制的组件内容（裁剪，排除历史产物与模型缓存）

| 组件 | 复制 | 排除 |
|---|---|---|
| rea-video | `rea_video/`、`scripts/`、`i18n/`、`skills/`、`.venv/` | `dist/`、`out/`、`build/`、`docs/`、`tests/`、`eval/`、`*.egg-info`、`__pycache__` |
| capsule-cinema | `lib/`、`capsules/`、`scripts/`、`skills/`、`references/`、`local-channels/`、`index.js`、`package.json`、`.venv/` | `output/`、`tests/`、`examples/`、`docs/`、`__pycache__` |

模型/权重（`rea_video/capabilities/models/` 仅 120KB，是 YAML 配置不是权重）体积可忽略，
真正的权重是首次运行时下载（UVR ~216MB、SenseVoice ~160MB），**不进包**。

### 4.4 运行时策略（⚠️ 实测已推翻原方案，见此节）

#### 实测结论汇总（2026-12-06，全部在本机跑过）

| 方案 | 结果 |
|---|---|
| 相对 `home` 的 venv（`home = ../base`） | ❌ 不可行。CPython 报 `No Python at '"..\base\python.exe'`——venv 定位器把 `home` 当绝对路径 |
| 搬运 venv + 改 `pyvenv.cfg` 指向包内绝对路径 | ⚠️ 能解析，但**换机必失效**（绑死构建机路径），违反绿色版可搬移要求 |
| **base 3.12 + 合并 rea-video 的 site-packages** | ❌ **ABI 不兼容**。rea-video 的编译扩展全是 `cp313`（38 个 `.pyd`），在 3.12 下 `import numpy` 即崩 |
| **合并两个组件的 site-packages** | ❌ **mcp 主版本冲突**。rea-video 用 mcp **2.x**（`from mcp.server import MCPServer`），capsule 用 mcp **1.x**（`from mcp.server.fastmcp import FastMCP`）。后覆盖的会让另一个直接崩 |

#### 两个组件的硬约束（决定了必须「两套运行时」）

| | rea-video | capsule-cinema |
|---|---|---|
| Python | **3.13** | **3.12** |
| 编译扩展标记 | `cp313`（38 个） | `cp312`（131 个） |
| MCP API | **2.x** `MCPServer` | **1.x** `FastMCP` |
| venv site-packages | 136 项 | 381 项 |

两者既**ABI 不兼容**又**API 冲突**，无法共享一个 site-packages。

#### ✅ 最终方案：两个组件各自携带独立的 Python 运行时

```
data/
├── runtime/
│   ├── python/                    ← 清单声明的共享 base（注册器解析用）
│   │   └── python.exe
│   └── python313/                 ← rea-video 的真实运行时
├── components/
│   ├── rea-video/<sha>/
│   │   ├── scripts/rea_video_mcp.py
│   │   ├── rea_video/
│   │   └── python/                ← 自包含：base 3.13 + site-packages
│   └── capsule-cinema/<sha>/
│       ├── scripts/run_concat.py
│       ├── lib/  capsules/  scripts/ …
│       └── python/                ← 自包含：base 3.12 + site-packages
```

每个组件目录里的 `python/` 是「base python 整体 + 该组件的 site-packages 合并」，
**不共享、不合并**，因此 ABI 与 MCP 版本都天然隔离。

`runtime/python/python.exe` 仍要存在——清单的 `runtime.executable` 指向它，注册器会检查它存在
（`managed-registry.ts` 的 `requiredPaths` 含 `paths.runtimePath`）。它可以只是一个 base python。

#### 已验证（3.13 base 加载 rea-video 的全部依赖）

```
python 3.13.14
OK numpy  OK cv2  OK onnxruntime  OK rapidocr  OK sherpa_onnx  OK videomd  OK mcp  OK PIL  OK yaml
```

capsule 侧（用其 venv 解释器）：`from mcp.server.fastmcp import FastMCP` → **OK**。

> 📌 **必须排除的文件**（否则换机后失效）：
> - `__editable__.rea_video-0.1.0.pth` + `__editable___rea_video_0_1_0_finder.py`
>   —— editable 安装的 finder 里写死了 `MAPPING = {'rea_video': 'D:\\rea-video\\rea_video'}`，
>   指向构建机绝对路径，必须排除
> - `pip` / `setuptools` / `wheel` / `__pycache__` —— 与 base 自带的重复
> - `*.pyc` / `__pycache__`

#### 4.4.1 独立复核（2026-12-06 19:05，独立会话实测）

本文档 §4.4 的结论由另一会话**独立复现并补强**。复核在 `.tmp-venv-probe/` 下用便携 3.12.12
做了对照实验，产物保留可复查。

**复核一：ABI 不兼容的确切机制**

把 rea-video（3.13）的 site-packages 整体合并进便携 3.12 后：

| 包 | 3.12 结果 | 原因 |
|---|---|---|
| `numpy` / `cv2` / `PIL` / `yaml` / `videomd` | ✅ OK | 纯 Python 或 wheel 内含多 ABI |
| `onnxruntime` | ❌ `DLL load failed` | `capi/onnxruntime_pybind11_state.pyd` 是 cp313 编译，**文件名无 ABI 标记但仍是 3.13 产物** |
| `pydantic` / `pydantic_core` | ❌ `cannot import name 'ArgsKwargs'` | `_pydantic_core.cp313-win_amd64.pyd`，ABI 不兼容 |
| `pywin32`（`win32`/`pywintypes`） | ❌ `DLL load failed` | `_win32sysloader.pyd`，ABI 不兼容 |
| `sherpa_onnx` | ❌ 缺模块 | `_sherpa_onnx.cp313-win_amd64.pyd`，ABI 不兼容 |

> ⚠️ **关键教训**：`*.pyd` 文件名**不能**只看有没有 `cp3XX` 标记。
> `onnxruntime` 的 `.pyd` 就**不带**标记却是 3.13 编译的。判定必须以「实际 import 能否成功」为准。

**复核二：冲突可分离，不必两套运行时**

在**干净的 3.12** 上按 `pyproject.toml` 的声明重新安装（不是合并 site-packages）：

```bash
pip install "numpy>=1.24,<3" "opencv-python-headless>=4.8,<5" "Pillow>=9.0" \
            "PyYAML>=6.0" "videomd>=1.2" "onnxruntime>=1.16" "mcp>=2,<3"
# → Successfully installed ... mcp-2.3.0 onnxruntime-1.32.0 pydantic-2.14.4 numpy-2.5.5 …
```

全量 import 验证：

```
OK numpy  OK cv2  OK PIL  OK yaml  OK onnxruntime  OK mcp  OK pydantic
OK pydantic_core  OK videomd  OK jsonschema  OK cffi  OK cryptography
OK win32api / win32con / pywintypes   OK rpds
```

**结论**：§4.4「必须两套运行时」的**根因是 ABI，不是组件本身需要不同 Python**——
只要依赖是在 3.12 上安装的（拿 cp312 wheel），3.12 完全能跑 rea-video 的依赖闭包。

**但 §4.4 的最终方案依然成立**，因为真正的拦路虎不是 ABI 而是 **MCP 主版本冲突**：

| | rea-video | capsule-cinema |
|---|---|---|
| MCP API | **2.x** `from mcp.server import MCPServer` | **1.x** `from mcp.server.fastmcp import FastMCP` |
| pydantic 约束 | `mcp>=2,<3` → pydantic 2.14.4 | `crewai 1.15.45` → **要求 `pydantic<2.13`** |

两者装进同一个 site-packages 会互相覆盖并直接崩（本次实测：`pydantic 2.12.5` 覆盖 `2.14.4`
导致 `SystemError: pydantic-core version is incompatible`；反向则 `crewai` 报依赖不兼容）。
**pydantic 版本区间不相交 → 无法共处一个 site-packages → 两套运行时是必然结果。**

**复核三：copy 顺序会影响结果**

合并 site-packages 时，**后复制的会静默覆盖先复制的**（同名 dist-info 并存，
`importlib.metadata` 取到哪个不确定）。构建脚本若按「rea-video 先、capsule 后」合并，
最终生效的是 capsule 的 pydantic 2.12.5，而 `mcp` 会取到哪个版本取决于目录遍历顺序——**不可复现**。
§4.4 的独立运行时方案从根上避免了这个问题。

**复核四：跨会话目录会消失（构建脚本必须防呆）**

本次复核期间，权威路径 `D:\Octop-electron\rea-video` 在会话中途被删除
（18:59 仍可读，19:10 已消失；`D:\rea-video` 更早即已移除）——
推测有并发会话在操作同一份工作区。
§5 复制清单里「来自 `D:\Octop-electron\rea-video\...`」这类路径**在构建时可能不存在**，
`build-exe.ps1` 需在复制前显式校验源路径存在并给出明确报错，而不是让 `robocopy` 静默失败。

> 另注：`.tmp-venv-probe/` 在仓库根且**未被 `.gitignore` 覆盖**，实测 `git status` 会显示为
> `?? .tmp-venv-probe/`（约 1.5GB）。收尾时需删除或加入 `.gitignore`。

### 4.5 `electron-builder.config.ts` 改动

新增条件 `extraFiles`：

```ts
...(existsSync(join(__dirname, "..", "..", "..", "..", "desktop", "src", "release", "video-components"))
  ? [{ from: "<staged>/data", to: "data" }]
  : []),
```

`extraFiles` 落在**应用根目录**（与 `Octop.exe` 同级），这正是 `strictGreen.data` 指向的位置。

---

## 5. 组件在项目目录内（2026-12-06 更新，取代 §5.1–5.8 的人工复制清单）

> **组件源码已移入 Octop-electron 仓库内**，路径为 `<仓库>\rea-video` 与 `<仓库>\capsule-cinema`。
> 两个都是独立 Git 仓库（各有自己的远端与历史），在 `.gitignore` 中以 `/rea-video/`、
> `/capsule-cinema/` 排除——否则 `git add .` 会把它们记成 gitlink（mode 160000），
> 变成半个坏 submodule。**不需要人工复制了**，跑 `build-exe.ps1 -WithVideoComponents` 即可。

### 5.1 组件仓库现状

| | rea-video | capsule-cinema |
|---|---|---|
| 路径 | `<仓库>\rea-video` | `<仓库>\capsule-cinema` |
| 远端 | `zhuimeng2026-hub/rea-video` | `zhuimeng2026-hub/capsule-cinema` |
| 当前分支 | `main` → `origin/main`（`develop` 已并入） | `main` → `origin/main` |
| HEAD | `d7f01491e7a53286b6c224c71025e8215e147ce2` | `f36b872dd135d5eb803e6fa300cc8bd2227ece4b` |
| MCP 入口 | `scripts/rea_video_mcp.py` ✅ | `scripts/mcp_server.py` ✅ |
| Python | 3.13 | 3.12 |

> ⚠️ **2026-12-06 的仓库身份变更**：rea-video 的本地 checkout 原本指向
> `JuneYaooo/rea-video`（HEAD `93fd51c`），且该提交**删除了 `scripts/rea_video_mcp.py`**——
> 清单声明的入口在那个版本里不存在，受管组件必然报 missing。已切回
> `zhuimeng2026-hub/rea-video` 的 `develop`（`d7f0149`），入口恢复。

> ⚠️ **2026-12-07 的上游同步**：上游 `JuneYaooo/rea-video` 已**删除 `develop` 分支**，
> 只保留 `main`（`93fd51c` → `91d39dc`）。已把上游 `main` 合并进本地 `develop`，
> 再把 `develop` 合并进 `main`，两侧同步；`main` 现为 `d7f0149`。合并时唯一冲突在
> `rea_video/cli.py`，两侧改动互补（本地新增 `cache` 参数，上游新增 `next` 提示），
> 已手动合并保留两者。

### 5.2 版本口径（清单已更新）

`desktop/src/main/external-apps/managed-registry.ts` 现锁定：

| 组件 | version（= 目录名） | 理由 |
|---|---|---|
| rea-video | `d7f01491e7a53286b6c224c71025e8215e147ce2` | `main` 分支 HEAD，含 MCP 入口，并已同步上游 `main` 的全部提交 |
| capsule-cinema | `f36b872dd135d5eb803e6fa300cc8bd2227ece4b` | `main` HEAD。清单原锁的 `5cae00e8` **没有** `scripts/mcp_server.py`（只有 `run_concat.py`），用它会让重渲染失去 MCP 入口 |

### 5.3 入口与 kind 的修正（真实缺陷修复）

原清单把 capsule 声明为 `entry: scripts/run_concat.py` + `kind: "cli"`。但：

- 「重新渲染」UI 调的是 MCP 工具 `reassemble_workspace`（`dashboard/src/api/capsuleCinema.ts`）
- `manager.invoke()` 对 CLI 入口走 `invokeCli(entry, cliArgs)`，**丢弃 tool 参数**
- `loadCapsuleCinemaEntry()` 优先取受管注册 → 正好命中这条坏路径

**即：受管 capsule 组件下，重渲染功能完全不可用。** 已修正为
`entry: scripts/mcp_server.py` + `kind: "mcp"`。`runCapsuleCinema`（CLI 适配器）
经核查**无人调用**，是死代码，未删除。

### 5.4 运行时布局（最终方案）

每个组件自带解释器，放在组件目录内 `python\`：

```
data/components/<id>/<sha>/
├── <组件代码>
└── python/                    ← base python + 该组件自己的 site-packages
```

注册器优先使用组件内的 `python/python.exe`，回退到清单声明的 `runtime/python/python.exe`
（`managed-registry.ts` 的 `bundledPython` 逻辑）。共享 `runtime/python/` 仍要存在——
清单的 `runtime.executable` 指向它，注册器会检查它存在，缺失则报 missing。

**为什么不能合并**：rea-video 的扩展全是 `cp313`，capsule 是 `cp312`；MCP 主版本也不同
（rea-video 2.x `MCPServer` vs capsule 1.x `FastMCP`）。合并后必有一个崩。

**base python 来源**：优先读组件 `.venv/pyvenv.cfg` 的 `home`（版本必然匹配），
回退到 `.tools/uv-python/cpython-<ver>*`。

**必须排除**：`__editable__*`（finder 写死构建机绝对路径）、`pip`/`setuptools`/`wheel`、
`*.dist-info`、`__pycache__`。

---

## 7. 分发形态：改为分块下载（2026-12-06 决策）

> 决策：**不随包**。组件与 Remotion 运行时一样，走「独立分发 + 用户按需下载」。
> 理由：绿色包体积超预算（组件树 1.75GB），且 ADR-004 §3.3 已确立重依赖不进包的原则。

### 7.1 可复用的下载基础设施

`desktop/src/main/video/download.ts` 已实现完整的分块下载能力，**组件下载可直接复用**：

| 能力 | 实现 |
|---|---|
| manifest 驱动的分片 | `ComponentManifest.parts[]` |
| 多镜像回退 | `manifestURLs()` + `ComponentNetwork` |
| 并行 Range 分块 | `fetchPart()`，`part.connections` 控制并发数 |
| 断点续传 / 缓存复用 | `state.json` 记录每片的 expected SHA，命中则跳过下载 |
| SHA-256 校验 | `fileSHA256()`，不符则重下 |
| 安全 ZIP 解压 | `safeEntryPath()` 阻止路径穿越；`stripRoot` 剥掉 ZIP 顶层目录 |
| 自定义落点 | `part.target` 相对 `root`；`part.append` 控制是否先清空 |
| 失败清理 | `runComponentInstall` 按 manifest 版本重置 `parts/` |

**落点天然匹配**：受管注册器解析 `<appData>/components/<id>/<version>/`，
下载器的 `root` 指向 `<appData>`、`part.target` 指向 `components/<id>/<version>` 即可。

### 7.2 CNB 分发能力（已实测）

| 结论 | 依据 |
|---|---|
| **附件支持 5GB 以内** | CNB 官方 attachments 插件文档：「目前暂支持 5GB 以内的文件上传」。1.75GB 完全够 |
| **公开仓库的附件有匿名直链** | `https://cnb.cool/<slug>/-/releases/download/<tag>/<file>` → 302 到 `asset.cnb.cool` CDN |
| **私有仓库的附件匿名取不到** | 实测 `mengxa.com/Octop-electron`、`mengxa.com/rea-video`、`mengxa.com/capsule-cinema` 的 `/-/releases` 一律 **HTTP 404**；对照的公开仓库 `ronie/TC-service` 返回 **200** |
| **`api.cnb.cool/.../releases/latest/download/...` 需鉴权** | 会返回 401，不能作为客户端下载地址 |
| **上传用附件插件** | `cnbcool/attachments:latest`，支持 `tag`、`commit`、`slug`（跨仓库）、`ttl` |

### 7.3 结论与推荐方案

#### 实测：私有仓库 + Bearer token 可以下载附件 ✅

在 CNB 上实测走通了完整链路（2026-12-06）：

| 环节 | 结果 |
|---|---|
| **认证方式** | `~/.cnb_token` 里存的是 `cnb:<token>` 形式 → **用户名 `cnb`，密码是冒号后那段**。用整串当密码会失败 |
| **私有仓库 git 访问** | ✅ `git ls-remote https://cnb:<token>@cnb.cool/mengxa.com/rea-video.git` 正常返回 HEAD |
| **OpenAPI 读 Release** | ✅ `Authorization: Bearer <token>` + `Accept: application/json`（**缺 Accept 会 406**） |
| **私有仓库附件匿名下载** | ❌ `https://cnb.cool/<slug>/-/releases/download/<tag>/<file>` → **404** |
| **私有仓库附件带 token 下载** | ✅ `https://api.cnb.cool/<slug>/-/releases/download/<tag>/<file>` + `Authorization: Bearer <token>` → **下载成功**（实测 16.2MB gzip 校验通过） |

**注意两处差异**：
1. 附件下载要用 **`api.cnb.cool`**，不是 `cnb.cool`（后者 302 到 CDN 的公开直链只对公开仓库有效）
2. `cnb.cool` 的 `/releases/download/...` 对私有仓库即使带 token 也返回 **400**；
   `api.cnb.cool` 的同名路径才工作

#### 两种可选分发形态

**形态 A：私有仓库 + token（适合内部/企业分发）**

```
https://api.cnb.cool/mengxa.com/rea-video/-/releases/download/<tag>/<file>
Authorization: Bearer <token>
```

- 优点：组件源码与产物都在私有仓库，不外泄；不需要新建公开仓库
- 代价：**桌面客户端需要持有 token**，且 token 需要 `repo-release:rw` 权限
- 令牌下发需要单独设计（登录时从后端换取、或内网环境变量注入）

**形态 B：公开分发仓库（适合公开分发，推荐）**

```
https://cnb.cool/<org>/octop-video-components/-/releases/download/<tag>/<file>
```

- 优点：客户端无需任何凭据，与 Remotion 运行时的分发方式一致
- 代价：需要新建一个**公开**仓库（组件源码仓库保持私有，只把构建产物放进公开仓库）

> CNB 附件插件的官方用法正是形态 B 的跨仓库上传：
> `settings: { slug: "groupname/reponame" }` 可以从私有仓库把产物传到公开仓库。

#### 待拍板

1. **选形态 A 还是 B？**
   - 若客户端会带凭据登录（已有后端登录态），形态 A 可行且更内��
   - 若要像 Remotion 运行时那样开箱即用，形态 B 更一致
2. **公开分发仓库的 slug**（形态 B 需要新建）
3. **manifest 的分发位置**：放公开仓库 `main` 分支根目录（`/-/git/raw/main/release-manifest.json`），
   还是作为 Release 附件？建议前者——URL 恒定，客户端不必跟着发版改地址。
4. **是否保留「随包」开关**：建议保留 `-WithVideoComponents` 供离线内网包使用，但默认关闭。

### 7.4 客户端需要支持带 token 的下载

形态 A 要求客户端能带 `Authorization` 头。目前 `desktop/src/main/video/network.ts` 的
`requestWithRedirects` 不支持自定义认证头，需要扩展 `ComponentNetwork` / `ComponentManifest`
以携带可选的 token。这是一处明确的待补实现（见 §8.1）。

---

每个组件拆成若干 part，理由是**体积大 + 需要并行分块下载**：

| part | 内容 | 目标子目录 |
|---|---|---|
| `rea-code` | rea_video/ + scripts/ + i18n/ + skills/ + pyproject.toml | `components/rea-video/<sha>/` |
| `rea-python` | Python 3.13 运行时 + 依赖（base python + site-packages） | `components/rea-video/<sha>/python/` |
| `cap-code` | lib/ + capsules/ + scripts/ + skills/ + references/ | `components/capsule-cinema/<sha>/` |
| `cap-python` | Python 3.12 运行时 + 依赖 | `components/capsule-cinema/<sha>/python/` |

`part.target` 让每个 part 落到自己的子目录，`stripRoot: true` 剥掉 ZIP 顶层目录。

### 7.5 待拍板

1. **公开分发仓库的 slug**：需要新建一个公开仓库（如 `<org>/octop-video-components`），
   还是复用已有的公开仓库？
2. **manifest 的分发位置**：放公开仓库 `main` 分支根目录（`/-/git/raw/main/release-manifest.json`），
   还是作为 Release 附件（每次发版带 tag，更新要改 URL）？
   建议前者——URL 恒定，客户端不需要跟着发版改地址。
3. **是否保留「随包」开关**：建议保留 `-WithVideoComponents` 供离线内网包使用，
   但默认关闭；正式绿色版走下载。

---

## 8. 实现进度（2026-12-06）

### 8.1 已完成

| 模块 | 文件 | 说明 |
|---|---|---|
| 下载器 | `desktop/src/main/external-apps/component-installer.ts`（新增） | 复用 `video/download.ts` 的分块下载：manifest 驱动、并行 Range、镜像回退、SHA-256 校验、缓存续传、安全解压。每个组件装到 `components/<id>/<version>/` |
| 清单校验 | 同上 `parseComponentCatalog()` | 拒绝未知组件、版本与注册器锁定不一致、分片缺 SHA、分片为空 |
| URL 解析 | 同上 `resolvePartURLs()` | 支持绝对 URL 与相对 manifest 目录的相对名；相对名对每个镜像各解析一份，镜像失败可自动换源 |
| 主进程接线 | `desktop/src/main/index.ts` | 创建 `ComponentInstaller`，注入 manifest URL（`OCTOP_DESKTOP_VIDEO_COMPONENTS_URL`）、`appDataDir`、缓存目录；注册两个 IPC |
| IPC | `desktop/src/shared/ipc-contract.ts` | `externalAppsManagedInstall` / `externalAppsManagedInstallStatus` |
| preload | `desktop/src/preload/index.ts` | 暴露 `installManaged(id)` / `managedInstallStatus()` |
| 界面 | `dashboard/src/components/ManagedComponentInstall.tsx`（新增） | 组件缺失时给出下载按钮 + 进度条 + 失败原因 |
| 弹窗接入 | `VideoBreakdownModal.tsx` / `VideoReRenderModal.tsx` | 拆解缺 rea-video、重渲染缺影棚时，都先给出下载入口，再退回手工配置 |
| 文案 | `dashboard/src/locales/{zh,en}.json` | `managedComponent.*`、`videoBreakdown.toolName`、`videoReRender.studioName` |
| 导出 | `build-exe.ps1` | 新增 `-ExportVideoComponents`：装配组件 → 打 ZIP → 算 SHA256 → 生成 `release-manifest.json` + `SHA256SUMS.txt` |

### 8.2 导出产物布局

```
desktop/src/release/video-components-dist/
├── rea-video-d7f0149....zip          组件代码 + 自己的 python\
├── capsule-cinema-f36b872d....zip
├── SHA256SUMS.txt
└── release-manifest.json              客户端读取的清单
```

清单形状（`schema: octop-video-components/1`）：

```json
{
  "schema": "octop-video-components/1",
  "components": [
    {
      "id": "rea-video",
      "version": "d7f01491e7a53286b6c224c71025e8215e147ce2",
      "parts": [
        {
          "id": "rea-video-bundle",
          "urls": [],
          "size": 123456789,
          "sha256": "<64 hex>",
          "format": "zip",
          "target": "components/rea-video/d7f0149...",
          "stripRoot": true,
          "required": true
        }
      ]
    }
  ]
}
```

`urls` 留空由发布环节填真实地址；留空时客户端按相对名（ZIP 文件名）相对 manifest 目录解析。
`target` + `stripRoot` 必须配套：ZIP 顶层是组件目录，解压时剥掉它，落地正好是注册器解析的路径。

### 8.3 发布流程（待执行）

1. 在 CNB 建一个**公开**分发仓库（如 `<org>/octop-video-components`）。
   私有仓库的 Release 附件匿名访问返回 404，实测确认。
2. 用 `-ExportVideoComponents` 生成 ZIP 与清单。
3. 流水线 `cnbcool/attachments:latest` 把 ZIP + `SHA256SUMS.txt` 上传为 Release 附件
   （附件支持 5GB 以内，1.7GB 够）。
4. 把 `release-manifest.json`（urls 填成附件直链）提交到分发仓库 `main` 分支根目录。
5. 客户端读取：`https://cnb.cool/<org>/octop-video-components/-/git/raw/main/release-manifest.json`
6. 在桌面端配置 `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` 指向该地址（或烘焙进构建）。

### 8.4 验证记录

| 检查 | 命令 | 结果 |
|---|---|---|
| 桌面端类型检查 | `desktop/src/node_modules/.bin/tsc --noEmit` | ✅ 干净 |
| 前端类型检查 | `dashboard: npx tsc -b` | ✅ 干净 |
| 组件安装器测试 | `node --test main/external-apps/component-installer.test.ts` | ✅ 9/9 |
| 外部应用测试 | `managed-registry + managed-components + manager` | ✅ 24/24 |
| 视频相关前端测试 | 4 个测试文件 | ✅ 61/61 |
| PowerShell 语法 | `[Parser]::ParseFile(build-exe.ps1)` | ✅ 通过 |

### 8.5 踩坑：PowerShell 数组字面量会立刻捕获变量值

导出模式首次运行时报 `无法将参数绑定到参数"LiteralPath"，因为该参数为空字符串`，
出错行是 `if (-not (Test-Path -LiteralPath $src))`。

原因：组件定义写成

```powershell
$components = @(
    @{ id = "rea-video"; source = $ReaVideoSource; ... }
)
```

**数组字面量在构造时就求值**，而 `$ReaVideoSource` 的默认值是在数组定义**之后**才设置的，
于是 `source` 捕获了空串。后面再改 `$ReaVideoSource` 已经来不及。

修法：默认路径必须在组件定义**之前**算好：

```powershell
if (-not $ReaVideoSource) { $ReaVideoSource = Join-Path $repo "rea-video" }
$components = @( @{ source = $ReaVideoSource; ... } )
```

顺带把装配段包了一层 try/catch，失败时报告**出错行号**——这类绑定错误只说
「LiteralPath 为空」很难定位，加了行号后一次就查到了。

---

## 9. 进度状态

| # | 阶段 | 状态 | 说明 |
|---|---|---|---|
| 1 | 现状调研 | ✅ 已完成 | §2、§3 |
| 2 | 运行时方案实测 | ✅ 已完成 | **原合并方案已被实测推翻**，最终方案 = 各组件独立 Python（§4.4、§5.4） |
| 3 | `build-exe.ps1` 加 `-WithVideoComponents` | ✅ 已完成 | 参数 + 装配段 + 依赖自检 |
| 4 | `electron-builder.config.ts` 加 `extraFiles` | ✅ 已完成 | `extraFiles` → `data/`（应用根目录） |
| 5 | 组件仓库对齐 `zhuimeng2026-hub` | ✅ 已完成 | rea-video 从 `JuneYaooo` 切回；清单 SHA 同步更新（§5.2） |
| 6 | 依赖环境构建 | ✅ 已完成 | uv 建 venv + 装依赖；rea-video 3.13.18 / capsule 3.12.16 |
| 7 | 装配实测 | ✅ 已完成 | 依赖自检双通过，产物 **1,749.8 MB** |
| 8 | 修复受管 capsule 的 kind 缺陷 | ✅ 已完成 | `cli` → `mcp`，否则重渲染不可用（§5.3） |
| 9 | 修复 rea-video 受管入口查找缺口 | ✅ 已完成 | `loadReaVideoEntry` 补查受管通道（§6.1） |
| 10 | 打包验证（`-DirOnly`） | ✅ 已完成 | 产物布局正确，组件解释器可执行 |
| 11 | MCP 握手验证 | ✅ 已完成 | rea-video 19 工具（含 `start_breakdown`）、capsule 15 工具（含 `reassemble_workspace`） |

### 6.1 顺带修掉的两个真实缺陷

**缺陷一：受管 capsule 组件下重渲染完全不可用。**
清单原声明 `entry: scripts/run_concat.py` + `kind: "cli"`，但 UI 调的是 MCP 工具
`reassemble_workspace`，而 `manager.invoke()` 对 CLI 入口走 `invokeCli(entry, cliArgs)`——
**tool 参数被丢弃**。`loadCapsuleCinemaEntry()` 优先取受管注册，正好命中这条坏路径。
已改为 `entry: scripts/mcp_server.py` + `kind: "mcp"`。

**缺陷二：`loadReaVideoEntry()` 只查用户配置，不查受管通道。**
shell 自己注册并版本化组件，组件不在用户的外部应用列表里，只读那个列表会对
shell 报告 ready 的组件说「未安装」。`loadCapsuleCinemaEntry()` 早就有这个双查逻辑，
rea-video 侧漏了。已补齐并加 3 条测试（受管 ready / 受管非 ready / 用户配置优先）。

### 6.2 实测结果（2026-12-06）

装配产物 `desktop/src/release/video-components/data/`：

```
cache/  components/  components-data/  runtime/
components/rea-video/d7f0149.../       {rea_video, scripts, i18n, skills, pyproject.toml, python/}
components/capsule-cinema/f36b872d.../  {lib, capsules, scripts, skills, references, index.js, package.json, python/}
runtime/python/python.exe
```

依赖自检：

| 组件 | Python | 结果 |
|---|---|---|
| rea-video | 3.13.18 | `DEPS_OK`（numpy / cv2 / onnxruntime / videomd / mcp / PIL / yaml） |
| capsule-cinema | 3.12.16 | `DEPS_OK`（moviepy / mcp / pydub / imageio_ffmpeg / numpy / PIL / cv2 / yaml） |

**总体积 1,749.8 MB**（约 1.7GB）。

### 6.3 打包产物验证（`release/win-unpacked/`）

```
data/components/rea-video/d7f0149.../python/python.exe       → Python 3.13.18  可执行
data/components/capsule-cinema/f36b872d.../python/python.exe   → Python 3.12.16  可执行
data/runtime/python/python.exe                                 → 存在
data/components-data/{rea-video,capsule-cinema}/               → 存在
data/cache/{rea-video,capsule-cinema}/                         → 存在
```

**MCP 握手（最终判定）**：

| 组件 | 工具数 | 关键工具 |
|---|---|---|
| rea-video | 19 | `start_breakdown` ✅ |
| capsule-cinema | 15 | `reassemble_workspace` ✅ |

### 6.4 验证记录

| 检查 | 命令 | 结果 |
|---|---|---|
| 桌面端类型检查 | `desktop/src/node_modules/.bin/tsc --noEmit` | ✅ 干净 |
| 前端类型检查 | `dashboard: npx tsc -b` | ✅ 干净 |
| 受管注册器测试 | `node --test main/external-apps/managed-registry.test.ts` | ✅ 10/10 |
| 外部应用测试 | `managed-registry + managed-components + manager` | ✅ 24/24 |
| reaVideo 前端测试 | `npx vitest run src/api/reaVideo.test.ts` | ✅ 34/34 |
| 视频相关前端测试 | `reaVideo + capsuleCinema + VideoReRenderModal + VideoDialogs` | ✅ 61/61 |
| PowerShell 语法 | `[Parser]::ParseFile(build-exe.ps1)` | ✅ 通过 |
| 装配 + 依赖自检 | 装配脚本 | ✅ 双 DEPS_OK |
| 打包 | `build-exe.ps1 -DirOnly` | ✅ 产物含组件 |
| MCP 握手 | 产物内解释器起 MCP server | ✅ 19 / 15 工具 |

### 已确认的事实清单（可直接复用，不必重查）

- **rea-video 权威路径是 `D:\Octop-electron\rea-video`**（在 Octop 仓库内），**不是** `D:\rea-video`
  （该目录已不在 D 盘根）。git 远端 `github.com/zhuimeng2026-hub/rea-video`，HEAD `d7f0149`。
- 清单锁定的 SHA `d7f01491…` **与当前 HEAD 一致**（2026-12-07 同步上游后一起更新）。
- capsule-cinema 路径 `D:\capsule-cinema`，git 远端同上，`.venv` 1.3GB。
- Python 版本：rea-video **3.13**，capsule **3.12**；编译扩展标记分别是 `cp313`(38) / `cp312`(131)。
- MCP 主版本：rea-video **2.x**（`MCPServer`），capsule **1.x**（`FastMCP`）——**不可合并**。
- 便携 Python `desktop/portable/runtimes/windows-amd64` = 3.12.12，67MB。
- Python 3.13 base `C:\Users\huawei\.workbuddy\binaries\python\versions\3.13.12` = 3.13.14，48.2MB，含 DLLs/Lib/Scripts/libs。
- venv `home` **不支持相对路径**（实测 `No Python at '"..\base\python.exe'`）。
- **`__editable__.rea_video-0.1.0.pth` 必须排除**：finder 写死 `D:\rea-video\rea_video`。
- rea-video 入口 `scripts/rea_video_mcp.py` 把仓库根塞进 `sys.path`；capsule 入口 `scripts/run_concat.py` 把 `lib/`+`scripts/` 塞进 `sys.path`。
- `run_concat.py` 的 `--workspace_dir` 是 **required**。
- capsule 的 MCP 工具 `reassemble_workspace` / `repair_scene` 在 `lib/src/mcp_server/server.py`。
- `validate.ts` 的 strictGreen 校验：entry 的 `path`/`command`/`cwd` 都必须**物理位于应用目录内**。
- `childEnv()` 在 strictGreen 下会**删除** `PYTHONHOME` / `PYTHONPATH` / `VIRTUAL_ENV`。
- **Git Bash 下 `robocopy` 静默失败**（`build-exe.ps1` 是 PowerShell 脚本不受影响；bash 调试用 `cp -r`）。
- bash 下 `du -sh` 对 1.3GB 目录会卡住。
- PowerShell 里 `robocopy ... | Out-Null` 会让 `$rc` 变 `$null`——**必须用 `$LASTEXITCODE`**。

---

## 7. 待拍板

1. **随包哪个 rea-video 版本？**
   - 清单锁的 `d7f01491…`（2026-12-07）
   - 本地 HEAD `d7f0149`（一致）
   - 建议：随包用**清单锁定的 SHA**（保证与 Octop 侧适配层版本对应），除非有理由要新的。

2. **1.9GB 的分发渠道？** 绿色包常规预算装不下。可能方案：
   - 内网离线包单独出
   - 分卷 ZIP
   - 改回「按需下载」（方案 B，工作量大但更符合设计意图）

3. **是否需要把 `ManagedComponentInstaller` 接入生产代码？**
   当前它生产零引用。「构建期直装」已能解决随包场景；「运行时安装」仍需要它。

---

## 8. 下一步（中断后从这里继续）

1. ✅ ~~运行时方案实测~~ —— 已完成，方案定型
2. 🔄 **用户执行 §5 的复制清单**（组件代码 + 两套独立 Python 运行时）
3. 执行 §5.7 的 4 项验收（依赖 import + 入口可加载）
4. 修正 `build-exe.ps1` 的依赖合并逻辑（§4.4：改为各组件独立运行时，不再合并 site-packages）
5. 跑 `build-exe.ps1 -DirOnly -WithVideoComponents` 验证
6. 验证 `managed` 状态为 `ready`，MCP 握手与 `reassemble_workspace` 可用

---

## 9. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-06 | 建档：现状调研结论、目录契约、实施设计、进度状态 |
| 2026-12-06 | 实测推翻原「合并 site-packages」方案（ABI 不兼容 + MCP 版本冲突），改为两组件各带独立 Python；补 §5 人工复制清单；更正 rea-video 权威路径为 `D:\Octop-electron\rea-video` |
| 2026-12-06 | 独立复核（另一会话）：补 §4.4.1——ABI 失败的确切清单、3.12 重新安装依赖可全绿、pydantic 版本区间不相交才是「两套运行时」的真正根因、copy 顺序导致不可复现的风险、跨会话源目录消失需在构建脚本防呆 |

