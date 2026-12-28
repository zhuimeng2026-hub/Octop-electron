# Windows 绿色包打包耗时分析与提速方案

> 分析日期：2026-12-07
> 测量对象：`scripts/build-exe.ps1` → `electron-builder --win --x64`（目标 `zip`，免安装绿色包）
> 测量主机：Windows / Node 24.22.3 / electron-builder 26.18.0

---

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| `"win": { "compression": "store" }` 能否明显缩短构建时间？ | **能，但不是当前场景的主要矛盾。** 在「已修复产物污染」的前提下，压缩阶段从 **101s → <1s**（约 100 倍提速）；但在**当前未修复的真实构建**里，它只能把 zip 阶段从 1496s 压到约 1066s（提速 29%），因为真正的瓶颈是 **3.4GB / 7 万文件的错误内容被塞进包里** |
| 是否建议启用？ | **不建议把它作为提速主手段直接写进默认配置。** 建议：① 先修产物污染（见 §2、§4），② 用 `compression: "store"` 作为**仅验证场景的显式开关**（环境变量驱动，默认关闭），③ 正式发布包仍走 `normal` |
| 打包缓慢的根本原因 | **不是压缩算法慢，而是包里有 3.4GB、70,632 个文件，其中 70,385 个（99.6%）是不该进包的运行时垃圾** |

**一句话**：当前慢的主因是「打进去的东西不对」，而不是「压缩不够快」。`store` 是把症状放大后的止痛药；先做 §2 的清理，才是根治。

---

## 1. 一次真实构建的时间基线

现场观测（2026-12-07 21:05 → 21:37）：

| 阶段 | 起止 | 耗时 | 产出 |
|---|---|---|---|
| Electron 壳构建（vite，3 个 bundle） | — | **~5s** | `out/` |
| Dashboard 前端构建（`npm run build`） | — | **2m 1s（121s）** | `src/octop/dashboard` |
| Dashboard 同步（robocopy /MIR） | — | ~2s | 29.6MB / 219 文件 |
| go build（SSO 宿主） | — | ~10s | `octop-sso-host.exe` |
| electron-builder 复制 / asar / 资源装配 | 21:09 → 21:12:39 | **~3.5min** | `win-unpacked/` |
| **7za 压缩（`-mx=7 -mm=Deflate`）** | 21:12:39 → 21:37:35 | **1496s（24.9min）** | **1138.1 MB** zip |

**压缩阶段占了整条链路的约 70%。**

采样到的压缩吞吐（21:27:59 → 21:28:24，25 秒窗口）：zip 从 776MB 涨到 785MB，即 **约 0.8 MB/s**。这个速率极低，说明瓶颈不在 CPU 压缩算力，而在**海量小文件**。

---

## 2. 根因分析：为什么压缩这么慢

### 2.1 核心事实：`win-unpacked/` 里装了什么

实测（打包完成后）：

```
win-unpacked/ 总计        3365.8 MB / 70,632 文件
├── Octop.exe                238.3 MB   ← Electron 运行时（正常）
├── resources/                51.9 MB   ← app.asar 5.9MB + portable 31MB + sso-host（正常）
├── locales/                   1.7 MB   ← 已裁剪到 3 个语言（正常）
├── *.dll / *.pak / *.dat     ~90 MB    ← Electron 运行时（正常）
└── data/                   3004.2 MB   ← ★ 99.6% 的文件都在这里，且全部不该进包
    ├── video-runtime/        809.2 MB
    ├── Cache/                394.1 MB
    ├── Code Cache/            75.5 MB
    ├── components/          1656.9 MB  ← rea-video 385.7MB + capsule-cinema 1271.1MB
    ├── runtime/               59.9 MB
    └── components-data/ + GPUCache/ + logs/ + Network/ ... 
```

`data/` 下的内容分两类，**来源完全不同**：

#### 类别 A —— Electron 运行时的用户数据垃圾（35,000+ 文件，完全不该进包）

来源：`OCTOP_ELECTRON_DIST` 复用 `desktop/src/node_modules/electron/dist`，而这个目录里**积攒了 1.29GB 的 Electron userData**：

```
desktop/src/node_modules/electron/dist/data/     1287.5 MB / 35,983 文件
├── video-runtime/    809.2 MB   ← 12/2 的旧渲染运行时
├── Cache/            394.1 MB   ← 12/2 的 Chromium 磁盘缓存
├── Code Cache/        75.5 MB
├── GrShaderCache/      4.8 MB
├── GPUCache/           1.6 MB
├── logs/ + Network/ + Session Storage/ + Local Storage/ ...
└── Local State / Preferences / external-apps.json   ← 上个实例的配置残留
```

**传导链（已逐环验证）**：

1. `scripts/build-exe.ps1:892` → `$env:OCTOP_ELECTRON_DIST = node_modules/electron/dist`
2. `desktop/src/electron-builder.config.ts:41-43` → 读取该环境变量写入 `electronDist`
3. `app-builder-lib/out/electron/ElectronFramework.js:192-193` → `getElectronSrcDir(dist)` 返回的就是 `dist` 本身
4. 同文件 `:195` → `await emptyDir(appOutDir)` 后 `copyDir(source, destination)` —— **整个 `dist/` 被原样复制到 `win-unpacked/`**
5. 于是 `dist/data/`（1.29GB 垃圾）落进 `win-unpacked/data/`
6. `ArchiveTarget` 打包整个 `appOutDir` → 垃圾进了 zip

> **注意 `emptyDir` 只清 `win-unpacked/`，不清源目录 `dist/`。** 清理必须发生在**源**上。

#### 类别 B —— 视频组件树（31,075 文件，因残留目录被误判而进包）

`desktop/src/electron-builder.config.ts:82-86`：

```ts
extraFiles: [
  ...(existsSync(join(__dirname, "release", "video-components", "data"))
    ? [{ from: join(__dirname, "release", "video-components", "data"), to: "data" }]
    : []),
],
```

这个 `existsSync` 判断的是**目录是否存在**，而不是**本次构建是否产出了组件**。而 `release/video-components/` 是 `-WithVideoComponents` 的落点（`build-exe.ps1:534`），**默认构建并不跑那个分支**。

实测该目录当前状态：

```
desktop/src/release/video-components/data/    1716.7 MB / 34,408 文件
├── components/    1656.9 MB   ← 12/6 的旧组件版本
├── runtime/         59.9 MB
└── cache/ + components-data/    (0 MB, 空目录)
```

**这份 12/6 的 1.7GB 残留，会被每一次默认构建无条件打进包。**

> ⚠️ 这个判断还有一个次生问题：`electron-builder` 不复制空目录，所以脚本在
> `build-exe.ps1:682` 附近专门放了占位文件来保证空目录被拷进去。

#### 类别 C —— `Cache` 到底需不需要单独看？**不需要，它就是 Chromium 磁盘缓存**

`Cache/`、`Code Cache/`、`GPUCache/`、`GrShaderCache/`、`DawnGraphiteCache/`、`DawnWebGPUCache/`、
`ShaderCache/`、`shared_proto_db/`、`VideoDecodeStats/` —— 这些是 **Electron/Chromium 自己的运行时缓存**，
由 Chromium 在用户浏览页面时自动生成。

**结论**：`Cache` 属于**类别 A**（源目录 `electron/dist/data/` 的污染），跟 `video-runtime` 一样，
不是「打包内容」，而是「上次跑过 Electron 留下的垃圾」。清理源目录 `dist/data/` 时会被一起带走，
**不需要单独处理**。唯一的例外是 `Local State` / `Preferences` / `external-apps.json` ——
它们是 Electron 的用户配置，理论上属于「上一台机器的状态」，同样不该随包分发。

### 2.2 为什么「海量小文件」让压缩慢到 0.8 MB/s

组件树的构成极其碎片化：

```
data/components/  31,075 文件
├── < 100KB 的:  30,098 个 (96.9%)
└── >= 1MB 的:       112 个
```

`7za` 压缩 zip 时，每个文件都要独立走一遍 deflate 初始化 + 写入中央目录；
70,632 个文件意味着 70,632 次「打开条目 → 压缩 → 写 header → 写 central directory 记录」。
**单文件开销远大于数据量本身**，所以吞吐被压到 0.8 MB/s。

这也解释了为什么 store 在**小样本**上快 50 倍（401s → 8s），
在**完整树**上却没那么快——store 省掉了压缩算力，但**省不掉 7 万次的文件 I/O 与元数据开销**。

### 2.3 归纳：打包缓慢的原因清单

| # | 原因 | 性质 | 影响量级 |
|---|---|---|---|
| 1 | `electron/dist/data/` 1.29GB 运行时垃圾被 `copyDir` 带入 | **配置/流程缺陷** | 1.29GB / 35,983 文件 |
| 2 | `release/video-components/` 1.7GB 残留被 `existsSync` 误判进包 | **配置缺陷** | 1.7GB / 34,408 文件 |
| 3 | 7za 对 70,632 个小文件逐个压缩 | 派生自 1+2 | 压缩 1496s |
| 4 | Dashboard 前端 `npm run build` | 固有成本 | 121s |
| 5 | 组件树本身碎片化（96.9% 小文件） | 固有成本 | 即使内容正确也慢 |
| 6 | electron-builder 复制 + asar 装配 | 固有成本 | ~3.5min |
| 7 | electron zip 下载（已用 `OCTOP_ELECTRON_DIST` 规避） | 已解决 | — |

**第 1、2 项是「本不该发生」的成本，占了 96% 的体积和 99.6% 的文件数。**
第 3 项是第 1、2 项的派生结果。第 4、6 项是固有成本。

---

## 3. `compression: "store"` 的实际影响

### 3.1 配置路径确认（已逐环验证）

```
electron-builder.config.ts  win: { compression: "store" }
   ↓
scheme.json → definitions.WindowsConfiguration.properties.compression
   anyOf: [{ enum: ["maximum","normal","store"] }, { null }]   ← 合法，Windows 支持
   additionalProperties: false
   ↓
platformPackager.js:53-59  get compression()
   → platformSpecificBuildOptions.compression || config.compression || "normal"
   ↓
ArchiveTarget.js:59  → archive(format, artifactPath, dirToArchive, { compression })
   ↓
targets/archive.js:80-96  compute7zCompressArgs()
   storeOnly = (compression === "store")
   → args.push("-mx=0")          // 不压缩
   → args.push("-mm=Copy")        // zip 用 Copy 而非 Deflate
```

**实测印证**：现场抓取正在运行的 7za 命令行（normal 模式）：

```
7za.exe a -bd -mx=7 -mtc=off -mm=Deflate -mcu ...\Octop-desktop-windows-amd64-1.6.0.zip ...
```

设为 `store` 后，同样的代码路径会产出 `-mx=0 -mm=Copy`。

> ⚠️ **配置键名注意**：Windows 平台的 schema 定义名是 `WindowsConfiguration`，
> 但配置里的键是 `win`（`root.properties.win → $ref: WindowsConfiguration`）。
> 写 `win.compression` 是正确的；`WindowsConfiguration` 只是 schema 内部的定义名。

### 3.2 对压缩耗时的影响 —— 实测对照

**实验 A：组件子树（1,259.8 MB / 22,404 文件），系统空闲**

| 档位 | 7za 参数 | 耗时 | 产物体积 | 压缩率 |
|---|---|---|---|---|
| normal（当前默认） | `-mx=7 -mm=Deflate` | **401s** | 431 MB | 34.2% |
| **store** | `-mx=0 -mm=Copy` | **8s** | 1267 MB | 100.6% |

→ **压缩阶段提速约 50 倍**，体积增至 2.94 倍。

**实验 B：修复后的产物树（361 MB / 247 文件，即剔除 `data/` 后的真实应打包内容）**

| 档位 | 耗时 | 产物体积 |
|---|---|---|
| normal | **101s** | **154 MB** |
| **store** | **<1s** | **361 MB** |

→ 修复后 store 同样能把压缩压到近乎为零，体积 2.34 倍。

**实验 C：完整 `win-unpacked`（3,366 MB / 70,632 文件，当前真实构建）**

| 档位 | 耗时 | 产物体积 |
|---|---|---|
| normal（线上实测 1496s） | 1496s | 1138 MB |
| store（实测） | **1066s** | **3389 MB** |

→ **只提速 29%**。因为 store 省掉了压缩算力，却**省不掉 7 万个小文件的逐个处理与元数据写入**。

> **这是本次分析最反直觉、也最重要的一点**：
> `store` 的收益**几乎完全正比于「包内文件数」**。
> - 247 文件 → 101s → <1s（省掉 99%）
> - 70,632 文件 → 1496s → 1066s（只省掉 29%）
>
> 所以 **`store` 能「明显缩短构建时间」的前提是包里没有海量小文件**。
> 在当前这个塞满 7 万文件的包上，它救不了场。

### 3.3 对产物体积的影响

| 场景 | normal | store | 倍数 |
|---|---|---|---|
| 组件子树（1,259.8MB） | 431 MB | 1267 MB | 2.94× |
| 修复后产物树（361MB） | 154 MB | 361 MB | 2.34× |
| 完整树（3,366MB） | 1138 MB | 3389 MB | 2.98× |

`store` 意味着**完全不压缩**，zip 体积 ≈ 原始体积。

对本项目的实际影响：
- **当前**：zip 从 1138 MB → **3389 MB**。这会**突破绿色包的体积预算**
  （ADR-004 §3.3 明确要求重依赖不进包），且下载/分发体验明显变差。
- **修复后**：zip 从 154 MB → **361 MB**。仍然翻倍，但绝对值可接受。

### 3.4 对「生成结果有效性」的影响 —— 无影响，已验证

zip 的**格式规范不因压缩方式而变**。`-mm=Copy` 只是把条目的方法标记为「Stored」
（不压缩），而非 `Deflate`。任何标准解压器（Windows 内置「解压为文件夹」、
7-Zip、WinRAR、macOS 归档实用工具）都能正常解开。

**实证**：

```
7za t store.zip   →  Everything is Ok
                     Folders: 2817   Files: 22404
7za t normal.zip  →  Everything is Ok
                     Folders: 2817   Files: 22404
```

**字节级一致性校验**（解压后与源目录 `diff -r`）：

```
diff -r --brief sample ex-s/sample        → 差异条数: 0
diff -r --brief clean-tree ex-clean-store/clean-tree  → 差异条数: 0
```

即 **store 与 normal 解压出来的文件内容逐字节完全相同**，包括 `Octop.exe`
（249,852,928 bytes，PE 可执行文件未被改动）。

### 3.5 对「可运行性」的影响 —— 无影响，已验证

- `Octop.exe` 在 store 包中**字节完全一致**（249,852,928 bytes），PE 头未受影响；
- `app.asar`（5.9MB）、`resources/portable/`（31MB 前端）、`locales/`、`sso-host/` 均在包内且一致；
- 「解压后双击 `Octop.exe` 即用」这条 S5 绿色包语义**不受压缩方式影响**；
- 唯一实质差异：**解压耗时变长**（3.4GB 数据从 zip 写出）、占用磁盘空间变大。

> ⚠️ 补充：store 包解压后体积 3.4GB，与 normal 包解压后体积**相同**——
> 压缩方式只影响 zip 文件本身的体积，不影响解压后的内容。

---

## 4. 其他可行提速方案对比

### 4.1 方案总表

| 方案 | 预计节省 | 改动成本 | 风险 | 建议 |
|---|---|---|---|---|
| **A. 清理 `electron/dist/data/`** | **~1.29GB / 35,983 文件** | 低（脚本加 3 行） | 低 | ✅ **必做** |
| **B. 修复 `video-components` 残留误判** | **~1.7GB / 34,408 文件** | 低（改 `existsSync` 判断） | 低 | ✅ **必做** |
| **C. `compression: "store"`** | 修复后压缩 ~100s→0s | 极低（1 行） | 体积 ×2.34 | ⚠️ **仅验证场景用** |
| **D. `-NoDashboard`**（跳过前端重建） | **121s** | 零（已有开关） | 需确保 `src/octop/dashboard` 是最新 | ✅ **验证场景强烈推荐** |
| **E. `--dir` 模式**（`-DirOnly`） | **省掉全部压缩（~100–1500s）** | 零（已有开关） | 产物不是 zip | ✅ **验证场景最推荐** |
| **F. 精简 `electronLanguages`** | 已完成（49MB→1.7MB） | — | — | ✅ 无空间了 |
| **G. 精简组件树（只留运行必需）** | 31,075 → ~2,000 文件 | 中（改组件装配规则） | 中 | ⚠️ 需产品决策 |
| **H. `ELECTRON_BUILDER_COMPRESSION_LEVEL` 环境变量** | 可调 -mx=1/3/5 | 零 | 同 C | ⚠️ 同 C |

### 4.2 重点说明

#### A. 清理 `electron/dist/data/` —— 必做，且是最高性价比

在 `build-exe.ps1` 复用 `OCTOP_ELECTRON_DIST` **之前**，把源目录里的 Electron userData 删掉：

```powershell
# electron/dist 里混进了 Electron 的运行时 userData（video-runtime 809MB、
# Cache 394MB、Code Cache 75MB、Local State、logs…）。electron-builder 复用
# dist 时会 copyDir 整个目录，这些垃圾会被原样带进 win-unpacked 再压进 zip。
# 这里只删 dist/data，不动 dist 本体。
$electronDistData = Join-Path $localElectronDist "data"
if (Test-Path -LiteralPath $electronDistData) {
    Info "清理 Electron dist 中的运行时 userData：$electronDistData"
    Remove-Item -LiteralPath $electronDistData -Recurse -Force -ErrorAction SilentlyContinue
}
```

预期效果：**产物从 70,632 文件 → 约 34,700 文件，体积从 3,366MB → 约 2,070MB**。

#### B. 修复 `video-components` 残留误判 —— 必做

现在的判断是「目录存在就带上」，应改为「**本次构建产出**才带上」。
两种可选实现：

1. **构建期显式标记**（推荐）：`-WithVideoComponents` 跑完后在 `release/video-components/`
   写一个 marker 文件；配置改成同时检查 marker 与目录。
2. **构建前清理**：在 `build-exe.ps1` 开头（未带 `-WithVideoComponents` 时）
   删除 `release/video-components/`，让 `existsSync` 自然为 false。

> 顺带解决另一个问题：`build-exe.ps1` 里 `Remove-Item -LiteralPath $dashboardDest -Recurse -Force`
> 也会踩**批量删除保护**（`.build-exe-verify.log` 里那次构建就是这么失败的：
> `Remove-Item : 无法删除项 ...\assets\diagram-5GNKFQAL.CbFP0YyR.js`）。
> 同样的保护策略也会挡住对 3.5 万文件 `dist/data` 的整树删除——
> **需要逐子目录删除，或用 robocopy /MIR 清空**（`build-exe.ps1` 里同步 Dashboard 已经这么做了）。

#### C + E. 验证场景的最优组合

用户的问题限定在「**仅用于验证 exe 是否能成功生成**」。这个场景下最优解**不是** `compression: "store"`，
而是：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -DirOnly -NoDashboard
```

理由：
- `-DirOnly`（`--dir`）**完全不压缩**，直接产出 `release/win-unpacked/`，
  验证「exe 能不能生成、能不能跑起来」根本不需要 zip；
- `-NoDashboard` 跳过 121s 的前端重建（前提：`src/octop/dashboard` 已是最新的）；
- 两者合起来，验证循环从 **约 30 分钟** 降到 **约 3–4 分钟**。

`compression: "store"` 的定位应该是：
**「需要产出 zip 但不关心体积」的验证场景**（例如验证分发链路的解压是否正常）。
它在这个场景下依然有效（修复后压缩 <1s），但 `--dir` 更彻底。

### 4.3 建议的配置写法（环境变量驱动，默认关闭）

不建议把 `"win": { "compression": "store" }` 硬写进 `electron-builder.config.ts`——
那会让**所有**构建（包括正式发布）都产出 2.34 倍大的包。

```ts
win: {
  icon: "resources/icon.ico",
  target: ["zip"],
  // 仅验证场景：OCTOP_FAST_BUILD=1 时用 store 换压缩速度（体积约 2.3 倍）。
  // 默认走 normal，正式发布包不受影响。
  ...(process.env.OCTOP_FAST_BUILD === "1" ? { compression: "store" } : {}),
  extraFiles: [ /* ... */ ],
}
```

配套在 `build-exe.ps1` 加一个 `-FastBuild` 开关来设这个环境变量。

> 注意：`electron-builder` 另有 `ELECTRON_BUILDER_COMPRESSION_LEVEL` 环境变量
> （`targets/archive.js:82-86`），优先级**高于** `compression` 配置，
> 且能取 `-mx=1/3/5/7/9` 中间档位。它会覆盖 `store` 设置（代码里
> `storeOnly = false`），是一个更灵活的补充手段：
> `-mx=1` 能在体积和速度之间取折中。

---

## 5. 最终结论

### 5.1 关于 `compression: "store"`

1. **能否明显缩短构建时间？—— 能，但有前提条件。**
   - 在**包内文件数正常**（修复后约 247 个文件）时：压缩 **101s → <1s**，提速约 100 倍，**非常显著**；
   - 在**当前未修复的真实构建**（70,632 个文件）时：压缩 **1496s → 1066s**，仅提速 **29%**，**不显著**。
   - 原因：`store` 省掉的是压缩算力，省不掉海量小文件的逐个处理与元数据写入。

2. **对压缩耗时的影响**：只作用于 zip 打包阶段（7za）。
   实测参数从 `-mx=7 -mm=Deflate` 变为 `-mx=0 -mm=Copy`。

3. **对产物体积的影响**：zip 体积 **2.34× ~ 2.98×**。
   修复后 154MB → 361MB；当前 1138MB → **3389MB**（突破绿色包体积预算，ADR-004 §3.3）。

4. **对生成结果有效性的影响**：**无**。zip 格式规范不变，
   `7za t` 校验 `Everything is Ok`，文件条目数与 normal 完全一致。

5. **对可运行性的影响**：**无**。解压后与源目录 `diff -r` **零差异**，
   `Octop.exe` 字节完全一致（249,852,928 bytes）。
   仅解压变慢、占用磁盘变大。

### 5.2 是否建议启用

**不建议把 `"win": { "compression": "store" }` 写进默认配置。** 理由：

- 它解决不了当前的主要矛盾（包里有 96% 不该有的内容）；
- 它会让正式发布包的体积翻倍，违反绿色包体积预算；
- 而在验证场景下，`--dir` 模式（`-DirOnly`）能**完全跳过压缩**，
  比 store 更彻底且没有体积副作用。

**建议的优先级顺序**：

| 优先级 | 动作 | 预期收益 |
|---|---|---|
| **P0** | 清理 `electron/dist/data/`（方案 A） | 产物 −1.29GB / −35,983 文件 |
| **P0** | 修复 `video-components` 残留误判（方案 B） | 产物 −1.7GB / −34,408 文件 |
| **P1** | 验证场景改用 `-DirOnly -NoDashboard`（方案 D+E） | 验证循环 30min → 3~4min |
| **P2** | 需要 zip 时用 `OCTOP_FAST_BUILD=1` + `compression: "store"`（方案 C） | 压缩 <1s（体积 ×2.34） |
| **P3** | 精简组件树文件数（方案 G） | 需产品决策 |
| **—** | 正式发布包保持 `normal` | 体积与现状一致 |

**预期效果**：做完 P0 后，构建总时长应从 **约 30 分钟** 降到 **约 5 分钟**
（Dashboard 2min + 装配 1.5min + 压缩 1.5min）；
验证场景叠加 `-DirOnly -NoDashboard` 后约 **3 分钟**。

---

## 6. 附录：本次分析的验证方法

| 结论 | 验证方式 |
|---|---|
| `win.compression` 合法且支持 `store` | 读 `app-builder-lib/scheme.json`，`definitions.WindowsConfiguration.properties.compression` |
| `store` → `-mx=0 -mm=Copy` | 读 `targets/archive.js:80-96` `compute7zCompressArgs()` |
| normal → `-mx=7 -mm=Deflate` | 现场抓取运行中 7za 的 CommandLine |
| `electronDist` 会带入 `dist/data` | 读 `ElectronFramework.js:192-195` + 实测 `dist/data` 1.29GB |
| `video-components` 残留被误判 | 复现 `existsSync` 判断逻辑 + 实测目录 1.7GB/34,408 文件 |
| 压缩吞吐 0.8 MB/s | 25 秒窗口采样 zip 体积增长 |
| store vs normal 耗时/体积 | 三组对照实验（组件子树 / 修复后产物树 / 完整树），均在系统空闲时执行 |
| store 产物有效且可运行 | `7za t` 校验 + 解压后 `diff -r` 零差异 + `Octop.exe` 字节比对 |
| 小文件是压缩瓶颈 | 统计 `data/components`：30,098/31,075 文件 <100KB（96.9%） |
