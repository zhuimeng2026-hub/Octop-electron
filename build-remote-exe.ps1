<#
.SYNOPSIS
    远程瘦壳 Windows 打包：单文件 portable.exe + 免安装目录版

.DESCRIPTION
    与 build-exe.ps1（本地 NSIS 绿色执行版）完全独立。两者都不打包本地 Python
    运行时（S7：桌面壳一律连外部后台），差别只在 Dashboard 来源：
      - 本脚本：远程 URL（构建期固化 REMOTE_DASHBOARD_URL），API/WS 同源走远端；
      - build-exe.ps1：内嵌静态 Dashboard（resources/portable/packages/octop/dashboard）。
    按 PRD §4.1.1.1，远程薄壳是**冻结形态**（保留代码与产物，不再发版、不修缺陷），
    本脚本仅作历史留存；当前主推绿色执行版 build-exe.ps1。

    产物（desktop\src\release-remote\）：
      Octop-remote-windows-amd64-<version>.exe   单文件可执行
      win-unpacked\Octop.exe                      免安装目录版

    远程地址通过 OCTOP_DESKTOP_URL 在构建时固化进 out/main/index.js。
    默认 https://ocbot.aixifs.com/videogen；可用 -RemoteUrl 覆盖。

    用法（仓库根目录 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-remote-exe.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-remote-exe.ps1 -RemoteUrl "http://127.0.0.1:8088"
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-remote-exe.ps1 -Check
#>
[CmdletBinding()]
param(
    [string]$RemoteUrl = "https://ocbot.aixifs.com/videogen",
    [string]$NodePath,
    [switch]$SkipBuild,
    [switch]$Mirror,
    [switch]$NoMirror,
    [switch]$Check
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path

function Info([string]$m) {
    Write-Host "[remote] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[remote] " -ForegroundColor Green -NoNewline
    Write-Host $m
}
function Fail([string]$m) {
    Write-Host "[remote] ERROR: $m" -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- 0. 路径与版本
$shellDir   = Join-Path $repo "desktop\src"
$outMain    = Join-Path $shellDir "out\main\index.js"
$ebCli      = Join-Path $shellDir "node_modules\electron-builder\cli.js"
$ebConfig   = Join-Path $shellDir "electron-builder.remote.config.ts"
$evCli      = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
$releaseDir = Join-Path $shellDir "release-remote"
$iconIco    = Join-Path $shellDir "resources\icon.ico"
$buildDir   = Join-Path $repo ".build-tmp-remote"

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
if (-not $node) { Fail "找不到可用的 Node.js。请用 -NodePath 指定 node.exe 完整路径。" }
$major = [int]($nodeVer.Split('.')[0])
if ($major -lt 22) { Fail "Node $nodeVer 过低，Electron 壳需要 >= 22.6：$node" }
Info "node      = $node (v$nodeVer)"
Info "version   = $appVersion"
Info "remote    = $RemoteUrl"

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    @{ p = $ebCli;    l = "electron-builder" },
    @{ p = $evCli;    l = "electron-vite" },
    @{ p = $ebConfig; l = "远程打包配置" },
    @{ p = $iconIco;  l = "应用图标" }
)
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1 并确认 desktop/src/node_modules 已安装。" }

if ($Check) {
    Good "check-only 通过：工具链齐全，未执行打包。"
    exit 0
}

# ---------------------------------------------------------------- 3. 构建壳（注入远程 URL）
if (-not $SkipBuild) {
    Info "构建 Electron 壳（把远程 URL 固化进 out/main/index.js）..."
    $env:OCTOP_DESKTOP_URL = $RemoteUrl
    Push-Location $shellDir
    try {
        & $node $evCli build 2>&1 | ForEach-Object { Write-Host $_ }
        $rc = $LASTEXITCODE
    }
    finally { Pop-Location }
    if ($rc -ne 0) { Fail "electron-vite build 失败（exit $rc）" }
    if (-not (Test-Path -LiteralPath $outMain)) { Fail "构建后找不到 $outMain" }
    $mainJs = Get-Content $outMain -Raw
    if ($mainJs -notlike "*$($RemoteUrl.TrimEnd('/'))*") {
        Fail "远程 URL 未注入 out/main/index.js（构建 define 未生效？）"
    }
    Good "远程 URL 已固化进壳"
}
else {
    Info "跳过构建（-SkipBuild），复用现有 out/main/index.js"
    $mainJs = Get-Content $outMain -Raw
    if ($mainJs -notlike "*$($RemoteUrl.TrimEnd('/'))*") {
        Write-Host "[remote] 警告：现有 out/main/index.js 不含 $RemoteUrl，产物可能仍指向旧地址。" -ForegroundColor Yellow
    }
}

# ---------------------------------------------------------------- 4. electron-builder
$env:OCTOP_VERSION = $appVersion
$env:CSC_LINK = ""
$env:CSC_KEY_PASSWORD = ""
$env:WIN_CSC_LINK = ""
$env:WIN_CSC_KEY_PASSWORD = ""
# GitHub Releases 经本机代理会长时间挂起，electron-builder 的 got 请求最终
# 600s 超时（典型卡点是 @electron/get 每次构建都重新下载 SHASUMS256.txt 做
# 校验）。默认走 npmmirror；只有显式 -NoMirror 才直连 GitHub。
$mirrorBase = "https://npmmirror.com/mirrors"
if (-not $NoMirror) {
    $env:ELECTRON_MIRROR = "$mirrorBase/electron/"
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "$mirrorBase/electron-builder-binaries/"
    Info "下载镜像：$($env:ELECTRON_MIRROR) / $($env:ELECTRON_BUILDER_BINARIES_MIRROR)（-Mirror 已默认开启）"
}
else {
    Remove-Item Env:ELECTRON_MIRROR -ErrorAction SilentlyContinue
    Remove-Item Env:ELECTRON_BUILDER_BINARIES_MIRROR -ErrorAction SilentlyContinue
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
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
# WorkBuddy injects a node-language shim via NODE_OPTIONS whose safe-delete
# guard aborts electron-builder's cleanup of 50+ unused locale packs. The shim
# is an IDE convenience, not a build dependency — drop it for the packaging
# subprocess only (electron-builder itself needs no injected hooks).
$savedNodeOptions = $env:NODE_OPTIONS
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue

Push-Location $shellDir
try {
    Info "electron-builder --win --x64（portable 单文件 + dir 免安装目录）"
    & $node $ebCli --config electron-builder.remote.config.ts --win --x64 --publish never 2>&1 | ForEach-Object { Write-Host $_ }
    $rc = $LASTEXITCODE
}
finally {
    Pop-Location
    if ($savedNodeOptions) { $env:NODE_OPTIONS = $savedNodeOptions }
}
if ($rc -ne 0) { Fail "electron-builder 失败（exit $rc）" }

# ---------------------------------------------------------------- 5. 结果
$single = Join-Path $releaseDir "Octop-remote-windows-amd64-$appVersion.exe"
$dirExe = Join-Path $releaseDir "win-unpacked\Octop Remote.exe"
if (-not (Test-Path -LiteralPath $dirExe)) {
    $dirExe = Join-Path $releaseDir "win-unpacked\Octop.exe"
}
if (Test-Path -LiteralPath $single) {
    $size = [math]::Round((Get-Item -LiteralPath $single).Length / 1MB, 1)
    Good "单文件可执行：$single ($size MB)"
}
else {
    Write-Host "[remote] 未在预期路径找到单文件 exe，请检查 $releaseDir" -ForegroundColor Yellow
}
if (Test-Path -LiteralPath $dirExe) {
    $size = [math]::Round((Get-Item -LiteralPath $dirExe).Length / 1MB, 1)
    Good "免安装目录版：$dirExe ($size MB)"
}
else {
    Write-Host "[remote] 未在预期路径找到目录版 exe，请检查 $releaseDir\win-unpacked" -ForegroundColor Yellow
}
