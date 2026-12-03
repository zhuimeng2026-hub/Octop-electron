<#
.SYNOPSIS
    调试热加载启动器：Electron 直跑源码，Dashboard 走 Vite HMR（参数已固化）

.DESCRIPTION
    重要约束：壳代码写死了 `app.isPackaged ? null : readDashboardDev(...)`，
    热加载（Vite HMR）只在【未打包】的 Electron 里生效。因此这个脚本启动的是
    node_modules 里的 electron.exe + desktop/src 源码目录，不是打出来的 exe。
    改 dashboard 源码 → 浏览器即时热更新；无需 npm run build / 重新打包。

    壳代码（desktop/src/main 等）没有热更新：Electron 启动时就把 out/ 读进内存了。
    所以脚本启动前会比对壳源码与 out/ 产物的时间戳，源码更新就自动重建一次
    （约 10 秒）。这样「改了壳代码 → 重启就生效」，不用手动记得加 -RebuildShell。

    已固化的环境变量：
      OCTOP_HOME               = <repo>\.octop
      OCTOP_PORTABLE_DIR       = <repo>\.octop\portable （完整绿色 runtime，已验证可 import octop）
      OCTOP_DASHBOARD_DEV      = 1
      OCTOP_DASHBOARD_SOURCE   = <repo>\dashboard （Vite 从这里读源码）
      OCTOP_DASHBOARD_DEV_PORT = 5173
      OCTOP_LOG_DIR            = <repo>\logs   （壳日志 → logs\desktop.log）
      ELECTRON_RUN_AS_NODE     = 清除（否则 Electron 退化成 node）

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\utils\dev-hot.ps1 -SyncBackend -RebuildShell
      或直接双击 utils\dev-hot.cmd

    脚本路径按自身位置推导（$repo = 脚本目录的上一级），不依赖当前工作目录。

    可选：
      -SyncBackend   改了 src/octop 下的 Python 后，先同步到绿色运行时包
      -RebuildShell  强制重新 electron-vite build（默认会按时间戳自动判断，一般不用传）
      -NoRebuild     跳过壳重建（即使检测到壳源码有更新）
      -Port 5174     换 Vite 端口
#>
[CmdletBinding()]
param(
    [int]$Port = 5173,
    [switch]$SyncBackend,
    [switch]$RebuildShell,
    [switch]$NoRebuild,
    [switch]$Check
)

$ErrorActionPreference = "Stop"
# 脚本住在 utils/ 下，仓库根是它的上一级（与 utils/bootstrap-local.ps1 同一约定）。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) {
    Write-Host "[dev-hot] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[dev-hot] " -ForegroundColor Green -NoNewline
    Write-Host $m
}
function Fail([string]$m) {
    Write-Host "[dev-hot] ERROR: $m" -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- 0. 路径
$shellDir       = Join-Path $repo "desktop\src"
$dashboardSrc   = Join-Path $repo "dashboard"
$octopHome      = Join-Path $repo ".octop"
$portableDir    = Join-Path $octopHome "portable"
$backendSrc     = Join-Path $repo "src\octop"
$backendDst     = Join-Path $portableDir "packages\octop"
$electronExe    = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$eviteJs        = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
$viteJs         = Join-Path $dashboardSrc "node_modules\vite\bin\vite.js"
$shellOut       = Join-Path $shellDir "out\main\index.js"

# 壳源码目录：这些变了就要重建 out/ 产物。
# renderer/ 也在其中 —— 它是壳自己的 splash / error 页，不是 Dashboard。
$shellSourceDirs = @("main", "preload", "shared", "renderer")

# ---------------------------------------------------------------- 1b. 壳源码是否比产物新
# 壳代码没有热更新：Electron 启动时加载 out/ 里的产物，改了 desktop/src/main
# 却没重建，跑的还是旧壳。所以启动前必须比对时间戳。
#
# 用「源码最新修改时间 vs 产物最早修改时间」而不是逐文件比对：一次重建要
# 9 秒，逐文件比对在这个量级上没有额外收益，而时间戳判断的误判方向是
# 「多重建一次」，代价远小于「漏重建、跑着旧壳」。
function Get-LatestWrite([string]$dir) {
    if (-not (Test-Path -LiteralPath $dir)) { return [datetime]::MinValue }
    $latest = [datetime]::MinValue
    Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '[\\/](node_modules|out)[\\/]' } |
        ForEach-Object {
            if ($_.LastWriteTime -gt $latest) { $latest = $_.LastWriteTime }
        }
    return $latest
}

function Get-ShellBuildAge {
    # 产物时间取整个 out/ 树里最早的那一个：只要有一份产物比源码旧，
    # 就说明这次构建没有覆盖到全部改动，需要重来。
    if (-not (Test-Path -LiteralPath (Join-Path $shellDir "out"))) { return $null }
    $oldest = [datetime]::MaxValue
    Get-ChildItem -LiteralPath (Join-Path $shellDir "out") -Recurse -File -Force -ErrorAction SilentlyContinue |
        ForEach-Object {
            if ($_.LastWriteTime -lt $oldest) { $oldest = $_.LastWriteTime }
        }
    if ($oldest -eq [datetime]::MaxValue) { return $null }
    return $oldest
}

function Test-ShellOutdated {
    $built = Get-ShellBuildAge
    if ($null -eq $built) { return $true }   # 还没有产物，必须建
    foreach ($d in $shellSourceDirs) {
        $src = Get-LatestWrite (Join-Path $shellDir $d)
        if ($src -gt $built) { return $true }
    }
    return $false
}


# ---------------------------------------------------------------- 1. Node（仅重建壳/启动 Vite 需要）
function Get-NodeVersion([string]$path) {
    try {
        $out = @(& $path --version 2>$null)
        if ($LASTEXITCODE -ne 0 -or $out.Count -eq 0) { return $null }
        $v = ($out[0] -replace '^v', '').Trim()
        if ($v -notmatch '^\d+\.\d+\.\d+') { return $null }
        return $v
    }
    catch { return $null }
}

$node = $null
$nodeVer = $null
$candidates = @()
try {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
}
catch { }
$wbNodes = @(Get-ChildItem "C:\Users\huawei\.workbuddy\binaries\node\versions\*\node.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)
foreach ($n in $wbNodes) { $candidates += $n.FullName }
$candidates += (Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe")
foreach ($c in $candidates) {
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $v = Get-NodeVersion $c
    if ($null -ne $v) { $node = $c; $nodeVer = $v; break }
}
if (-not $node) { Fail "找不到 Node.js（Vite 热加载需要）。请先装 Node 22+。" }

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    @{ p = $electronExe;                                              l = "Electron 二进制" },
    @{ p = $viteJs;                                                   l = "Vite（dashboard/node_modules）" },
    @{ p = (Join-Path $portableDir "runtime\python.exe");             l = "绿色 Python runtime" },
    @{ p = (Join-Path $portableDir "packages\octop\__init__.py");      l = "绿色 octop 包" },
    @{ p = (Join-Path $dashboardSrc "index.html");                    l = "Dashboard 源码入口" },
    @{ p = (Join-Path $shellDir "package.json");                      l = "Electron 壳源码" },
    @{ p = $eviteJs;                                                  l = "electron-vite（重建壳用）" }
)

$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1 与 npm ci。" }
Info "node = $node (v$nodeVer)，Vite 端口 = $Port"

# 壳产物是自动重建的，所以「产物不存在」不是前置失败，只是待重建。
$shellOutdated = Test-ShellOutdated
if ($shellOutdated) {
    Info "壳源码有更新（或产物缺失）→ 启动前自动重建"
}
else {
    Info "壳源码无更新，复用现有 out/ 产物"
}

if ($Check) {
    Good "check-only 通过：热加载环境齐全，未启动。"
    exit 0
}

# ---------------------------------------------------------------- 3. 可选：同步后端源码
if ($SyncBackend) {
    Info "同步后端源码 $backendSrc -> $backendDst"
    & robocopy.exe $backendSrc $backendDst /MIR /XD __pycache__ /XF *.pyc /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { Fail "robocopy 后端同步失败（exit $rc）" }
    Good "后端源码已同步（robocopy exit $rc）"
}

# ---------------------------------------------------------------- 4. 重建壳（有变化就重建）
# 壳代码没有热更新 —— Electron 启动时就把 out/ 读进内存了。改了
# desktop/src/main 而不重建，跑的还是旧壳，前端却已经是新的，两边对不上。
# 一次重建约 10 秒，换来「改了壳代码，重启就一定生效」，值得。
$shouldRebuild = ($shellOutdated -or $RebuildShell) -and (-not $NoRebuild)
if ($shouldRebuild) {
    Info "重建 Electron 壳（electron-vite build）"
    Push-Location $shellDir
    try { & $node $eviteJs build; $rc = $LASTEXITCODE }
    finally { Pop-Location }
    if ($rc -ne 0) { Fail "electron-vite build 失败（exit $rc）" }
    Good "壳已重建"
}

# ---------------------------------------------------------------- 5. 固化环境变量并启动
$env:OCTOP_HOME                  = $octopHome
$env:OCTOP_PORTABLE_DIR          = $portableDir
$env:OCTOP_DASHBOARD_DIR         = (Join-Path $repo "src\octop\dashboard")
$env:OCTOP_DASHBOARD_DEV         = "1"
$env:OCTOP_DASHBOARD_SOURCE      = $dashboardSrc
$env:OCTOP_DASHBOARD_DEV_PORT    = [string]$Port
# 壳日志钉在仓库里，而不是 .octop 下：一次诊断要的就是「当前目录里那一份」。
# 未打包模式才会尊重这个变量 —— 打包的 Windows 绿色版会强制清除它
# （见 desktop/src/main/index.ts 的 green 分支），日志固定写到应用目录旁。
$env:OCTOP_LOG_DIR               = (Join-Path $repo "logs")
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

Info "启动热加载调试壳（未打包模式，Dashboard 走 Vite HMR）"
Info "  Vite    : http://127.0.0.1:$Port"
Info "  runtime : $portableDir"
Info "  home    : $octopHome"
Info "  日志    : $(Join-Path $repo 'logs\desktop.log')"
Info "  改 dashboard 源码 → 浏览器自动热更新；改壳源码 → 下次启动自动重建"
& $electronExe $shellDir
$rc = $LASTEXITCODE
if ($rc -ne 0) { Write-Host "[dev-hot] Electron 退出码 $rc" -ForegroundColor Yellow }
exit $rc
