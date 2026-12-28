<#
.SYNOPSIS
    启动本仓库已装好的 Windows 绿色版桌面端（含视频组件）。

.DESCRIPTION
    绿色版在 desktop\src\release\win-unpacked\ 下。它自带 data\ 目录：
    external-apps.json、受管组件（capsule-cinema / rea-video）、以及两套
    Python 运行时（runtime\python 与 runtime\python-rea-video）。

    直接双击 Octop.exe 也能启动，本脚本多做的只有三件事：

      1. 在当前 PowerShell 会话里 unset ELECTRON_RUN_AS_NODE。该变量会让
         Electron 以纯 Node 模式运行，应用静默不启动、日志不写（见
         docs/desktop-external-apps-mcp.md §5.5）。
      2. 检查 external-apps.json 与两套运行时是否就位，缺了就提示先跑
         scripts\fix-green-capsule-cinema.ps1，而不是让用户对着「入口在但用不了」猜。
      3. 可选地跟随日志，确认首屏与登录守卫真的起来了。

    本脚本不重新构建、不安装组件、不修改任何配置。

.PARAMETER GreenRoot
    绿色版根目录（含 Octop.exe 的那一层）。不给时在 desktop\src\release 下
    自动挑选：已装组件的优先，其次最近修改过的。

.PARAMETER Tail
    启动后跟随 data\logs\desktop\desktop.log，直到按 Ctrl+C 退出。
    只影响日志显示，不改变应用行为。

.PARAMETER WaitSeconds
    -Tail 时最多等待多少秒出现首屏再停止跟随（默认 120）。

.EXAMPLE
    powershell -NoProfile -File scripts\start-green.ps1

.EXAMPLE
    powershell -NoProfile -File scripts\start-green.ps1 -Tail
#>
param(
    [string]$GreenRoot = "",
    [switch]$Tail,
    [int]$WaitSeconds = 120
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) { Write-Host "[start-green] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[start-green] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Warn([string]$m) { Write-Host "[start-green] " -ForegroundColor Yellow -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[start-green] ERROR: $m" -ForegroundColor Red; exit 1 }

# --------------------------------------------------------------------------
# 1. 定位绿色版根目录
# --------------------------------------------------------------------------
function Resolve-GreenRoot {
    param([string]$Explicit)

    if ($Explicit) {
        if (-not (Test-Path -LiteralPath $Explicit -PathType Container)) {
            Fail "指定的绿色版目录不存在：$Explicit"
        }
        $resolved = (Resolve-Path -LiteralPath $Explicit).Path
        if (-not (Test-Path -LiteralPath (Join-Path $resolved "Octop.exe") -PathType Leaf)) {
            Fail "指定目录里没有 Octop.exe，不是绿色版根目录：$resolved"
        }
        return $resolved
    }

    $releaseDir = Join-Path $repo "desktop\src\release"
    if (-not (Test-Path -LiteralPath $releaseDir -PathType Container)) {
        Fail "找不到 desktop\src\release，请用 -GreenRoot 显式指定绿色版目录"
    }

    $candidates = @()
    $greenDir = Join-Path $releaseDir "green"
    if (Test-Path -LiteralPath $greenDir -PathType Container) {
        $candidates += @(Get-ChildItem -LiteralPath $greenDir -Directory -ErrorAction SilentlyContinue |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "Octop.exe") -PathType Leaf })
    }
    $unpacked = Join-Path $releaseDir "win-unpacked"
    if (Test-Path -LiteralPath (Join-Path $unpacked "Octop.exe") -PathType Leaf) {
        $candidates += Get-Item -LiteralPath $unpacked
    }
    if ($candidates.Count -eq 0) {
        Fail "release 下没有含 Octop.exe 的绿色目录，请用 -GreenRoot 显式指定"
    }

    $scored = foreach ($item in $candidates) {
        $dataDir = Join-Path $item.FullName "data"
        [pscustomobject]@{
            Path          = $item.FullName
            HasComponents = Test-Path -LiteralPath (Join-Path $dataDir "components\rea-video") -PathType Container
            LastWrite     = (Get-Item -LiteralPath $item.FullName).LastWriteTimeUtc
        }
    }
    return ($scored |
        Sort-Object -Property @{ Expression = "HasComponents"; Descending = $true },
                              @{ Expression = "LastWrite"; Descending = $true } |
        Select-Object -First 1).Path
}

$greenRoot = Resolve-GreenRoot -Explicit $GreenRoot
$dataDir = Join-Path $greenRoot "data"
Info "绿色版根目录：$greenRoot"

# --------------------------------------------------------------------------
# 2. 环境变量：ELECTRON_RUN_AS_NODE 必须清掉
# --------------------------------------------------------------------------
if ($env:ELECTRON_RUN_AS_NODE) {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Info "已清除 ELECTRON_RUN_AS_NODE（否则 Electron 会以纯 Node 模式静默退出）"
}

# --------------------------------------------------------------------------
# 3. 前置检查：组件与运行时
# --------------------------------------------------------------------------
$externalApps = Join-Path $dataDir "external-apps.json"
if (-not (Test-Path -LiteralPath $externalApps -PathType Leaf)) {
    Fail "缺少 $externalApps。先运行：powershell -NoProfile -File scripts\fix-green-capsule-cinema.ps1 -SkipBuild -NoRun"
}

$reaVideoPython = Join-Path $dataDir "runtime\python-rea-video\Scripts\python.exe"
$capsulePython = Join-Path $dataDir "runtime\python\python.exe"
$missing = @()
if (-not (Test-Path -LiteralPath $reaVideoPython -PathType Leaf)) { $missing += "runtime\python-rea-video\Scripts\python.exe（rea-video，需 mcp 2.x）" }
if (-not (Test-Path -LiteralPath $capsulePython -PathType Leaf)) { $missing += "runtime\python\python.exe（capsule-cinema，需 mcp 1.x）" }
if ($missing.Count -gt 0) {
    Warn "视频组件运行时缺失："
    foreach ($m in $missing) { Write-Host "    - $m" -ForegroundColor Yellow }
    Warn "应用仍可启动，但对应外部应用会报「MCP 服务启动失败」。补齐：powershell -NoProfile -File scripts\fix-green-capsule-cinema.ps1 -SkipBuild -NoRun"
} else {
    Good "两套 Python 运行时就位（rea-video / capsule-cinema）"
}

# --------------------------------------------------------------------------
# 4. 启动
# --------------------------------------------------------------------------
$running = @(Get-Process Octop -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
    Info "已有 $($running.Count) 个 Octop 进程在运行；如需重启先执行 scripts\kill-octop.ps1 -Force"
}

$exe = Join-Path $greenRoot "Octop.exe"
Info "启动：$exe"
Start-Process -FilePath $exe -WorkingDirectory $greenRoot
Start-Sleep -Seconds 2
Good "已启动"

# --------------------------------------------------------------------------
# 5. 可选：跟随日志
# --------------------------------------------------------------------------
if ($Tail) {
    $log = Join-Path $dataDir "logs\desktop\desktop.log"
    $deadline = (Get-Date).AddSeconds($WaitSeconds)
    Info "跟随日志（最多 $WaitSeconds 秒或出现首屏）：$log"
    $seenPaint = $false
    while ((Get-Date) -lt $deadline) {
        if (Test-Path -LiteralPath $log -PathType Leaf) {
            $content = Get-Content -LiteralPath $log -Tail 6 -ErrorAction SilentlyContinue
            $content | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
            if ($content -match "first paint") { $seenPaint = $true; break }
        }
        Start-Sleep -Seconds 3
    }
    if ($seenPaint) { Good "首屏已渲染" } else { Warn "未在时限内看到首屏，请查看：$log" }
}
