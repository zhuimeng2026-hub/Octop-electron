#!/usr/bin/env bash
# 在 CNB 流水线里跑 pytest，并把失败清单推回 ci/reports 分支。
#
# 为什么单独一个脚本（三条流水线共用同一段逻辑，复制三份必然漂移）：
#   .cnb.yml 里 main.push / api_trigger_release / tag_push 三处都要跑
#   全量 pytest。以前是三份复制粘贴的同一段 shell，改一处忘另两处——
#   这次修超时就是三处都要改。
#
# 为什么必须用 tee 而不是 > file 2>&1：
#   CNB 有 10 分钟「静默无输出」硬超时。纯重定向让 pytest 的输出全进了
#   文件，CNB 一个字都看不到，必然触发静默超时并被掐断——而且被掐断的
#   stage 仍会被标成 success（12-07 那次 tag_push 就是这么"绿"过去的，
#   日志里明明写着 RUNNER_EXEC_FAIL）。
#
#   tee 一边写文件一边打到标准输出，CNB 能看到进度就不会判定超时。
#   夜间任务 utils/nightly/full-test/run-full-test.sh 用的是同一个手法
#   （| tee -a "$RUN_LOG"），口径一致。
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

# xdist 的 worker 也会写 .pytest_cache，多 worker 并发写会互相踩，
# 偶发报 cache 写入错误（与被测代码无关）。关掉它。
echo "[pytest] 范围=$SCOPE 日志=$LOG"

uv run pytest "$SCOPE" -n 4 -m "not live" -q --tb=line \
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
echo "[pytest] 通过"
exit 0
