> 类型：参考（决策依据）
> 状态：活文档
> 最新核实：2026-12-06
> 取代关系：无（新文档）
> 关联文档：[video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md)（实施清单）、
> [rea-video-integration-parameters.md](./rea-video-integration-parameters.md)（rea-video 参数面）、
> [desktop-external-apps-mcp.md](./desktop-external-apps-mcp.md)（外部应用接入手册）

# rea-video 与 capsule-cinema 的调用位置与协议选择：结论与依据

> **这份文档要解决什么**：一个具体提问——
> **从 AI 调用角度看，rea-video 与 `D:\capsule-cinema` 的调用，是在 Octop-electron 当前子目录里调用，
> 还是在外部同组目录里调用更方便？走 MCP 协议还是别的没差别？**
>
> 结论由一次只读代码核实得出（2026-12-06），依据全部标注了文件与行号。
> 本文只给结论与依据，**不含实施清单**——动手项应登记进
> [video-toolchain-integration-plan.md](./video-toolchain-integration-plan.md)，不在此另立第二份执行表。

---

## 0. 三十秒速查

| 提问 | 结论 |
|---|---|
| 在当前子目录（Octop-electron）里调用？ | ❌ **不是「在这里跑」，而是「在工具自己的仓库根目录跑」**。当前目录只是配置参数的落点 |
| 在外部同组目录（`D:\rea-video` / `D:\capsule-cinema`）里调用？ | ✅ **这才是对的**，且现状已经是这样 |
| 走 MCP 协议还是没差别？ | ⚠️ **有差别，但不是「有没有差别」的问题**。MCP 是「一次调用一个工具」的形态；CLI 是「跑一条命令」的形态。两者在 Octop 侧**并存**，各管一段 |

> **一句话结论**：调用位置**本来就该在外部各自的仓库根**（这是两个工具的硬约束，不是选择题）；
> 协议上 **rea-video 走 MCP、capsule-cinema 出片路线走 MCP、capsule-cinema 复刻路线走 CLI**——
> 不是「随便选」，是**按各自已有契约接线**。

---

## 1. 结论一：调用位置——两个工具都必须在自己的仓库根运行

这一条**不是偏好问题，是硬约束**。两边代码都写死了路径解析基准。

### 1.1 rea-video：相对路径按「包所在仓库根」解析

`rea_video/api.py`：

```python
def project_root() -> Path:
    """包所在仓库的根目录（包的上一级）。"""
    return Path(__file__).resolve().parents[1]

def resolve_path(path: str, *, must_exist: bool = False, expect: str = "file") -> Path:
    """把调用方给的路径解析成绝对路径。相对路径按项目根解析（调用方的工作目录未知）。"""
    ...
    if not p.is_absolute():
        p = project_root() / p
```

注释写得很直白：**「相对路径按项目根解析（调用方的工作目录未知）」**。
这意味着**不依赖 cwd**，调用方在哪个目录发起都不影响——但它自己的产物会落在仓库根：

| 产物 | 落点 | 代码位置 |
|---|---|---|
| 拆解包 `breakdown.json` / `VIDEO.md` / `shots/` / `stems/` | `<rea-video 根>/out/<视频名>/` | `api.py:409` `resolve_out_dir(params.get("out_dir"), project_root() / "out" / video.stem)` |
| 后台任务状态 | `<rea-video 根>/.mcp_jobs/<job_id>.json` | `api.py:198-200` `jobs_dir()` |
| 复刻任务 | `<capsule-cinema 根>/output/rea_remake_*` | `integrations/capsule_cinema.py:233` |

### 1.2 capsule-cinema：产物**必须**在自己的 `output/` 树下

`lib/src/mcp_server/bridge.py:211-231`：

```python
def resolve_output_dir(output_dir: str | None, *, default_name: str) -> Path:
    """Resolve an output directory, keeping every run under ``output/``."""
    output_root = (PROJECT_ROOT / "output").resolve()
    if output_dir:
        candidate = Path(output_dir).expanduser()
        ...
    else:
        candidate = (output_root / default_name).resolve()
    candidate.relative_to(output_root)   # 越界直接抛错
    raise ... f"output_dir must stay under {output_root}."
```

**越界即抛错**，不是警告。`scripts/output_guard.py` 的 `require_under_output` 同理。

### 1.3 桌面端已经这样接线了

`desktop/src/main/external-apps/validate.ts:225-229`：

```typescript
export function resolveCwd(entry: ExternalAppConfig): string {
  const cwd = entry.cwd?.trim();
  if (cwd && isAbsolute(cwd)) return resolve(cwd);
  return resolve(entry.path);      // ← 默认落在工具自己的目录
}
```

`entry.path` 就是用户配置的工具根目录。**默认 cwd = 工具仓库根**，已经符合约束。

### 1.4 那「在当前子目录调用」到底指什么？

这里的陷阱是：**cwd ≠ 产物落点，但 cwd 影响「工具能不能被找到」。**

| 事项 | 基准 | 影响 |
|---|---|---|
| rea-video 相对路径解析 | `project_root()`（工具自己的根） | 与 cwd 无关 |
| rea-video 产物落点 | 工具自己的根 | 与 cwd 无关 |
| capsule-cinema 产物落点 | 工具自己的根（强制） | 与 cwd 无关 |
| **MCP 子进程启动位置** | `resolveCwd(entry)` | **cwd 错了 → Python 找不到模块 → 握手失败** |

所以「在当前子目录调用」唯一会出错的场景是：**把 MCP 的 `command`/`args` 写成相对路径**，
比如 `command: "python"`、`args: ["scripts/rea_video_mcp.py"]`。cwd 变成 Octop-electron 后，
`scripts/rea_video_mcp.py` 会解析到 `D:\Octop-electron\scripts\rea_video_mcp.py`——不存在。

> **因此配置时三条路径必须绝对路径**：`command`（Python 解释器）、`args[0]`（入口脚本）、`cwd`（仓库根）。
> 这也正是 `managed-registry.ts:319-320` 强制校验的原因：
> ```typescript
> if (!isFullyQualifiedAbsolutePath(root)) throw new Error("源码目录必须是完整的绝对路径");
> ```

---

## 2. 结论二：协议——有差别，而且 Octop 侧已经在混用

### 2.1 现状：两个工具提供的入口

| 工具 | 入口 | 位置 | 类型 |
|---|---|---|---|
| rea-video | MCP server | `scripts/rea_video_mcp.py` | stdio JSON-RPC，16 个操作 |
| rea-video | CLI | `rea-video api <op>` | 与 MCP **共用** `rea_video/api.py` 契约 |
| capsule-cinema | MCP server | `scripts/mcp_server.py` | stdio JSON-RPC，`src/mcp_server/server.py` |
| capsule-cinema | CLI | `scripts/run_concat.py` | 受管组件注册的入口 |
| capsule-cinema | 复刻路线 | `scripts/remake_reference.py` | CLI |

**关键设计**：rea-video 的 CLI 与 MCP **共用同一份契约**（`rea_video/api.py` 的 `OPERATIONS` 字典），
改动一处两边同步。所以**协议选择不影响能力上限**，只影响调用形态。

### 2.2 Octop 侧的实际接法（已核实）

`desktop/src/main/external-apps/managed-registry.ts:249-256`：

```typescript
const entry: ExternalAppConfig = {
  id: isReaVideo ? "managed-rea-video" : "managed-capsule-cinema",
  kind: isReaVideo ? "mcp" : "cli",        // ← rea-video 走 MCP，capsule-cinema 走 CLI
  ...
};
```

**为什么这样分？**

- **rea-video 走 MCP**：拆解是**长任务**。`start_breakdown` 立刻返回 `job_id`，工作在后台跑，
  用 `get_job` 轮询。这种「启动 + 轮询」模型在 CLI 下要自己管进程生命周期和退出码解析，
  MCP 的 `tools/call` 天然适配（`dashboard/src/api/reaVideo.ts` 顶部注释明确写了这一点）。
- **capsule-cinema 出片路线走 MCP**：`produce_video(storyboard_only=true)` 是**单次同步调用**，
  返回 workspace 路径，直接交给桌面端渲染器。`dashboard/src/api/capHandoff.ts` 已经这么接了。
- **capsule-cinema 复刻路线走 CLI**：`remake_reference.py` / `run_concat.py` 是**脚本式流程**
  （start → prepare → run → assemble），MCP 工具粒度装不下这个多步状态机。

### 2.3 「没差别」的错觉从哪来

CLI 入口在 Octop 侧的调用方式是 `invokeCli`（`manager.ts:328-360`），它**照样能返回结构化结果**——
所以从 renderer 的角度看，两者都是「调一个 entry，拿一个 result」。

但**实际差别有四层**：

| 维度 | MCP | CLI |
|---|---|---|
| 参数传递 | 结构化 payload（`{tool, payload}`） | 拼 argv 字符串数组 |
| 长任务 | 原生支持（后台 job + 轮询） | 要自己处理超时/退出码 |
| 会话复用 | **有**（`sessions` 池，复用同一子进程） | 每次新起进程 |
| 错误语义 | 结构化错误码（`invalid_argument` / `not_found` / …） | 只能看 stderr 文本 |

第 4 点尤其重要：`rea-video` 的契约明确要求**按 code 分支，不要匹配 message 文字**
（`scripts/rea_video_mcp.py` 文件头注释 + `rea-video-integration-parameters.md`）。
**CLI 入口拿不到稳定的错误码**，这是选 MCP 的实质理由。

### 2.4 对「AI 调用」这个角度的特别说明

问题里的「从 AI 调用的角度」如果指**在 WorkBuddy/Claude 这类 agent 里直接调**，
结论是**一样的，甚至更明显**：

- 两个 MCP server 都**已验证可启动**：
  - `D:\rea-video\.venv\Scripts\python.exe scripts\rea_video_mcp.py` → 正常（退出码 0）
  - `D:\capsule-cinema\.venv\Scripts\python.exe scripts\mcp_server.py --check` → `Capsule Cinema MCP server ready at D:\capsule-cinema`
- 两个 MCP server 的 stdio 通道**都不会污染 stdout**（capsule 明确「所有日志走 stderr」）。
- 在 agent 里注册 MCP 后，工具名就是操作名，**不需要 cd 到任何目录**——
  因为路径解析本来就是「绝对路径优先，相对路径按工具根」，而 agent 会传绝对路径。

**所以在 agent 场景下，「在哪个目录调用」基本是无所谓的**——真正要保证的是：
**注册时 `command` / `args` / `cwd` 写绝对路径**。

---

## 3. 汇总：一张对照表

| 维度 | 在 Octop-electron 当前目录调 | 在外部各自仓库根调 | 判定 |
|---|---|---|---|
| rea-video 产物落点 | 仍在 `D:\rea-video\out\`（按 `project_root()`） | 同左 | **无差别** |
| capsule-cinema 产物落点 | 仍被强制在 `D:\capsule-cinema\output\` | 同左 | **无差别** |
| 相对路径参数 | 按工具根解析，cwd 无关 | 同左 | **无差别** |
| **MCP 进程能否找到模块** | **cwd 错则握手失败** | 正确 | **有差别** |
| 仓库洁净度 | cwd 落在 Octop-electron，`git status` 会看到杂物 | 干净 | **有差别** |
| agent 侧调用 | 注册绝对路径即可，与 cwd 无关 | 同左 | **无差别** |

---

## 4. 给提问者的直接回答

**Q：在当前子目录调用，还是在外部同组目录调用方便？**

**A：在外部各自仓库根调用——但这不是「选择」，是被两边代码写死的约束。**
Octop-electron 只是**统筹层**（`video-toolchain-integration-plan.md` §0.1 明确写了它「不自己出片，也不自己拆解」），
它做的是配置 `command`/`args`/`cwd` 三条**绝对路径**，然后通过 `invokeExternalApp` 发起调用。
**cwd 默认就是工具自己的目录**（`resolveCwd` → `entry.path`），现状已经正确。

**Q：走 MCP 协议，还是没差别？**

**A：有差别，但差别不在「能力」，在「形态与可靠性」。**

- **能力上没差别**：rea-video 的 CLI 与 MCP 共用 `rea_video/api.py` 同一份契约，工具一个不少。
- **形态上有差别**：MCP 支持后台 job + 轮询（拆解必须）、会话复用、结构化错误码。
  rea-video 拆解是分钟级长任务，CLI 下要自己管进程生命周期——这是选 MCP 的实质理由。
- **现状不是二选一，是按契约接线**：
  - rea-video → **MCP**（`scripts/rea_video_mcp.py`）
  - capsule-cinema 出片路线 → **MCP**（`produce_video(storyboard_only=true)`）
  - capsule-cinema 复刻路线 → **CLI**（`remake_reference.py` / `run_concat.py`，多步状态机）

**Q：真正会踩的坑是哪个？**

**A：相对路径。** 两边都要求 `command` / `args` / `cwd` 是绝对路径。
把 `args` 写成 `["scripts/rea_video_mcp.py"]` 而 cwd 又不在工具根，握手就会失败——
而这个失败在日志里只有一行 `MCP_HANDSHAKE_FAILED`，很难一眼看出是路径问题。

---

## 5. 核实方式（可复现）

只读探测，未修改任何文件：

```bash
# 1. 两边 MCP server 可启动性
cd /d/rea-video && ./.venv/Scripts/python.exe scripts/rea_video_mcp.py --help        # exit=0
cd /d/capsule-cinema && ./.venv/Scripts/python.exe scripts/mcp_server.py --check  # ready at D:\capsule-cinema

# 2. 路径解析基准（rea-video）
grep -n "def project_root\|def resolve_path\|def resolve_out_dir" /d/rea-video/rea_video/api.py
#   → api.py:165 / 168 / 184

# 3. 输出目录强制（capsule-cinema）
grep -n "def resolve_output_dir" -A 20 /d/capsule-cinema/lib/src/mcp_server/bridge.py
#   → bridge.py:211-231，relative_to(output_root) 越界抛错

# 4. Octop 侧 cwd 解析
grep -n -A 5 "export function resolveCwd" /d/Octop-electron/desktop/src/main/external-apps/validate.ts
#   → validate.ts:225-229

# 5. 受管组件的 kind 判定
grep -n "kind: isReaVideo" /d/Octop-electron/desktop/src/main/external-apps/managed-registry.ts
#   → managed-registry.ts:251 → "mcp" : "cli"
```

---

## 6. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-06 | 建档。核实三个仓库的路径解析基准、Octop 侧 cwd 解析与协议接线，给出调用位置与协议选择的结论 |
