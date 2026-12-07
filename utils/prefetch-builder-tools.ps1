<#
.SYNOPSIS
    Prefetch electron-builder's Windows toolchain (winCodeSign) into the local cache.

.DESCRIPTION
    electron-builder 26.x downloads its toolchain on demand (winCodeSign-2.6.0.7z
    ships rcedit.exe, used to rewrite the exe's version info and icon). It pulls
    that file from ELECTRON_BUILDER_BINARIES_MIRROR first, but the domestic
    mirror does NOT carry winCodeSign-2.6.0.7z (cdn.npmmirror.com answers 404),
    so the request hangs until the 600s timeout and the build dies with a
    misleading "Timeout awaiting 'request'".

    This script downloads the toolchain straight from the GitHub release,
    verifies its SHA256, and drops it into electron-builder's cache directory
    (.tools\electron-builder-cache). Once cached, electron-builder
    never touches the network for it.

    Usage (repo root):
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\prefetch-builder-tools.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\prefetch-builder-tools.ps1 -Force
#>
[CmdletBinding()]
param(
    [switch]$Force  # re-download even when the cache already holds a valid copy
)

$ErrorActionPreference = "Stop"
# 脚本在 utils\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path
$toolsRoot = Join-Path $repo ".tools"
$cacheRoot = Join-Path $toolsRoot "electron-builder-cache"
$tempRoot = Join-Path $toolsRoot "tmp"
New-Item -ItemType Directory -Path $cacheRoot, $tempRoot -Force | Out-Null
$env:TEMP = $tempRoot
$env:TMP = $tempRoot

function Info([string]$m) { Write-Host "[tools] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[tools] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Warn([string]$m) { Write-Host "[tools] WARN: " -ForegroundColor Yellow -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[tools] ERROR: $m" -ForegroundColor Red; exit 1 }

# Toolchain manifest: release directory -> file name + expected SHA256.
# winCodeSign provides rcedit.exe, which electron-builder uses to write the
# exe's version info and icon.
$tools = @(
    @{
        Release = "winCodeSign-2.6.0"
        File    = "winCodeSign-2.6.0.7z"
        Sha256  = "cdaec7154dda7cc31f88d886e2489379a0625a737d610b5ae7f62a12f16743a4"
    }
)

foreach ($tool in $tools) {
    $release = $tool.Release
    $fileName = $tool.File
    $sha = $tool.Sha256

    $dir = Join-Path $cacheRoot $release
    $file = Join-Path $dir $fileName

    if ((Test-Path -LiteralPath $file) -and -not $Force) {
        $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower()
        if ($actual -eq $sha.ToLower()) {
            Good "already cached: $release (skip download)"
            continue
        }
        Warn "$fileName checksum mismatch, re-downloading"
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }

    # The official electron-builder release. The domestic mirror lacks this
    # exact version, so the only reliable source is GitHub.
    $url = "https://github.com/electron-userland/electron-builder-binaries/releases/download/$release/$fileName"

    Info "downloading $release / $fileName ..."
    New-Item -ItemType Directory -Path $dir -Force | Out-Null

    $tmp = Join-Path $tempRoot "$fileName.download"
    try {
        # $ProgressPreference = "SilentlyContinue" keeps Invoke-WebRequest from
        # printing a progress bar per chunk (tens of thousands of lines).
        $ProgressPreference = "SilentlyContinue"
        Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 600
    }
    catch {
        Fail "download failed: $url`n$($_.Exception.Message)"
    }

    $actual = (Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $sha.ToLower()) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        Fail "SHA256 mismatch: expected $($sha.ToLower()), got $actual"
    }

    Move-Item -LiteralPath $tmp -Destination $file -Force
    Good "cached: $release ($([math]::Round((Get-Item -LiteralPath $file).Length / 1MB, 1)) MB)"
}

Good "electron-builder toolchain ready"
