# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

> `AGENTS.md` at the repo root is the canonical agent handbook (module boundaries, hard bans, i18n/timezone rules, change workflow, branching). It is imported above — read it before making changes. This file only adds what is verified locally and not repeated there.

## What this is

Octop — self-hosted AI assistant platform (multi-user, multi-agent), shipped as **one Python wheel**: FastAPI backend + React dashboard + Click CLI, glued over three reusable libs (`octop-harness` = LangGraph runtime, `octop-gateway` = IM channel pipeline, `octop-memory`). Single process: no worker, no external queue, no required service beyond an LLM provider.

**Deployment boundary (MUST — read before any build/deploy):** one wheel is the *packaging* shape, not a shared build step. `dashboard/` (frontend source) and `src/octop/` (backend) are two separate deployment units; the only handoff is the gitignored artifact `src/octop/dashboard/`. **The backend environment NEVER builds the frontend** — seeing a `dashboard/` change in a backend context is a NO-OP + report, never `npm`/`vite`/`make build-frontend`. Full if-then rules: `docs/deployment-boundary.md` (authoritative; wins over the "one wheel" wording if the two ever seem to conflict).

## Commands

`make` is the project's entry point (`Makefile`, `SHELL := /bin/bash`); GNU Make 4.3 is installed on this host and every target wraps `uv run` when `uv` is present. `make test` adds `-n auto` (pytest-xdist) — the bare `uv run pytest` forms below run serially; use the Makefile when you want exact CI behavior.

```bash
# install (creates .venv on first run)
uv sync

# run locally (first run: `octop init` wizard creates ~/.octop DB + admin account)
uv run octop init
uv run octop run                    # API + dashboard on 127.0.0.1:8088
make dev                            # Vite dev server + octop run together

# ship bar / fast gates
make all                            # format-all + lint + typecheck + test
make test-smoke                     # fast subset used by the pre-commit hook
make test-affected                  # pytest-testmon; do NOT add -m (markers disable selection)

# tests — always `uv run pytest`, never bare `pytest`
uv run pytest -m "not live"                              # full suite (ship bar)
uv run pytest tests/unit -x -q                           # unit only, stop on first failure
uv run pytest tests/integration -x -q                    # integration only
uv run pytest tests/unit/db/test_db_pool.py::test_x -q   # single test
uv run pytest -k "test_db_pool and not postgres"         # select by name
uv run pytest -m "not live and not slow"                 # skip slow
uv run pytest -m live                                    # real LLM/external calls
uv run pytest -m postgresql                              # needs OCTOP_TEST_DATABASE_URL

# lint / format / types
uv run ruff check src tests
uv run ruff format src tests
uv run mypy src/octop            # --strict, files = src/octop (see pyproject [tool.mypy])

# frontend (dashboard/ — React 18 + TS + Vite) — [frontend-env only]
# NEVER run these in a backend environment or on the production server.
cd dashboard && npm ci
cd dashboard && npx tsc -b        # typecheck
cd dashboard && npm run lint      # eslint
cd dashboard && npm run format    # prettier write
cd dashboard && npm test          # vitest
cd dashboard && npm run build     # → src/octop/dashboard/  (never edit that dir by hand)
bash scripts/deploy-dashboard.sh  # sync the built artifact → server (after build)

# desktop shell (desktop/src — Electron + TS, Node 24 + pnpm per desktop/src/mise.toml)
# NOTE: distinct from src/octop/infra/control/desktop (remote-desktop streaming)
cd desktop/src && pnpm install --frozen-lockfile
cd desktop/src && pnpm run typecheck        # tsc --noEmit
cd desktop/src && node --test <one changed test file>   # single file; never the whole `pnpm run test`
cd desktop/src && pnpm run build            # electron-vite build → out/

# git hooks (once per clone)
make install-hooks                 # = git config core.hooksPath .githooks
```

> **Local routine ≠ CI gate.** Locally run only the focused check for what you touched
> (one test file / one package / a typecheck). `make all` and the whole-suite pytest are the
> CI ship bar, not local steps — see `AGENTS.md` §1 "Local verification is a smoke test".
> The full suite runs in the nightly job; local commits only need to prove the code compiles.

pytest markers: `live` (hits real LLM/external), `slow` (expensive: integration boot, real harness, browser), `postgresql` (needs `OCTOP_TEST_DATABASE_URL`). `asyncio_mode = "auto"` — async tests need no decorator.

## Architecture quick map

Layering and hard bans are defined in `AGENTS.md` §5; the short version — dependencies flow inward, transport (HTTP/CLI) → domain (`infra/`) → leaf helpers, and never the reverse:

| Path | Role |
|---|---|
| `src/octop/infra/server.py` | `OctopServer.start()` — the composition root; wires repos, agents, gateway, cron, plugins, experts |
| `src/octop/launch.py` | The **only** module allowed to import both `infra/server` and `api/app`; serves uvicorn |
| `src/octop/api/` | FastAPI: `app.py` (factory), `deps.py` (JWT → `current_user`, `get_server`), `middleware/`, `routers/` (~60 routers, one per resource) |
| `src/octop/infra/` | Domain: `agents/`, `gateway/`, `db/`, `history/`, `cron/`, `skills/`, `connectors/`, `users/`, `auth/`, `setup/`, `knowledge/`, `backend/`, `bridge/`, `voice/`, `proactive/`, `mobile/`, `browser/`, `agent_mcp/`, `product_library/`, `control/`, `errors.py`, `metrics.py` |
| `src/octop/cli/` | Click commands: `commands/`, `support/` (offline / embedded / bridge / external transports), `repl/` |
| `src/octop/i18n/` | `en.json` / `zh.json` bundles + `domains/*.py` helpers (`tr()`, `error_message()`, `tool_display_name()`) |
| `dashboard/src/` | React app: `api/` → `pages/` → `components/`, `hooks/`, `context/`, `locales/` |

**Dependency injection:** routers get `server: OctopServer = Depends(get_server)`; every repo is reached through `server.services` (`SharedServices` from `infra/db/services.py`). Never import a repo at module level outside `SharedServices` / `RepoBundle`.

**Database:** SQLite (WAL) or PostgreSQL, one shared schema. Migrations are numbered pairs `src/octop/infra/db/migrations/00N_desc.sql` + `00N_desc.pg.sql`; the latest pair is **`029_product_library_base_images`**, and it is the **current unreleased** pair (on `develop`, no `v*` production tag contains it) — so further schema work folds into `029` rather than opening `030` until `029` ships. The version assertion in `tests/unit/db/test_db_pool.py` compares against `MAX_SCHEMA_VERSION`, which is derived from the migrations directory (no manual bump — add the migration pair and the assertion follows). Resource tables use an integer surrogate `id` PK plus a public string `{entity}_id` (ULID) that APIs and child FKs use.

**Agent scope:** most agent routes nest under `/api/agents/{agent_id}/…`; a few legacy ones (MBTI) still use the `X-Octop-Agent-Id` header. Always load the agent row and check ownership via `_assert_agent_owner(row, user)` (admin bypass).

**Workspace file I/O** goes exclusively through `HarnessAgent.workspace` (`BackendWorkspace` from octop-harness) with workspace-relative paths — never `Path.write_text` under `~/.octop/agents/<id>/`, never `agent.backend` directly, never branch on backend type in Octop.

## Conventions that are easy to get wrong

- **i18n** — any user-facing string produced by the *server* comes from `src/octop/i18n/*.json` (locales `zh` + `en`, `en` is the fallback), never hard-coded English in `infra/`. `ErrorCode` values map to `errors.<CODE>`; the dashboard mirrors them under `apiErrors.*` and `tests/unit/i18n/` enforces key parity on both sides.
- **Timezone** — all user-facing datetimes and cron defaults use `config.json → default_timezone` (`OCTOP_DEFAULT_TIMEZONE` overrides), not the browser's zone. Dashboard reads it via `GET /api/settings/timezone` and formats with `formatServerDateTime` / `formatMessageTime(..., timeZone)`. Never call bare `toLocaleString()` for a timestamp a user sees.
- **Paths** — `.` (workspace dir) and `/` (backend root) are distinct inside `BackendWorkspace`; HTTP adapters normalize dashboard paths via `workspace_api_path()`.
- **Slash commands** — routed in `infra/gateway/slash/dispatcher.py`, implemented in `slash/handlers/`, catalogued in `slash/catalog.py`; replies are localized through `octop.i18n.domains.slash`.
- **Async** — no blocking I/O in async functions; use `run_in_executor`.
- **Cross-platform** — CI runs Linux *and* Windows. Never hard-code POSIX paths in assertions; use `tmp_path` / `pathlib.Path` equality, `tests.support.fakes.fake_bin_path()`, and `pytest.mark.skipif(os.name != "posix")` for POSIX-only behavior.
- **依赖锁文件** — 仓库里的 `uv.lock` 保持**公网 PyPI 形态**；索引源由 `UV_INDEX_URL` 决定，**不写进 `pyproject.toml`**（项目级 `[tool.uv] index-url` 会压过用户级 `~/.config/uv/uv.toml`，改了像没改）。`make` 门禁走的是 `uv run`（**不带 `--frozen`**——它在 lock 与 pyproject 失配时会静默跳过新依赖，测试拿旧环境跑，**假绿**），所以**每次跑门禁都会把 lock 改写成当前索引源**（几千行 diff 全是主机名），靠 pre-commit 里的 `make restore-lock` 兜底。**加依赖的正确姿势**：`UV_INDEX_URL=https://pypi.org/simple uv lock`；若暂存的 lock 带非公网索引源，`make restore-lock` 会**拦下提交**并给出这条命令。
- **提交前** — 通用纪律见全局 `~/.claude/CLAUDE.md`「提交纪律」一节：逐行看 `git status --short`、只 add 明确改过的文件（**不要 `git add -A`**，门禁跑完留下的 lock 污染会被顺手带走）。

## Also in this repo (not covered by AGENTS.md)

| Path | What it is |
|---|---|
| `docs/deployment-boundary.md` | **Frontend/backend deployment boundary** — which env builds, artifact handoff, if-then decision table. Authoritative; read before any build/deploy. |
| `docs/architecture.md` | Human-readable overview of the process model and runtime tree (AGENTS.md is the agent-facing twin) |
| `docs/api.md`, `docs/cli.md`, `docs/adr/`, `docs/*.md` | Human API/CLI reference, ADRs, per-feature guides (LDAP, ACP, bridge, connectors, personas, teams) |
| `docs/eval/README.md` | **Eval spec** — L0–L4 layers, task-set format, judging rules, CI wiring; the normative companion to `AGENTS.md` §12 |
| `docs/backlog.md` | **Engineering backlog** — where a to-do that the agent can execute lives (P1 = unattended night-batch work); entry format, acceptance commands, stop conditions |
| `plugins/` | Example plugin packages (`demo-toolkit`, `bilibili-anime`, `server-status`, …) — plugin authoring reference |
| `desktop/` | Electron desktop client shell + portable/green packaging (distinct from `infra/desktop/`, which is remote-screen streaming). `desktop/sso-host/` holds the **Go/Wails WebView2 auth host** for WeChat quick login (see `docs/wechat-webview2-sso-bridge.md`) |
| `fnos/` | fnOS (飞牛) `.fpk` packaging and install scripts |
| `scripts/` | Install scripts, CI helpers, release link generation, **plus the ops/self-test tooling that used to live in `utils/`** (green-package build entry, `nightly/` cron jobs, `release_preflight.py`) — see `scripts/README-ops.md` |
| `remotion/` | Remotion video renderer sources; the wheel force-includes them as `octop/infra/product_library/render_template/` (see `pyproject.toml` `[tool.hatch.build.targets.wheel.force-include]`) |
| `bootstrap/` | Lightweight GUI download bootstrapper (`Octop-Bootstrap.cmd/.ps1`, `bootstrap.sh`) — no Python runtime bundled |
| `skills/remotion-video/` | Bundled skill that turns assets into `script.json` for local Remotion rendering |
| `.cursor/skills/publish/SKILL.md` | Agent-facing release/publish flow — read it before tagging or publishing |
| `.githooks/pre-commit` | Local commit gate: `make format` + `lint` + `typecheck` + `test-smoke` + `restore-lock`（**还原必须在刷新暂存区之前**，失败即中止提交）；dashboard build only when `dashboard/` changed. Only root `README*.md`-only commits skip the code checks — a `docs/**`-only commit **still runs** the full backend gate (bypass: `SKIP_PRECOMMIT=1`, emergencies only)。**刷新暂存区（re-stage）必须是最后一步**——排在 prettier 之前的话，prettier 的改写只落在工作区、进不了索引，HEAD 永远不是 prettier-clean 的 |
| `src/octop/dashboard/` | **Build artifact** — edit `dashboard/` and rebuild, never this directory |

## 媒体模型切换与对话式出片 MVP（2026-12-27 定稿）

当前迭代的 MVP 范围与硬约束见 `AGENTS.md` §13、`docs/PRD.md` §3.2.5、`docs/capsule-conversation-implementation.md` §16。动手前先读这三处，不得超出视频四项范围（T0 下载通路与字节安全、后台下发 `video` 参数经进程 env 透传、`capsule_params.video_engine` 跟随后台下发值、单模型校验 + H3 V2 占位路由；图片模式见下段，为叠加项）。参数不得落 `.env`/环境参数文件，桌面不得硬编码占位默认值与 V2 路径；不做多模型允许列表、新管理接口/UI、计费、D1/D2-lite/D3b、影棚或 `octop_blender` 改动。

**文生图图片模式（T-009，2026-12-28 追加，§16.5）**：`Draft.mode: "video" | "image"`（缺省按视频兼容旧项目）；图片模式只规划 1–4 个 `still` 提示词、不强制视频镜头、不校验视频时长；生产只走 `POST /api/llm/media/images/generations`（经 `imageRelay`，请求体按后台 `MediaCallMeta` 注入 `task_id`/`call_id`），不调 `produce_video`、不出 MP4、只要求 `imageEnabled`；预览与导出经 `octop://app/video/creation-image/<capability>` 能力令牌（不向渲染进程暴露路径）。自动识别确定性（视频关键词优先），且不得改变已有项目的模式。同样不做新管理接口/UI、打包版预算解锁、计费 hold/settle、异步任务库或影棚改动。

## Where to look first

- How is a message processed → `infra/gateway/processor.py`
- How agents start/stop → `infra/agents/manager.py`
- How cron works → `infra/cron/manager.py`, `infra/cron/job.py`
- Auth → `api/deps.py`, `api/middleware/jwt_auth.py`, `api/routers/auth.py`
- DB tables → `src/octop/infra/db/migrations/` + `src/octop/infra/db/repos/`
- Tests & fixtures → `tests/support/` (`fakes`, `auth`, `http`, `scenarios`, `app`), `tests/unit/{db,cron,gateway,agents,api,cli}/`
