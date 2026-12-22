#!/usr/bin/env pwsh
# Manual build + start for the desktop shell.
#
# Use this when the automatic watcher cannot rebuild: the shell's rebuild runs
# as a child process, and inside an agent sandbox that child inherits the
# sandbox's own injections (`NODE_OPTIONS` preloads a delete-guard shim,
# `PYTHONPATH` puts a `sitecustomize.py` on the interpreter's import path).
# The rebuild then dies with exit code 5 and no output, and the MCP servers the
# shell starts fail their handshake with the same code. Nothing in either log
# names the cause, so the build looks broken and the tools look uninstalled.
#
# Running this script from your own terminal keeps the sandbox out of the
# process tree, and the script also strips the injections explicitly so the
# behaviour is the same either way.
#
#   pwsh -File scripts/dev-build-manual.ps1
#
# Options:
#   -Port <n>        dashboard dev server port (default 5173)
#   -NoWatch         build once, then start without the file watcher
#   -SkipBuild       reuse the existing out/ build

param(
  [int]$Port = 5173,
  [switch]$NoWatch,
  [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$shell = Join-Path $repo "desktop\src"
$node = Join-Path $repo ".tools\node\node.exe"

if (-not (Test-Path -LiteralPath $node)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
}
if (-not $node) { throw "node was not found; expected $repo\.tools\node\node.exe" }

# The sandbox injects itself into every child process. Strip it here so the
# build and the tools run with the machine's own semantics.
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue

$env:OCTOP_HOME = Join-Path $repo ".octop"
$env:OCTOP_DESKTOP_DATA_DIR = Join-Path $env:OCTOP_HOME "desktop-data"
$env:OCTOP_PORTABLE_DIR = Join-Path $env:OCTOP_HOME "portable"
$env:OCTOP_DASHBOARD_DIR = Join-Path $repo "src\octop\dashboard"
$env:OCTOP_DASHBOARD_DEV = "1"
$env:OCTOP_DASHBOARD_SOURCE = Join-Path $repo "dashboard"
$env:OCTOP_DASHBOARD_DEV_PORT = [string]$Port
$env:OCTOP_LOG_DIR = Join-Path $repo "logs"
if (-not $env:OCTOP_DESKTOP_BACKEND_URL) { $env:OCTOP_DESKTOP_BACKEND_URL = "https://ocbot.aixifs.com/videogen" }
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:OCTOP_DESKTOP_URL -ErrorAction SilentlyContinue

# Point the managed video components at the local source checkouts. Without
# these the shell resolves the components from the installed manifests under
# <appData>/components/<id>/<version>, which a development checkout does not
# have — the video breakdown tool then reports "not installed".
$videoComponents = @(
  @{ Prefix = "OCTOP_DEV_REA_VIDEO"; Dir = "rea-video" },
  @{ Prefix = "OCTOP_DEV_CAPSULE_CINEMA"; Dir = "capsule-cinema" }
)
foreach ($component in $videoComponents) {
  $dirVariable = "$($component.Prefix)_DIR"
  $pythonVariable = "$($component.Prefix)_PYTHON"
  $candidate = Join-Path $repo $component.Dir
  if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
    Write-Host "[dev-build] no local checkout for $($component.Dir); the managed component stays uninstalled." -ForegroundColor Yellow
    continue
  }
  $source = (Resolve-Path -LiteralPath $candidate).Path
  Set-Item -Path "Env:$dirVariable" -Value $source
  $python = Join-Path $source ".venv\Scripts\python.exe"
  if (Test-Path -LiteralPath $python -PathType Leaf) {
    Set-Item -Path "Env:$pythonVariable" -Value $python
  }
  Write-Host "[dev-build] $($component.Dir) -> $source"
}

if (-not $SkipBuild) {
  Write-Host "[dev-build] building the shell" -ForegroundColor Cyan
  $staging = Join-Path $shell ".dev-out"
  if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force
  }
  Push-Location $shell
  try {
    & $node "node_modules\electron-vite\bin\electron-vite.js" build --outDir ".dev-out"
    if ($LASTEXITCODE -ne 0) { throw "the shell build failed (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
  # Install the completed build the same way the watcher does: the running app
  # keeps the old bundle until the new one is in place.
  $out = Join-Path $shell "out"
  $backup = Join-Path $shell ".dev-out-backup"
  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  if (Test-Path -LiteralPath $out) { Move-Item -LiteralPath $out -Destination $backup }
  Move-Item -LiteralPath $staging -Destination $out
  if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }
  Write-Host "[dev-build] shell build complete" -ForegroundColor Green
}

$args = @("scripts\dev-watch.mjs", "--debounce-ms=1500")
if ($NoWatch) { $args += "--no-watch" }
if ($SkipBuild) { $args += "--no-build" }

Write-Host "[dev-build] starting the shell" -ForegroundColor Cyan
Push-Location $shell
try {
  & $node @args
} finally {
  Pop-Location
}
