# 上游 1.0.3b8 移植手册（Octop-electron）

> **状态：已归档（2026-12-01）。** 这条「夜间移植批次」已退役：它把上游**整分支**合进
> 二开线再跑差分验收，产出的是一棵没人会用的合并树，验收的「零回归」是**假绿**
> （候选树与基线树都不含二开的新工作）。入口脚本与三段机械动作已从仓库删除，
> `/opt/octop-port/` 与 `/opt/octop-port-reports/` 也已清理。
>
> 现在夜间 01:15 跑的是**上游增量巡检**（只查不改）：
> 见 [upstream-scan.md](../upstream-scan.md)；三条夜间作业的整体设计见
> [nightly-jobs.md](../nightly-jobs.md)。
> 本文件仅保留当时的口径与证据，**不得**当作任何作业的实现依据。

> 状态：~~活文档~~（2026-11-28 建立 → 2026-12-01 归档）
> 文档类型：**历史文档** —— 记录「把上游合进二开线」这件事当时的唯一权威口径。
> 适用范围：`feat/port-upstream-1.0.3b8` 分支上的上游移植批次。
> 不适用范围：桌面端二开重做（Go → Electron）—— 那是另一件事，见 §6。

夜间智能体按本手册执行。**手册与指令冲突时以手册为准**；指令只是入口说明。

---

## 1. 背景：两个仓库是什么关系

| 仓库 | 角色 |
|---|---|
| `TencentCloud/Octop`（upstream） | 上游产品线。桌面端自 `9931a27e` 起是 **Electron/TS**。 |
| `/opt/Octop` | 下游二开线（产品线）。**把 Electron 壳换成了自研 Go/Wails 壳**并深度二开。 |
| `/opt/Octop-electron` | 本仓库。`main` = 纯上游 1.0.3b8；`feat/port-upstream-1.0.3b8` = 二开线 + 上游移植。 |

已实测确认（2026-11-28）：

- 二开线的**全部提交**都已在 `feat/port-upstream-1.0.3b8` 的历史里
  （`git merge-base --is-ancestor` 与 `git cherry` 双向确认）。
- 未合入的是**上游 1.0.3b7 + 1.0.3b8 共 152 个提交**。
- 合并冲突面（`git merge-tree` 与真实 `git merge` 双向实测）：
  **48 个文件 / 75 个冲突块 + 16 个 modify/delete + 1 个 add/add**。

---

## 2. 不可协商的四条红线

1. **不得丢任何一侧的功能。** 两侧冲突通常是「各自新增了不同的能力」，
   默认解法是**取并集**，不是二选一。只有同一件事且语义互斥才择一，并记一行 `@decision:`。
2. **不得改动迁移编号的含义。** 迁移编号是线上库的既有事实，改号 = 改线上库语义。
   编号冲突必须**顺延新号 + 补幂等修复路径**，不许改已发布编号。
3. **不得 commit / push / 建 PR。** 夜间批次只产出：隔离工作树里的改动 + 报告目录里的结果卡。
   合并主干、发版、推送是**人**的动作。
4. **不得把「没跑」写成「通过」。** 模型限流、超时、工具缺失一律记 blocked，
   不得改写成 pass。

---

## 3. 合并基线与分支口径

| 角色 | ref | 说明 |
|---|---|---|
| 上游 | `upstream/main` = `3935f843` | 上游 1.0.3b8 |
| 二开线 | `feat/port-upstream-1.0.3b8` | 本批次的起点（分叉点 `bf134dbd` = 1.0.3b6） |
| 产物 | 隔离工作树 `/opt/octop-port/worktree` | 夜间批次**只在这里**改 |
| 基线 | 隔离工作树 `/opt/octop-port/baseline` | 合并前同一 SHA，用于**取失败差集** |

合并命令（**必须带 `diff3` 冲突样式**，否则看不到共同祖先，解算质量下降）：

```bash
git -c merge.conflictStyle=diff3 merge --no-commit --no-ff upstream/main
```

---

## 4. 已收口的决策（不要再重新决策）

以下几条是 2026-11-28 dry-run 实测后收口的口径。**夜间批次直接照做**。

### 4.1 迁移编号撞车：两侧都发布过「26」

| 编号 | 下游侧 | 上游侧 |
|---|---|---|
| 022 | `022_product_library` | `022_skill_package_shared`（= base 的同一文件，未改） |
| 025 | `025_skill_package_shared`（= base 的 022 改名 + 下游改过内容） | `025_user_mfa`（= base 的 025 + 增量） |
| 026 | `026_product_library_reconcile` | `026_invite_redemptions` |
| 027 | `027_user_mfa`（= base 的 025 改名 + 下游改过内容） | — |

**收口方案（已实施并验证）**

1. 下游的 `026_product_library_reconcile` **保留 026**（下游线上库已按 26 发布，编号冻结）。
2. 上游的 `026_invite_redemptions` **顺延为 `030_invite_redemptions`**。
   允许开 030 的依据：`029_product_library_base_images` 已随 `v1.5.1` 发布，
   满足 [CLAUDE.md](../CLAUDE.md)「029 发布后才开 030」的约束。
3. `027_user_mfa` = 下游的 027（v27 头部）+ **上游 025_user_mfa 的内容**，
   并把上游新增的 `thread_shares` 表并进去，尾部 `UPDATE _schema_version SET version = 27;`。
4. **022 撞车（上游 3935f843 实测新发现的，手册初版漏了）**：
   上游的 `022_skill_package_shared` 与 base 的 022 **内容完全相同**（未改动），
   而下游把这份 schema 改名成了 `025_skill_package_shared`（并改过内容）。
   → **删掉上游带来的 022 那对文件**，内容由下游的 025 承载；下游的 022 编号不动。
5. 上游 `025_user_mfa` 的增量（`cron_jobs` 的 `allow_all` / `script_lang` /
   `script_source` / `script_path` 四列 + `thread_shares` 表）并入下游的 027，
   然后**删掉上游的 025 那对文件**。
6. `_discover()` 遇到重复编号会直接 `RuntimeError` —— 合并后启动即崩，
   所以**编号唯一性是硬约束，不是风格问题**。

### 4.2 幂等修复路径：v26 / v27 / v30 都要走 helper，不跑原始 SQL

上游的 025_user_mfa / 026_invite_redemptions 原始 SQL 里是**裸 `ALTER TABLE ADD COLUMN`**
和 `DROP COLUMN`，**不幂等**：

- 上游库水位停在 26 时，它已经加过 `users.mfa_version` 等列。
  合并后 027 会重跑那份 SQL → `duplicate column` 报错。
- 同理，上游库升到 030 时，`026_invite_redemptions` 的 `ADD COLUMN` 也会撞。

**收口方案**（已实施）：这三个编号在 `run_migrations()` 里走**幂等 helper 路径**，
和上游自己对 v26 的做法一致：

```python
if version == 26:
    _ensure_user_invites_schema(db)
    _ensure_invite_redemptions_schema(db)
    _ensure_product_library_reconcile_schema(db)   # 新增：上游库水位 26 时缺产品库
    ... UPDATE _schema_version SET version = 26; continue
if version == 27:
    _ensure_user_mfa_schema(db); _ensure_thread_shares_schema(db)
    _ensure_user_last_login_schema(db); _ensure_instance_lease_schema(db)
    _ensure_control_blobs_schema(db); _ensure_thread_contributed_schema(db)
    ... UPDATE _schema_version SET version = 27; continue
if version == 30:
    _ensure_user_invites_schema(db); _ensure_invite_redemptions_schema(db)
    ... UPDATE _schema_version SET version = 30; continue
```

同时把 `_ensure_product_library_reconcile_schema(db)` 加进**始终执行的修复块**
（`run_migrations()` 末尾）—— 上游库水位 26 时跳过了 026 的产品库迁移，
水位一旦 > 26 就再也补不上，必须靠这个块兜住。

### 4.3 JSON 文件：用确定性深合并，不问模型

**实测**：模型解 `dashboard/src/locales/en.json` 时把两侧尾段拼在一起，
**多输出一个 `}`**，产出非法 JSON，`npx tsc -b` 直接报 `TS1012`。

**收口方案**：`.json` 一律走 `port_upstream_batch.py` 里的 `deep_merge_json()`：

- 两侧都是对象 → 逐键递归合并（**取并集**）。
- 键只在一侧 → 保留。
- 两侧同名且叶子值不同 → **保 ours（下游产品化语义）**，并把该键记进报告的 `json_conflicts` 供人工复核。

### 4.4 桌面端：Electron 壳必须留在树里

**实测坑**：下游把 `desktop/src/main/` 整个目录删掉（换成 Go 壳）。
git 处理「一侧删目录、另一侧保留」时，**只有被上游改过的 5 个文件**会报 modify/delete，
其余 47 个文件**跟着目录被静默删掉**——`git status` 看不到任何提示。

**收口方案**（全面 Electron 化）：

- 合并后树里**同时保留**两套壳：下游的 Go 壳（`desktop/src/*.go`，二开实现）
  与上游的 Electron 壳（`desktop/src/{main,renderer,preload,shared}` + `package.json`
  + `electron*.config.ts`）。两者路径不重叠，可并存。
- 上游独有的 103 个 `desktop/src/**` 文件由 `port_upstream_finalize.py` **显式恢复**
  （判据：路径在 merge-base 有、在上游有、在合并结果里没有）。
- `desktop/src/.gitignore` 是**唯一同名冲突**：两侧规则都要留（Go 壳的 `bin/ .task/ *.syso …`
  + Electron 壳的 `node_modules/ out/ release/ dist/ resources/portable/ …`），
  `port_upstream_finalize.py` 按行取并集。

---

## 5. 冲突解法细则

### 5.1 分工

| 谁 | 做什么 |
|---|---|
| 脚本 | 拆冲突块、拼装、校验、`git add`、出报告 |
| 模型 | 只解「双方都改了同一处」的块，规则是取并集 |

模型**只输出冲突块的解**，不输出整个文件——这样它不可能改到没冲突的部分。

### 5.2 实测到的三类模型错误（脚本已内置对策）

| 错误 | 现象 | 对策 |
|---|---|---|
| 首行缩进归零 | `    include_x: bool = True` → 无缩进，后续行却对 | `repair_indent()`：模型首行与 OURS 或 THEIRS 某一侧首行去空白后一致时，按那一侧的缩进补齐；否则不动 |
| 说明写进代码 | 模型爱写 `<!-- 决策: ... -->`，在 Python 里是语法错误 | 提示词要求把说明写成独立一行 `@decision: ...`；脚本 `split_decision()` 摘出来存进报告，不进代码 |
| 语法错误 | 合并结果 `ast.parse` 失败 | 校验失败**把错误回灌给模型**让它自己改，最多 3 轮（`max_attempts`） |

实测：加回灌重试前 29/41 文件通过；加之后 **42/42 全过**。

### 5.3 跨文件改名：模型看不见，必须靠类型检查兜

**实测**：上游把 `_assert_can_assign`（下游私有，定义在 `api/routers/users.py`）改名为
`assert_can_assign_permissions` 并搬到 `infra/users/permissions.py`（公开）。
下游的 `api/routers/user_roles.py` 仍在 import 旧名字 → `mypy` 报
`Module "octop.api.routers.users" has no attribute "_assert_can_assign"`。

这类问题**不在冲突块里**（import 块解完了，调用点在别处），模型看不到。
**必须靠 `mypy` + `tsc` 兜**，并在报告里逐条修。

### 5.4 上游新增的调用点要满足下游的新字段

**实测**：上游给备份设置加了 `onSelectDestination()`（切换远端备份目的地），
它构造 `updateAutoSettings(...)` 时**没有**下游新增的 `include_product_library` 字段
→ `tsc` 报 `TS2345: Property 'include_product_library' is missing`。

同理可发生在任何「上游新加的构造点 + 下游新加的必填字段」组合上。
**`tsc` / `mypy` 是这类问题的唯一发现手段**，不要靠人眼扫。

### 5.5 同一响应体被读两次

**实测**：上游把失败响应的读法收敛到 `responseError.ts` 的 `readErrorBody(response)`
（**消费** body + WeakMap memo）；下游的 `errorCodeOf()` 与 runtime-parts 分支
仍用 `response.clone()`。两者同时存在时，setup 探测先消费了 body，
后面再 `clone()` 就抛 `TypeError: Body has already been consumed`。

**收口方案**：把 `readErrorBody` 拆出 `readErrorText`（同样 memo），
`request.ts` 里所有读失败响应体的地方都走它，不再 `clone()`。

### 5.6 上游新增的测试写死了最大版本号

**实测**：上游 `tests/unit/db/test_invite_migration.py` 断言水位 `== 26`（上游最大迁移就是 26）。
合并后最大是 30 → 断言失败（`assert 30 == 26`）。

**收口方案**：按本仓库自己的约定改成 `MAX_SCHEMA_VERSION`
（CLAUDE.md「Database」：断言跟迁移目录走，加一个迁移对就自动跟上）。

---

## 6. 不在本手册范围内

- **桌面端二开重做（Go → Electron，15514 行）**：这是 W2 批次。
  本手册只保证 W2 开工时**树里有 Electron 壳**。
  **W2 的决策依据、发布形态取舍（保留 thin 分片 + 绿色版免安装）、桥接能力迁移清单与
  PRD §4.1 S1–S6 验收映射，见 [adr/004-electron-shell-adoption.md](./adr/004-electron-shell-adoption.md)
  —— W2 批次开工前必须先读该 ADR。**
- **生产部署、发布、发版**：人做。
- **改主干 / 推 ref / 建 PR**：人做。

---

## 7. 验收命令与判据

**第 0 段先自举环境**（候选树与基线树各做一次，缺了这步后面全是「没跑起来」的假红）：

```bash
uv sync --frozen                 # 装 dev 组：ruff / mypy / pytest
cd dashboard && npm ci           # 装 tsc / vitest（node_modules 已就绪则跳过）
```

> 内网 pypi 镜像 `mirrors.tencentyun.com` 已下线，锁文件里指过去的 URL 全部下载不了
> （`dns error: failed to lookup`）。验收脚本会临时把锁文件的 URL 前缀换成
> `files.pythonhosted.org`（版本与哈希不变），同步完**还原**，仓库不留脏文件。

验收命令（与 AGENTS.md §6 一致）：

```bash
# 后端：一律用 python -m <工具>，避免工具不在本树时静默落到 PATH 上别的环境
uv run --no-sync python -m ruff check src tests
uv run --no-sync python -m ruff format --check src tests
uv run --no-sync python -m mypy src/octop
uv run --no-sync python -m pytest tests/unit -q -n 12 --basetemp=/tmp/octop-bt
# 前端：用本树 node_modules/.bin 里的可执行文件
cd dashboard && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vitest run
```

候选树与基线树**并行**跑（同一棵树内部串行），pytest 的 xdist 相应折半。

### 验收判据

| 检查 | 通过标准 |
|---|---|
| 冲突标记 | 全仓 `grep -rn '^<<<<<<<\|^>>>>>>>' src dashboard tests` 无命中 |
| pytest / vitest | **与基线同口径比较**：基线树在 `/opt/octop-port/baseline`，差集必须为空 |
| ruff / mypy / tsc | **候选树**零告警；基线自身的红只记警告，不算本轮失败 |
| 环境可用性 | 每条命令都**真跑起来**；没跑起来的单列「环境不可用」 |

### 抖动与真回归：新增的失败要先复跑一次

差集里的**新增**失败不能直接判回归。候选树与基线树并行跑，12 核上两条 vitest +
两条 pytest 抢核，等异步状态的用例会被拖成偶发超时——那是机器挤出来的，不是移植
引入的。实测（2026-11-30）：`<SearchConfigPage /> > shows the built-in search hint
when no provider is configured` 在候选树里失败，可该文件与基线树**逐字节相同**，
单独复跑即通过。

判据：**新增的失败逐条复跑一次**（只跑那一条 / 那个文件，独占机器）。

| 复跑结果 | 判为 |
|---|---|
| 仍失败 | **真回归** → 计入退出码 1 |
| 通过 | **抖动** → 记进结果卡的 `flaky` 字段，**不算失败**，但要留痕 |
| **复跑自己没跑起来** | **判不了** → 记进 `env_unavailable`，退出码 2（结论不可信） |

复跑定位不到文件的（vitest 只给用例名时）一律记 `flaky`：复不了就不许当回归，
也不许当通过。

**复跑必须真的跑起来，否则空失败集会被读成「通过」。** 复跑失败集为空有两种成因
——「复跑通过」和「复跑压根没跑」——只有前者才是抖动。口径按工具分：

| 情形 | 判为 |
|---|---|
| rc 124/125（超时 / 进程起不来） | 判不了 |
| 输出含 `Failed to spawn` / `un-installed packages` | 判不了 |
| pytest / vitest：rc≠0 但一条失败用例都没解析出来 | 判不了 |
| pytest / vitest：rc==0 且无失败 | 抖动（真的复跑通过了） |

复跑命令本身有三处必须写对，否则**复跑起不来 → 失败集为空 → 全判抖动 → 真回归被
静默洗掉**（2026-11-30 自测实测）：

| 工具 | 必须 | 写错的后果 |
|---|---|---|
| pytest | nodeid 要**去掉** `FAILED ` / `ERROR ` 前缀 | pytest 收到 `"FAILED test_x.py::test_a"` 会当成不存在的路径，报 `file or directory not found`，一个用例都没跑 |
| vitest | 「用例 → 文件」的反查方向要是 **用例→文件** | 正着建 dict 得到「文件→用例」，用用例名去查必然查不到 → 定位不到文件 → 从不真正复跑 |
| vitest | `--silent` 写成 `--silent=true` | `--silent` 后面跟位置参数会被 vitest 的 cac 解析器吃成 `--silent=路径` 的值并抛 TypeError，命令起不来 |

这三处都有回归用例守着：`tests/unit/test_port_upstream_acceptance.py`。

**「没跑起来」不等于「零回归」。** 命令起不来（缺依赖、缺 node_modules、
工具压根没装）时，失败集合自然是空集，直接读成「零回归」是假绿。
判据按工具分：

| 情形 | 判为 |
|---|---|
| `uv` 报 `Failed to spawn` / npm 报 `un-installed packages` | 环境不可用 |
| pytest / vitest：退出码非 0，但**一条失败用例都没解析出来** | 环境不可用 |
| tsc：退出码非 0，但输出里没有 `error TS` | 环境不可用 |
| ruff / mypy：其余退出码非 0 | 真实红（mypy 的语法错误也是真实红） |

验收脚本的退出码：

| 码 | 含义 |
|---|---|
| 0 | 无真回归（新增失败复跑后未复现），且候选树静态检查全绿 |
| 1 | 有回归，或候选树静态检查红 |
| 2 | 环境不可用（自举失败，或某条检查压根没跑起来，或**复跑自己没跑起来**导致新增失败判不了）→ 结论不可信 |

### 本机已知的环境性失败（**不算回归**）

本机仓库路径在 `/root/...` 下，而下游 `pyproject.toml` 设了 `--basetemp=./.pytest-tmp`，
于是 pytest 的临时目录落在 `/root` 下；而 `host_dirs.py` 的黑名单含 `/root`，
且 `tests/conftest.py` 的 `_isolated_user_home` 把 `HOME` 指向别处 → 一批
host_dirs / ollama_manager / resource_policy 用例必然失败。

**这是路径造成的，不是代码回归。** 判据：

```bash
uv run --no-sync pytest <同一批> --basetemp=/tmp/octop-bt   # 放 /tmp 就全绿
```

dry-run 实测：合并树 `--basetemp=./.pytest-tmp` → 26 失败；
同树 `--basetemp=/tmp/...` → **83 passed, 1 skipped, 0 failed**。
**报失败时必须同时跑这两条**，用差集说话。

---

## 8. 结果卡（每轮必须产出）

报告目录：`/opt/octop-port-reports/<run_id>/`

必须包含：

| 字段 | 说明 |
|---|---|
| `run_id` / `baseline_sha` | 本轮钉住的完整 SHA |
| `merge_base` | 合并基点（应为 `bf134dbd` = 1.0.3b6） |
| `files` / `hunks` | 待解文件数 / 冲突块数 |
| `resolved_files` | 成功落盘的文件数 |
| `invalid` | 校验不通过的文件 + 原因（**不得为空却报 ok**） |
| `results[].decisions` | 模型对「语义互斥择一」的说明（`@decision:`） |
| `results[].json_conflicts` | JSON 深合并时保 ours 的叶子键（**需人工复核**） |
| `validation` | 每条验收命令的退出码与结果摘要 |
| `baseline_diff` | 与合并前基线的失败差集（**必须为空**） |
| `flaky` | 差集里复跑后未复现的用例（**不算失败**，但要留痕；见 §7「抖动与真回归」） |
| `env_unavailable` | 环境不可用的项，含**复跑自己没跑起来**导致的「判不了」（结论不可信，退出码 2） |
| `status` | ok / blocked / failed + 未完成项 |
| `artifacts_sha256` | 报告与 patch 的 SHA256 |

**状态词表**：`ok` / `blocked` / `failed`。
`blocked` 必须写清**具体卡在哪一步**，不得写成 pass。

---

## 9. 停止条件

遇到下列情况**必须停下并写 blocked**，不得硬扛、不得扩大范围：

- 模型网关 429 / 连续重试仍失败 → 换备用模型；两个都挂 → blocked。
- 出现**第二个**同编号迁移 → 停下来报，别自行改号（编号是线上库事实）。
- `mypy` / `tsc` 报出的问题**涉及删除某侧的功能**（例如权限校验调用点消失）→ 停下来报。
- 需要改 `pyproject.toml` 的**依赖分类**（核心依赖 vs extra）→ 停下来报。
- 任何需要「人拍板口径」的分歧（AGENTS.md §12.1 禁止 `待定` / `二选一`）→ 停下来报。

**不许**：skip / xfail / 删测试 / 盲改超时 / 放宽断言来凑绿。

---

## 10. 相关

- [upstream-sync.md](./upstream-sync.md) —— 同步基线与冲突面盘点（本手册的上游背景）
- [adr/004-electron-shell-adoption.md](./adr/004-electron-shell-adoption.md) —— 桌面壳切 Electron 的裁决与 W2 批次依据（§6 指向）
- [backend-nightly-repair.md](./backend-nightly-repair.md) —— 夜间批次的结果卡与证据口径
- [backlog.md](./backlog.md) —— 工程待办登记
- [AGENTS.md](../AGENTS.md) §6 / §12 —— 命令、需求措辞与 DoD
