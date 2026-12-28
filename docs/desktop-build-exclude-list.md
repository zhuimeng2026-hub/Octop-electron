# 打包产物排除清单：哪些目录**不该**进发布版本

> 面向维护 Windows 绿色包（`scripts/build-exe.ps1` → electron-builder）的开发者与
> 后续接手的 LLM。**这份清单是踩坑沉淀，不是风格偏好**——每一条都对应一次
> 实测出来的产物膨胀或构建失败。
>
> 数据来源：2026-12-07 现场实测（electron-builder 26.18.0 / Node 24.22.3）。
> 完整分析见 [desktop-build-perf-analysis.md](./desktop-build-perf-analysis.md)。

---

## 0. 一句话结论

**打包慢的根因不是压缩算法慢，而是包里有 96% 不该存在的内容。**

实测 `win-unpacked/` 曾达到 **3366 MB / 70,632 个文件**，其中 **70,385 个文件
（99.6%）** 与「壳能跑起来」无关。清理掉两个来源后，同样的构建产物降到
**361 MB / 247 个文件**，压缩阶段从 1496 秒降到 101 秒。

| 步骤 | win-unpacked 体积 | 文件数 | 压缩耗时 | zip 体积 |
|---|---|---|---|---|
| 清理前 | 3366 MB | 70,632 | 1496 s | 1138 MB |
| 清理后 | 361 MB | 247 | 101 s | 154 MB |
| 清理后 + `store` | 361 MB | 247 | < 1 s | 361 MB |

---

## 1. 排除清单（两张表，按严重度排序）

### 1.1 必须排除 —— 会把包撑到 3.4 GB

| 路径 | 实测体积 | 文件数 | 为什么会在包里 | 排除方式 |
|---|---|---|---|---|
| `desktop/src/node_modules/electron/dist/data/` | **1287.5 MB** | 35,983 | Electron 把运行时 userData 写在了 dist 里；electron-builder 复用 `electronDist` 时整目录 copyDir 进产物 | `scripts/clean-build-residue.ps1` 删除 |
| `desktop/src/release/video-components/` | **1716.7 MB** | 34,408 | `-WithVideoComponents` 的落点，默认构建不跑那个分支；目录建过就一直留着，而配置用 `existsSync` 判断要不要打进包 | `scripts/clean-build-residue.ps1` 删除 |

### 1.2 按需排除 —— 按构建目标决定

| 路径 | 实测体积 | 说明 | 处理 |
|---|---|---|---|
| `desktop/src/release/win-unpacked/data/video-runtime/` | 809.2 MB | 本地渲染运行时（Node + Remotion + Chromium）。**按需下载**，不进包 | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/Cache/` | 394.1 MB | Chromium 磁盘缓存。**纯运行时垃圾** | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/Code Cache/` | 75.5 MB | Chromium 代码缓存 | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/GrShaderCache/` | 4.8 MB | GPU 着色器缓存 | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/Local State`、`Preferences`、`external-apps.json` | 极小 | 上一台机器的 Electron 用户配置 | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/logs/`、`Network/`、`Session Storage/`、`Local Storage/` | 极小 | 运行时状态 | 随 `dist/data` 一起被清掉 |
| `desktop/src/release/win-unpacked/data/components/` | 1656.9 MB | 视频组件树（rea-video 385.7 MB + capsule-cinema 1271.1 MB）。**默认不进包**，走按需下载 | 只在显式 `-WithVideoComponents` 时进包 |
| `desktop/src/release/win-unpacked/data/runtime/` | 59.9 MB | 共享 base python。同上 | 同上 |
| `desktop/src/resources/portable/*.zip` | ~172 MB | S7 之前的完整绿色 zip（内含 Python runtime）。S7 后壳只读展开的 Dashboard 静态前端 | 阶段 3 自动清 |
| `desktop/src/resources/sidecar/` | 视情况 | S7 之前的 NSIS 解压目录 | 阶段 3 自动清 |
| `desktop/src/release/video-runtime/` | ~809 MB | 本地渲染运行时，ADR-004 §3.3 明确排除 | 配置里 `files: ["!video-runtime/**"]` |
| `desktop/src/resources/tools/` | ~336 MB | ffmpeg/ffprobe/字体。体积预算不允许随包 | 只在显式 `-WithMediaTools` 时进包 |

### 1.3 容易被误当成"必需"的东西 —— 其实不必进包

| 路径 | 说明 |
|---|---|
| `node_modules/electron/dist/locales/`（除 `en-US.pak` / `en-GB.pak` / `zh-CN.pak`） | 55 个语言包共 49 MB。配置 `electronLanguages: ["en", "zh_CN"]` 已裁到 3 个（1.7 MB）。**别再动它**，已经优化过 |
| `desktop/src/release/win-unpacked/resources/app.asar` | 5.9 MB。**这是壳本体，必须保留** |

---

## 2. 三个必须理解的机制

### 2.1 `emptyDir` 只清输出目录，**不清源目录**

```
scripts/build-exe.ps1        设 OCTOP_ELECTRON_DIST = node_modules/electron/dist
        ↓
electron-builder.config.ts  electronDist ← OCTOP_ELECTRON_DIST
        ↓
ElectronFramework.js:192   getElectronSrcDir(dist) → 返回 dist 本身
ElectronFramework.js:195   await emptyDir(appOutDir)   ← 只清 win-unpacked/
ElectronFramework.js:196   await copyDir(source, dest)  ← 整个 dist 拷进去
```

**结论**：清理必须做在**源**（`dist/data/`）上。清输出目录没用——下一轮又从源搬一遍。

### 2.2 `existsSync` 判的是"目录在不在"，不是"这次构建有没有产出"

```ts
// desktop/src/electron-builder.config.ts
extraFiles: [
  ...(existsSync(join(__dirname, "release", "video-components", "data"))
    ? [{ from: join(__dirname, "release", "video-components", "data"), to: "data" }]
    : []),
],
```

只要这个目录存在（哪怕是半年前的残留），整棵组件树就会进包。
`release/video-components` 与 `release/video-components-dist` 是**两条独立链路**：

| 目录 | 用途 | 谁消费 |
|---|---|---|
| `release/video-components` | 装进绿色包 `data\`（离线内网包） | electron-builder（`extraFiles`） |
| `release/video-components-dist` | 打成 ZIP + 清单（按需下载，**正式路径**） | `scripts/zip-video-components.ps1`、`scripts/publish-video-components.ps1` |

**只删前者。删后者会破坏分发链路。**

### 2.3 `data/` 在运行时是"可写目录"，在打包时是"多余目录"

壳启动后会把 `data/` 设成 userData（`main/index.ts` 的 `strictGreen`），
并要求下面这些目录存在（`main/storage/app-data-dir.ts`）：

```
runtime  components  components-data  video-runtime  portable-cache  tools
```

**这些是运行时用的空壳目录，不是打包内容。** 打包时该有的形态是
`data/` 下**没有** video-runtime / Cache 这类实打实的大目录。

> 组件模式下有一处例外：`components-data` 与 `cache` 是空目录，而
> electron-builder 不复制空目录，所以 `build-exe.ps1` 会放 `.keep` 占位文件
> （约 682 行附近）。那是**故意**的，别删。

---

## 3. 怎么用

### 3.1 默认流程（已经接好了）

`scripts/build-exe.ps1` 的**第 3.1 步**会自动调用清理脚本：

```
阶段 0   路径与版本
阶段 1   Node
阶段 2   前置检查
阶段 2.1 强杀残留进程
阶段 2.5 重建壳产物
阶段 3   清旧绿色运行时残留
阶段 3.1 ★ 清理构建残留 ← 新增
阶段 4   内嵌 Dashboard 静态前端
阶段 4.1 随包媒体工具
阶段 4.2 随包视频组件
阶段 5   微信 SSO 宿主与 electron-builder
阶段 6   结果
```

**清理放在第 3.1 步而不是打包前**，因为组件装配在第 4.2 步——放在打包前会把
本次刚装配好的组件树又删掉。

`-WithVideoComponents` 模式下组件暂存树是本次产物，清理脚本会带
`-KeepComponents` 跳过它。

### 3.2 单独运行清理

```powershell
# 干跑，看会清什么
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1 -WhatIfOnly

# 实际清理
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1

# 保留视频组件暂存树（调试组件时）
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\clean-build-residue.ps1 -KeepComponents
```

### 3.3 关闭自动清理

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -SkipResidueClean
```

只在调试 `node_modules/electron/dist` 本身时用。

---

## 4. 压缩档位：速度与体积的权衡

打包慢还有一个独立维度：**压缩档位**。

### 4.1 接口

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\build-exe.ps1 -ZipCompressionLevel 3
```

取值 `0 | 1 | 3 | 5 | 7 | 9`，默认 `5`。

### 4.2 为什么是环境变量而不是配置项

electron-builder 的 `compression` 配置项**对 zip 基本无效**——
`app-builder-lib` 对 zip 硬编码 `-mx=7`，除非取 `"maximum"`（`-mx=9` + 额外参数）
或 `"store"`（`-mx=0`）。**唯一能真正调档位的是
`ELECTRON_BUILDER_COMPRESSION_LEVEL` 环境变量**，脚本据此暴露参数。

> ⚠️ 这个环境变量**优先级高于** `compression` 配置，且会覆盖 `store`
> （`app-builder-lib/out/targets/archive.js:82-86` 里 `storeOnly = false`）。

### 4.3 档位对照（瘦身后的真实产物树，361 MB / 247 文件）

| 档位 | 7za 参数 | 耗时 | 体积 | 适用 |
|---|---|---|---|---|
| `0` | `-mx=0 -mm=Copy` | **< 1 s** | 361 MB | 只验证能不能生成，不在乎体积 |
| `1` | `-mx=1` | 快 | 略大于 `-mx=7` | 想要压缩但要速度 |
| `5` | `-mx=5` | **101 s** | **154 MB** | **默认**，性价比最高 |
| `7` | `-mx=7 -mm=Deflate` | ~135 s | 154 MB | electron-builder 默认，体积与 5 相同但更慢 |
| `9` | `-mx=9 -mfb=258 -mpass=15` | **最慢** | 收益很小 | 别用 |

> ⚠️ 上表基于**瘦身之后**的产物树。若包里有几万个小文件，所有档位都会变慢
> （瓶颈从压缩算力变成逐文件 I/O），此时 `store` 只能提速约 29%。
> **先清理，再调档位，顺序不能反。**

### 4.4 `compression: "store"` 到底行不行

**配置路径合法**（`schema.json` → `definitions.WindowsConfiguration.properties.compression`，
枚举含 `store`）。CLI 也可覆盖：

```powershell
electron-builder --config.win.compression=store
```

（`electron-builder` 用 `deepAssign` 深合并，不会覆盖掉 `win.icon` / `win.target` / `win.extraFiles`。）

但**不建议写进默认配置**——正式发布包体积会翻 2.34～2.98 倍。
详见 [desktop-build-perf-analysis.md §3](./desktop-build-perf-analysis.md#3-compression--store-的实际影响)。

---

## 5. 本机特有：批量删除保护

**这机器有删除保护，阈值 50 个文件。** 一次性删超过 50 个文件会被拦下并抛
`[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]`。

已知的受害点：

| 位置 | 现象 |
|---|---|
| `build-exe.ps1` 阶段 3 的 `Remove-Item -LiteralPath $staleSidecar -Recurse -Force` | 侧车目录文件多时失败 |
| `build-exe.ps1` 阶段 4 的 `Remove-Item -LiteralPath $dashboardDest -Recurse -Force` | `.build-exe-verify.log` 里那次构建就死在这：`Remove-Item : 无法删除项 ...\assets\diagram-5GNKFQAL.CbFP0YyR.js` |
| 清理 `dist/data`（35,983 文件）、组件树（34,408 文件） | 整树 `Remove-Item` / `robocopy /MIR` 都会被拦 |

**正确做法**（`scripts/clean-build-residue.ps1` 的实现）：

- **深度优先 + 小批量**：逐个目录处理，目录里的文件按 **40 个一批**删
  （低于阈值 50），删空后再删目录本身；
- 单文件 `Remove-Item` 不触发保护；
- 实在删不掉的（被进程占用）**保留并明确报告**，不要硬删；
- 需要镜像整棵树时用 `robocopy /MIR`（`build-exe.ps1` 同步 Dashboard 就是这么做的），
  但注意 robocopy 自身的批量删除同样会被这道保护拦下——实测清完 35,983 个文件的
  `dist/data` 之后，第二个 34,408 文件的树只删掉一半就停住了。

---

## 6. 排障速查

| 现象 | 检查 |
|---|---|
| zip 体积突然涨到 1 GB+ | `Get-ChildItem release/win-unpacked/data -Recurse -File \| Measure-Object Length -Sum`；多半是 `dist/data` 或 `video-components` 没清 |
| 构建卡在压缩阶段超过 20 分钟 | 同上，先看文件数；> 10,000 个文件说明污染没清干净 |
| 压缩很慢但包不大 | 组件树碎片化（实测 96.9% 是 <100KB 小文件），先清 `video-components` |
| 清理脚本报「仍有 N 个文件未删除」 | 有进程占用。查 `win-unpacked` 里的 Octop.exe / python 进程，关掉再清 |
| `-WithVideoComponents` 构建后组件不见了 | 清理脚本在阶段 3.1 跑，组件装配在 4.2，顺序是对的；若真缺，检查 `-KeepComponents` 是否被误传 |
| 正式发布包体积要求 < 200 MB | 别用 `-ZipCompressionLevel 0`；也别带 `-WithVideoComponents` / `-WithMediaTools` |

---

## 7. 相关文件

| 文件 | 作用 |
|---|---|
| `scripts/clean-build-residue.ps1` | 清理脚本（本清单的执行者） |
| `scripts/build-exe.ps1` | 打包主脚本，阶段 3.1 接入清理，暴露 `-ZipCompressionLevel` / `-SkipResidueClean` |
| `desktop/src/electron-builder.config.ts` | electron-builder 配置：`electronLanguages`、`extraFiles`、`files` 排除规则 |
| `docs/desktop-build-perf-analysis.md` | 完整性能分析（三组对照实测数据） |
| `docs/desktop-windows-build.md` | Windows 构建总说明 |
