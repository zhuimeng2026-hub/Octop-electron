<#
.SYNOPSIS
    Start Octop Desktop with automatic Electron shell rebuild and restart.

.DESCRIPTION
    Dashboard source uses Vite HMR; Electron main/preload/shared/shell-renderer
    source changes are watched by desktop/src/scripts/dev-watch.mjs and applied
    after an automatic shell build and app restart. Development uses the
    configured external backend and does not start local Python.

    Usage from any working directory:
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1
      .\utils\dev-hot.cmd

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

$node = $null
$nodeVersion = $null
$candidates = @(Get-Command node -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
$candidates += @(Get-ChildItem "C:\Users\huawei\.workbuddy\binaries\node\versions\*\node.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | ForEach-Object { $_.FullName })
$candidates += Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe"
foreach ($candidate in $candidates) {
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    try {
        $version = (& $candidate --version 2>$null | Select-Object -First 1) -replace '^v', ''
        if ($version -match '^\d+\.\d+\.\d+$' -and [version]$version -ge [version]'22.6.0') {
            $node = $candidate
            $nodeVersion = $version
            break
        }
    }
    catch { }
}
if (-not $node) { Fail "Node.js 22.6+ is required; install the desktop toolchain first." }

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
$env:OCTOP_PORTABLE_DIR = $portableDir
$env:OCTOP_DASHBOARD_DIR = Join-Path $repo "src\octop\dashboard"
$env:OCTOP_DASHBOARD_DEV = "1"
$env:OCTOP_DASHBOARD_SOURCE = $dashboardDir
$env:OCTOP_DASHBOARD_DEV_PORT = [string]$Port
$env:OCTOP_LOG_DIR = Join-Path $repo "logs"
if (-not $env:OCTOP_DESKTOP_BACKEND_URL) { $env:OCTOP_DESKTOP_BACKEND_URL = "https://ocbot.aixifs.com/videogen" }
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:OCTOP_DESKTOP_URL -ErrorAction SilentlyContinue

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
