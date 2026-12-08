# 缺陷：壳重启后 rea-video 拆解任务的状态永远卡在 `running`

> **发现时间**：2026-12-08 16:25（开发态重启功能修好后暴露）
> **归属仓库**：`rea-video`（独立 Git 仓库，`mengxa.com/rea-video`）
> **严重度**：中 —— 任务**实际已完成**、产物齐全，但状态文件永不回写，前端会一直转圈
> **是否本次改动引入**：**否**，是既有缺陷；但之前**开发态根本重启不了**，所以从未暴露。
> 修好重启（`Octop-electron` 侧 `8ba040e5`）后才暴露出来。

---

## 1. 现象

2026-12-08 16:13 启动的拆解任务 `225dc4eeb86c`：

- 16:13:03 创建，16:21 产物全部写完（`breakdown.json` 471 KB / 24 镜、`report.html`、`report.md`、
  `storyboard.jpg`、`shots/`、`stems/`、`video/`、`sfx/`）
- **但 `.mcp_jobs/225dc4eeb86c.json` 的状态永远停在 `running`**，`exit_code=null`、
  `finished=null`、`summary=null`，且**文件 mtime 停在创建时刻 16:13:03**（从未被回写）

对比任务 `fb61617b8400`（**未跨越重启**）：

| 任务 | 跨越重启 | status | exit_code | finished | 文件 mtime |
|---|---|---|---|---|---|
| `fb61617b8400` | ❌ 否 | `completed` | `0` | 13:02:09 | 13:02:09 ✅ |
| `225dc4eeb86c` | ✅ 是（08:19:13） | `running` | `null` | `null` | 16:13:03 ❌ 从未回写 |

---

## 2. 根因

`rea-video/rea_video/api.py` 的 `op_start_breakdown` 起子进程后，用一个
**进程内 daemon 线程**回写状态：

- `api.py:453` —— `threading.Thread(target=_watch_job, args=(job_id, proc, log_path), daemon=True).start()`
- `api.py:466-483` —— `_watch_job()` 里 `proc.wait()`，结束后写回
  `status="completed"/"failed"`、`exit_code`、`finished`、`summary`

**这个监视线程活在 MCP server 进程里。** 08:19:13 壳重启 → 旧 MCP server 进程被杀
→ 监视线程随之消失 → **没有人再回写状态**。

而 `op_get_job` 里那个兜底（`api.py:493-501`）只在**被调用时**才生效：

```python
if status == "running" and not _pid_alive(job.get("pid")):
    # 进程已经不在了（可能上次运行时服务被关掉了），但状态还停在 running
    ...
```

问题在于**两个条件必须同时满足**：

1. `get_job` 被调用 —— 重启后前端**不再轮询**那个任务了（实测最后一次 `get_job` 是
   `08:19:11`，在重启**前**；重启后 0 次），所以兜底根本没机会跑；
2. `_pid_alive(pid)` 为假 —— 但拆解子进程 PID 16740 在 MCP server 被杀后
   **又活了 2 分多钟**（16:21:52 才退出），期间兜底即使被调用也会因 PID 仍活着而跳过。

→ 两条路径同时断掉，状态永久卡死。

---

## 3. 实测证据

```
# 任务状态文件（16:25 读取）
文件 mtime = Tue Dec 8 16:13:03 2026      ← 从未被回写
status    = running
exit_code = None
finished  = None
summary   = None
pid       = 16740

# desktop.log：重启前后
08:19:11.406  invoke done id=managed-rea-video tool=get_job ok=true   ← 最后一次轮询
08:19:13.382  [dev] restart requested by ...octop-dev-4e5b0acd....restart   ← 壳重启
（重启后 get_job 调用次数 = 0）

# 进程生死时序
16:13:03  拆解子进程 16740 启动（父 = MCP server 22740）
08:19:13  壳重启 → MCP server 22740 死亡 → _watch_job 线程随之消失
16:21:52  拆解子进程 16740 及其子进程 28944 才退出（晚于 MCP server 约 2.6 分钟）
          → 期间即使 get_job 被调用，_pid_alive(16740) 仍为真 → 兜底跳过
```

任务日志尾部证明**本体确实成功**（`rea-video/.mcp_jobs/225dc4eeb86c.log`）：

```json
{
  "verdict": "混合制作：AI 生成视频 51% + 实拍 31% + 代码/模板渲染 12% + 静态图 + 推拉动效 6%…",
  "shots": 24,
  "confidence": 0.642,
  "report": "D:\\Octop-electron\\rea-video\\out\\…\\report.html"
}
```

---

## 4. 任务清单

### A. 状态回写必须与 MCP server 生命周期解耦（必做）

| # | 内容 | 落点 |
|---|---|---|
| A1 | 监视线程不能是唯一的状态回写途径 —— MCP server 被杀后，任务状态仍要能被正确判定 | `rea-video/rea_video/api.py` |
| A2 | 首选方案：把状态判定做成**纯文件推导** —— `get_job` 每次都从日志尾部解析出最终 JSON（`last_json_object`）与产物目录的完整性来判定 `completed`，**不依赖**进程是否存活 | `op_get_job` / `_job_progress` |
| A3 | 若保留 PID 判据，必须同时满足「日志里已有最终 JSON」或「产物目录完整」，否则不要相信还活着的 PID —— 现在的 PID 可能已经与任务脱钩 | `op_get_job` |

### B. 边界情形（必做）

| # | 内容 | 落点 |
|---|---|---|
| B1 | 任务在 MCP server 被杀**之后**才结束 → 状态必须回写成 `completed` | `api.py` |
| B2 | 任务在 MCP server 被杀**之前**就结束但回写还没落盘 → 同上 | `api.py` |
| B3 | 前端不再轮询时，状态也要能被别人（比如 `list_jobs`）读出正确值 | `op_list_jobs` |
| B4 | 不要因为状态推导而重复触发耗时操作（`last_json_object` 只读日志尾部即可） | `api.py` |

### C. 回归测试（必做）

| # | 内容 |
|---|---|
| C1 | 模拟「MCP server 重启后任务已完成」：日志有最终 JSON + PID 已死 → `get_job` 返回 `completed` 且 `exit_code` 非空 |
| C2 | 模拟「MCP server 重启后任务仍在跑」：日志无最终 JSON + PID 活着 → 返回 `running` |
| C3 | 模拟「PID 还活着但日志已有最终 JSON」→ 应判为 `completed`（**这是本缺陷的核心**） |
| C4 | `list_jobs` 与 `get_job` 对同一任务的结论一致 |

### D. 文档（必做）

| # | 内容 | 落点 |
|---|---|---|
| D1 | 在 rea-video 的 `AGENTS.md`（若存在）说明「任务状态以日志/产物为准，不以进程存活为准」 | `rea-video/AGENTS.md` |

---

## 5. 验收标准

| # | 用例 | 判定 |
|---|---|---|
| 1 | 起一个拆解任务，中途重启壳 | 任务结束后 `get_job` 返回 `status=completed`、`exit_code=0`、`summary` 有内容 |
| 2 | 同上，但重启发生在任务**完成之后** | 同上 |
| 3 | 任务真的失败（坏文件） | `status=failed`，`error` 有内容 |
| 4 | 任务仍在跑 | `status=running`，`progress` 正常增长 |
| 5 | `list_jobs` 与 `get_job` 结论一致 | 一致 |

**本地只做冒烟**：只跑改动相关的**单文件**用例。
**全量测试交给 CI**，不要在本地跑全量 pytest。

---

## 6. 附：本轮已验证通过的项（供对照，不要重复改）

以下属于 `Octop-electron` 仓库，**已修复并验证**，与本缺陷无关：

| 验收项 | 结果 |
|---|---|
| 第二个实例抢不到锁 → 退出码 **4** | ✅ 实测 `退出码 = 4`，stderr：`another instance owns the single-instance lock; exiting with 4` |
| 改源文件 → 构建成功 + 新实例起来 | ✅ 无 `shell build failed`、无 `Unable to move the cache 0x5`、无 `stopping watcher` |
| 反复重启无残留 | ✅ 主进程 6 次更替（34760→17680→30496→1128→34052→35724→37496），残留 electron 始终只有当前会话的 5 个，5173 单一监听者 |
| 组件源码指向 | ✅ `managed rea-video state=ready`、`managed capsule-cinema state=ready` |
| 真实拆解 | ✅ 24 镜全部分类，产物齐全 |

---

## 7. 修复结果（2026-12-08 16:40 更新）

**Bot 已交付并合并**：`cnb/fix/job-status-after-mcp-restart` → 提交 **`5812a60`**，
快进合并进 `develop`（`da98475` → `5812a60`），已推 CNB 与 GitHub。

### 7.1 Bot 的核心改动

| 落点 | 内容 |
|---|---|
| `rea_video/api.py` `_infer_job()` | **新的状态推导**：日志有最终 JSON ∪ 产物目录完整 → `completed`；PID 已死且两者皆无 → `failed`；否则 `running`。**PID 存活不再作为充分的完成依据** |
| `rea_video/api.py` `_sync_job_status()` | 幂等的回写函数；`op_get_job` 与 `op_list_jobs` 都走它 |
| `rea_video/api.py` `_decompose_summary()` | 只认带 `out`/`verdict`/`shots`/`report` 四个键的 JSON —— 避免把 VLM 的中间输出误认成最终摘要 |
| `rea_video/api.py` `_artifacts_complete()` | 独立信号：`breakdown.json` + `report.html` + `report.md` 齐全 |
| `rea_video/api.py` `_watch_job()` | 保留为「快车道」，但不再是唯一途径 |
| `tests/test_api_job_status.py` | 新增 138 行回归（C1–C4 / B1–B4） |

### 7.2 本机复核结果

| 验证 | 结果 |
|---|---|
| `pytest tests/test_api_job_status.py -q` | **10 passed** |
| 复刻原场景（PID 存活 + 日志有最终 JSON + 产物齐全） | ✅ → `completed` / `exit_code=0` / summary 有 24 镜 / 回写落盘 |
| 真实任务 `225dc4eeb86c`（旧代码留下的卡死状态） | ✅ → `completed` / `exit_code=0` / `finished` 已落盘 |

> 复刻原场景用的是真实日志与真实产物（`传奇园境…` 那个任务），
> 在临时目录里重建「status=running + PID 存活」的初始状态后跑新逻辑。

### 7.3 本机补的一处修正（提交 `b18d67c`）

Bot 的 `_sync_job_status` 对已是终态的 job 直接早退，于是**旧版本遗留的
`exit_code=-1` 不会被纠正** —— 那个值是当年「PID 已死且无最终 JSON」的占位值，
读起来像失败，与 `completed` 自相矛盾。

补了一条：终态是 `completed` 但 `exit_code != 0` 时纠正为 `0` 并落盘，
并加了一条回归用例（`test_b3_legacy_completed_job_reports_exit_code_zero`）。

### 7.4 关于 `tests/` 不进版本控制（**不是问题，不要改**）

`rea-video/.gitignore` 第 21 行有 `tests/`，该仓库的测试文件默认不进版本控制。
**这是仓库自己的设计，不是缺陷**：

- `rea-video/AGENTS.md` 第 12 行原文：「`eval/`：本地评测集（只有 `eval/RESULTS.md` 进仓库）；
  `tests/`：本地测试；两者都在 .gitignore 里，不进仓库」
- 用户 2026-12-08 明确说明：**这批测试安排在别的机器跑**，本机不安排全量测试，
  只需确认「能运行通过」即可

→ 本机验证标准就是改动相关的**单文件**用例
（`pytest tests/test_api_job_status.py -q` → 10 passed）。

> Bot 提交时用了 `git add -f` 把 `tests/test_api_job_status.py` 带进了库，
> 与「不进仓库」的约定略有出入。考虑到这份回归用例正好覆盖了本缺陷的核心场景，
> **予以保留**，不回退。

### 7.5 相关提交

| 仓库 | 提交 | 内容 |
|---|---|---|
| `rea-video` | `5812a60` | Bot 的状态推导修复 |
| `rea-video` | `b18d67c` | 本机补的 `exit_code` 自洽修正 + 回归用例 |
