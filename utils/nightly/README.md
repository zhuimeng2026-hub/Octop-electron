# utils/nightly/

三条**夜间定时作业**的脚本，**唯一出处**（运行时不再有第二份拷贝）。

| 目录 | 作业 | 时间 | 入口 |
|---|---|---|---|
| `full-test/` | Python 后端、Dashboard、Electron 桌面壳检查 | 00:30 | `run-full-test.sh`（`run-full-test-parallel.sh` 为兼容入口） |
| `upstream-scan/` | 上游增量巡检（只查不改） | 01:15 | `run-scan.sh` |
| `pypi-mirror-sync/` | PyPI 镜像缓存预热 | 02:30 | `sync-daily.sh` |

`run-from-develop.sh` 是三条作业共用的**启动器**：它把 `origin/develop`（GitHub，
develop 的合并入口；CNB 只是镜像）的最新 SHA
铺到一个专用工作树，再从那里 `exec` 作业脚本——这样 crond 调的路径不受主工作区
当前分支影响，而「跑的是哪一版」永远等于 `origin/develop` 的最新。

设计原理、口径、产物位置、安装与坑：**[docs/nightly-jobs.md](../../docs/nightly-jobs.md)**。

## 手动跑

```bash
# 经启动器（会先 fetch origin/develop 并铺工作树）
/opt/octop-nightly/run-from-develop.sh /opt/octop-nightly/launcher-scan \
    utils/nightly/upstream-scan/run-scan.sh --dry-run

# 或在已铺好的工作树里直接跑
/opt/octop-nightly/launcher-scan/utils/nightly/upstream-scan/run-scan.sh --dry-run
```

各作业的用法与退出码见各自脚本头部；01:15 的判定口径见
[docs/upstream-scan.md](../../docs/upstream-scan.md)。

## 改动作业脚本之后

只改这里，**不需要重装**——下一轮 crond 触发时启动器会把新代码铺进工作树。
只有改了 `run-from-develop.sh` 才要重装启动器：

```bash
# 从 origin/develop 取源（主工作区当前分支未必含 utils/nightly/）
git -C /opt/Octop-electron show origin/develop:utils/nightly/run-from-develop.sh \
    > /opt/octop-nightly/run-from-develop.sh
chmod 755 /opt/octop-nightly/run-from-develop.sh
```
