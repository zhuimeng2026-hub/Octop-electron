@npc/CodeBuddy(deepseek-v4.1-flash)

## 背景

用户反馈：**视频拆解弹窗 → 高级选项 → 本机环境**，即使点了「一键安装」，
「文字识别（OCR）」与「语音识别」仍然显示 **❌ 未安装**，安装不生效。

本机已完整复核，定位到 **两层独立缺陷**，且**都与「组件版本没升级」有关**。

### 实测证据（全部为本机实跑，非推测）

**① 受管组件装的是旧版本，与版本锁不符**

| 项 | 实际值 | 应有值 |
|---|---|---|
| 已装组件目录 | `data/components/rea-video/7a623e92cae35b21879423d14092c95eba006317` | `f3665d0bbcc401adfed9c1f4e5b24cc3923a416e` |
| 版本锁 | — | `desktop/src/main/external-apps/managed-registry.ts:31` `REA_VIDEO_COMPONENT_MANIFEST.version` |

**② 旧组件根本没有 `install_extras` 工具 —— 所以「一键安装」必然无效**

用该组件自己的解释器实跑：

```
data/components/rea-video/7a623e9.../.venv/Scripts/python.exe
→ from rea_video import api; api.OPERATIONS.keys()
```

结果：**19 个工具，`install_extras` 不在其中**。
前端 `dashboard/src/api/reaVideo.ts:971` `installReaVideoExtras()` 调的正是这个工具名，
MCP SDK 只能回 `Unknown tool` → 前端 `isStaleComponentError()` 判定为
`stale-component` → 弹出截图里那句 **「组件版本过旧，请升级后重试。」**

**这不是误判，是实情**：旧组件确实没有该工具。
但 `83011c0`（引入 `install_extras`）**是 `f3665d0` 的祖先**，
所以**版本锁里的组件是具备该功能的** —— 是本机组件没升上去。

**③ `capabilities` 实跑结果**

同一解释器实跑 `api.call("capabilities", {})`：

```json
{"ok":true,"op":"capabilities","data":{
  "ffmpeg":true,"ffprobe":true,"media_tools":true,
  "ocr":false,"asr":false,"vlm":true,"vlm_model":null,
  "python":"3.12.14"}}
```

`ocr:false` / `asr:false` —— 与截图显示一致。

**④ ★ 附带发现：`capabilities` 探测循环有一个真 bug（版本无关，旧版新版都有）**

旧版（`7a623e9`）`rea_video/api.py:994`：

```python
for mod, key in (("rapidocr_onnxruntime","ocr"),("rapidocr","ocr"),("sherpa_onnx","asr")):
    try:
        __import__(mod); report[key] = True; break   # ← break 跳出的是整个 for
    except Exception: continue
else:
    report.setdefault("ocr", False); report.setdefault("asr", False)
```

**`break` 跳出的是外层循环**：一旦 OCR 的任一模块导入成功就 `break`，
**`asr` 永远不会被探测**，且 `for...else` 也不会执行 → **`asr` 键根本不存在**（不是 `false`，是缺失）。
实测复现（OCR 已装 / ASR 未装）→ `report = {'ocr': True}`，`asr` 为 `None`。

`f3665d0` 已把循环改成嵌套（外层按 capability、内层按模块别名）并修掉了这个问题，
**但该修复不在本机已装的组件里**。

**⑤ 因此「安装不生效」有两条独立成因，缺一不可**

| # | 成因 | 现状 |
|---|---|---|
| C1 | 受管组件是旧版 `7a623e9`，缺 `install_extras` → 前端只能提示「升级」 | **未修** |
| C2 | 即使升级到 `f3665d0`，组件 zip 内也**不带** OCR/ASR 依赖（见 `docs/distribution-single-release.md` §7.3/§7.5：绿色包不含组件，组件依赖靠 `pip install -e .[ocr,asr]` 联网装）→ 升级后仍需真正执行一次安装 | **未修** |

**⑥ 「升级组件」按钮当前也点不动 —— 缺触发条件**

`dashboard/src/components/VideoBreakdownModal.tsx:1461` 的升级/移除按钮
**只在 `installOutcome.kind === "stale-component"` 时渲染**。
但用户是**手动装了外部应用**（用户原话：「已经有外部提供的安装应用了」），
这走的是**手动条目**分支 → `installOutcome` 恒为 `null` → **按钮根本不渲染**，
用户连「升级组件」的入口都看不到。

**⑦ 手动条目会遮蔽受管组件**

`dashboard/src/api/reaVideo.ts:93` `findReaVideoEntry()`：
先在**用户自己的条目列表**里按 `path`/`name` 含 `rea-video` 匹配，**匹配到就返回**，
不再看受管组件。
→ 用户手动装的那份（版本未知、可能很旧、可能没有 `install_extras`）
**遮蔽了受管的新组件**，且 `resolveEntryWithShadow()` 里
`legacy` 的判定要求 `managedReady`（受管 ready）**且** `found.id === manual.id`，
在「受管组件是旧版 / 未装」时两者不一致 → **「移除旧条目」按钮也不出现**。

→ **用户陷入死结**：手动那份挡住受管那份 → 升级按钮不渲染 → 无法自救。

## 任务范围

### A. 让「升级受管组件」始终可达（★ 最高优先级，解除死结）

| # | 内容 | 落点 |
|---|---|---|
| A1 | 「升级组件 / 移除旧条目」按钮的渲染条件**不能只依赖 `installOutcome.kind === "stale-component"`**。只要检测到「当前生效的 rea-video 条目 ≠ 受管组件」或「受管组件缺失/版本不符」，就要给出升级入口 | `dashboard/src/components/VideoBreakdownModal.tsx:1366`、`:1461` |
| A2 | 把「当前生效的条目」与「受管组件」的**版本/来源**明确区分并展示出来，让用户知道现在跑的是哪一份 | 同上 + `dashboard/src/api/reaVideo.ts` |
| A3 | 手动条目遮蔽受管组件时，**明确提示**「当前使用的是手动安装的 rea-video，受管组件被遮蔽」，并提供一键切到受管组件的入口 | `dashboard/src/api/reaVideo.ts:93` `findReaVideoEntry()`、`VideoBreakdownModal.tsx:276` `resolveEntryWithShadow()` |
| A4 | 「移除旧的 rea-video 条目」按钮的显示条件修正：只要**存在**手动 rea-video 条目就应可移除（当前要求 `found.id === manual.id`，在受管未就绪时永不成立） | `VideoBreakdownModal.tsx:299`（`legacy` 判定）、`:1477` |

### B. 修复「组件版本过旧」的可恢复路径

| # | 内容 | 落点 |
|---|---|---|
| B1 | `install_extras` 缺失时，不要只给一句「请升级后重试」，要**自动触发一次受管组件升级**（复用现成的 `ManagedComponentInstall`），升级完再重试 `install_extras` | `dashboard/src/api/reaVideo.ts:971` `installReaVideoExtras()`、`VideoBreakdownModal.tsx:330` `installExtras()` |
| B2 | 受管组件**已升级但仍无 `install_extras`**（版本锁落后于组件仓库）时，要能报出**真实**版本号，而不是笼统的「组件版本过旧」 | 同上 |
| B3 | 升级完成后，**必须让 MCP 会话失效并重建** —— 当前 `desktop/src/main/external-apps/manager.ts:512` `sessionFor()` 会复用存活会话，旧的 `rea-video` 进程仍持有旧代码，`capabilities` 仍报旧结果 | `desktop/src/main/external-apps/manager.ts`（需新增一个「关闭某条目会话」的 IPC 通道） |

### C. 修复 `capabilities` 的探测 bug（组件侧，同时存在于新旧版本语义）

| # | 内容 | 落点 |
|---|---|---|
| C1 | `capabilities` 探测必须**按能力分组**遍历，任一能力的失败不得影响其他能力；每个能力**必须有明确布尔值**（不能缺键） | `rea_video/api.py`（组件仓库 `zhuimeng2026-hub/rea-video`） |
| C2 | 补一个**能复现该 bug 的最小单测**：OCR 已装 + ASR 未装 → 断言 `ocr is True` 且 `asr is False`（而不是缺键） | 组件仓库测试目录 |
| C3 | 若组件仓库的 `f3665d0` 已修（**已核实已修**），则**本仓库只需保证装到的是已修版本**；不要在 Octop 仓重复实现能力探测 | `desktop/src/main/external-apps/managed-registry.ts:31`（版本锁） |

### D. 版本锁与分发一致性

| # | 内容 | 落点 |
|---|---|---|
| D1 | 确认并保证受管组件版本锁 `f3665d0` 对应的**发布清单**里带 `install_extras`；本机已装目录是 `7a623e9`，说明**分发链路没把新组件发出去，或装的时候没装对版本** | `docs/distribution-single-release.md`、`scripts/publish-video-components.ps1` |
| D2 | 组件升级后**旧版本目录是否要清理**：现在 `data/components/rea-video/` 下按版本号平铺，升级会残留旧目录；确认保留策略并在文档写明 | `desktop/src/main/external-apps/managed-components.ts:45` |
| D3 | 把「组件版本 vs 版本锁」的自检做成**可执行脚本**，避免再次出现「装的是旧版却没人知道」 | `scripts/`（参考既有 `scripts/verify-dist-release.py`） |

## 协议（规格已定，照做不要自创）

**判定「用户当前跑的是哪一份 rea-video」的口径**（前端 + 桌面侧一致）：

| 情况 | 判定 | 期望动作 |
|---|---|---|
| 受管组件 `ready` 且版本 == 版本锁，且**无**手动 rea-video 条目 | 正常 | 直接用受管组件 |
| 受管组件 `ready`，但**有**手动 rea-video 条目且 `validation.ok !== false` | **手动遮蔽受管** | 提示 + 提供「移除旧条目」「切到受管组件」 |
| 受管组件 `ready` 但版本 ≠ 版本锁 | **组件过旧** | 自动提供「升级组件」（`ManagedComponentInstall`） |
| 受管组件 `missing` / `invalid` | 组件缺失 | 「一键安装制作组件」 |
| 手动条目 `validation.ok === false`（目录不存在等） | 手动条目已失效 | 自动跳过它用受管的（`entry-resolution.ts:27` `isUsableEntry` 已有此语义，前端 `findReaVideoEntry` 要对齐） |

**「组件过旧」的判定必须是版本号比对**，不是「工具不存在」：
「工具不存在」只能说明**这份组件**没有该工具，
不能推出「受管组件也需要升级」——本例中受管版本 `f3665d0` **是**有该工具的。

## ⚠️ 请开好权限

**需要 bot 具备向 `<目标分支>` 推送代码的权限。**

请确认以下状态：

- 你的工作分支已存在且 SHA 可解析（可直接 `git fetch origin` 后从它起）：
  - 仓库 `mengxa.com/Octop-electron`
  - 分支 `develop`（当前基线 `ea2a4957`）
- 新工作请先执行 `git fetch origin && git merge origin/develop`
- 若推新分支，确保具备该分支写权限；**不要直接推 `develop`**
- 推送后**回帖说明分支名与提交号**，便于复核

> **注意**：本仓在 CNB 上是 `mengxa.com/Octop-electron`，`develop` 是开发基线。
> 组件侧改动（任务 C）若要落到 `zhuimeng2026-hub/rea-video`，
> 请**单独说明**：那个仓库在 CNB 上的镜像路径与本仓不同，不要混推。

## 可直接采纳的参考实现

**① 能力探测的正确写法（组件仓库 `f3665d0` 已修，直接对齐它）**

`git show f3665d0:rea_video/api.py` 第 1146–1155 行：

```python
for key, mods in _install_modules().items():
    for mod in mods:
        try:
            __import__(mod)
        except Exception:  # noqa: BLE001  可选依赖，缺了就是没有
            continue
        report[key] = True
        break
    else:
        report[key] = False
```

外层按能力、内层按别名组 → **每个能力都拿到明确布尔值**。

**② 已有可复用的升级组件 UI（不要新写）**

`dashboard/src/components/ManagedComponentInstall.tsx` —— 完整实现了
下载进度、失败提示、成功回调 `onInstalled`。**直接复用**。

**③ 已有可复用的旧条目移除逻辑（不要新写）**

`dashboard/src/components/VideoBreakdownModal.tsx:360` `removeLegacy()`：
`removeExternalApp(legacyEntry.id)` → `reloadEntry()` → `recheckCapabilities(found)`。
**修正它的显示条件即可**。

**④ 桌面侧「条目是否可用」的既有语义（前端要对齐它）**

`desktop/src/main/external-apps/entry-resolution.ts:27` `isUsableEntry()`：
`entry.validation?.ok !== false` 才算可用。

**⑤ 已核实的事实，供你直接采信（省掉重复复核）**

| 事实 | 证据 |
|---|---|
| `83011c0`（引入 `install_extras`）是 `f3665d0` 的**祖先** | `git merge-base --is-ancestor 83011c0 f3665d0` → true |
| `f3665d0` 的 `api.py` 有 `op_install_extras`（第 1231 行）+ 注册 `"install_extras"`（第 1627 行） | `git show f3665d0:rea_video/api.py` |
| 本机已装组件 `7a623e9` 只有 19 个工具，**无** `install_extras` | 该组件解释器实跑 `api.OPERATIONS.keys()` |
| 受管版本 `f3665d0` 的 `capabilities` 探测**已修**（嵌套循环） | `git show f3665d0:rea_video/api.py:1146` |
| 旧版 `7a623e9` 的探测 **有 bug**（`break` 跳出外层） | `rea_video/api.py:994`，本机已复现 `asr` 键缺失 |
| 文档已写明「绿色包不含组件、不含 OCR/ASR」 | `docs/distribution-single-release.md` §7.3 / §7.5 |

## 验收

| # | 用例 | 判定 |
|---|---|---|
| 1 | 受管组件版本 == 版本锁，且无手动条目 | 弹窗显示 OCR/ASR 状态；能点「一键安装」并**真的装上**（装完 `capabilities` 返回 `ocr:true`/`asr:true`） |
| 2 | 存在**手动** rea-video 条目遮蔽受管组件 | 弹窗**必须出现**升级/移除入口（当前是死结，必须打破）；移除后自动切到受管组件并重新探测 |
| 3 | 受管组件是旧版（无 `install_extras`） | 点了「一键安装」后**自动升级组件并重试**，而不是停在「组件版本过旧」 |
| 4 | 升级组件后立刻点「重新检测」 | 必须读到**新**结果（验证 MCP 会话已失效重建，不是复用旧进程） |
| 5 | OCR 已装 + ASR 未装 | `capabilities` 返回 `{"ocr": true, "asr": false}` —— **`asr` 必须是 `false` 而不是缺键** |
| 6 | 受管组件版本 ≠ 版本锁 | 界面**显示具体版本号**，可一键升级到版本锁 |
| 7 | 手动条目目录已失效（`validation.ok === false`） | 自动跳过它使用受管组件（对齐 `isUsableEntry` 语义） |

**本地只做冒烟**：
- 前端：`npx tsc -b`（dashboard）、**改动相关**单文件用例（`dashboard/src/api/reaVideo.test.ts`、`dashboard/src/components/VideoBreakdownModal` 相关用例）
- 桌面：`desktop/src` 下 `pnpm run typecheck`、**改动相关**单文件 `node --test`
- **不要在本地跑全量测试**，全量交 CI。

## 附：复现本机问题的最小步骤

```bash
# 1. 看受管组件实际版本（应等于 managed-registry.ts 的版本锁 f3665d0）
ls "<appData>/components/rea-video/"
# 本机实测输出：7a623e92cae35b21879423d14092c95eba006317   ← 旧版

# 2. 用该组件解释器实跑 capabilities
"<appData>/components/rea-video/<版本>/.venv/Scripts/python.exe" -c "
import sys; sys.path.insert(0, r'<组件目录>')
from rea_video import api
print('有 install_extras ?', 'install_extras' in api.OPERATIONS)
print(api.call('capabilities', {}))"
# 本机实测输出：有 install_extras ? False
#               ocr:false asr:false
```
