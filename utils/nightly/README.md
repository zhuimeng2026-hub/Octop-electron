# utils/nightly/

夜间定时作业的脚本，**唯一出处**（运行时不再有第二份拷贝）。

| 目录 | 作业 | 时间 | 入口 |
|---|---|---|---|
| `orchestrate/` | 无人值守编排：集成 PR → 解冲突 → 全量测试 → 推进 `main` | 00:30 | `run-orchestrator.sh` |
| `upstream-scan/` | 上游增量巡检（只查不改） | 01:15 | `run-scan.sh` |
| `full-test/` | Python 后端、Dashboard、Electron 桌面壳检查 | 由编排第 3 段调用 | `run-full-test.sh`（`run-full-test-parallel.sh` 为兼容入口） |
| `pypi-mirror-sync/` | PyPI 镜像缓存预热 | 02:30 | `sync-daily.sh` |

`full-test/` 不单独排 crond：它要写的工作树与编排共用，各排一条必然撞车；而且
「测哪个 SHA」只能由集成段决定。`--emit-gate <path>` 让它为编排签发机器可读的门禁
证据（`run_id` / 被测 SHA / `scope=full` / `conclusion=pass` 四件套）——退出码 `0`
不够，`--dry-run`、`--backend-only`、`--js-only` 通过时也是 `0`。

`run-from-develop.sh` 是各作业共用的**启动器**：它把 `origin/develop`（GitHub，
develop 的合并入口；CNB 只是镜像）的最新 SHA
铺到一个专用工作树，再从那里 `exec` 作业脚本——这样 crond 调的路径不受主工作区
当前分支影响，而「跑的是哪一版」永远等于 `origin/develop` 的最新。

设计原理、口径、产物位置、安装与坑：**[docs/nightly-jobs.md](../../docs/nightly-jobs.md)**。

## 手动跑

```bash
# 经启动器（会先 fetch origin/develop 并铺工作树）
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-orch \
    utils/nightly/orchestrate/run-orchestrator.sh --dry-run
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
    utils/nightly/upstream-scan/run-scan.sh --dry-run

# 或在已铺好的工作树里直接跑
/opt/octop-nightly/launcher-orch/utils/nightly/orchestrate/run-orchestrator.sh --dry-run
```

各作业的用法与退出码见各自脚本头部；01:15 的判定口径见
[docs/upstream-scan.md](../../docs/upstream-scan.md)。

## 编排的演练

`orchestrate/` 自带隔离仓库演练（裸库当远端、假 runner、假测试），六类失败路径
逐个走一遍，不碰网络与凭据：

```bash
cd utils/nightly/orchestrate
python3 -m unittest discover -s tests -t .
```

## 改动作业脚本之后

只改这里，**不需要重装**——下一轮 crond 触发时启动器会把新代码铺进工作树。
只有改了 `run-from-develop.sh` 才要重装启动器：

```bash
# 从 origin/develop 取源（主工作区当前分支未必含 utils/nightly/）
git -C /opt/Octop-electron show origin/develop:utils/nightly/run-from-develop.sh \
    > /opt/octop-nightly/run-from-develop.sh
chmod 755 /opt/octop-nightly/run-from-develop.sh
```
