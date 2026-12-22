<#
.SYNOPSIS
    清理 Octop 桌面客户端相关进程，释放打包产物的文件锁。

.DESCRIPTION
    打包失败最常见的原因是 release 目录里的 exe 还在运行，electron-builder 会在最后
    一步报 "output file is locked"。portable 单文件版更隐蔽：它会先自解压到
    %TEMP%\<随机目录>\ 再运行，所以光看 release 目录里的 exe 有没有在跑是不够的。

    本脚本按「可执行文件完整路径」匹配，只清理 Octop 自己的进程：
      - release / release-portable / release-portable-v2 / release-remote 下的 exe
      - %TEMP% 下自解压出来的 Octop.exe 副本
      - 本仓库 dev 模式起的 electron.exe
      - 可选：上次构建残留的 makensis.exe / 7za.exe

    不会碰 WorkBuddy、CI、系统里其他 node.exe，也不会动别的 Electron 应用。

.PARAMETER Force
    真正终止进程。不加这个开关时只列出，不改动任何东西。

.PARAMETER IncludeBuildTools
    一并清理残留的 makensis.exe / 7za.exe（上次构建中断留下的）。

.PARAMETER IncludeElectronDev
    一并清理本仓库 dev 模式下的 electron.exe（默认也清理，用 -SkipElectronDev 关掉）。

.PARAMETER SkipElectronDev
    保留 dev 模式的 electron.exe，只清理打包产物进程。

.PARAMETER Quiet
    只输出汇总，不打印逐条清单。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\kill-octop.ps1
    只列出当前占用产物的进程，不做任何改动。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\kill-octop.ps1 -Force
    直接终止这些进程。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\kill-octop.ps1 -Force -IncludeBuildTools
    连上次构建残留的 makensis / 7za 一起清掉，然后再打包。
#>
[CmdletBinding()]
param(
    [switch]$Force,
    [switch]$IncludeBuildTools,
    [switch]$IncludeElectronDev,
    [switch]$SkipElectronDev,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$shellRoot = Join-Path $repoRoot 'desktop\src'

# 关心的产物目录：路径里出现这些片段就算 Octop 自己的可执行文件。
$artifactHints = @(
    (Join-Path $shellRoot 'release'),
    (Join-Path $shellRoot 'release-portable'),
    (Join-Path $shellRoot 'release-portable-v2'),
    (Join-Path $shellRoot 'release-remote'),
    (Join-Path $shellRoot 'out')
)

# 这些进程名本身就只属于 Octop（不会和别家应用撞名）。
$octopNames = @('Octop', 'Octop Remote', 'Octop-portable')

function Get-SafePath {
    param([System.Diagnostics.Process]$Process)
    try {
        if ($Process.Path) { return $Process.Path }
    } catch {
        # 权限不够时 Path 会抛异常，按拿不到处理。
    }
    return ''
}

function Test-IsOctopArtifactProcess {
    param([string]$Path, [string]$Name)

    if (-not $Path) { return $false }
    $normalized = $Path -replace '/', '\'

    foreach ($hint in $artifactHints) {
        if ($normalized.StartsWith($hint, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }

    # portable 单文件版自解压到 TEMP 再运行，路径里带 Octop 关键字。
    $tempRoot = [IO.Path]::GetTempPath()
    if ($normalized.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -and
        $normalized -match '\\Octop[^\\]*\.exe$') {
        return $true
    }

    if ($octopNames -contains $Name) { return $true }
    return $false
}

function Test-IsElectronDevProcess {
    param([string]$Path)
    if (-not $Path) { return $false }
    $normalized = $Path -replace '/', '\'
    if ($normalized -notmatch '\\electron\.exe$') { return $false }
    $electronRoot = Join-Path $shellRoot 'node_modules\electron'
    return $normalized.StartsWith($electronRoot, [StringComparison]::OrdinalIgnoreCase)
}

function Test-IsBuildToolProcess {
    param([string]$Path, [string]$Name)
    if ($Name -notin @('makensis', '7za', '7z', 'app-builder')) { return $false }
    if (-not $Path) { return $false }
    $normalized = $Path -replace '/', '\'
    return ($normalized -match '\\electron-builder\\' -or $normalized -match '\\cache\\')
}

$killElectronDev = -not $SkipElectronDev.IsPresent
if ($IncludeElectronDev.IsPresent) { $killElectronDev = $true }

$targets = New-Object System.Collections.Generic.List[object]
$reasons = @{}

foreach ($proc in Get-Process -ErrorAction SilentlyContinue) {
    $path = Get-SafePath -Process $proc
    $name = $proc.Name

    $reason = $null
    if (Test-IsOctopArtifactProcess -Path $path -Name $name) {
        $reason = 'octop'
    } elseif ($killElectronDev -and (Test-IsElectronDevProcess -Path $path)) {
        $reason = 'electron-dev'
    } elseif ($IncludeBuildTools.IsPresent -and (Test-IsBuildToolProcess -Path $path -Name $name)) {
        $reason = 'build-tool'
    }

    if ($reason) {
        $targets.Add([pscustomobject]@{
            Name   = $name
            Id     = $proc.Id
            Reason = $reason
            Path   = if ($path) { $path } else { '<路径不可读，可能需管理员权限>' }
        })
        $reasons[$proc.Id] = $reason
    }
}

Write-Output "仓库根目录: $repoRoot"

if ($targets.Count -eq 0) {
    Write-Output '没有发现 Octop 相关进程。'
} elseif (-not $Quiet.IsPresent) {
    Write-Output ''
    Write-Output "=== 匹配到 $($targets.Count) 个进程 ==="
    $targets | Format-Table -AutoSize Name, Id, Reason, Path | Out-String -Width 250 | Write-Output
}

if ($targets.Count -gt 0 -and -not $Force.IsPresent) {
    Write-Output '以上为只读清单，未终止任何进程。'
    Write-Output '确认无误后加 -Force 再执行：'
    Write-Output '  powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\kill-octop.ps1 -Force'
    exit 0
}

$killed = 0
$failed = New-Object System.Collections.Generic.List[string]
foreach ($t in $targets) {
    $proc = Get-Process -Id $t.Id -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    try {
        Stop-Process -Id $t.Id -Force -ErrorAction Stop
        $killed++
        if (-not $Quiet.IsPresent) { Write-Output "已终止 $($t.Name) (PID $($t.Id))" }
    } catch {
        $failed.Add("PID $($t.Id) $($t.Name): $($_.Exception.Message)")
    }
}

if ($killed -gt 0) {
    # 给 Windows 一点时间释放文件句柄，再检查锁。
    Start-Sleep -Milliseconds 700
}

Write-Output ''
Write-Output "已终止: $killed 个；失败: $($failed.Count) 个"
foreach ($f in $failed) { Write-Output "  失败 -> $f" }

$releaseDirs = @(
    (Join-Path $shellRoot 'release'),
    (Join-Path $shellRoot 'release-portable'),
    (Join-Path $shellRoot 'release-portable-v2'),
    (Join-Path $shellRoot 'release-remote')
)

$lockedAnything = $false
foreach ($dir in $releaseDirs) {
    if (-not (Test-Path -LiteralPath $dir)) { continue }
    foreach ($file in Get-ChildItem -LiteralPath $dir -Filter '*.exe' -File -ErrorAction SilentlyContinue) {
        $locked = $false
        try {
            $fs = [IO.File]::Open($file.FullName, 'Open', 'ReadWrite', 'None')
            $fs.Close()
        } catch {
            $locked = $true
        }
        if ($locked) {
            $lockedAnything = $true
            Write-Output "仍被占用: $($file.FullName)"
        }
    }
}

if (-not $lockedAnything) {
    Write-Output '产物文件锁已全部释放，可以重新打包。'
} else {
    Write-Output '仍有文件被占用。若上面显示「路径不可读」，请用管理员权限重跑本脚本。'
    if ($failed.Count -gt 0) {
        Write-Output '提示：部分进程需要提权才能终止，可用管理员 PowerShell 执行同一命令。'
    }
}
