# utils/

运维/自测用的一次性脚本。与 `scripts/` 的分工：`scripts/` 是产品与部署链路的一部分
（安装、发版、同步），`utils/` 只放"拿来做检查、不参与交付"的工具。

## linux_full_test_llm_review.py

在 **Linux** 上跑一遍完整门禁，并用**当前默认 LLM** 复核测试结果。

```bash
uv run utils/linux_full_test_llm_review.py               # 环境 + lint + typecheck + pytest + LLM 复核
uv run utils/linux_full_test_llm_review.py --dry-run     # 只解析环境与默认模型
uv run utils/linux_full_test_llm_review.py --test-only   # 只跑测试，不复核
uv run utils/linux_full_test_llm_review.py -k tests/unit # 透传 pytest 目标（调试用）
uv run utils/linux_full_test_llm_review.py --no-sync     # 依赖已装好，跳过 uv sync
```

用 `uv run`（需要 python>=3.12）：系统自带的 python 3.11 连 `octop` 都 import 不进来。

做什么：

1. `uv sync --frozen` + 钉版本的门禁工具（ruff / mypy 与 CI 一致）。
2. `ruff check` → `ruff format --check` → `mypy src/octop` → 全量 `pytest -m "not live"`，
   每段单独计时、单独留日志，任一段失败不影响后面继续跑（一次拿全所有红点）。
3. 从本地 Octop 数据目录读**当前生效的默认模型**（`settings.active_model`，不可用就退到
   第一个可用 provider 的可用模型），直连 `POST {base_url}/chat/completions` 把结果交给它
   复核：真回归 / 既有红点 / 环境噪声三类归因 + 排序后的建议。
4. Markdown + JSON 报告落到 `utils/.test-reports/`（git 忽略）。

默认模型的覆盖方式（`OCTOP_HOME` 里没配 provider 时用）：

| 变量 | 作用 |
|------|------|
| `TEST_MODEL_REF` | `<provider>/<model>`，优先于数据目录里的 active_model |
| `TEST_MODEL_API_KEY` | 该 provider 的 key |
| `TEST_MODEL_BASE_URL` | OpenAI 兼容根地址，如 `https://api.openai.com/v1` |

其它可调：`TEST_PYTEST_ARGS`、`TEST_TIMEOUT`（pytest 超时，默认 7200s）、
`TEST_LLM_TIMEOUT`（默认 600s）、`TEST_JOBS`（并行进程数，默认自动，上限 4）。

> `TEST_PYTEST_ARGS` **必须给 marker 加引号**：`-m "not live" -q`。
> 这串会被 `shlex.split` 切开再交给 pytest，写成 `-m not live -q` 会被切成
> `["-m", "not", "live", "-q"]` —— marker 变成 `not`、`live` 被当成路径，
> 结果 pytest 退出码 5 且一条测试都收集不到。

退出码：`0` 全绿且复核未点出真回归；`1` 有失败用例或复核判定有真回归；
`2` 跑不起来（环境、依赖、模型不可用）。

安全边界：测试跑在 `utils/.test-reports/sandbox/` 下的沙箱 HOME / `OCTOP_HOME`，
外部数据库配置在子进程环境里被摘掉——全量套件里有 `octop clean --all` /
`octop init --force` 这类会删数据的用例，绝不能落到真实数据目录上。
