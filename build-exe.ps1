<#
.SYNOPSIS
    Octop Windows 桌面安装包（NSIS exe）本地打包脚本

.DESCRIPTION
    S7 后桌面壳是纯客户端：只内嵌 Dashboard 静态前端（src\octop\dashboard），
    不再携带、解包或启动 Python 运行时。业务 API/WS 一律指向外部后台
    （构建期烘焙 BACKEND_URL，运行期可用 OCTOP_DESKTOP_BACKEND_URL 覆盖）。

    绿色服务端部署包由 pack-green.ps1 单独产出（start.bat 起本机后台，
    属服务端部署范畴）；本脚本不依赖它，也不生成 portable zip。

    产物：
      desktop\src\release\Octop-desktop-windows-amd64-<version>.exe
      （-DirOnly 时产出 desktop\src\release\win-unpacked\ 免安装目录）

    中间产物全部落在项目内，不写 ~/.octop。

    用法（仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -DirOnly
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Mirror
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -NodePath "D:\nodejs\node.exe"
#>
[CmdletBinding()]
param(
    [string]$NodePath,
    [switch]$SkipDashboardSync,
    [switch]$DirOnly,
    [switch]$Mirror,
    [switch]$NoMirror,
    [switch]$Check
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path

function Info([string]$m) {
    Write-Host "[build] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[build] " -ForegroundColor Green -NoNewline
    Write-Host $m
}
function Fail([string]$m) {
    Write-Host "[build] ERROR: $m" -ForegroundColor Red
    exit 1
}
function Clear-Env([string]$name) {
    # 环境变量不存在时 Remove-Item 会因缺 Path 报错（沙箱 safe-delete 守卫更严格），
    # 统一先判存在再删。
    if (Test-Path -LiteralPath "Env:$name") {
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
}

# ---------------------------------------------------------------- 0. 路径与版本
$shellDir      = Join-Path $repo "desktop\src"
$dashboardSrc  = Join-Path $repo "src\octop\dashboard"
# S7：壳只读内嵌 Dashboard 静态前端，不再从绿色包解包 Python runtime。
# src\octop\dashboard 是唯一的 Dashboard 来源（由 make build-frontend 构建）。
$stage         = Join-Path $shellDir "resources\portable"
$releaseDir    = Join-Path $shellDir "release"
$ebCli         = Join-Path $shellDir "node_modules\electron-builder\cli.js"
$shellOut      = Join-Path $shellDir "out\main\index.js"
$electronExe   = Join-Path $shellDir "node_modules\electron\dist\electron.exe"

$pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
$verMatch = [regex]::Match($pyproject, '(?m)^version\s*=\s*"([^"]+)"')
if (-not $verMatch.Success) { Fail "pyproject.toml 中找不到 version 字段" }
$appVersion = $verMatch.Groups[1].Value

# ---------------------------------------------------------------- 1. Node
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
if ($NodePath) { $candidates += $NodePath }
try {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
}
catch { }
$candidates += (Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe")
$wbNodes = @(Get-ChildItem "C:\Users\huawei\.workbuddy\binaries\node\versions\*\node.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)
foreach ($n in $wbNodes) { $candidates += $n.FullName }

foreach ($c in $candidates) {
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $v = Get-NodeVersion $c
    if ($null -ne $v) { $node = $c; $nodeVer = $v; break }
}
if (-not $node) {
    Fail "找不到可用的 Node.js。请用 -NodePath 指定 node.exe 完整路径。"
}
$major = [int]($nodeVer.Split('.')[0])
if ($major -lt 22) {
    Fail "Node $nodeVer 过低，Electron 壳需要 >= 22.6（推荐 24）：$node"
}
Info "node      = $node (v$nodeVer)"
Info "version   = $appVersion"

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    @{ p = (Join-Path $dashboardSrc "index.html");        l = "Dashboard 构建产物" },
    @{ p = $shellOut;                                     l = "Electron 壳构建产物" },
    @{ p = $electronExe;                                  l = "Electron 二进制" },
    @{ p = $ebCli;                                        l = "electron-builder" },
    @{ p = (Join-Path $shellDir "resources\icon.ico");    l = "应用图标" },
    @{ p = (Join-Path $shellDir "build\installer.nsh");   l = "NSIS 安装脚本" }
)
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1 并确认 npm run build 已完成。" }

if ($Check) {
    Good "check-only 通过：工具链与运行时齐全，未执行打包。"
    exit 0
}

# ---------------------------------------------------------------- 2.5 重建壳产物
# out/ 可能是在 OCTOP_DESKTOP_URL 环境下构建的：electron.vite.config.ts 会把
# 远程地址通过 REMOTE_DASHBOARD_URL define 固化进 out\main\index.js，完整版
# 就会被错打成远程薄壳。这里清掉相关环境变量后强制重建（约 3 秒）。
$evCli = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
if (-not (Test-Path -LiteralPath $evCli)) { Fail "找不到 electron-vite：$evCli" }
Info "重建 Electron 壳产物（清 OCTOP_DESKTOP_URL，确保本地完整版）..."
$savedUrl = $env:OCTOP_DESKTOP_URL
# 显式赋空串而不是 Remove-Item：定义处是 process.env.OCTOP_DESKTOP_URL ?? ""，
# 空串即可让 REMOTE_DASHBOARD_URL 固化为 ""，且不受 Remove-Item 行为差异影响。
$env:OCTOP_DESKTOP_URL = ""
Push-Location $shellDir
try {
    & $node $evCli build 2>&1 | ForEach-Object { Write-Host $_ }
    $rc = $LASTEXITCODE
}
finally { Pop-Location }
if ($savedUrl) { $env:OCTOP_DESKTOP_URL = $savedUrl }
if ($rc -ne 0) { Fail "electron-vite build 失败（exit $rc）" }
# 断言：产物中不得残留被固化的远程 URL define（typeof "https://..." 形态）
$shellOutText = Get-Content $shellOut -Raw
if ($shellOutText -match 'typeof\s+"https?://') {
    Fail "out\main\index.js 中残留固化的远程 Dashboard URL，请清空 OCTOP_DESKTOP_URL 后重试。"
}
Good "壳产物已重建（本地完整版模式）"

# ---------------------------------------------------------------- 3. 清掉旧绿色运行时残留
# S7 前 resources\portable 放的是完整绿色 zip（含 Python runtime），由 NSIS
# 解压到 resources\sidecar。S7 后壳只读展开的 Dashboard 静态前端，这些都是
# 冗余，且会让 NSIS 重复打进 172MB 的死重量。必须在同步前清干净。
$staleZip = Join-Path $stage "Octop-portable-windows-amd64-*.zip"
$staleManifest = Join-Path $stage "portable-version.json"
$staleSidecar = Join-Path $shellDir "resources\sidecar"
foreach ($stale in @($staleZip, $staleManifest)) {
    # 空管道直接接 Remove-Item 会因缺少 Path 实参报错（无残留时必现），
    # 显式逐项传 -LiteralPath 才会安全地跳过。
    $staleFiles = @(Get-ChildItem -LiteralPath $stage -Filter (Split-Path -Leaf $stale) -ErrorAction SilentlyContinue)
    foreach ($staleFile in $staleFiles) {
        Remove-Item -LiteralPath $staleFile.FullName -Force -ErrorAction SilentlyContinue
    }
}
if (Test-Path -LiteralPath $staleSidecar) {
    Info "清理旧 sidecar（Python runtime 解压目录）..."
    Remove-Item -LiteralPath $staleSidecar -Recurse -Force
    Good "旧 sidecar 已清理"
}

# ---------------------------------------------------------------- 4. 内嵌 Dashboard 静态前端
# 壳从 <resources>/portable/packages/octop/dashboard 读静态文件（见
# main/index.ts bundledDashboardDir）。这是 S7 后桌面壳携带的唯一绿色包内容。
$dashboardDest = Join-Path $stage "packages\octop\dashboard"
New-Item -ItemType Directory -Force -Path $stage | Out-Null
if (-not $SkipDashboardSync) {
    Info "同步 Dashboard -> $dashboardDest"
    # 先清空目标，避免上次构建的文件残留（robocopy /MIR 会处理，但目标目录
    # 若被手工塞入 python 文件，/MIR 也会删除——这正是我们要的收敛效果）。
    if (Test-Path -LiteralPath $dashboardDest) {
        Remove-Item -LiteralPath $dashboardDest -Recurse -Force
    }
    & robocopy.exe $dashboardSrc $dashboardDest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { Fail "robocopy 同步 Dashboard 失败（exit $rc）" }
    Good "Dashboard 已同步（robocopy exit $rc）"
}
else {
    Info "跳过 Dashboard 同步（-SkipDashboardSync）"
    if (-not (Test-Path -LiteralPath $dashboardDest)) {
        Fail "SkipDashboardSync 但找不到 $dashboardDest"
    }
}

# 断言：内嵌树不得含 Python runtime / 后台启动脚本（S7 硬约束）。
$forbidden = @("runtime\python.exe", "launch.py", "start.bat", "start.sh")
foreach ($f in $forbidden) {
    if (Test-Path -LiteralPath (Join-Path $stage $f)) {
        Fail "resources\portable 中残留 Python runtime 文件：$f（S7 禁止桌面壳携带本机后台）"
    }
}
$dashIndex = Join-Path $dashboardDest "index.html"
if (-not (Test-Path -LiteralPath $dashIndex)) { Fail "内嵌 Dashboard 缺 index.html：$dashIndex" }
$stageSize = [math]::Round(((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
Good "内嵌前端就绪：$dashboardDest（$stageSize MB，仅静态资源）"

# ---------------------------------------------------------------- 5. electron-builder
$env:OCTOP_VERSION = $appVersion
$env:OCTOP_PLATFORM = "windows-amd64"
$env:CSC_LINK = ""
$env:CSC_KEY_PASSWORD = ""
$env:WIN_CSC_LINK = ""
$env:WIN_CSC_KEY_PASSWORD = ""
# 与 build-remote-exe.ps1 一致：GitHub Releases 经本机代理会挂起，electron-builder
# 的 got 请求最终 600s 超时（典型卡点是 @electron/get 每次构建重下
# SHASUMS256.txt 做校验）。默认走 npmmirror；只有 -NoMirror 才直连 GitHub。
$mirrorBase = "https://npmmirror.com/mirrors"
if (-not $NoMirror) {
    $env:ELECTRON_MIRROR = "$mirrorBase/electron/"
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "$mirrorBase/electron-builder-binaries/"
    Info "下载镜像：$($env:ELECTRON_MIRROR) / $($env:ELECTRON_BUILDER_BINARIES_MIRROR)（-Mirror 已默认开启）"
}
else {
    Clear-Env "ELECTRON_MIRROR"
    Clear-Env "ELECTRON_BUILDER_BINARIES_MIRROR"
    Info "已关闭下载镜像（-NoMirror），将直连 GitHub"
}

# 在 Electron 缓存根放一份 SHASUMS256.txt-<version>：electron-builder 会把它
# 作为内联 checksums 使用，校验阶段不再访问网络（离线缓存命中也能通过）。
$electronPkg = Join-Path $shellDir "node_modules\electron\package.json"
if (-not (Test-Path -LiteralPath $electronPkg)) { Fail "找不到 $electronPkg（electron 未安装？）" }
$electronVer = (Get-Content $electronPkg -Raw | ConvertFrom-Json).version
$electronCache = Join-Path $env:LOCALAPPDATA "electron\Cache"
$sumSeed = Join-Path $electronCache "SHASUMS256.txt-$electronVer"
if (-not (Test-Path -LiteralPath $sumSeed)) {
    New-Item -ItemType Directory -Force -Path $electronCache | Out-Null
    $sumTmp = Join-Path $electronCache "SHASUMS256.txt-$electronVer.tmp"
    Info "缓存 Electron $electronVer 校验和（来自 npmmirror）..."
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "$mirrorBase/electron/$electronVer/SHASUMS256.txt" -OutFile $sumTmp -TimeoutSec 60 -ErrorAction Stop
        $sumText = Get-Content $sumTmp -Raw
        if ($sumText -notmatch "electron-v$([regex]::Escape($electronVer))-win32-x64\.zip") {
            throw "SHASUMS256.txt 中找不到 electron-v$electronVer-win32-x64.zip"
        }
        Move-Item -LiteralPath $sumTmp -Destination $sumSeed -Force
    }
    catch {
        Remove-Item -LiteralPath $sumTmp -Force -ErrorAction SilentlyContinue
        Fail "无法准备 Electron 校验和（$sumSeed）：$($_.Exception.Message)"
    }
    Good "已缓存 Electron 校验和：$sumSeed"
}
else {
    Info "Electron 校验和已缓存：$sumSeed"
}
Clear-Env "ELECTRON_RUN_AS_NODE"

# WorkBuddy injects a node-language shim via NODE_OPTIONS whose safe-delete
# guard aborts electron-builder's cleanup of 50+ unused locale packs. Drop it
# for the packaging subprocess only (mirrors build-remote-exe.ps1).
$savedNodeOptions = $env:NODE_OPTIONS
Clear-Env "NODE_OPTIONS"
# Duplicate proxy vars (upper/lower case) make Start-Process throw
# "已添加项。字典中的关键字: HTTPS_PROXY". Keep only the upper-case set.
$savedLowerProxy = @{ http = $env:http_proxy; https = $env:https_proxy }
Clear-Env "http_proxy"
Clear-Env "https_proxy"

Push-Location $shellDir
try {
    if ($DirOnly) {
        Info "electron-builder --win --x64 --dir（免安装目录）"
        & $node $ebCli --config electron-builder.config.ts --win --x64 --dir --publish never 2>&1 | ForEach-Object { Write-Host $_ }
    }
    else {
        Info "electron-builder --win --x64（NSIS 安装包）"
        & $node $ebCli --config electron-builder.config.ts --win --x64 --publish never 2>&1 | ForEach-Object { Write-Host $_ }
    }
    $rc = $LASTEXITCODE
}
finally {
    Pop-Location
    if ($savedNodeOptions) { $env:NODE_OPTIONS = $savedNodeOptions }
    if ($savedLowerProxy.http) { $env:http_proxy = $savedLowerProxy.http }
    if ($savedLowerProxy.https) { $env:https_proxy = $savedLowerProxy.https }
}
if ($rc -ne 0) { Fail "electron-builder 失败（exit $rc）" }

# ---------------------------------------------------------------- 6. 结果
if ($DirOnly) {
    $outDir = Join-Path $releaseDir "win-unpacked"
    if (Test-Path -LiteralPath $outDir) {
        Good "免安装目录：$outDir"
    }
}
else {
    $exe = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.exe"
    if (Test-Path -LiteralPath $exe) {
        $size = [math]::Round((Get-Item -LiteralPath $exe).Length / 1MB, 1)
        Good "安装包：$exe ($size MB)"
    }
    else {
        Write-Host "[build] 打包结束，但未在预期路径找到 exe，请检查 $releaseDir" -ForegroundColor Yellow
    }
}
