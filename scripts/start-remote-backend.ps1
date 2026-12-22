<#
.SYNOPSIS
    桌面端壳 —— 远程后台模式（Windows / PowerShell）

.DESCRIPTION
    只启动 Electron 壳，不启动任何本地 Python 后台。壳的所有 API/WS 流量
    都走远程后台，微信开放平台登录入口由远程后台提供。

    与 start-local.ps1 的区别：
      start-local.ps1        起本地后台 + 壳（web 模式还能开浏览器）
      start-remote-backend.ps1  只起壳，后台在远程

    两点必须注意：
      1. 不设置 OCTOP_DESKTOP_URL。设了它，壳会走「远程薄壳」分支并在
         resolveRemoteDashboardUrl 之后早退 —— 那条分支不执行热更新调度，
         也没有 octop:// 协议与本地组件桥。只设 OCTOP_DESKTOP_BACKEND_URL，
         让壳走绿色版路径（内置前端 + 热更新 + 完整登录链路）。
      2. 不设置 ELECTRON_RUN_AS_NODE。某些 shell 会全局导出它，Electron
         会被降级成普通 Node，表现为 nativeTheme is undefined。

    用法（在仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-remote-backend.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-remote-backend.ps1 -BackendUrl https://ocbot.aixifs.com/videogen
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-remote-backend.ps1 -Check
        （-Check 只校验路径与环境，不启动）

.PARAMETER BackendUrl
    远程后台地址，默认 https://ocbot.aixifs.com/videogen

.PARAMETER OctopHome
    壳的运行时状态目录（热更新激活产物、日志等）。默认 <repo>\.octop。

.PARAMETER Check
    只做前置校验，不启动应用。
#>
[CmdletBinding()]
param(
    [string]$BackendUrl = "https://ocbot.aixifs.com/videogen",
    [string]$OctopHome = "",
    [switch]$Check
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$msg) {
    Write-Host "[start] $msg" -ForegroundColor Cyan
}
function Fail([string]$msg) {
    Write-Host "[start] ERROR: $msg" -ForegroundColor Red
    exit 1
}

if (-not $OctopHome) { $OctopHome = Join-Path $repo ".octop" }
$shellDir = Join-Path $repo "desktop\src"
$electronExe = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$dashboardDir = Join-Path $repo "src\octop\dashboard"

Info "repo          : $repo"
Info "backend       : $BackendUrl"
Info "octop home    : $OctopHome"

# 前置校验：缺什么就直说，不要启动到一半才失败。
if (-not (Test-Path $electronExe)) {
    Fail "Electron is not installed in desktop/src. Run 'cd desktop\src; pnpm install' first."
}
if (-not (Test-Path (Join-Path $dashboardDir "index.html"))) {
    Fail "dashboard build is missing at $dashboardDir. Build it first (npm run build in dashboard\), or drop -DashboardDir."
}

# 后台可达性：连不上就别开窗，否则用户只看到一个转圈的登录按钮。
try {
    $health = "$($BackendUrl.TrimEnd('/'))/api/health"
    # $ProgressPreference: 不然 PS 5.1 会打印「正在读取 Web 响应」的进度条。
    # （-ProgressAction 是 PS 7+ 的参数，5.1 不认，故用变量形式，两者都支持。）
    $previousProgress = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try {
        $response = Invoke-WebRequest -Uri $health -TimeoutSec 8 -UseBasicParsing
    } finally {
        $ProgressPreference = $previousProgress
    }
    if ($response.StatusCode -ge 500) { Fail "backend health returned HTTP $($response.StatusCode) at $health" }
    Info "backend health: OK ($health)"
} catch {
    Fail "backend is not reachable at $health - $($_.Exception.Message)"
}

if ($Check) {
    Info "check passed; not starting (use without -Check to launch)"
    exit 0
}

# 壳的环境契约：
#   OCTOP_DESKTOP_BACKEND_URL  API/WS 上游（唯一必需的后台地址）
#   OCTOP_DASHBOARD_DIR         内置前端目录（热更新的基线）
#   OCTOP_HOME                  热更新激活产物与日志的根
# 不设置 OCTOP_DESKTOP_URL —— 见脚本头说明。
$env:OCTOP_DESKTOP_BACKEND_URL = $BackendUrl
$env:OCTOP_DASHBOARD_DIR = $dashboardDir
$env:OCTOP_HOME = $OctopHome
Remove-Item Env:OCTOP_DESKTOP_URL -ErrorAction SilentlyContinue

# ELECTRON_RUN_AS_NODE 会把 Electron 降级成普通 Node（nativeTheme undefined）。
if ($env:ELECTRON_RUN_AS_NODE) {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    Info "cleared ELECTRON_RUN_AS_NODE (it would degrade Electron into plain Node)"
}

New-Item -ItemType Directory -Force -Path $OctopHome | Out-Null

Info "launching Electron shell against the remote backend ..."
Info "shell log: $(Join-Path $OctopHome 'logs\desktop\desktop.log')"

Push-Location $shellDir
try {
    & $electronExe .
} finally {
    Pop-Location
}
