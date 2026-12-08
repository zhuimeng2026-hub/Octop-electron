# 交接文档：视频组件「版本过旧 / 旧条目遮蔽」的自诊断与自愈

> 本文档是派给 CNB Bot 的**权威规格**。正文派单指向本文档，请勿自创契约。
> 核实日期：2026-12-08。基线：`origin/develop` = `cdc6a3f2`。

---

## 1. 背景

`rea-video`（逐镜拆解）组件在 2026-12-08 增加了 OCR/ASR「一键安装」能力
（MCP 新工具 `install_extras`，提交 `83011c0d748a91f04f20c7f36470039c22b08729`），
dashboard 侧配套加了「一键安装」按钮（提交 `5cb237b8`）。

用户实测时弹窗报**红色错误 `Unknown tool: install_extras`**，按钮不可用。

### 已核实：这条红字**不是**功能缺失，而是两个独立问题叠加

| # | 问题 | 状态 |
|---|---|---|
| **P1** | 前端无法区分「组件版本过旧（不认识这个工具）」与「真的安装失败」，一律丢通用失败文案 + pip 命令，用户无从下手 | ❌ 待修（本派单 A 组） |
| **P2** | 打包自检的依赖模块名与 `api.py` 能力探测的模块名是**两份独立硬编码**，会再次漂移 | ❌ 待修（本派单 B 组） |

另有**一个运维前提**（不是代码问题，但决定了 P1 何时能真正生效）：

> **P0（运维）**：机器上若残留 `rea-video（legacy 手工安装）` 条目，它会**持续遮蔽**
> 新下载的受管组件 —— 见 §2 证据 ③。代码侧要让用户**看得见**这个遮蔽关系并能一键清除，
> 而不是只丢一句 pip 命令。

---

## 2. 实测证据（已核实到行号，非推测）

### 证据 ①：`Unknown tool` 由 MCP SDK 抛出，**不是** rea-video 的结构化错误

```
rea-video/.venv/Lib/site-packages/mcp/server/mcpserver/tools/tool_manager.py:72
    raise ToolError(f"Unknown tool: {name}")
```

这意味着**旧版组件根本不会返回 `{"ok": false, "error": {...}}` 这种结构**。
它返回的是一个自由文本 / 非结构化失败。

### 证据 ②：前端把它当普通失败处理，于是红字直接透出

`dashboard/src/api/reaVideo.ts:944-960`：

```ts
export async function installReaVideoExtras(
  entry: ReaVideoEntry,
  extras: string,
): Promise<{ ok: boolean; error?: string }> {
  const result = unwrapReaVideoResult(
    await invokeExternalApp(entry.id, {
      tool: "install_extras",
      payload: { extras },
      timeoutMs: REA_VIDEO_INSTALL_TIMEOUT_MS,
    }),
  );
  if (result?.ok) return { ok: true };
  return {
    ok: false,
    error: result?.error || result?.code || "install failed",
  };
}
```

`unwrapReaVideoResult`（同文件 `:180-218`）在拿不到结构化 `ok` 字段时，
走**兜底分支**，把壳的原始 `message` 原样塞进 `error`：

```ts
return {
  ok: result.ok,
  op: "",
  code: typeof result.code === "string" && result.code ? result.code : undefined,
  error: result.ok ? undefined : result.message,   // ← "Unknown tool: install_extras" 从这里漏出来
};
```

→ **结论：前端拿到的就是字符串 `"Unknown tool: install_extras"`，没有任何可判定的错误码。**
当前 `VideoBreakdownModal.tsx:1256-1273` 把它原样 `Typography.Text type="danger"` 打印，
下面再无条件附上 `pip install -e ".[ocr,asr]"` 命令 —— 这就是截图里看到的画面。

### 证据 ③：legacy 条目会**遮蔽**受管组件（用户自配优先）

`desktop/src/main/external-apps/entry-resolution.ts:42-50`：

```ts
export function resolveExternalAppEntry(
  appId: string,
  configured: readonly ExternalAppEntry[],
  managed: readonly ManagedComponentRegistration[],
): ExternalAppConfig | null {
  const own = configured.find((entry) => entry.id === appId);
  if (own && isUsableEntry(own)) return own;   // ← 用户自配条目优先命中
  return managed.find((item) => item.entry?.id === appId)?.entry ?? null;
}
```

`isUsableEntry`（同文件 `:28-30`）只看 `entry.validation?.ok !== false` ——
**只要目录还在、旧 clone 还能启动，就算 "usable"，受管组件永远轮不到**。

→ 用户截图左侧「外部应用」显示的是 `rea-video（legacy 手工安装）`，
正是这条路径命中。所以**即使新版受管组件下载成功、也装好了依赖，
只要那条旧条目还在，点「一键安装」就仍然会报 `Unknown tool`。**

### 证据 ④：两份模块名硬编码，已经漂移过一次

`rea-video/rea_video/api.py:1182`（能力探测 / 安装后复核）：

```python
_INSTALL_MODULES = {"ocr": ("rapidocr_onnxruntime", "rapidocr"), "asr": ("sherpa_onnx",)}
```

`utils/build-exe.ps1:597`（打包自检）：

```powershell
requiredModules = @("numpy", "cv2", "onnxruntime", "videomd", "mcp", "PIL", "yaml", "rapidocr", "sherpa_onnx")
```

组件声明的 `pythonVersion = "3.13"`（`build-exe.ps1:587`）。
在 **Python 3.13** 上 OCR extra 由 `pyproject.toml` 的 marker 自动换成 `rapidocr` 3.x
（`rapidocr_onnxruntime` 只到 py3.12），所以 `rapidocr` 才是当前正确的名字。

本机 `rea-video/.venv` 实测：

```
rapidocr_onnxruntime FAIL: No module named 'rapidocr_onnxruntime'
rapidocr OK          ← 实际装的是这个（rapidocr 3.10.0）
sherpa_onnx OK
```

**当前两处恰好一致**（都是 `rapidocr`），但它们是**两份互不引用的硬编码**：
改 `api.py` 忘了改 `build-exe.ps1`，打包自检就会假失败（或假通过）。

### 证据 ⑤：新版组件已发布，下载链路已验证可用

- 组件 ZIP：`rea-video-83011c0d748a91f04f20c7f36470039c22b08729.zip`（约 154.6 MB）
- 私有仓：`mengxa.com/octop-electron-deploy`，Release tag `components-v2`
- 清单：`manifest.json`，`urls` 已由发布脚本自动填成**完整 Release URL**
  （提交 `4de9fc9a`）
- 实测：`HEAD 200`、`Content-Length` 与清单 `size` 一致、`Range: bytes=0-1023` 返回 206
- 版本锁：`desktop/src/main/external-apps/managed-registry.ts` 中 rea-video SHA =
  `83011c0d748a91f04f20c7f36470039c22b08729`

**→ 新组件是好的。问题出在「怎么让用户用上新版 + 怎么告诉他版本过旧」。**

---

## 3. 任务范围

### A 组：前端自诊断与自愈（★ 最高优先级）

| # | 内容 | 落点 |
|---|---|---|
| **A1** | **识别「组件版本过旧」这一类错误**。判据：错误文本里出现 `Unknown tool`（大小写不敏感，且需确认其后紧跟工具名 `install_extras`）→ 归类为 `stale-component`，**区别于**普通安装失败 | `dashboard/src/api/reaVideo.ts`（`installReaVideoExtras` 附近，约 `:944-960`） |
| **A2** | `installReaVideoExtras` 的返回类型扩展为**可区分**的结果，新增一个明确的状态字段（例：`{ ok, kind: "stale-component" \| "failed", error?, errorKind? }`）。**不要**继续用「一个 `error` 字符串」承载全部语义 | 同上 |
| **A3** | 弹窗在 `stale-component` 时，显示**「组件版本过旧，请升级组件」**的专用文案，**并给出一条可执行的下一步**（见 A4/A5），**不要再无条件显示 pip 命令**（那条命令对版本过旧无效 —— 旧组件里根本没有这个工具） | `dashboard/src/components/VideoBreakdownModal.tsx`（`installError` 渲染块，约 `:1256-1273`） |
| **A4** | 在 `stale-component` 场景下，**复用已有的 `ManagedComponentInstall` 组件**给出「重新下载/升级组件」按钮。**该组件已存在**（`dashboard/src/components/ManagedComponentInstall.tsx`），并且**已经**在同一个弹窗里被使用（`VideoBreakdownModal.tsx:802-805`）—— **复用它，不要新写一套下载 UI** | 同上 |
| **A5** | 同场景下给出**「移除旧的 legacy 条目」**的引导（这是证据 ③ 的遮蔽关系）。要求：能定位到那条遮蔽的条目并提示用户移除；具体交互（自动清理 / 引导手删）**你来定**，但必须在文案与行为上让用户知道"旧条目在挡路" | 同上 + `desktop/src/main/external-apps/entry-resolution.ts`（如需暴露遮蔽判定） |
| **A6** | 新增文案到 `dashboard/src/locales/zh.json` 与 `en.json` 的 `videoBreakdown.env.*`（沿用现有 key 命名风格，如 `staleComponent` / `staleComponentHint` / `upgradeComponent` / `removeLegacyEntry`）。**中英两份都要加，key 必须一致** | `dashboard/src/locales/{zh,en}.json` |
| **A7** | 保持现有降级路径可用：真正需要手抄 pip 命令的场景（新版组件但 pip 装失败）**仍然要显示**命令 | `VideoBreakdownModal.tsx` |

### B 组：依赖模块名单一来源

| # | 内容 | 落点 |
|---|---|---|
| **B1** | 把「OCR/ASR 模块名」收敛成**单一来源**，消除 `api.py` 与 `build-exe.ps1` 的双份硬编码。**约束**：`build-exe.ps1` 是 PowerShell、`api.py` 是 Python，**不要**试图让一个去 import 另一个；可行的做法是：把模块名清单落成**一份数据文件**（例：组件目录下一个 JSON / TOML），两边各自读它 | 新增数据文件（放 `rea-video/` 下）+ `rea-video/rea_video/api.py:1182` + `utils/build-exe.ps1:597` |
| **B2** | 打包自检必须**按同一份清单**校验，且**接受「任一别名可用」**的语义 —— 与 `api.py` 的 `any(find_spec(mod) is not None for mod in mods)` 一致。当前 `requiredModules` 是**扁平数组**（全都要装），无法表达 "rapidocr_onnxruntime **或** rapidocr" | `utils/build-exe.ps1`（`requiredModules` 结构与 probe 脚本，约 `:788-800`） |
| **B3** | 组件声明的 Python 版本与模块清单要自洽：`pythonVersion = "3.13"` → OCR 走 `rapidocr`；若将来降到 3.12 → `rapidocr_onnxruntime`。**清单要能表达这种版本分支**，不要把版本判断硬编码在两处 | 同 B1 / B2 |
| **B4** | 打包自检在 **Python 3.13** 上必须真的通过（当前实测已通过，别改坏）。`rapidocr` 与 `sherpa_onnx` 都要能 import | `utils/build-exe.ps1` |

### C 组：可观测性（次要，但请做）

| # | 内容 | 落点 |
|---|---|---|
| **C1** | 当入口解析**因 legacy 条目而落到受管组件**时（或反过来，legacy 遮蔽了受管组件时），在 UI 上**可见**地标出"当前用的是旧的手工安装条目"。目前这个遮蔽关系**完全不可见** —— 用户看不出为什么点了没反应 | `dashboard/src/components/VideoBreakdownModal.tsx` 或外部应用抽屉（`dashboard/src/components/ExternalAppsDrawer.tsx`） |

---

## 4. 协议（规格已定，照做不要自创）

### 4.1 前端错误分类

`installReaVideoExtras` 的返回扩展为：

```ts
export type ReaVideoInstallOutcome = {
  ok: boolean;
  /** 版本过旧（组件不认识这个工具）—— 需要走升级路径 */
  kind?: "stale-component" | "failed";
  error?: string;
};
```

- `kind === "stale-component"`：错误文本匹配 `Unknown tool` **且**提到 `install_extras`
- 其余一律 `kind === "failed"`
- `ok === true` 时 `kind` **不填**（不是 `undefined` 之外的怪值）

### 4.2 文案 key（必须中英对齐）

| key | 中文含义 | 英文含义 |
|---|---|---|
| `videoBreakdown.env.staleComponent` | 组件版本过旧，请升级后重试 | The component is outdated — upgrade it and retry |
| `videoBreakdown.env.staleComponentHint` | 旧的手工安装条目可能遮蔽了新版组件，请先移除旧条目 | A stale manual entry may be shadowing the managed component; remove it first |
| `videoBreakdown.env.upgradeComponent` | 重新下载组件 | Re-download component |
| `videoBreakdown.env.removeLegacyEntry` | 移除旧的 rea-video 条目 | Remove the old rea-video entry |

**强制校验点**：
1. `zh.json` 与 `en.json` 的 key **集合必须完全一致**
2. 现有 key **不得删除或改语义**（`installHint` / `installCommand` / `installFailed` / `installDone` / `installNow` 保留）
3. `installHint` / `installCommand` 只在 `kind === "failed"` 时显示

### 4.3 单一来源数据文件格式

建议（**你可以调整，但要保持「别名组」语义**）：

```json
{
  "ocr": ["rapidocr_onnxruntime", "rapidocr"],
  "asr": ["sherpa_onnx"]
}
```

语义：**每个 key 下的模块名是「别名组」，任意一个可 import 即视为该能力可用。**

---

## 5. ⚠️ 请开好权限

**需要 bot 具备向 `fix/legacy-component-shadowing` 推送代码的权限。**

请确认以下状态：

- 你的工作分支 **`fix/legacy-component-shadowing`** 已推送远端（基线 `cdc6a3f2`），
  **新工作请从这个分支起**，并先执行：
  ```bash
  git fetch origin && git merge origin/develop
  ```
- 若推新分支，确保具备该分支写权限；**不要直接推 `develop`**
- 推送后在本 issue 下回帖说明**分支名与提交号**，便于复核
- **不要改动 `capsule-cinema` / `rea-video` 两个嵌套仓库**（它们是父仓库内的独立 Git 仓库，
  不是 submodule）。本派单**不需要**改 `rea-video` 组件代码本身 ——
  `install_extras` 已经存在（`rea_video/api.py:1203`，注册于 `:1596`），
  本次只改 Octop 侧的前端 + 打包脚本 + 一份共享数据文件。
  ⚠️ 若你确实要改 `rea-video/`，**必须说明理由**，并注意父仓库 `.gitignore` 已含该目录。

---

## 6. 可直接采纳的参考实现

以下三项**已在 `develop` 落地并验证**，**不要重做**：

| 项 | 位置 | 状态 |
|---|---|---|
| `install_extras` MCP 操作（参数白名单 / ensurepip 自举 / 装完复核） | `rea-video/rea_video/api.py:1203` | ✅ 已发布（`83011c0d`） |
| 前端「一键安装」按钮 + 现有降级提示 | `dashboard/src/components/VideoBreakdownModal.tsx:1246-1274` | ✅ 已落地（`5cb237b8`） |
| 受管组件下载 UI（**A4 请复用它**） | `dashboard/src/components/ManagedComponentInstall.tsx` | ✅ 已存在 |

---

## 7. 验收

| # | 用例 | 判定 |
|---|---|---|
| 1 | 旧版组件（不认识 `install_extras`）点「一键安装」 | 显示 `staleComponent` 专用文案；**不**显示 pip 命令；**不**显示通用 `installFailed` |
| 2 | 上述场景下能看到「重新下载组件」入口 | 按钮存在且走 `ManagedComponentInstall` 已有的下载逻辑，**没有新写一套下载 UI** |
| 3 | 上述场景下能知道旧条目在挡路 | 文案或提示里明确指出 legacy 条目遮蔽 |
| 4 | 新版组件但 pip 安装失败 | 仍显示 `installHint` + `installCommand`（**命令不能被 A1 的改动误删**） |
| 5 | `zh.json` 与 `en.json` 的 `videoBreakdown.env` key 集合 | 完全一致（用脚本比对，不要目测） |
| 6 | `build-exe.ps1` 的依赖自检在 Python 3.13 上 | **真的通过**，输出 `DEPS_OK`；`rapidocr` 与 `sherpa_onnx` 都能 import |
| 7 | 打包自检的模块清单与 `api.py` 的探测清单 | 来自**同一份文件**（改一处两边同步生效） |
| 8 | `dashboard` 编译 | `cd dashboard && npx tsc -b` 通过 |
| 9 | 桌面端编译 | `cd desktop/src && ./node_modules/.bin/tsc --noEmit` 通过 |
| 10 | 后端静态检查 | `make format && make lint && make typecheck` 通过 |

**本地只做冒烟**：`tsc` + 相关单文件用例。
**不要在本地跑全量测试**（`pytest` / `vitest` / `node --test` 全量）—— 全量交 `.cnb.yml`。
本机有批量删除保护，跑全量 pytest 会在 fixture setup 阶段 `SystemExit`，所有用例变 ERROR。

---

## 8. 已知边界（**请勿擅自扩大范围**）

- 本派单**不**改 `rea-video` 组件自身的业务逻辑（`install_extras` 已就位）
- 本派单**不**改 `capsule-cinema`
- 本派单**不**动发布脚本 `utils/publish-video-components.ps1` 与 Release（组件已发布）
- 后端设置项 `component_download_manifest_url` / `component_download_token` 属于**运维配置**，
  **不是代码**，不要在本派单里改
