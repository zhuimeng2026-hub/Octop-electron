# 对话改片 · 改动卡（v1 切片实施规格）

> 状态：**口径已定·实现待做**（本文件是实施规格，不是现状描述）
> 上游口径：`docs/PRD.md` §3.2.3「对话修改拆解结果并渲染新版」；`docs/capsule-cinema-agent-ui-design.md`
> 决策（2026-12-09，用户拍板）：**版本模型 = 项目内递增版本 v1/v2**；**本轮范围 = 只做字幕/配音文案**

---

## 1. 本轮范围（§3.2.3 首版范围的子集）

| 做 | 不做（后续迭代） |
|---|---|
| 从「拆解完成」入口进入对话，带入本次拆解结果 | 本地素材库选图替换镜头 |
| 自然语言指定修改（按镜头改字幕 / 配音文案） | 已有本机短片替换镜头 |
| 改动卡：按镜头展示字幕、配音文案的**修改前 / 修改后** | 本地图片交后台生成短片（需后台专用接口，仓库内尚无定义） |
| 「继续调整」/「应用并渲染」两个动作 | 镜头重排 |
| 保存独立版本 → 本机渲染 → 预览标明版本 | 付费估算（后台未提供时不做） |

## 2. 版本模型（本次决定）

同一复刻项目目录内按递增序号落盘，**不另建项目**（守住工作台 PRD §0.1 不变量 1、3）：

```
<project>/local-draft.json            # 当前工作草稿（编辑器的当前态）
<project>/local-draft.v<N>.json        # 第 N 版草稿快照
<project>/release/local-remake.mp4     # 兼容旧路径：指向最新一版的产物
<project>/release/v<N>/local-remake.mp4
```

- 版本号 `N` 从 1 起递增，**单调不回退**；失败重试**复用同一版本号**，不新建版本。
- 旧版本成片**保留可回看**；渲染失败**不覆盖**已成片。
- 渲染任务绑定版本号：预览里标明「版本 vN」。

## 3. 数据边界（PRD §3.2.3 :272，硬约束）

| 允许发往远程 AI | 禁止离机 |
|---|---|
| 用户本次修改意图（文本） | 素材库内容与缩略图 |
| 分镜摘要：镜头 id / 时间码 / 标签 | 本机路径 |
| 每个镜头的**字幕文本**与**配音文案文本** | 已有本机短片 |

强制方式：请求体**只由分镜摘要构造**（不含 assets/path），不是靠 prompt 文案自律。

## 4. 落点

### 4.1 桌面端
| 文件 | 改动 |
|---|---|
| `desktop/src/main/external-apps/local-remake.ts` | 草稿/成片按版本落盘；新增「读版本列表」「渲染到指定版本」 |
| `desktop/src/main/external-apps/remake-edit-planner.ts`（新） | 改动卡规划：读草稿 → 构造分镜摘要 → 调中转站 LLM → 归一化为逐镜头 before/after |
| `desktop/src/main/index.ts` | 新增 IPC handler：规划改动卡 / 应用并渲染到新版本 / 读版本列表 |
| `desktop/src/shared/ipc-contract.ts` | 新增类型：`RemakeEditChange`、`RemakeEditPlan`、`RemakeVersion` |

### 4.2 dashboard
| 文件 | 改动 |
|---|---|
| `dashboard/src/components/VideoBreakdownModal.tsx` | 入口「用对话修改视频」 |
| `dashboard/src/components/VideoEditChangeCard.tsx`（新） | 改动卡：按镜头 before/after 对照 + 继续调整 / 应用并渲染 |
| `dashboard/src/components/VideoEditChatPanel.tsx`（新） | 对话面板：承载自然语言输入 + 改动卡往返 |
| `dashboard/src/utils/desktopBridge.ts` | 对应 TS 类型与桥接函数 |

### 4.3 文档同步（DoD 要求）
- `docs/design/desktop-video-bridge-contract.md`：新增 action 属于**桥接动作集合变更**，必须同步（AGENTS.md §10）。
- `docs/PRD.md` §3.2.3 状态行：从「尚未实现」更新为本轮实际落地范围。

## 5. 已定的接口面（2026-12-09 拍板）

| 问题 | 决定 | 理由 |
|---|---|---|
| 对话承载形态 | **编辑器弹窗内的对话面板**（不跳 `/chat`） | 后端 `src/octop/**` 对 `externalApps`/`capsule`/`remake` 零感知；走 `/chat` 需新增服务端工具通路，触发 B-007 停止条件。本切片全部留在桌面端。 |
| 「改配音文案」做到哪一步 | **本轮只让字幕真正生效** | 本机渲染只读音轨文件、不读台词文本，改台词不会改变声音。要让配音变化须接 TTS 或影棚付费通道，不在本切片。改动卡里配音一栏照常显示，但 UI 明写「声音仍由所选音轨决定」。 |
| 版本模型 | **项目内递增版本 v1/v2** | 见 §2。守住工作台 PRD §0.1 不变量 1、3（新版本必须在同一项目内，失败不覆盖已成片）。 |

## 6. 验收（本切片）

| # | 条目 | 判定方式 |
|---|---|---|
| A1 | 改动卡按镜头展示字幕/配音文案的修改前后 | `desktop/src/main/external-apps/remake-edit-planner.test.ts`；`dashboard/src/components/VideoEditChangeCard.test.tsx` |
| A2 | 请求体只含分镜摘要，不含本机路径 | `remake-edit-planner.test.ts` 的「sends only the wording to the model」 |
| A3 | 「修改前」取自项目当前状态而非模型自述 | `remake-edit-planner.test.ts` 的「takes the before wording from the project」 |
| A4 | 版本号单调递增，失败重试复用同一版本号 | `local-remake.read.test.ts` + `local-remake.test.ts` |
| A5 | 渲染失败不覆盖已成片 | 渲染在暂存目录完成，非空校验后才落到版本路径 |
| A6 | 宿主不可用时按原因给出可执行提示 | `desktop/src/main/sso/webview2-sso.test.ts` 的「names the cause behind every host failure」 |

## 7. 后续（本切片不做）

- 素材库选图、本机短片替换、后台图生视频、镜头重排。
- 配音真正变化（TTS 或影棚付费通道）。
- 对话页（`/chat`）承载形态：需要服务端新增工具通路。
- 旧版本成片的历史列表界面（版本数据已经落盘并在预览中标注，列表 UI 未做）。
