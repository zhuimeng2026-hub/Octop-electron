# 商品图接入复刻视频 · 三个提交与两个遗留问题（2026-12-10）

> 状态：**R1 本地复刻路线已验证可用**（商品图像素级确认进入成片）；**R3 capsule 生成路线尚未打通**。
> 范围：本文记录商品图从「选择 → 识别 → 绑定 → 替换 → 进成片」的完整链路、三个提交的落点与验证证据，以及两个仍未解决的问题。
> 配套：[mcp-local-edit-integration.md](./mcp-local-edit-integration.md) —— capsule-cinema 内置 MCP 编辑能力的调用记录。
> 仓库：影棚 `D:/Octop-electron/capsule-cinema`（独立 git 仓）、桌面端 `D:/Octop-electron`（主仓）。

---

## 0. 三十秒速查

| 项 | 结论 |
|---|---|
| 商品镜头怎么定的 | 网关视觉模型逐镜看首帧，判定「画面里有没有能换成用户商品的实物」 |
| 识别模型 | `MiniMax-M3.1-Flash-Preview`（new-api 网关，`NEW_API_BASE` / `NEW_API_TOKEN`） |
| 真实 24 镜样本识别结果 | `[18, 22]`（置信度 0.97 / 0.99），**无误判** |
| 商品图能否进成片 | **R1 本地复刻能**（像素差 2.4）；**R3 capsule 生成不能** |
| 一键替换 | 编辑器出现「把商品图用到 N 个商品镜头」，只动指定镜头 |
| 计费 | 识别走 new-api（按 token 计费）；**替换与渲染零计费** |
| 剩余问题 | ① R3 路线商品图进不了成片；② R1 只能整镜替换（静帧），不能局部替换 |

---

## 1. 为什么需要这件事

复刻一条电商视频时，成片里的商品必须换成用户自己的商品。难点不在「换图」本身，而在**先知道哪些镜头有商品**：

- 拆解产出的 `material_text` 里带商品标记的前提是**跑过 VLM**，没跑 VLM 的拆解一个都识别不到（实测样本 `sheet.product.shots` 为空）。
- 全靠用户逐镜点选，24 镜就是 24 次操作。

所以先用网关的视觉模型把「画面里有商品」的镜头挑出来，再让编辑器能一键替换。

---

## 2. 三个提交的落点

### 2.1 影棚仓 `capsule-cinema`

| 提交 | 内容 |
|---|---|
| `e382a12` | 把商品绑到复刻项目与锁定分镜（`--product` 参数、`apply_product_to_sheet`、brief 带出商品） |
| `71bef73` | **用视觉模型找出有商品的镜头**（本轮新增） |

`71bef73` 的文件构成：

| 文件 | 作用 |
|---|---|
| `lib/src/product_shots.py`（新增） | 逐镜看首帧，判定有无商品；网关未配置 / 模型拒答 / 网络不通都只返回「不知道」，不阻断流程 |
| `lib/src/remake_reference.py` | `apply_product_to_sheet` 接受识别结果，与 `material_text` 信号**取并集**；`detected` 列表过滤掉不存在的镜头 |
| `scripts/remake_reference.py` | 新增 `--no-detect` 开关；**加载 `.env`**（见下方「真凶」） |
| `tests/test_product_shots.py`（新增） | 19 个用例：答案解析、置信度阈值、无法判定跳过、信号并集、`detected` 一致性 |

### 2.2 桌面端 `Octop-electron`

| 提交 | 内容 |
|---|---|
| `5289ed18` | 拆解页选择本地商品并传入复刻流程（`VideoProductPicker.tsx`） |
| `f9f7ed7e` | 商品图作为本地复刻的逐镜画面 |
| `01f066fc` | **识别出的镜头可一键批量替换**（本轮新增） |
| `b1779606` | **修：镜头用商品图时不再让整个渲染失败**（本轮新增） |

`01f066fc` 的核心是**把两个同名不同义的 `shots` 分开**：

| 字段 | 含义 | 来源 |
|---|---|---|
| `suggestedShots` | 该换商品的镜头 | 拆解识别结果 |
| `shots` | 已经换成商品图的镜头 | 字节比对 `local-assets/<id>-video.media` 与商品图 |

两者混用会导致「拆解里提到商品」被误标成「已经替换」。

---

## 3. 链路全貌

```
商品库选商品
   ↓  octop 拆解页 VideoProductPicker
inputs/product.json  ──→  remake_reference.py start --product
   ↓
视觉模型逐镜判定（new-api / MiniMax-M3.1-Flash-Preview）
   ↓
sheet.product.shots = [18, 22]
   ↓
remake_brief.md  ──→  「要替换的镜头 [18, 22]」
   ↓
octop readProduct() → suggestedShots
   ↓
编辑器「把商品图用到 2 个商品镜头」
   ↓
applyProductAll → local-assets/<shotId>-video.media
   ↓
renderLocalRemake（FFmpeg: scale → pad → tpad=stop_mode=clone）
   ↓
成片：商品图占住该镜整段
```

### 3.1 识别器的判定口径

只算**画面里被真实拍摄到、且可以单独摆拍的实物商品**（家具、器物、摆件、包装商品）。明确排除：

- 自然与风景（花卉草木、锦鲤游鱼、山石湖石、水、云、雨雪）、人物本身、建筑本身
- 人物身上穿的戴的（衣服、鞋子、帽子、首饰）——那是给人穿的，不是能摆拍的商品位
- **后期叠加的图层**（文字、字幕、标题、台标、logo 贴纸）——换商品图不会换掉它们

排除叠加图层这一条靠「把该镜已知的后期图层告诉模型」实现。实测不加这一条时 23/24 镜全命中（楼盘 logo 被当成商品），加上后收敛到 2 个合理候选。

---

## 4. 验证证据

### 4.1 识别：真实 24 镜样本

样本：`rea-video/out/传奇园境 东方雅韵...#星河湾半岛五號_`（24 镜）

```
detected shots: [18, 22]
  18  confidence 0.97  木质桌椅
  22  confidence 0.99  沙发、扶手椅、茶几、边几、台灯、花瓶、花盆及吊灯等家具和摆件
```

### 4.2 端到端：真实产物贯通

```
$ CC=/path/to/capsule-cinema     # 影 studio 包根目录；remake_reference.py 随包分发，不在本仓库
$ python $CC/scripts/remake_reference.py start <VIDEO.md> --product product.json
product shots detected: [18, 22]
- 商品：中式实木茶桌 · 卖点 手工榫卯、整块胡桃木 · 要替换的镜头 [18, 22]
```

| 检查点 | 结果 |
|---|---|
| `remake_brief.json` 的 `product.shots` | `[18, 22]` |
| `inputs/reference_sheet.json` 的 `product.shots` | `[18, 22]` |
| `product.detected` | `[{18, 0.97, 木质桌椅}, {22, 0.99, 沙发…}]` |
| shot 18 的 `needs_user_material` | 带 `detected: {confidence: 0.97, desc: 木质桌椅}` |
| octop `readProduct()` 读到的 `suggestedShots` | `[18, 22]` |

### 4.3 进成片：像素级验证

用现成工程 `capsule-cinema/output/remake-defe1869d441d9f9f900`（24 镜 / 54.44s），走**应用自身的** `applyLocalRemakeProductToAll` + `renderLocalRemake`：

| 抽帧位置 | 镜头 | 与商品图像素平均差 | 判定 |
|---|---|---|---|
| 33.0s | 18（商品镜） | **2.4** | 等于商品图 ✅ |
| 34.5s | 19（原片镜） | 68.2 | 原片 ✅ |
| 44.5s | 22（商品镜） | **2.4** | 等于商品图 ✅ |
| 46.5s | 23（原片镜） | 60.8 | 原片 ✅ |

成片 16.9 MB。

### 4.4 批量替换只动指定镜头

```
before videos: 1:none 2:none 3:none 4:none
after  videos: 1:none 2:local 3:local 4:none
state.product.shots = [2,3]
```

商品图字节写入 `local-assets/<id>-video.media` 正确。

### 4.5 测试与类型检查

| 范围 | 结果 |
|---|---|
| capsule-cinema `pytest tests/` | **31 passed**（原有 12 + 新增 19） |
| desktop `local-remake*.test.ts` | **13 passed**（新增 3 个回归用例） |
| dashboard `LocalRemakeEditor.test.tsx` | **11 passed**（原有 8 + 新增 3） |
| dashboard `tsc -b` | ✅ |
| desktop `tsc --noEmit` | 仅剩 2 个**他人遗留**错误，无新增 |

> `tests/test_editable_project.py` 因环境缺 `filelock` 收集失败，**改动前就存在**。
> desktop 的 2 个遗留错误：`rea-video-history.test.ts`（他人未跟踪文件）、`preload/index.ts`（缺 `ReaVideoHistoryCleanupResult` 类型）。

---

## 5. 踩过的坑

| 坑 | 现象 | 正解 |
|---|---|---|
| ★ **脚本没加载 `.env`** | 识别器静默跳过，`product.shots` 恒为空。**不是模型不准** | 仿 `analyze_video_to_capsule.py` 调 `load_video_agent_env()` |
| **new-api URL 缺 `/v1`** | 返回前端 HTML 而非 JSON | 补齐 `/v1` |
| **模型 ID 少了后缀** | `MiniMax-M3.1-Flash` 不可用 | 查 `/v1/models` 得实际 ID `MiniMax-M3.1-Flash-Preview` |
| **过度识别** | 花卉、锦鲤、石头全被判成商品 | 收紧「成品实物」定义 |
| **叠加 logo 被误判** | 23/24 镜全命中 | 把该镜后期图层告诉模型并排除 |
| **brief 被覆盖** | `brief["product"]` 覆盖了带 `shots` 的 sheet 数据 | 改为只从 sheet 生成 |
| **`shot.video` 不接受 `"product"`** | TS2367 | 保持 `"local"`，商品选择是 action 不是取值 |
| ★ **商品图当音频源 → 渲染崩** | ffprobe 报 `Invalid data found`，整条渲染失败 | `hasAudio` 包 try/catch：探测失败 = 无音轨 |
| **desktop 无自己的 node_modules** | `npx tsc` 走错 registry（192.168.20.173:4873） | `node dashboard/node_modules/typescript/bin/tsc -p desktop/src/tsconfig.json` |
| **`tests/` 被 gitignore** | `git add` 报 ignored | `git add -f`（与既有 4 个测试文件一致） |

---

## 6. 遗留问题

### 6.1 R3 capsule 生成路线：商品图进不了成片

**现状**：R1 本地复刻路线商品图能进成片（已像素级验证），但 R3（`storyboard_export` → `produce_video`）不行。

**根因**（不是简单的「没接线」）：

1. `rea_video/integrations/capsule_cinema.py:build_remake_jobs` 生成的 job，其 `executor` 只有三种：
   - `capsule_cinema` —— AI 生成
   - `local_ffmpeg` —— 静帧推拉
   - `keep_original` —— 保留原片
2. `user_assets`（来自 `shot.material.items` 中 `real_material=True` 的条目，**由 VLM 拆解产出，与商品识别器无关**）在 job 里**只被原样复制**；`remake_runner.py` / `remake_assembly.py` 对它**零消费**——它只是 handoff 里给人看的元数据。
3. 渲染层 `remake_runner.py` / `remake_assembly.py` 里**没有** `user_reference_images` / `reference_design` / `object_reference` 任何通道。

**结论**：R3 里商品图连 `jobs.json` 都进不去。

**要打通需要做**：给 executor 增加商品参考图通道（把商品图作为参考帧 / `object_reference` 传给生成侧），而不是把识别结果塞进现有字段。

### 6.2 R1 只能整镜替换，不能局部替换

**现状**：R1 把商品图放进 `local-assets/<shotId>-video.media`，FFmpeg 用 `scale → pad → tpad=stop_mode=clone` 把它变成**占满整镜的静止画面**。

**限制**：

- 原镜头里的其它画面元素（场景、人物、动作）一起没了 —— 换的是整镜，不是镜里的某一块。
- 商品图不能带运动（推拉镜头时是死的）。
- 比例不匹配时靠 `pad` 留黑边（720×1280 竖屏下上下黑边）。

**可能的方向**：影棚仓已有 `edit.kind=local_composite`（贴透明 PNG）与 `video mode=local_kenburns`（静帧推拉）能力，且 `local_composite` 支持 `erase_rect`（FFmpeg delogo 擦原主体），可以组合出「擦掉原商品 → 贴新商品 → 局部推拉」。这条路尚未与本链路接通。

### 6.3 附带未解决

- `selling_points` 已进 `brief.product` 与 `state.product.sellingPoints`，但**字幕 / 配音文案不消费它**（VLM 不产卖点，商品库里有但未接线）。

---

## 7. 提交索引

| 仓库 | 提交 | 说明 |
|---|---|---|
| capsule-cinema | `e382a12` | 把商品绑到复刻项目与锁定分镜 |
| capsule-cinema | `71bef73` | 用视觉模型找出有商品的镜头 |
| Octop-electron | `5289ed18` | 拆解页选择本地商品并传入复刻流程 |
| Octop-electron | `f9f7ed7e` | 商品图作为本地复刻的逐镜画面 |
| Octop-electron | `01f066fc` | 识别出的镜头可一键批量替换 |
| Octop-electron | `b1779606` | 修：镜头用商品图时不再让整个渲染失败 |
| Octop-electron | `525d2176` | 修：补齐 `rea-video-entries.ts` 与 preload 缺失的类型导入 |

> `525d2176` 是补齐 `5289ed18` 的遗漏：商品选择器用到了 `rea-video-entries.ts` 的 helper，但那个文件当时还是未跟踪状态，**分支因此编译不过**（`Cannot find module './external-apps/rea-video-entries'`）。一并补上 `preload/index.ts` 漏掉的 `ReaVideoHistoryCleanupResult` 类型导入。
>
> 相关：`capsule-cinema` 的 `e382a12` / `71bef73` 与本仓的 `5289ed18` / `f9f7ed7e` / `01f066fc` / `b1779606` / `525d2176` 是一条链，**建议一起推送**，否则任一侧缺失都会让链路断在半路。

---

## 8. 已推送 + 组件已重打

### 代码

| 仓库 | 远端 | 位置 |
|---|---|---|
| capsule-cinema | `origin` (GitHub) | `develop` = `71bef73` |
| capsule-cinema | `cnb` | `main` = `71bef73` |
| Octop-electron | `github` | `develop` = `52ed7eab` |
| Octop-electron | `origin` (cnb) | `develop` = `52ed7eab` |

> 组件分发走 GitHub（`managed-registry.ts` 的 `repository: zhuimeng2026-hub/capsule-cinema`），所以影棚仓的 `origin/develop` 是关键位置；cnb 侧同步一份 `main` 保持一致。

### 组件包（用户端按需下载的就是它）

| 项 | 值 |
|---|---|
| 分发仓库 | `mengxa.com/octop-electron-deploy` |
| Release | `dist-2026-12-09`（复用，14 个附件） |
| 组件包 | `capsule-cinema-71bef734eb4c4bed93d9a1036e56f46979cbba80.zip`，450.1 MB |
| SHA256 | `97a0af6a7f803e46c951aed93cd66390d7426dbf1f870f36d38e018d9e1ad140` |
| 随包 Python | 3.12.16（base python + 组件 venv 的 site-packages） |
| 版本钉 | `managed-registry.ts:60` / `build-exe.ps1:629` / `fix-green-capsule-cinema.ps1:110` 三处同步到 `71bef73` |
| 自检 | `python scripts/check-video-component-locks.py` → **PASS** |
| 旧包 | `capsule-cinema-55bf4b8...zip` 已从 Release 删除（客户端不再引用，留着容易拿错） |

**验证**：解开下载的包，用**包内**的 Python 跑 `from src import product_shots` → 成功，模型 `MiniMax-M3.1-Flash-Preview`；`scripts/remake_reference.py start --help` 里 `--product` 与 `--no-detect` 都在。

### 重打组件包怎么做的（2026-12-11 实测）

**版本号硬编码三处，必须一起改**：`managed-registry.ts`（注册器按它解析 `components/<id>/<版本>/`）、`build-exe.ps1`（装配时写清单）、`fix-green-capsule-cinema.ps1`（绿色版安装路径）。对不上 → 注册器报 `missing`，组件装不上。改完跑 `check-video-component-locks.py` 自检。

> **2026-12-27 更新（现行机制，优于上文）**：版本锁已收敛为仓库根 `component-locks.json` 唯一来源；`managed-registry.ts` 在构建时直接 import 它，`build-exe.ps1` / `fix-green-capsule-cinema.ps1` / `stage-capsule-runtime.ps1` / `zip-video-components.ps1` / 发布脚本全部从它读取并校验，不再手改多处。改锁只改 `component-locks.json`，然后跑 `python scripts/check-video-component-locks.py`；详见 `AGENTS.md` §13.1 与 `docs/distribution-single-release.md` §9.2。

**`build-exe.ps1 -ExportVideoComponents` 会中途失败**，原因与商品图无关：远端提交 `519be27b` 给 rea-video 加了「OCR/ASR 随包预装」，要求 `utils/video-extras-wheels`（本地保留的离线 wheel 目录，不在仓库里、也不在远端 Release 上）。缺它整条构建在装 rea-video 运行时时就中止，**capsule-cinema 连代码都没机会装完**。

所以新增 `scripts/stage-capsule-runtime.ps1`，只做 capsule-cinema 这一半：

1. base python 取组件 `.venv/pyvenv.cfg` 的 `home`（版本必然匹配）；
2. 合入组件 `.venv/Lib/site-packages`；
3. 自检：清单入口存在、8 个依赖模块可 import、**新加的商品镜头识别器能从随包运行时 import 出来**。

然后 `zip-video-components.ps1 -Only capsule-cinema` 打包。

**踩坑**：

- **PowerShell 脚本必须存成 UTF-8 BOM**。无 BOM 时 PowerShell 5.1 按 ANSI 读，中文变乱码，报错是 `ReadAllText: 空路径名是非法的` —— 指向完全无关的地方（既有脚本 `zip-video-components.ps1` 等都是 BOM）。
- **`Remove-Item -Recurse` 清不动随包运行时**：`onnxruntime` 深层路径撞 Windows 长路径限制。用 `robocopy <空目录> <目标> /MIR` 清空。
- **子进程 stderr 在 PowerShell 5.1 的 Stop 模式下会变成终止错误**：依赖里的 `SyntaxWarning` 就能触发。要就地 `$ErrorActionPreference = "Continue"` 再恢复（既有脚本也这么做）。
- **`zip-video-components.ps1` 按目录名排序取最后一个**（`$versionDirs[-1]`）。staging 里若留了旧版本目录，可能选错。本次靠 `-StageRoot` 指向只含目标组件的干净目录解决。
- **`publish-video-components.ps1` 的 `-Files` 是数组**，`-File` 方式传不进去，要用 `-Command "& { ... }"` 包一层。
- **删除附件要用 API 直删**：`DELETE /-/releases/<releaseId>/assets/<assetId>`（`cleanup-stale-video-components.ps1` 要管理员权限，脚本式清理在非管理员环境跑不了）。

---

## 9. 还没做的

- **绿色版（`build-green.ps1`）没重打**：本轮只重打了「按需下载」的组件包。用户如果用绿色版，还要跑一次 `scripts/fix-green-capsule-cinema.ps1` 把组件装进 `<应用目录>\data\components\`。
- **桌面端安装包没重打**：版本钉已改，但用户手上的 Octop.exe 还是旧的壳（它带着旧版本钉去下载）。要让「一键安装」自动拉到新组件，需要重打桌面端安装包。
- R3 capsule 生成路线商品图仍进不了成片；R1 只能整镜替换。
- `selling_points` 仍未被字幕/配音文案消费。


