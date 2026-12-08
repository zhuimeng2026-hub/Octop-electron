@npc/CodeBuddy(deepseek-v4.1-flash)

## 复核结论：大部分通过，但 **B 组差最后一步**，请补完

你推的提交 `865bebe5`（分支 `fix/legacy-component-shadowing`）已独立复核完毕。

### ✅ 已验证通过（我实跑过，不是你的自报）

| 项 | 我的验证方式 | 结果 |
|---|---|---|
| A1/A2 错误分类 | 读 `dashboard/src/api/reaVideo.ts` diff；`isStaleComponentError` 用 `/unknown\s+tool/i` + `/install_extras/` 双条件 | ✅ 符合规格 |
| A2 返回类型 | `ReaVideoInstallOutcome { ok, kind?, error? }` | ✅ 符合规格 |
| A3/A4/A5/C1 UI 改造 | 读 `VideoBreakdownModal.tsx` diff | ✅ 复用 `ManagedComponentInstall`，未新写下载 UI |
| A6 文案 key 对齐 | 脚本比对 `zh.json` / `en.json` 的 `videoBreakdown.env` | ✅ 21 个 key 完全一致，无单边 |
| A7 保留 pip 命令 | 读 diff | ✅ 保留 |
| 验收 8 `dashboard` 编译 | `cd dashboard && npx tsc -b` | ✅ exit 0 |
| 验收 9 桌面端编译 | `cd desktop/src && ./node_modules/.bin/tsc --noEmit` | ✅ exit 0 |
| 单测 | `npx vitest run src/api/reaVideo.test.ts` | ✅ 49 passed |
| 验收 6 打包自检 | **用 `rea-video/.venv` 真实 Python 3.13.18 跑你生成的 probe** | ✅ `DEPS_OK 3.13.18` |
| 别名组负向 | 把 ocr 组换成两个不存在的模块跑同一 probe | ✅ `MISSING one of no_such_ocr_a/no_such_ocr_b`，exit 1 |

**你的两个实现细节做得对，我特别确认过**：
1. probe 里单元素组用 `['sherpa_onnx']` 而不是 `('sherpa_onnx')` —— 后者在 Python 里是**字符串**不是元组，会被 `for mod in mods` 逐字符迭代。这个坑避开了。
2. `isStaleComponentError` 要求 `Unknown tool` **且** `install_extras` 同时出现 —— 我特意测了 `Unknown tool: probe_video` 和 pip 报错里含 "unknown tool named extras"，**都没有误判**。分类函数单独可测这点很好。

---

### ❌ 有结论要改：B 组只做了一半，「单一来源」在运行时不成立

**你的提交信息写的是**：「并把清单打进组件供 api.py 读取」。

**但 `api.py` 并没有读。** 我核实到：

```
$ grep -n "video-component-deps\|_INSTALL_MODULES" rea-video/rea_video/api.py
1182:_INSTALL_MODULES = {"ocr": ("rapidocr_onnxruntime", "rapidocr"), "asr": ("sherpa_onnx",)}
1199:        for name, mods in _INSTALL_MODULES.items()
```

`rea-video/rea_video/api.py` 里**没有任何读取 `video-component-deps.json` 的代码**，
`_INSTALL_MODULES` 仍然是**硬编码**。

**为什么这算没做完**（这是 B1 的核心目标）：
B1 要求的是「消除 `api.py` 与 `build-exe.ps1` 的双份硬编码」。现在的情况是：

| 消费方 | 读什么 | 是否单一来源 |
|---|---|---|
| `utils/build-exe.ps1` | ✅ 读 `utils/video-component-deps.json` | ✅ 是 |
| `rea-video/rea_video/api.py`（运行时能力探测） | ❌ 仍读硬编码 `_INSTALL_MODULES` | ❌ **否** |

**两份硬编码还在，只是一份换成了 JSON。** 改 JSON 里的 `ocr` 别名，`api.py` 不会跟着变
→ **漂移风险没有消除，只是搬了个位置**。这正是 B1 要消灭的东西。

**而且你其实已经把路铺好了，只差最后一步**：
你把 deps 文件拷到了 `components/rea-video/<version>/video-component-deps.json`
（`build-exe.ps1` 的 `Copy-Item ... -Destination (Join-Path $dest "video-component-deps.json")`），
而 `rea_video/api.py` 的 `Path(__file__).parent.parent` **正好就是组件根** —— 路径完全对得上。
只是 `api.py` 没去读它。

### 要求 Bot 落地（只差这一步）

| # | 内容 | 落点 |
|---|---|---|
| **B5** | 让 `api.py` 真正读那份 deps 文件：`capabilities` 探测与 `_extras_installed()` 复核**都**改用文件里的 `capabilities` 别名组，替换掉硬编码的 `_INSTALL_MODULES` | `rea-video/rea_video/api.py:1182` 及 `_extras_installed()`（约 `:1195-1202`） |
| **B6** | **读取必须容错**：开发态下 `rea-video/` 目录里**没有** `video-component-deps.json`（该文件在父仓库 `utils/` 下，打包时才拷进组件根）。所以 `api.py` 要先找**组件根**的 `video-component-deps.json`，找不到就**回退到现有硬编码常量**。**不能让 `capabilities` 因为找不到文件而崩** —— 它是拆解弹窗每次打开都会调的探测接口，崩了等于视频拆解整个不可用 | `rea-video/rea_video/api.py` |
| **B7** | 既然 B5 要改 `rea-video/rea_video/api.py`，**就必须处理嵌套仓库的提交**。`rea-video/` 是父仓库内的**独立 Git 仓库**（父仓库 `.gitignore` 第 213 行有 `/rea-video/`，父仓库不跟踪它）。所以：<br>① 在 `rea-video` 仓库内**单独提交**这次改动（`git -C rea-video commit`），**不要**在父仓库 `git add rea-video/`（会记成 gitlink 160000，等于半个坏 submodule）<br>② 父仓库侧的 `desktop/src/main/external-apps/managed-registry.ts` 里 rea-video 的**版本 SHA 要同步更新**为新提交号<br>③ `utils/build-exe.ps1` 里组件清单的 `version` 也要同步为同一 SHA<br>④ 这两处版本锁**必须一致且 SHA 可达**，否则受管组件装不上 | `rea-video/`（独立仓库）+ `desktop/src/main/external-apps/managed-registry.ts` + `utils/build-exe.ps1` 组件清单 |

### 关于 B7 的取舍 —— 给你两个方案，选一个并**明确说明选了哪个**

**方案一（推荐）：把 deps 文件的权威副本放进 `rea-video` 仓库**
- 在 `rea-video/` 仓库里放一份 `video-component-deps.json`（比如 `rea-video/video-component-deps.json`）
- `api.py` 直接读它（同仓库同目录，`Path(__file__).parent.parent / "video-component-deps.json"` —— **开发态和打包后布局一致**）
- 父仓库 `utils/build-exe.ps1` 改为**从 `rea-video/` 目录读同一份文件**，再拷进组件
- 好处：**只有一份文件**，且它和消费它的代码在同一个仓库、同一次提交里 → 漂移在结构上就不可能发生

**方案二：保持文件在父仓库 `utils/`**
- `api.py` 读组件根的那份（打包时有），开发态回退硬编码
- 代价：**开发态仍有两份**（父仓库 JSON + api.py 回退常量），只是打包后统一
- 若选这个，**必须在 `api.py` 注释里写明**回退常量的存在和原因，否则下一个维护者会以为它也是「单一来源」

> 我倾向方案一：它把「单一来源」真正做成了**结构上的单一**，而不是靠约定维持的单一。
> 但这是你的技术判断，**选方案二也接受** —— 只要你明确说明，并让回退路径不崩。

### 验收（追加到上一轮验收表之后）

| # | 用例 | 判定 |
|---|---|---|
| 11 | `api.py` 的能力探测模块名来源 | 来自 deps 文件（方案一）或明确标注的回退路径（方案二），**不是无标注的硬编码** |
| 12 | 开发态（`rea-video/` 目录**没有** deps 文件）跑 `capabilities` | **不崩**，正常返回 `{ocr: bool, asr: bool}` |
| 13 | 打包态（组件根**有** deps 文件）跑 `capabilities` | 读到文件里的别名组，与 `build-exe.ps1` 的自检**用同一份** |
| 14 | `managed-registry.ts` 的 rea-video SHA 与 `build-exe.ps1` 组件清单 `version` | **两者一致**，且该 SHA 在 `rea-video` 仓库**可达**（`git -C rea-video cat-file -e <sha>` 成功） |
| 15 | 父仓库提交里**不含** gitlink | `git ls-files -s rea-video` 无输出（`.gitignore` 已排除）；`git diff --stat` 里不出现 `rea-video` 的 160000 条目 |
| 16 | `rea-video` 仓库自身 | 你的改动在 `rea-video` 仓库内有**独立提交**，且工作区干净 |
| 17 | `rea-video` 仓库测试 | 改动相关单文件通过（该仓 `tests/` 有 `.gitignore` 约定，**不要**用 `git add -f` 硬塞进父仓库） |
| 18 | dashboard / 桌面端编译 | `npx tsc -b` 与 `tsc --noEmit` 仍 exit 0 |

### 仍然不要做的事

- **不要**在父仓库 `git add .` / `git add -A`（会记成 gitlink 160000）
- **不要**在父仓库里提交 `rea-video/` 目录内容
- **不要**动 `capsule-cinema`
- **不要**改 `utils/publish-video-components.ps1` 与既有 Release
- **不要**在本地跑全量测试

### 请开好权限

- 继续用 `fix/legacy-component-shadowing` 分支，**不要直接推 `develop`**
- 推之前先 `git fetch origin && git merge origin/develop`
- **`rea-video` 是独立仓库** —— 你需要它有 push 权限；如果推不上去，**明确回帖说明**，
  本机会代推（切勿假装已推）
- 回帖请给出：**分支名 + 提交号**（父仓库与 `rea-video` 仓库**各自的** sha）+ 你选的 B7 方案 + 冒烟数据

**本地只做冒烟**：`tsc` + 改动相关单文件用例。全量测试交 `.cnb.yml`。
