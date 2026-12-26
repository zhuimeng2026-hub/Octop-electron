# Octop-electron 发布分支与验收流程

适用范围为 Octop-electron 的常规版本发布。产品门槛见 [PRD §6](./PRD.md#6-非功能需求)，各交付形态的具体验收项见[发布矩阵](./RELEASE-MATRIX.md)。发布流程沿用 [AGENTS.md 的分支规则](../AGENTS.md#branching--release)。

`develop` 全量通过后，可以从本次已验证的提交冻结一个发布候选。选定版本和本次发布范围后，才进入 `release/x.y.z → main → vX.Y.Z`。

| 步骤 | 操作 | 核对证据 |
|---|---|---|
| 1. 确定集成基线 | 核对最新 `develop`，记录本次拟发布的范围和提交 | 三组件全量通过，同一轮报告记录完整 SHA、`run_id` 和终态 |
| 2. 冻结发布候选 | 以已验证的基线切出 `release/x.y.z`，提交版本、变更日志及必要的发布修正 | 记录候选完整 SHA。候选提交变化后按新 SHA 核对全量测试和受改动影响的验收项 |
| 3. 验收候选并开 PR | 发起 `release/x.y.z → main`，完成对应交付形态的构建、实物和主链路验证，等待 PR 检查 | 保留候选 SHA、构建及产物版本、验收记录和 PR 检查结果。全量、构建、现场验收各有记录 |
| 4. 合入并发版 | 审核通过后用 merge commit 合入 `main`，确认合入结果，再在本次发布的 `main` 提交打 `vX.Y.Z` | 核对 tag、合并提交、产物和部署进程版本。发布后确认 `main` 已按仓库流程同步回 `develop` |

## 候选验收

- **服务端** 验证候选构建、目标环境健康检查，以及适用的迁移、备份和回滚。生产健康检查及进程 SHA 按 PRD §6 记录。
- **Dashboard 和 Electron** 按发布矩阵验证构建与对应 Windows 绿色包，记录产物版本、下载校验和启动结果。
- **业务主链路** 在标准登录模式验证真实微信授权、远程会话和素材导入。包含本机视频制作的产物继续验证渲染并检查输出视频。仅交付远程壳时按其支持的 Web 路径验收。

若 `develop` 在冻结前前进，重新确认最新基线范围及全量证据。冻结后可以让 `develop` 继续接收下一版本改动，候选验收始终跟随 `release/x.y.z` 上明确记录的 SHA。

## 运行发布前检查

在包含候选分支和相应 Git 历史的仓库里运行。将测试机上两轮 `summary-<run_id>.md` 原样保留。
从已验证的基线切出发布分支后，如果提交还没变化，可以用同一份报告。版本号、变更日志或代码形成新提交后，
在测试机上用 `PINNED_SHA=<候选完整 SHA>` 直接运行 `scripts/nightly/full-test/run-full-test.sh`，
并提供那次候选全量报告。发布证据使用默认的非 live 全量 pytest 范围。

例如，在本地已有 `develop` 和 `release/1.5.4` 分支时执行：

```bash
python3 scripts/release_preflight.py --version 1.5.4 \
  --baseline-report /path/to/develop-summary.md \
  --candidate-report /path/to/release-summary.md
```

使用已更新的远端追踪分支时，可显式传入 `--develop-ref origin/develop`
和 `--candidate origin/release/1.5.4`。脚本读取当前 checkout 中已有的 Git 引用。
退出码 `0` 表示证据预检通过。缺少提交历史、报告范围不完整、候选 SHA 与报告不符或检查失败时，脚本以非零退出码说明阻塞原因。

发布前检查的成功结果表示提交与测试证据符合机器可核对的条件。发版负责人填写产物与业务验收，PR 审核通过后执行合并和打 tag。
