<#
.SYNOPSIS
    Prefetch electron-builder's Windows toolchain into the project-local cache.

.DESCRIPTION
    electron-builder 26.x downloads its toolchain on demand:
      - winCodeSign-2.6.0.7z     rcedit.exe (exe version info / icon)
      - nsis-3.0.4.1.7z          makensis.exe (portable 单文件 exe 必需)
      - nsis-resources-3.4.1.7z  NSIS 资源
    The domestic mirror does NOT carry these (cdn.npmmirror.com answers 404),
    so the request hangs until the 600s timeout and the build dies with a
    misleading "Timeout awaiting 'request'".

    This script downloads the toolchain straight from the GitHub release,
    verifies its SHA256, and drops it into electron-builder's cache directory
    (.tools\electron-builder-cache). Once cached, electron-builder
    never touches the network for it.

    Usage (repo root):
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prefetch-builder-tools.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\prefetch-builder-tools.ps1 -Force
#>
[CmdletBinding()]
param(
    [switch]$Force  # re-download even when the cache already holds a valid copy
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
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
# winCodeSign provides rcedit.exe; the two NSIS bundles are required only by
# the portable target, but prefetching them keeps -Target exe/both offline-safe.
# GlobalCache lets a machine that already built a portable exe seed the project
# cache without hitting GitHub again (same SHA256 gate applies).
$globalCacheRoot = Join-Path $env:LOCALAPPDATA "electron-builder\Cache"
$tools = @(
    @{
        Release     = "winCodeSign-2.6.0"
        File        = "winCodeSign-2.6.0.7z"
        Sha256      = "cdaec7154dda7cc31f88d886e2489379a0625a737d610b5ae7f62a12f16743a4"
        GlobalCache = "winCodeSign-2.6.0\winCodeSign-2.6.0.7z"
    },
    @{
        Release     = "nsis-3.0.4.1"
        File        = "nsis-3.0.4.1.7z"
        Sha256      = "9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa"
        GlobalCache = "nsis-3.0.4.1\nsis-3.0.4.1.7z"
    },
    @{
        Release     = "nsis-resources-3.4.1"
        File        = "nsis-resources-3.4.1.7z"
        Sha256      = "593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103"
        GlobalCache = "nsis-resources-3.4.1\nsis-resources-3.4.1.7z"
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

    New-Item -ItemType Directory -Path $dir -Force | Out-Null

    # A machine that already built a portable exe has these archives in the
    # global electron-builder cache. Reuse it only when the checksum matches.
    $seeded = $false
    if ($tool.GlobalCache) {
        $globalFile = Join-Path $globalCacheRoot $tool.GlobalCache
        if (Test-Path -LiteralPath $globalFile) {
            $globalHash = (Get-FileHash -LiteralPath $globalFile -Algorithm SHA256).Hash.ToLower()
            if ($globalHash -eq $sha.ToLower()) {
                Copy-Item -LiteralPath $globalFile -Destination $file -Force
                $seeded = $true
                Good "seeded from global cache: $release"
            }
            else {
                Warn "global cache checksum mismatch, ignoring: $globalFile"
            }
        }
    }

    if (-not $seeded) {
        # The official electron-builder release. The domestic mirror lacks
        # these exact versions, so GitHub is the only reliable source.
        $url = "https://github.com/electron-userland/electron-builder-binaries/releases/download/$release/$fileName"
        Info "downloading $release / $fileName ..."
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
    }
    Good "cached: $release ($([math]::Round((Get-Item -LiteralPath $file).Length / 1MB, 1)) MB)"
}

Good "electron-builder toolchain ready"
