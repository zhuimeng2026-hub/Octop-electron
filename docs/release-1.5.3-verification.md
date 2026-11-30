# v1.5.3 发布验收记录

> 类型：历史
> 状态：已归档
> 最新核实：2026-11-30
> 取代关系：（无）

> 记录日期：2026-11-30
> 验收对象：发布 tag `v1.5.3`（发布分支 `release/1.5.3`）
> 读者：复核本次发布结论的 LLM / 人

本文记录 v1.5.3 发布前的验证结果与判定依据。**它是证据，不是需求**：判定口径与运行方式
仍以 [backend-nightly-repair.md](./backend-nightly-repair.md) 为准，本文只回答
「这一次跑出来是什么、为什么可以据此打 tag」。

---

## 1. 结论

**通过。** 候选树相对 `v1.5.2` 的**后端产品代码零差异**，本轮改动集中在前端面板、
桌面 Electron 壳、发布脚本与测试套件，各自的受影响范围已单独验证。

| 判定项 | 结果 |
|---|---|
| 后端全量套件 | `6746 passed, 37 skipped, 0 failed`（12:21，`-n auto`） |
| 后端代码差异 | `git diff --name-only v1.5.2 <候选> -- src pyproject.toml uv.lock` → **0 个文件** |
| 受影响后端用例 | 4 个文件 / 85 条 → 全绿 |
| 前端 vitest | `Settings/Models` 子树 11 个文件 / 25 条 → 全绿；新增用例 1 条全绿 |
| 前端类型检查 | `tsc -b` 通过 |
| 桌面 Electron 壳 | `node --test` 208 条 → 全绿 |
| 类型检查（后端） | `mypy --strict` 767 个源文件通过（pre-commit 门禁内跑） |
| Gitee 发布链 | `tests/unit/test_gitee_publish.py` 13 条 → 全绿（含新增的下载页单入口用例） |

---

## 2. 后端全量套件

见 §2.1。

### 2.1 结果

| 项 | 值 |
|---|---|
| 命令 | `TEST_ISOLATED_HOME=/opt/octop-data-test-home uv run pytest -n auto -m "not live" -q` |
| 被测树 | `release/1.5.3` 的 tip（tree `008ccadd`） |
| 结果 | **6746 passed, 37 skipped, 0 failed**，耗时 12:21 |
| 原始输出 | `/tmp/pytest-153-run2.txt` |
| 隔离 | `TEST_ISOLATED_HOME=/opt/octop-data-test-home`（不碰生产 `~/.octop`） |

**被测树与发布 tag 的代码一致性**（判定成立的前提）：

```
git diff --name-only v1.5.2 <候选> -- src pyproject.toml uv.lock
→ 0 个文件
```

候选与 `v1.5.2` 之间的**后端产品代码与依赖清单零差异**，本轮改动只落在
`dashboard/src/`（面板模型池）、`desktop/src/main/`（视频桥 IPC）、`scripts/`
（发布链）、`tests/unit/` 与文档上。§3 逐项给出了这些改动的单独验证。

> 与 `v1.5.2` 记录的对照：那一轮是 `1 failed, 6708 passed, 37 skipped`，那一条失败
> （`test_hermes_migration_with_skip_and_json`）是本机频道环境变量泄漏导致的用例缺陷，
> 本轮未复现（同一用例通过）。本轮多出的用例来自 `tests/unit/test_workflow_yaml.py`
> 与本次新增的守卫 / 回归用例。

---

## 3. 本轮改动与对应的验证

| 改动 | 验证方式 | 结果 |
|---|---|---|
| 上游 `7b3b2cda`：面板模型池在凭据遮蔽时恢复探针按钮（`ActiveModelPool.tsx` + 新增单测） | `vitest run src/pages/Settings/Models` | 11 文件 / 25 条通过 |
| 二开 `a919c839`：Gitee 发布脚本在 Windows 上的假失败（`EXIT` 陷阱的删除动作） | `bash -n` 语法检查 + 独立复现脚本（装同样的陷阱 → 退出码 0、临时文件被删掉） | 通过 |
| 二开 `a2f0366b`：下载页去掉裸 exe 下载入口（中英同步） | 新增回归用例（下载页只有一个下载入口） | 见 §4 |
| 二开 `3df10f3c`：视频组件打包并发默认 1 → 4 | `--help` 输出 + 与客户端 `videoComponentConnections = 4`、`OCTOP_VC_CONNECTIONS:-4` 三方对齐 | 通过 |
| 二开 `31234b3c` / `c22ecfab`：分发侧教训入库（PRD §5.1、构建文档 §7.1 / §7.2） | 文档核对：引用的代码位置逐条在仓内存在 | 通过 |
| 二开 `ff41cf48`：夜间全量的两处测试隔离缺陷 | `pytest tests/unit/db/test_sqlite_path_isolation.py tests/unit/db/test_db_factory.py tests/unit/test_config.py tests/unit/browser/test_browser_setup.py` | 85 条通过 |
| 并发会话：桌面 Electron 壳视频桥白屏修复（`desktop/src/main/video/bridge-ipc.ts`） | `node --test`（Electron 壳自带的测试集） | 208 条通过 |

---

## 4. 新增的回归用例

| 用例 | 守住什么 |
|---|---|
| `tests/unit/db/test_sqlite_path_isolation.py` | 不许任何测试再把 `OCTOP_DATABASE_SQLITE_PATH` 指向 `/tmp` 下的固定全局路径（AST 守卫，负向对照已验证） |
| `tests/unit/test_gitee_publish.py::test_download_page_offers_one_entry_only` | 下载页只留一个下载入口，不再挂裸 exe 的第二条同名链接 |
| `dashboard/src/pages/Settings/Models/components/sections/ActiveModelPool.test.tsx` | 凭据被遮蔽时模型池仍渲染探针按钮 |
| `desktop/src/main/video/bridge-ipc.test.ts` | 视频桥 info 频道同时支持 `handle` 与 `sendSync`（并发会话随白屏修复带入） |

---

## 5. 与 `v1.5.2` 的差异全景

```
git diff --stat v1.5.2 <候选>
```

22 个文件：后端产品代码（`src/`）与依赖清单（`pyproject.toml`、`uv.lock`）**零差异**；
改动落在 `dashboard/src/`（面板模型池）、`desktop/src/main/`（视频桥 IPC）、
`scripts/gitee/`（发布链）、`scripts/pack_video_components.py`、`tests/unit/`、
`docs/` 与 `CHANGELOG.md` / `README*.md`（版本口径）。

> 结论：v1.5.2 的后端全量基线对本次仍然成立，后端不需要重跑产品代码路径的回归；
> 本轮仍重跑了一遍全量（见 §2.1），只作为交叉印证。

---

## 6. 本轮踩到的环境坑（不是回归）

**同一个 checkout 里不能并发跑两轮 pytest。** `pyproject.toml` 的
`addopts = "--basetemp=./.pytest-tmp"` 是固定路径，pytest 每次运行开头会清空它。
一轮全量（`-n auto`）与 pre-commit 门禁里的 smoke 子集撞在一起时，
两边互相删对方的临时目录，表现为 `FileExistsError` 落在 fixture setup 阶段。

第一次跑全量就是这样被污染的（末尾大面积 `E`），杀掉重跑才拿到干净结果。
**跑全量时不要同时提交**（提交会触发门禁里的 pytest）。

---

## 7. 还没做的（人工步骤）

- `gitee-release.yml` 手动 dispatch（`tag=v1.5.3`）→ 客户端产物发到 `webheat/octop_client`
- 生产部署：线上工作树 checkout 到 `main` 的 `v1.5.3` tag 后重启服务
- Windows 侧 `.exe` / 绿色版产物：随 CI 的 `octop-desktop.yml` 出，附件是否落地需人工看 Release 页
