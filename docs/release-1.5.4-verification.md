# v1.5.4 发布验收记录

> 类型：历史
> 状态：已归档
> 最新核实：2026-12-01
> 取代关系：（无）

> 记录日期：2026-12-01
> 验收对象：发布 tag `v1.5.4`（发布分支 `release/1.5.4`）
> 读者：复核本次发布结论的 LLM / 人

本文记录 v1.5.4 发布前的验证结果与判定依据。**它是证据，不是需求**：判定口径与运行方式
仍以 [backend-nightly-repair.md](./backend-nightly-repair.md) 与
[release-readiness.md](./release-readiness.md) 为准，本文只回答「这一次跑出来是什么、
为什么可以据此打 tag」。

---

## 1. 结论

**通过。** 两轮全量测试（基线 + 候选）均结论 `pass`，四个阶段的退出码全为 0；
发布前检查 `scripts/release_preflight.py` 以这两份报告为凭据通过，确认候选 SHA
与报告一致、候选自基线派生。

| 判定项 | 结果 |
|---|---|
| 基线全量测试 | `bf0ae3c8` → 结论 **pass**，四阶段退出码全 0 |
| 候选全量测试 | `640e7d75` → 结论 **pass**，四阶段退出码全 0 |
| 发布前检查 | `release_preflight.py --version 1.5.4` → 退出码 **0** |
| 合并后一致性 | main tip 的 tree 与被测候选 tree **完全相同**（`2de613a5`） |
| 后端全量套件（候选轮） | `7060 passed, 38 skipped, 0 failed`，耗时 14:43 |
| 前端 vitest（两轮一致） | 399 个测试文件 / 2350 条用例 → 全过 |
| 桌面 Electron 壳（两轮一致） | `node --test` 349 条 → 全过 |
| 后端类型检查 | `mypy --strict` 767 个源文件通过 |

---

## 2. 两轮全量测试

被测范围均为「Python 后端、Dashboard、Electron 桌面壳」，由
`scripts/nightly/full-test/run-full-test.sh` 一次跑完四个阶段。

### 2.1 基线轮

| 项 | 值 |
|---|---|
| 被测 SHA | `bf0ae3c806db7c159b33fb148c6c6b7b8a490fbc`（develop tip） |
| Run ID | `20261201T051547Z-CPqX0E` |
| 报告 | `/opt/octop-nightly/reports/summary-20261201T051547Z-CPqX0E.md` |
| 结论 | **pass**（后端 pass） |
| 阶段退出码 | fe-typecheck `0`、fe-test `0`、desktop-typecheck `0`、desktop-test `0` |

### 2.2 候选轮

| 项 | 值 |
|---|---|
| 被测 SHA | `640e7d759a47383e2cdc020f3a779a186842ec42`（`release/1.5.4` tip） |
| Run ID | `20261201T071705Z-9dKnTJ` |
| 报告 | `/opt/octop-nightly/reports/summary-20261201T071705Z-9dKnTJ.md` |
| 结论 | **pass**（后端 pass，`7060 passed, 38 skipped`，耗时 14:43） |
| 阶段退出码 | fe-typecheck `0`、fe-test `0`、desktop-typecheck `0`、desktop-test `0` |
| 前端摘要 | `Test Files 399 passed (399) / Tests 2350 passed (2350)` |
| 桌面壳摘要 | `# tests 349 # pass 349 # fail 0` |

---

## 3. 发布前检查

```bash
python3 scripts/release_preflight.py --version 1.5.4 \
  --baseline-report .../summary-20261201T051547Z-CPqX0E.md \
  --candidate-report .../summary-20261201T071705Z-9dKnTJ.md
```

退出码 `0`，输出：

```
Version: 1.5.4
Develop baseline: bf0ae3c806db7c159b33fb148c6c6b7b8a490fbc (report 20261201T051547Z-CPqX0E)
Candidate: release/1.5.4 at 640e7d759a47383e2cdc020f3a779a186842ec42 (report 20261201T071705Z-9dKnTJ)
Preflight passed: release branch ancestry and full-test reports match.
```

---

## 4. 合并与 tag 的一致性

`release/1.5.4` 以 **merge commit** 合入 `main`（`42bb0aa7`，第一父为原 main tip
`f171a6c3`，第二父为候选 `640e7d75`）。合并**未引入任何未测变更**：

```
git rev-parse main^{tree} 640e7d75^{tree}
→ 2de613a597087cb6e8a84974c9516c89b540b474   （两者相同）
git diff --stat 640e7d75 42bb0aa7
→ （空）
```

tag `v1.5.4` 为 annotated tag，指向 main tip `42bb0aa7`，
tagger `webheat <webheat@gitee.com>`，无 GPG 签名（与仓库其余提交一致 ——
gitee 侧用 GPG 签名的提交会让 CNB 判「签名错误」卡死质量门禁）。

---

## 5. 本轮修掉的两处阻塞发布的问题

它们都不是产品代码缺陷，而是**发布链路自身的缺陷**——不修就永远打不出这个 tag：

### 5.1 报告里的 commit 是短 SHA

`scripts/linux_full_test_llm_review.py` 的 `git_info()` 原先写 `git rev-parse --short HEAD`。
但两处消费方都以**完整 SHA** 比对：`run-full-test.sh` 拿 `$TARGET_SHA` 比对报告 JSON
的 `commit` 字段，`scripts/release_preflight.py` 的 `SHA_RE` 也要求 40 或 64 位全 SHA。
结果是后端明明 `7060 passed`、ruff 与 mypy 全绿，两轮全量测试却都被判成
「后端报告缺失，或 SHA、结论与本轮不符」→ 结论 `blocked` → 无从打 tag。
改为 `git rev-parse HEAD` 后两轮均 `pass`。

### 5.2 前端两处用例自身的缺陷

| 用例 | 现象 | 根因 | 修法 |
|---|---|---|---|
| `dashboard/src/pages/Agent/Memory/ProfileOverview.test.tsx` | 空态用例报 `Unable to find an element with the text: /Octop 还在了解你/`，DOM 里是骨架屏 | 断言前等的是「用户画像」标题，而该标题在 `firstLoading` 期间就已渲染，等于没等；`loadAll()` 的 `Promise.allSettled` 尚未落地 | 改为直接等加载完成后的空态文案（`findByText`） |
| `dashboard/src/pages/Chat/components/ChatInputActionsRow.test.tsx` | Vitest 报 `Unhandled Error: ReferenceError: window is not defined`，**断言全过也判红**（非零退出码） | 星标切换会调 antd 静态 `message.success`，它自己挂一个 React root 到 body 外，RTL 的 `cleanup()` 收不到它；用例结束、环境拆除后它的关闭定时器仍推进一次 React 提交 | 用 `vi.mock("@/utils/antdMessage")` 换成纯 mock，测试只关心「是否调了」 |

---

## 6. 本轮踩到的环境坑（不是回归）

**`/model` 切换会连带杀掉后台跑的全量测试。** 候选轮第一次跑时 pytest 以退出码 `-15`
（SIGTERM）中断，表现为「后端报告缺失」，一度被误判成测试失败。改用 `setsid nohup`
把脚本脱离会话后重跑即通过。以后凡是要跑满十几分钟的全量测试，都用 `setsid` 启动。

---

## 7. 还没做的（人工步骤）

- CNB release 页产物落地：`v1.5.4` tag 已推三端，`.cnb.yml` 的 `tag_push` 链路负责建
  release 并挂 `octop-dashboard-v1.5.4.tar.gz`，附件是否落地需人工看 Release 页。
- 生产部署：线上工作树 checkout 到 `main` 的 `v1.5.4` tag 后重启服务。
- 桌面客户端产物（Windows 绿色包）：本轮 CNB release 只发 dashboard 制品；
  桌面壳走 GitHub Actions 的 `octop-desktop.yml`（Windows runner），不在 CNB 链路上。
