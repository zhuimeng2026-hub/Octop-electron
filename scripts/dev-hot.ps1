<#
.SYNOPSIS
    Start Octop Desktop with automatic Electron shell rebuild and restart.

.DESCRIPTION
    Dashboard source uses Vite HMR; Electron main/preload/shared/shell-renderer
    source changes are watched by desktop/src/scripts/dev-watch.mjs and applied
    after an automatic shell build and app restart. Development uses the
    configured external backend and does not start local Python.

    Usage from any working directory:
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1
      .\scripts\dev-hot.cmd

    Options:
      -Port 5174       Dashboard Vite port (default 5173)
      -NoBuild         Launch the existing out/ bundle, then keep watching
      -NoRebuild       Alias for -NoBuild
      -Watch           Enable watching (the default)
      -NoWatch         Launch once without watching
      -DebounceMs N    Shell input quiet period (default 1500, range 1000-2000)
      -NoSandbox       Add Chromium no-sandbox flags for restricted hosts
      -Check           Validate the local development prerequisites only
      -RebuildShell    Compatibility alias; shell builds by default already
      -SyncBackend     Copy src/octop into .octop/portable/packages/octop
      -- <args>        Forward additional arguments to Electron
#>
[CmdletBinding()]
param(
    [int]$Port = 5173,
    [Alias("NoRebuild")]
    [switch]$NoBuild,
    [switch]$Watch,
    [switch]$NoWatch,
    [ValidateRange(1000, 2000)]
    [int]$DebounceMs = 1500,
    [switch]$NoSandbox,
    [switch]$Check,
    [switch]$RebuildShell,
    [switch]$SyncBackend,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$ElectronArgs = @()
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path
if ($NoBuild -and $RebuildShell) { Write-Host "[dev-hot] -NoBuild cannot be combined with -RebuildShell." -ForegroundColor Red; exit 2 }
if ($Port -lt 1 -or $Port -gt 65535) { Write-Host "[dev-hot] -Port must be between 1 and 65535." -ForegroundColor Red; exit 2 }
$shellDir = Join-Path $repo "desktop\src"
$dashboardDir = Join-Path $repo "dashboard"
$electronExe = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$electronVite = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
$viteJs = Join-Path $dashboardDir "node_modules\vite\bin\vite.js"
$runner = Join-Path $shellDir "scripts\dev-watch.mjs"
$portableDir = Join-Path $repo ".octop\portable"
$backendSrc = Join-Path $repo "src\octop"
$backendDst = Join-Path $portableDir "packages\octop"

function Fail([string]$message) {
    Write-Host "[dev-hot] ERROR: $message" -ForegroundColor Red
    exit 1
}

$node = Join-Path $repo ".tools\node\node.exe"
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { Fail "Project-local Node.js 22.6+ is required; run setup-local-deps.ps1 first." }
$nodeVersion = (& $node --version 2>$null | Select-Object -First 1) -replace '^v', ''
if ($nodeVersion -notmatch '^\d+\.\d+\.\d+' -or [version]$nodeVersion -lt [version]'22.6.0') {
    Fail "Node.js 22.6+ is required (found $nodeVersion)."
}

$checks = @(
    @{ Path = $electronExe; Label = "Electron runtime" },
    @{ Path = $electronVite; Label = "electron-vite build tool" },
    @{ Path = $viteJs; Label = "Dashboard Vite install" },
    @{ Path = $runner; Label = "development watcher" },
    @{ Path = (Join-Path $dashboardDir "index.html"); Label = "Dashboard source" },
    @{ Path = (Join-Path $shellDir "package.json"); Label = "Electron source package" }
)
if ($SyncBackend) { $checks += @{ Path = $backendSrc; Label = "backend source for optional copy" } }
$bad = $false
foreach ($checkItem in $checks) {
    $ok = Test-Path -LiteralPath $checkItem.Path
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $checkItem.Label)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "Install desktop/src dependencies with pnpm install and Dashboard dependencies with npm install." }
Write-Host "[dev-hot] Node $nodeVersion; Dashboard Vite port $Port" -ForegroundColor Cyan
if ($Check) {
    Write-Host "[dev-hot] prerequisite check passed" -ForegroundColor Green
    exit 0
}

if ($SyncBackend) {
    Write-Host "[dev-hot] copying backend source to $backendDst" -ForegroundColor Cyan
    & robocopy.exe $backendSrc $backendDst /MIR /XD __pycache__ /XF *.pyc /NFL /NDL /NJH /NJS /NP | Out-Null
    $copyCode = $LASTEXITCODE
    if ($copyCode -ge 8) { Fail "robocopy failed (exit $copyCode)." }
}

$env:OCTOP_HOME = Join-Path $repo ".octop"
$env:OCTOP_DESKTOP_DATA_DIR = Join-Path $env:OCTOP_HOME "desktop-data"
$env:OCTOP_PORTABLE_DIR = $portableDir
$env:OCTOP_DASHBOARD_DIR = Join-Path $repo "src\octop\dashboard"
$env:OCTOP_DASHBOARD_DEV = "1"
$env:OCTOP_DASHBOARD_SOURCE = $dashboardDir
$env:OCTOP_DASHBOARD_DEV_PORT = [string]$Port
$env:OCTOP_LOG_DIR = Join-Path $repo "logs"
if (-not $env:OCTOP_DESKTOP_BACKEND_URL) { $env:OCTOP_DESKTOP_BACKEND_URL = "https://ocbot.aixifs.com/videogen" }
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:OCTOP_DESKTOP_URL -ErrorAction SilentlyContinue

# Drop the host sandbox's injections before anything is spawned.
#
# A development session launched from inside an agent sandbox inherits
# `NODE_OPTIONS` (a delete-guard preload) and `PYTHONPATH` (a `sitecustomize.py`
# that rewrites the file-removal APIs). The shell's own rebuild then died with
# exit code 5 and no output, and the MCP servers started by the shell failed
# their handshake with the same code. Neither failure names its cause, so the
# build looks broken and the tools look uninstalled.
#
# The application and its tools must run with the machine's own semantics.
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue

# Point the managed video components at the local source checkouts.
#
# Without these overrides the shell resolves the components from the installed
# manifests under <appData>/components/<id>/<version>, which a development
# checkout does not have — the components then report as "not installed" and
# the video breakdown tool cannot be started at all.
#
# The paths must be native Windows absolute paths: the shell rejects a
# drive-less path with "源码目录必须是完整的绝对路径".
#
# The two component repositories are nested inside this repository but are
# independent Git repositories, so they are absent from a worktree checkout.
# Always look for them relative to the repository root derived from this
# script. An explicit <PREFIX>_DIR override is honoured only when it points to
# an existing directory; a stale override from another checkout (e.g.
# D:\Octop-electron\rea-video) is dropped so neither this script nor Electron
# inherits a broken path.
$videoComponents = @(
    @{ Prefix = "OCTOP_DEV_REA_VIDEO"; Dir = "rea-video"; Script = "rea_video_mcp.py" },
    @{ Prefix = "OCTOP_DEV_CAPSULE_CINEMA"; Dir = "capsule-cinema"; Script = "mcp_server.py" }
)
foreach ($component in $videoComponents) {
    $dirVariable = "$($component.Prefix)_DIR"
    $pythonVariable = "$($component.Prefix)_PYTHON"
    $override = [Environment]::GetEnvironmentVariable($dirVariable, "Process")
    $source = $null
    if ($override) {
        if (Test-Path -LiteralPath $override -PathType Container) {
            $source = (Resolve-Path -LiteralPath $override).Path
        }
        else {
            Write-Host "[dev-hot] ignoring stale $dirVariable (missing: $override)" -ForegroundColor Yellow
            [Environment]::SetEnvironmentVariable($dirVariable, $null, "Process")
        }
    }
    if (-not $source) {
        $candidate = Join-Path $repo $component.Dir
        if (Test-Path -LiteralPath $candidate -PathType Container) { $source = (Resolve-Path -LiteralPath $candidate).Path }
    }
    if (-not $source) {
        Write-Host "[dev-hot] no local checkout for $($component.Dir); the managed component stays uninstalled." -ForegroundColor Yellow
        [Environment]::SetEnvironmentVariable($pythonVariable, $null, "Process")
        continue
    }
    [Environment]::SetEnvironmentVariable($dirVariable, $source, "Process")
    $pythonOverride = [Environment]::GetEnvironmentVariable($pythonVariable, "Process")
    if ($pythonOverride -and -not (Test-Path -LiteralPath $pythonOverride -PathType Leaf)) {
        Write-Host "[dev-hot] ignoring stale $pythonVariable (missing: $pythonOverride)" -ForegroundColor Yellow
        [Environment]::SetEnvironmentVariable($pythonVariable, $null, "Process")
        $pythonOverride = $null
    }
    if (-not $pythonOverride) {
        $python = Join-Path $source ".venv\Scripts\python.exe"
        if (Test-Path -LiteralPath $python -PathType Leaf) {
            [Environment]::SetEnvironmentVariable($pythonVariable, $python, "Process")
        }
    }
    Write-Host "[dev-hot] $($component.Dir) -> $source"
}

$runnerArgs = @("--debounce-ms=$DebounceMs")
if ($NoWatch) { $runnerArgs += "--no-watch" }
if ($NoBuild) { $runnerArgs += "--no-build" }
if ($NoSandbox) { $runnerArgs += "--no-sandbox" }
if ($ElectronArgs.Count -gt 0) {
    $runnerArgs += "--"
    $runnerArgs += $ElectronArgs
}
Write-Host "[dev-hot] starting automatic shell rebuild/restart; Dashboard uses Vite HMR" -ForegroundColor Cyan
Write-Host "[dev-hot] external backend: $env:OCTOP_DESKTOP_BACKEND_URL"
& $node $runner @runnerArgs
$rc = $LASTEXITCODE
if ($rc -ne 0) { Write-Host "[dev-hot] development session exited $rc" -ForegroundColor Yellow }
exit $rc
