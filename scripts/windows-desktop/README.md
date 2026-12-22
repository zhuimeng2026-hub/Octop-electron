# scripts/windows-desktop/ —— Win10 桌面端全量测试

> **被测对象：Windows 10 桌面端 PC 客户端**（不是后端服务）。
> 当前产品形态是「客户端 + 远程后台」，本机**不跑本地后端**，
> 所以脚本默认只测桌面端；后端全量门禁是个**默认关闭的开关**。
>
> **平台专用：仅 Windows。** 脚本用了 Windows 专属环境假设
> （cygwin bash、`make`、`pnpm.cmd` 等），在 Linux/macOS 上不能跑。
> Linux 夜间全量走 `scripts/nightly/full-test/run-full-test.sh`。

## 一键运行（推荐）

```bash
python scripts/windows-desktop/win_full_test.py --skip-install
```

`--skip-install` 表示依赖已装好、跳过 `pnpm install`，省几分钟；需要严格对齐
CI 时去掉它。

在**你自己的终端 / 管理界面**里跑（不要经由 IDE 的 Agent 会话跑）——
Agent 会话会注入沙箱的 `sitecustomize.py`，劫持 pytest 的临时目录清理，
导致「6800+ 个假 ERROR」（详见下方坑 2）。脚本本身已主动清掉 `PYTHONPATH`
里的沙箱注入路径，两种方式都能跑，但**自己跑更快也更干净**。

跑完报告固定落在仓库根的 **`.win-desktop-test-reports/latest/`**（每次运行覆盖，
不用找时间戳目录）：

```
report-<run_id>.md     # 给 LLM 读的主报告
report-<run_id>.json   # 同内容的机器可读版本
full.log               # 所有环节的汇总日志（UTF-8）
logs/<step>.log        # 每个环节的原始输出（stdout+stderr 合并，按字节落盘）
```

**出错时只要把那个目录整体给 AI**，AI 据此归因与修复。

### 常用参数

| 参数 | 作用 |
|---|---|
| （不带参数） | 默认：只跑桌面端（`pnpm run typecheck` + `pnpm run test`） |
| `--with-backend` | **开关**：额外跑本地后端门禁（install/lint/typecheck/test，约 46 分钟） |
| `--backend-only` | 只跑后端、不跑桌面端（隐含 `--with-backend`） |
| `--desktop-only` | 只跑桌面端（这已是默认行为，保留仅为兼容旧命令） |
| `--fast` | 冒烟档：桌面端只 typecheck，后端跑子集 |
| `--skip-install` | 跳过依赖安装（已就绪时省时间；跳过就不再等价于 CI） |
| `--report-dir DIR` | 指定报告目录（默认 `.win-desktop-test-reports/latest`） |
| `--timeout SEC` | 单步超时（默认不限） |

退出码：`0` = 全过；`1` = 有检查失败；`2` = 参数/环境异常。

## 覆盖范围

**默认（只测桌面端）**：

| CI 文件 | Job | 本脚本对应步骤 |
|---|---|---|
| `.github/workflows/m1-desktop-smoke.yml` | `Desktop compile / ${{ matrix.os }}`（matrix 仅 `windows-latest`，`working-directory: desktop/src`） | `desktop/src`: `pnpm install --frozen-lockfile` / `pnpm run typecheck` / `pnpm run test` |

**仅当加 `--with-backend` 时才跑**：

| CI 文件 | Job | 本脚本对应步骤 |
|---|---|---|
| `.github/workflows/ci.yml` | `test-windows`（210–232 行） | `make install` / `make lint` / `make typecheck` / `make test PYTEST_JOBS=logical` |

Electron 打包（`electron-builder`）不在范围内——那是发布流程，见
[docs/desktop-windows-build.md](../../docs/desktop-windows-build.md)。
注意：`octop-desktop.yml` 是**打包/发布**流水线（Build dashboard → 选平台 →
装配 green zip → electron-builder → 上传产物），它**不跑** typecheck/test，
桌面壳的编译与用例门禁只在上面那个 `m1-desktop-smoke.yml` 的 `desktop` job 里。

## 踩过的坑

全部写在 `win_full_test.py` 顶部，脚本会主动规避。摘要：

| # | 坑 | 本脚本怎么处理 |
|---|---|---|
| 1 | PowerShell 管道按 ANSI 解码 → UTF-8 中文全毁 | 用 `subprocess` 直接拿字节，自己写文件 |
| 2 | 沙箱注入 `sitecustomize.py` → pytest 6800+ 假 ERROR | 启动子进程前清掉 `PYTHONPATH` 里的沙箱路径 |
| 3 | `UV_INDEX_URL` 指向已下线的内网源 → 改写 `uv.lock` 3000+ 行 | 每个后端步骤后 `git checkout -- uv.lock` |
| 4 | `render.test.ts` 的 Windows-only 间歇红点 | 只取证不修；报告自动归类到 B-009 |
| 5 | 后端全量很慢（实测 46 分钟） | 默认不跑后端；需要时用 `--with-backend` 显式打开 |
| 6 | 单跑通过 ≠ 全量通过 | 报告里写明「先单独复跑再定性」 |
| 7 | pytest 残留 `.pytest-tmp/`、`.pytest_cache/` | 跑完提醒，别误提交 |
| 8 | Windows 上 `pnpm` 是 `.cmd` | `shutil.which("pnpm.cmd")` 显式定位 |

## 已知红点

- `render.test.ts` 的红点已登记在 [docs/backlog.md](../../docs/backlog.md) **B-009**，
  当前是「登记 + 取证」，**未授权修复**。
- `dev-process.test.mjs` 的两条红点是 2026-12-02 本机新发现，**尚未立项**。

按 2026-12-02 的约定，**Windows-only 红点由 Windows 侧单独处理**；
本目录只做「一键跑 + 取证 + 出报告」，不擅自改产品代码或测试。

## 文件

| 文件 | 说明 |
|---|---|
| `win_full_test.py` | **主脚本**（唯一入口，一键跑 + 出报告） |
| `README.md` | 本文件 |

早期还有一个 PowerShell 版（`full-test-win.ps1`），已删除：它为了绕开
Windows PowerShell 5.1 的管道编码、`cmd.exe` 黑名单、`Start-Process` 重定向被
沙箱拦截等问题堆了大量 workaround，仍然会在某些路径上把中文日志写坏；
Python 版用 `subprocess` 直接接管字节流，一条都不需要。
