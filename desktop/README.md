# Octop desktop (Electron)

All desktop-client code lives here. This is **not** `src/octop/infra/control/desktop`
(remote desktop streaming).

The shell is **Electron + TypeScript** (`desktop/src/main`, `desktop/src/preload`,
`desktop/src/shared`) and packaging goes through `electron-builder`. The previous
Wails v3 Go shell has been removed from the tree — there is no `go.mod`, no
`Taskfile.yml` and no Go source under `desktop/src/`. The migration record lives in
[ADR 004](../docs/adr/004-electron-shell-adoption.md) and
[the Electron-only plan](../docs/electron-only-desktop.md).

| Path | Role |
|------|------|
| [`portable/`](portable/) | Green zip packaging (was `scripts/green/`) |
| [`src/`](src/) | Electron shell: `main/` + `preload/` + `shared/` + shell pages |
| [`src/resources/`](src/resources/) | Icons and DMG art read by `electron-builder` |
| [`package-release.sh`](package-release.sh) | Native end-to-end portable + Electron release build |

## Data directory

Same as the Octop CLI/server default:

- `OCTOP_HOME` → `~/.octop` (or the existing `OCTOP_HOME` env)
- Green runtime extract → `~/.octop/portable/`
- Shell prefs → `~/.octop/desktop-settings.json`

## Toolchain

`desktop/src` pins its own toolchain (see [`src/mise.toml`](src/mise.toml)):
**Node 24** and **pnpm 12.15.0**, matching `packageManager` in
[`src/package.json`](src/package.json). The repo root's Node 20 pin is for the
Dashboard, the Docker build and the Python release path — `node --test` needs
Node ≥ 22.6 for type stripping, so the shell is the one place that raises it.

```bash
cd desktop/src
pnpm install --frozen-lockfile
pnpm run typecheck     # tsc --noEmit
pnpm run test          # node --test over main/ preload/ shared/ renderer/ scripts/
pnpm run dev           # auto-rebuild/restart shell; Dashboard uses Vite HMR
pnpm run build         # electron-vite build → out/
```

## Build green zip

From repo root:

```bash
make -f desktop/portable/Makefile green
```

CI: `.github/workflows/octop-desktop.yml` builds native platform/arch variants.
`v*` tags and `workflow_dispatch` (platforms=`all`) run all six; pull requests
that touch `desktop/` build `darwin-*` and `windows-*` (amd64 + arm64). Each job
first creates the green zip and then packages the matching Electron application.

## Build a complete desktop release

Run the release script on the matching native host. It builds the Dashboard,
stages the portable runtime (or skips it for the thin Windows client) and lets
`electron-builder` produce the native installer:

```bash
desktop/package-release.sh
# Reuse an existing desktop/portable/release/Octop-portable-<plat>-<version>.zip:
desktop/package-release.sh darwin-arm64 --reuse-portable
# Force a full/local Windows build when required:
OCTOP_DESKTOP_DEFAULT_SERVER_URL='' desktop/package-release.sh windows-amd64
```

Electron packaging requires a native runner, so all six variants are produced by
the CI matrix on macOS, Linux, and Windows runners rather than cross-compiled
locally. Remote Windows releases use a thin client: no embedded Python backend
and no video runtime. Video creation uses a separate, manually installed
**Octop 视频制作组件** package under `%LOCALAPPDATA%\Octop\video-runtime`; users do
not install Node or run npm individually. The client detects missing components
and provides installation guidance and a local render verification. See
[manual component setup](../docs/archive/desktop-auto-video-2026-10/manual-components.md).

Video components are installed by the shell itself: the runtime downloader
(`desktop/src/main/video/download.ts` and `desktop/src/main/runtime/`) fetches
the parts named by the baked `VIDEO_COMPONENTS_URL` / `RUNTIME_MANIFEST_URL`
manifests, verifies their SHA-256 and unpacks them into the `video-runtime/`
directory next to the executable.

## Environment variables

The shell bakes its endpoints in at build time; a runtime env var overrides each
one for debugging.

| Variable | Bakes | Meaning |
|---|---|---|
| `OCTOP_DESKTOP_BACKEND_URL` | `BACKEND_URL` | External backend for API/WS. Default `https://ocbot.aixifs.com/videogen`. |
| `OCTOP_DESKTOP_VIDEO_COMPONENTS_URL` | `VIDEO_COMPONENTS_URL` | Comma-separated video-component manifests (dual scheme on purpose: `dw.mengxa.com` nodes disagree on TLS). |
| `OCTOP_DESKTOP_RUNTIME_MANIFEST_URL` | `RUNTIME_MANIFEST_URL` | Runtime shard manifest (or base URL). |
| `OCTOP_DESKTOP_URL` | `REMOTE_DASHBOARD_URL` | Remote Dashboard for the frozen thin shell. |
| `OCTOP_DESKTOP_VIDEO_RUNTIME` | — | Runtime override: point the shell at an existing `video-runtime/`. |

The shell never starts a local Python backend (PRD §4.1 S7). Without a backend
address it reports the error and stops rather than falling back to `127.0.0.1`.

## Developer mode (remote backend, local UI)

For automatic Electron shell rebuild/restart after source saves, see the
[desktop development hot-reload plan](../docs/desktop-development-hot-reload.md).

`pnpm run dev` runs the local Dashboard from Vite and points the shell at an
external backend, so a frontend edit is visible immediately while auth, API and
WebSocket traffic all go to the real service.

| Entry | UI from | API from |
|---|---|---|
| `desktop/package-dev-remote.sh` (macOS / Linux / Git Bash) | local Dashboard (Vite HMR) | remote backend (Vite proxy) |
| `desktop/package-dev-remote.ps1` (Windows) | same | same |
| `… --direct` / `-Direct` | remote backend | remote backend |
| `desktop/start-desktop.bat` | remote backend | remote backend (reads `OCTOP_DESKTOP_URL`) |

```powershell
# Windows: local frontend hot reload + remote backend API
powershell -File desktop/package-dev-remote.ps1

# Windows: point at a backend you started yourself
powershell -File desktop/package-dev-remote.ps1 -Remote http://127.0.0.1:8088
```

```bash
# macOS / Linux
desktop/package-dev-remote.sh
desktop/package-dev-remote.sh --direct
```

The scripts split the remote URL into origin and sub-path, start the Dashboard
Vite dev server (`BASE_URL=<subpath>`, `VITE_API_TARGET=<origin>`), wait for
`/videogen/api/health`, then run Electron with `OCTOP_DESKTOP_URL=<dev server>`.
The proxy passes the sub-path through untouched: `/videogen/api/…` →
`https://ocbot.aixifs.com/videogen/api/…`, keeping `X-Forwarded-Proto` /
`X-Forwarded-Host` — the SSO callback domain must match the registered one.

| Variable | Meaning |
|---|---|
| `OCTOP_DESKTOP_URL` | Address the shell loads in developer mode (required there) |
| `OCTOP_DESKTOP_DEV` | `1` also turns on the Chromium devtools pane |
| `OCTOP_DEV_REMOTE_URL` | Script-side: the remote backend address |
| `OCTOP_DEV_VITE_PORT` | Script-side: local Dashboard dev-server port |

Product requirements and acceptance: [PRD §4.2](../docs/PRD.md).

## Chat attachments: dropped files

A sandboxed renderer cannot read a path out of a drop, so the shell owns the
pipe (`desktop/src/main/drop/`):

1. A dom-ready script (`DROP_REPORT_SCRIPT`) cancels the navigation and reports
   the dropped absolute paths to the main process.
2. The main process expands directories (cap: 500 files), stores one batch and
   mints an unguessable `octop://app/drop/<token>/<index>` URL per file.
3. It dispatches `octop:desktop-file-drop`, which
   `dashboard/src/pages/Chat/hooks/useChatAttachments.ts` already listens for,
   so the page fetches the URLs and treats them as ordinary `File` objects.

Tokens live 2 minutes; the protocol handler serves the bytes and never exposes a
path. `desktop/src/main/drop/*.test.ts` covers expansion, the cap, token
resolution and the dispatched payload.

## Icons

`desktop/src/resources/` holds one icon per target; `electron-builder` reads
them through `extraResources` and `directories.buildResources`.

| File | Used for | Rule |
|------|----------|------|
| `src/resources/icon.png` | Linux window/tray + `extraResources` | Full-bleed 512×512 artwork |
| `src/resources/icon.ico` | Windows bundle and tray | Generated from the PNG |
| `src/resources/icon.icns` | macOS bundle (`mac.icon`) | 1024×1024 canvas, artwork 824×824 centred |

macOS sizes the Dock icon from the bundle's `icns` only, and the Dock follows
Apple's 824/1024 grid, so the padding has to live in the artwork: a full-bleed
tile renders about 24% larger than every other app in the Dock. Tray icon
candidates and the Windows shell-icon fallback live in
`src/main/windows/tray.ts`.
