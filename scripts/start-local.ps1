<#
.SYNOPSIS
    Octop 绿色版本机启动器（Windows / PowerShell）

.DESCRIPTION
    只负责启动，不安装依赖（依赖由 setup-local-deps.ps1 装好）。
    所有运行时状态通过 OCTOP_HOME 固定到仓库内 .octop：
      - Python 后端日志：<repo>\.octop\logs\octop.log
      - Electron 壳日志：<repo>\.octop\logs\desktop\desktop.log
      - 数据库 / 配置 / 插件 / 安全规则等也都在同一目录，不再写 ~/.octop

    用法（在仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1 -Mode electron
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-local.ps1 -Check
        （-Check 只校验路径与环境变量，不启动应用）
#>
[CmdletBinding()]
param(
[ValidateSet("web", "electron")]
[string]$Mode = "web",
[int]$Port = 8088,
[string]$BackendUrl = "https://ocbot.aixifs.com/videogen",
[switch]$Check
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$msg) {
    Write-Host "[start] " -ForegroundColor Cyan -NoNewline
    Write-Host $msg
}
function Fail([string]$msg) {
    Write-Host "[start] ERROR: $msg" -ForegroundColor Red
    exit 1
}

$octopHome = Join-Path $repo ".octop"
$dashboard = Join-Path $repo "src\octop\dashboard"
$shellDir = Join-Path $repo "desktop\src"

# 这几个变量必须在这里设置：日志、DB、配置都从 OCTOP_HOME 解析。
$env:OCTOP_HOME = $octopHome
$env:OCTOP_DESKTOP_DATA_DIR = Join-Path $octopHome "desktop-data"
$env:OCTOP_PORT = [string]$Port
$env:OCTOP_DASHBOARD_DIR = $dashboard
$env:OCTOP_DASHBOARD_DEV = "0"   # 加载已构建的静态 Dashboard，不启动 Vite
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

Info "OCTOP_HOME = $octopHome"
Info "logs       = $octopHome\logs\octop.log"
Info "mode       = $Mode"

$py = Join-Path $repo ".venv\Scripts\python.exe"
$electron = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$checks = @(
    @{ p = (Join-Path $dashboard "index.html"); label = "dashboard build" }
)
if ($Mode -eq "electron") {
    # S7: the desktop shell hosts no backend. It talks to an external one, so
    # there is no local runtime to check for.
    $checks += @{ p = $electron; label = "electron binary" }
    $env:OCTOP_DESKTOP_BACKEND_URL = $BackendUrl
}
else {
    $checks += @{ p = $py; label = "python venv" }
}
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.label)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "missing artifacts - run setup-local-deps.ps1 first" }

if ($Check) {
    Info "check-only OK: paths and OCTOP_HOME resolved, nothing started."
    exit 0
}

# 缓存目录允许链接到本机共享缓存根（默认 C:\mainCache，OCTOP_MAIN_CACHE 可改）；
# 其余 reparse point 仍一律拒绝（会把日志/TEMP 写进别人的目录）。
function Test-SharedCacheLink([string]$path) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not $item) { return $false }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) { return $false }
    $root = if ($env:OCTOP_MAIN_CACHE) { $env:OCTOP_MAIN_CACHE } else { "C:\mainCache" }
    $rootFull = [IO.Path]::GetFullPath($root).TrimEnd('\') + '\'
    foreach ($t in @($item.Target)) {
        $targetFull = ($t -as [string])
        if (-not $targetFull) { continue }
        if (-not [IO.Path]::IsPathRooted($targetFull)) {
            $targetFull = Join-Path (Split-Path -Parent $item.FullName) $targetFull
        }
        $targetFull = [IO.Path]::GetFullPath($targetFull).TrimEnd('\') + '\'
        if ($targetFull.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

foreach ($path in @($octopHome, $env:OCTOP_DESKTOP_DATA_DIR, (Join-Path $octopHome "logs"), (Join-Path $repo ".tools"), (Join-Path $repo ".tools\tmp"))) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        if (Test-SharedCacheLink $path) { continue }
        Fail "refusing to write through reparse point: $path"
    }
}
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $repo ".tools\playwright"
$env:TEMP = Join-Path $repo ".tools\tmp"
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Force -Path (Join-Path $octopHome "logs"), $env:TEMP | Out-Null

if ($Mode -eq "web") {
    Info "starting Web console at http://127.0.0.1:$Port"
    & $py -m octop run --port $Port
}
else {
    Info "starting Electron desktop shell"
    & $electron $shellDir
}
