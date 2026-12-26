#!/usr/bin/env bash
# 在 CI 流水线里跑 pytest 的**快速档**，并把失败清单推回 ci/reports 分支。
#
# ★ 分工：全量测试不归 CI 管
#
#   本仓库有三个能跑测试的地方，职责不能重叠：
#
#   | 环境 | 跑什么 | 为什么
#   |---|---|---|
#   | **夜间机器**（scripts/nightly/） | 全量三件套（后端 + Dashboard + 桌面壳），
#     签发机器可读门禁证据（run_id / 被测 SHA / scope=full / conclusion=pass） | 唯一权威。
#     推进 main 只认这份证据（orchestrate/promote.py：没有证据 / 不是完整范围 /
#     不是 pass → 不推），发版预检（scripts/release_preflight.py）也只认它
#   | **CI**（本脚本，CNB + GitHub） | 快速档：`not live and not slow` | 只做快速反馈。
#     全量套件（185 个测试文件）跑不完 CI 的 10 分钟静默超时，跑也是白跑
#
#   之前 CNB 上跑的是全量（`-m "not live"`），从未真正跑完过——被 10 分钟
#   静默超时掐断，而被掐断的 stage **仍会被标成 success**（12-07 那次 tag_push
#   的日志里明明写着 RUNNER_EXEC_FAIL，流水线却显示绿）。
#
# ★ 为什么必须用 tee 而不是 > file 2>&1
#
#   CNB 有 10 分钟「静默无输出」硬超时。纯重定向让 pytest 的全部输出都进了
#   文件，CNB 一个字都看不到，必然触发静默超时。tee 一边写文件一边把内容
#   打到标准输出，CNB 能看到进度就不会判定超时。
#
#   夜间任务 scripts/nightly/full-test/run-full-test.sh 用的是同一个手法
#   （| tee -a "$RUN_LOG"），口径一致。
#
# ★ 为什么是 "not live and not slow"
#
#   项目已有现成的快慢分档（tests/conftest.py 的 pytest_collection_modifyitems）：
#   `tests/integration/` 下的全部用例 + _SLOW_TEST_MODULES 里的几个模块会被
#   自动打上 slow 标记。所以 `not live and not slow` 恰好等于「只跑快速单元
#   测试」，与 `make test-fast` 完全同口径。
#
# 用法：
#   scripts/ci-run-pytest.sh <测试范围> <日志文件名> <提交说明里的范围名>
#
#   例：scripts/ci-run-pytest.sh tests/unit pytest-unit unit
#
# 退出码：
#   0  通过（或没有失败）
#   1  有失败用例 —— 已把清单推到 ci/reports 分支

set -uo pipefail

SCOPE="${1:?用法: ci-run-pytest.sh <测试范围> <日志名> <说明名>}"
LOG_NAME="${2:?缺少日志文件名}"
LABEL="${3:-$LOG_NAME}"
LOG="/tmp/${LOG_NAME}.log"
REPORT="/tmp/${LOG_NAME}-report.txt"

# 默认只跑快速档：not live（要真实凭据的）+ not slow（集成/重型的）。
# 全量由夜间机器跑，并签发门禁证据——见文件头部的分工表。
#
# ★ 需要在 CI 上跑全量时（两个平台都能跑，见 docs）：
#
#     CI_PYTEST_MARKER="not live" scripts/ci-run-pytest.sh tests pytest-full full
#
#   环境变量优先于默认值。CNB 上跑全量要注意 10 分钟静默超时：全量套件
#   跑不完就会被掐断，且被掐断的 stage 仍会被标成 success——判断结果要看
#   日志里的 "Finished, code:"，不要只看流水线颜色。
MARKER="${CI_PYTEST_MARKER:-not live and not slow}"

# xdist 的 worker 也会写 .pytest_cache，多 worker 并发写会互相踩，
# 偶发报 cache 写入错误（与被测代码无关）。关掉它。
echo "[pytest] 范围=$SCOPE 标记=$MARKER 日志=$LOG"

uv run pytest "$SCOPE" -n 4 -m "$MARKER" -q --tb=line \
  -p no:cacheprovider 2>&1 | tee "$LOG"
# tee 的退出码是 tee 自己的，pytest 的要靠 PIPESTATUS[0] 取。
PYTEST_RC="${PIPESTATUS[0]:-1}"

tail -c 20000 "$LOG" > "$REPORT" 2>/dev/null || true

# 失败清单必须能被读到：仓库的 access token 只有 git scope，读不到
# /-/build/logs，CI 失败就成黑盒。所以失败时把摘要推到 ci/reports
# 分支，用 git 这条唯一可用的通道取回来。
if grep -qE "[0-9]+ (failed|error)" "$LOG"; then
  echo "[pytest] 有失败用例，把清单推到 ci/reports 分支"
  git config user.email "ci@cnb.cool"
  git config user.name "cnb-ci"
  cp "$REPORT" .ci-pytest-report.txt
  git add -f .ci-pytest-report.txt
  git commit -q -m "ci: pytest failures ($LABEL)" || true
  git push origin HEAD:refs/heads/ci/reports --force || echo "[pytest] report push failed"
  exit 1
fi

# pytest 退出码非 0 但没有匹配到 "N failed"（比如 collection error、
# 进程被 OOM kill）同样要拦下——不能让门禁"红着"过去。
if [ "$PYTEST_RC" != "0" ]; then
  echo "[pytest] 退出码 $PYTEST_RC，但没有匹配到失败计数，按失败处理"
  echo "[pytest] ---- 日志末尾 ----"
  tail -20 "$LOG" || true
  git config user.email "ci@cnb.cool"
  git config user.name "cnb-ci"
  cp "$REPORT" .ci-pytest-report.txt
  git add -f .ci-pytest-report.txt
  git commit -q -m "ci: pytest error ($LABEL, rc=$PYTEST_RC)" || true
  git push origin HEAD:refs/heads/ci/reports --force || echo "[pytest] report push failed"
  exit 1
fi

tail -5 "$LOG"
echo "[pytest] 快速档通过（全量测试由夜间机器跑并签发门禁证据）"
exit 0
