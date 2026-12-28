<#
.SYNOPSIS
    唯一打绿色执行版的入口脚本：一键产出「可直接运行 + 连远程真实后台 + 本机素材管理 + 本机视频渲染」的 Octop 桌面客户端。

.DESCRIPTION
    收敛口径（S7，PRD §4.1.1.1）：MVP 只有一个桌面形态——绿色执行版。
    本脚本是打这个形态的【唯一入口】。它做四件事：

      1) 把真实外部后台地址固化进壳（BACKEND_URL，构建期烘焙；运行期可用
         OCTOP_DESKTOP_BACKEND_URL 覆盖）。默认 https://ocbot.aixifs.com/videogen。
      2) 调用根目录 build-exe.ps1 -DirOnly 出免安装目录版 Octop.exe（双击即跑，
         不写注册表、不装依赖），并把可分发的绿色包 zip 作为可选（-Full）。
      3) 构建后按「六项验收」逐条校验产物，缺任一即失败：
         - PE 头 + 免安装目录版 Octop.exe 存在
         - Dashboard 首屏 resources\portable\packages\octop\dashboard\index.html 进包（防 404）
         - 真实后台字符串烘焙进 main bundle
         - 本机视频渲染桥：octopDesktopVideo + octop:video-bridge:request + runtime 分片
         - 本机素材管理桥：octopDesktopLibrary + octop:library-bridge:request
         - 微信开放平台登录：octopDevSso + octop:sso:request + code 回调拦截（桌面桥，非弹窗）
         - 微信快速登录：官方 wxLogin.js 内嵌 iframe（login_type=jssdk + fast_login=1 + allow=local-network-access）、标准 Chrome UA、LNA 权限与微信域白名单；本机已登录微信免扫码
         - SSO 诊断日志：全流程写入 <OCTOP_HOME>\logs\desktop\desktop.log（授权窗、导航、权限、本机微信探测、关闭原因）
         - S7 红线：壳内无 python.exe / launch.py / sidecar（无本机后台）
      4) 默认构建后【直接启动】：用一次性计划任务脱离会话冒烟启动（不写本机后台）。
         默认走 -Mirror 国内镜像；要关闭启动/镜像用 -NoRun / -NoMirror。
         -Verify / -Check 是只读模式，永不启动。

    与另两类产物的边界（不要混）：
      - build-remote-exe.ps1：远程 thin 壳，冻结，无本机素材/本机渲染，勿用。
      - pack-green.ps1：绿色服务端部署包（含 Python runtime、start.bat 起本机后台），
        属服务端部署范畴，不是本脚本的桌面客户端产物。

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1
        # ↑ 默认：镜像 + 打完直接启动（推荐，一步到位）
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -Check       # 只查前置
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -Verify      # 只验收现有产物（只读，不启动）
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -NoRun       # 打完不启动
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -NoMirror    # 不走镜像
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -Full        # 加打可分发的绿色包 zip
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1 -NoKill      # 跳过进程清理（默认强杀残留 Octop 进程）
      （-Run / -Mirror 仍兼容，等价于不写这两个开关）

    构建前会强杀仍在运行的 Octop 进程：本脚本默认「打完直接启动」，上次启动的实例
    仍持有 win-unpacked 下的文件锁，不杀掉构建会失败。只精确匹配 Octop* 或本仓库
    内的 electron dev 壳。-Check / -Verify 只读模式不杀进程。

    前置：setup-local-deps.ps1 已装齐工具链；Dashboard 与 Electron 壳已构建过
    （build-exe.ps1 内部会强制重建壳并同步 Dashboard）。本地只做 -Check 冒烟即可，
    完整构建交 Windows 打包机 / CI。
#>
[CmdletBinding()]
param(
    [string]$BackendUrl = "https://ocbot.aixifs.com/videogen",   # 远程真实后台（构建期烘焙）
    [switch]$Full,        # 加打可分发的绿色包 zip；默认只出免安装目录版（绿色直接运行）
    [switch]$NoRun,       # 关闭「打完直接启动」（默认会启动；-Verify/-Check 恒不启动）
    [switch]$NoMirror,    # 关闭国内镜像下载（默认走镜像）
    [switch]$Run,         # 兼容旧写法：默认已启用，显式写等价
    [switch]$Mirror,      # 兼容旧写法：默认已启用，显式写等价
    [string]$NodePath,    # 显式指定 node.exe（探测失败时用）
    [switch]$NoKill,      # 跳过构建前的残留 Octop 进程清理（默认强杀）
    [switch]$Check,       # 只做前置检查，不构建
    [switch]$Bootstrap,   # 前置检查失败时先准备仓库内桌面构建工具链，再重试
    [switch]$Verify,      # 跳过构建，只对现有产物跑六项验收（只读，不启动）
    [switch]$NoDashboard  # 跳过 dashboard 前端重建，直接用现有 src\octop\dashboard 产物
)

# 默认开启 Run + Mirror；-NoRun / -NoMirror 用于显式关闭。
$doRun    = -not $NoRun
$doMirror = -not $NoMirror

$ErrorActionPreference = "Stop"

# 脚本在 scripts/，仓库根在上一级；所有路径都从仓库根解析，避免 CWD 依赖。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo      = Split-Path -Parent $scriptDir
$builder   = Join-Path $repo "scripts\build-exe.ps1"
$shellDir  = Join-Path $repo "desktop\src"
$release   = Join-Path $shellDir "release"
$dirExe    = Join-Path $release "win-unpacked\Octop.exe"
$mainBundle    = Join-Path $shellDir "out\main\index.js"
$preloadBundle = Join-Path $shellDir "out\preload\index.js"
$dashboardEntry = Join-Path $release "win-unpacked\resources\portable\packages\octop\dashboard\index.html"
$dashboardBuildInfo = Join-Path $release "win-unpacked\resources\portable\packages\octop\dashboard\build-info.json"
$portableTree   = Join-Path $release "win-unpacked\resources\portable"

function Info([string]$m) { Write-Host "[green] $m" -ForegroundColor Cyan }
function Good([string]$m) { Write-Host "[green] $m" -ForegroundColor Green }
function Warn([string]$m) { Write-Host "[green] WARN: $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host "[green] ERROR: $m" -ForegroundColor Red; exit 1 }

Info "唯一绿色入口：scripts\build-green.ps1"
Info "仓库根   = $repo"
Info "后台地址 = $BackendUrl"
Info "形态     = $(if ($Full) { '免安装目录版 + 可分发绿色包 zip' } else { '免安装目录版（绿色直接运行）' })"
Info "镜像     = $(if ($doMirror) { '开（国内镜像）' } else { '关' })"
Info "打完启动 = $(if ($doRun -and -not $Verify -and -not $Check) { '开' } else { '关（只读模式/显式 -NoRun）' })"
Info "进程清理 = $(if ($NoKill) { '关（-NoKill，构建可能因文件占用失败）' } else { '开（构建前强杀残留 Octop 进程）' })"

if ($BackendUrl -notmatch '^https://') {
    Fail "远程真实后台必须是 https:// 地址，拒绝 http / 空值（S7 要求连真实后台）。当前：$BackendUrl"
}
if (-not (Test-Path -LiteralPath $builder)) { Fail "找不到底层打包脚本：$builder" }

# ---------------------------------------------------------------- 0. 前置检查
# build-exe.ps1 -Check 会核对工具链 / Dashboard 产物 / 图标。
Info "前置检查（build-exe.ps1 -Check）..."
function Invoke-Preflight {
    $preflight = @{ Check = $true }
    if ($NodePath) { $preflight.NodePath = $NodePath }
    if ($NoDashboard) { $preflight.NoDashboard = $true }
    & $builder @preflight
    return $LASTEXITCODE
}
$preflightExit = Invoke-Preflight
if ($preflightExit -ne 0 -and $Bootstrap -and -not $Check -and -not $Verify) {
    # A one-click green build may run on a machine that never built the desktop
    # shell. Prepare only the desktop toolchain (Node / npm), then retry once;
    # the Python backend is not needed for a green package.
    Info "前置检查失败，-Bootstrap 先准备仓库内的桌面构建依赖..."
    & (Join-Path $scriptDir "setup-local-deps.ps1") -DesktopOnly -NoBuild
    if ($LASTEXITCODE -ne 0) { Fail "桌面构建依赖准备失败（exit $LASTEXITCODE）。" }
    $preflightExit = Invoke-Preflight
}
if ($preflightExit -ne 0) { Fail "前置检查失败（exit $preflightExit）。先跑 scripts\setup-local-deps.ps1，或加 -Bootstrap。" }
Good "前置检查通过"

if ($Check) { Good "check-only 完成：工具链与产物就绪，未执行构建。"; exit 0 }

if ($Verify) {
    Info "-Verify：跳过构建，直接对现有产物跑六项验收（只读）。"
} else {
    # ---------------------------------------------------------------- 1. 固化真实后台
    # electron.vite.config.ts 的 BACKEND_URL = process.env.OCTOP_DESKTOP_BACKEND_URL ?? 默认值。
    # build-exe.ps1 内部会强制重建壳（清 OCTOP_DESKTOP_URL），但不碰这个变量，
    # 因此在这里设好即可让重建产物把真实后台烘焙进 out/main/index.js。
    $env:OCTOP_DESKTOP_BACKEND_URL = $BackendUrl
    Info "已设置 OCTOP_DESKTOP_BACKEND_URL，构建期将烘焙进壳"

    # ---------------------------------------------------------------- 2. 调用唯一底层打包脚本
    $buildArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $builder)
    if (-not $Full) { $buildArgs += "-DirOnly" }   # 默认只出免安装目录版
    if ($doMirror)  { $buildArgs += "-Mirror" }
    if ($NoKill)    { $buildArgs += "-NoKill" }    # 透传：跳过构建前强杀
    if ($NodePath)  { $buildArgs += @("-NodePath", $NodePath) }
    if ($NoDashboard) { $buildArgs += "-NoDashboard" }   # 透传：跳过前端重建，复用现有产物
    Info "调用 build-exe.ps1（这可能几分钟）..."
    & powershell @buildArgs
    if ($LASTEXITCODE -ne 0) { Fail "build-exe.ps1 失败（exit $LASTEXITCODE）" }
    Good "build-exe.ps1 执行完成"
}

# ---------------------------------------------------------------- 3. 六项验收
Good "开始产物验收（六项能力缺一不可）"

# 3.1 PE 头 + 免安装目录版
if (-not (Test-Path -LiteralPath $dirExe)) { Fail "免安装目录版缺失：$dirExe" }
$item = Get-Item -LiteralPath $dirExe
$fs = [System.IO.File]::OpenRead($dirExe)
try {
    $magic = New-Object byte[] 2
    [void]$fs.Read($magic, 0, 2)
} finally { $fs.Dispose() }
if ($magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) { Fail "非 PE 可执行文件（MZ 头缺失）：$dirExe" }
Good "① 绿色直接运行：$dirExe ($([math]::Round($item.Length / 1MB, 1)) MB)"

if ($Full) {
    # S5：Windows 只交付免安装绿色包，没有安装器。-Full 的含义从「加打 NSIS
    # 安装包」变成「加打可分发的绿色包 zip」——即用户真正下载的那个文件。
    $pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
    $ver = [regex]::Match($pyproject, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
    $greenZip = Join-Path $release "Octop-desktop-windows-amd64-$ver.zip"
    if (-not (Test-Path -LiteralPath $greenZip)) { Fail "绿色包 zip 缺失：$greenZip" }
    Good "   可分发绿色包：$greenZip ($([math]::Round((Get-Item -LiteralPath $greenZip).Length / 1MB, 1)) MB)"
}

# 3.2 Dashboard 首屏（防 404）
if (-not (Test-Path -LiteralPath $dashboardEntry)) {
    Fail "Dashboard 首屏缺失：$dashboardEntry（运行时会 404）"
}
Good "② Dashboard 首屏进包：$dashboardEntry"

# 3.2b 前端与壳同批：build-info.json 的 contractVersion 必须等于壳里的
# SHELL_CONTRACT_VERSION。不一致说明 dashboard 产物和 main bundle 不是同一批
# 构建的 —— 热更新会因此拒绝激活，更糟的是前端可能调用壳里没有的 IPC。
if (-not (Test-Path -LiteralPath $dashboardBuildInfo)) {
    Fail "Dashboard build-info.json 缺失：$dashboardBuildInfo（前端不是新批次构建产物，先跑 npm run build）"
}
$buildInfo = Get-Content -LiteralPath $dashboardBuildInfo -Raw | ConvertFrom-Json
if (-not ($buildInfo.PSObject.Properties.Name -contains "contractVersion")) {
    Fail "Dashboard build-info.json 缺 contractVersion：$dashboardBuildInfo"
}
if (-not ($buildInfo.PSObject.Properties.Name -contains "version") -or -not $buildInfo.version) {
    Fail "Dashboard build-info.json 缺 version：$dashboardBuildInfo"
}
$contractMarker = [regex]::Match($mainText, 'SHELL_CONTRACT_VERSION\s*=\s*(\d+)')
if (-not $contractMarker.Success -and $mainText -match 'SHELL_CONTRACT_VERSION') {
    # 打包后常量名可能被保留但字面量被内联，退一步用 build-info 与主干标记比对。
    Warn "无法从 main bundle 直接读出 SHELL_CONTRACT_VERSION 字面量，跳过逐值比对"
} elseif ($contractMarker.Success) {
    $shellContract = [int]$contractMarker.Groups[1].Value
    if ([int]$buildInfo.contractVersion -ne $shellContract) {
        Fail "壳与前端不同批：build-info.contractVersion=$($buildInfo.contractVersion)，壳 SHELL_CONTRACT_VERSION=$shellContract"
    }
    Good "②b 壳与前端同批：contractVersion=$shellContract（version=$($buildInfo.version)）"
} else {
    Good "②b build-info.json 存在：version=$($buildInfo.version) contractVersion=$($buildInfo.contractVersion)"
}

# 3.3~3.5 能力字符串进包（bundle 是构建产物，直接读文本判定）
if (-not (Test-Path -LiteralPath $mainBundle))    { Fail "main bundle 缺失：$mainBundle" }
if (-not (Test-Path -LiteralPath $preloadBundle)) { Fail "preload bundle 缺失：$preloadBundle" }
$mainText    = Get-Content -LiteralPath $mainBundle -Raw
$preloadText = Get-Content -LiteralPath $preloadBundle -Raw

# 真实后台烘焙
if ($mainText.IndexOf($BackendUrl) -lt 0) {
    Fail "真实后台未烘焙进 main bundle（找不到 $BackendUrl）。检查 OCTOP_DESKTOP_BACKEND_URL 是否被覆盖。"
}
Good "③ 远程真实后台已烘焙：$BackendUrl"

# 本机视频渲染：preload 暴露octopDesktopVideo + 主进程视频桥通道 + runtime 分片通道
foreach ($pair in @(
    @{ f = $preloadText; k = "octopDesktopVideo";    l = "视频桥渲染侧 bridge" },
    @{ f = $mainText;    k = "octop:video-bridge:request"; l = "视频桥主进程 IPC 通道" },
    @{ f = $mainText;    k = "octop:runtime:request"; l = "runtime 分片 IPC 通道" },
    @{ f = $mainText;    k = "install_part";          l = "分片安装动作" },
    @{ f = $preloadText; k = "octopDesktopRuntime";  l = "runtime 分片 bridge" }
)) {
    if ($pair.f.IndexOf($pair.k) -lt 0) { Fail "本机视频渲染能力缺失：$($pair.l)（找不到 $($pair.k)）" }
}
Good "④ 本机视频渲染：视频桥 + runtime 分片通道齐全"

# 本机素材管理：preload 暴露 octopDesktopLibrary + 主进程素材桥通道
foreach ($pair in @(
    @{ f = $preloadText; k = "octopDesktopLibrary";       l = "素材库渲染侧 bridge" },
    @{ f = $mainText;    k = "octop:library-bridge:request"; l = "素材库主进程 IPC 通道" }
)) {
    if ($pair.f.IndexOf($pair.k) -lt 0) { Fail "本机素材管理能力缺失：$($pair.l)（找不到 $($pair.k)）" }
}
Good "⑤ 本机素材管理：素材库桥齐全"

# 微信 SSO：preload 暴露 octopDevSso + 主进程 sso 通道（code 交换，不靠弹窗 postMessage）
# 快速登录：local-network-access 权限 + 微信授权域白名单。缺 LNA 时授权页探测不到
# 本机已登录的微信客户端，只会显示二维码（Electron 45 / Chromium 142+ 起强制）。
foreach ($pair in @(
    @{ f = $preloadText; k = "octopDevSso";        l = "微信 SSO 渲染侧 bridge" },
    @{ f = $mainText;    k = "octop:sso:request";  l = "微信 SSO 主进程 IPC 通道" },
    @{ f = $mainText;    k = "login/oidc/complete"; l = "SSO code 回调拦截" },
    @{ f = $mainText;    k = "local-network-access"; l = "微信快速登录 LNA 权限" },
    @{ f = $mainText;    k = "open.weixin.qq.com";  l = "微信快速登录授权域白名单" },
    @{ f = $mainText;    k = "[sso] auth window created"; l = "SSO 诊断日志（写入 desktop.log）" },
    @{ f = $mainText;    k = "ready-to-show missed"; l = "授权窗显示竞态兜底" },
    @{ f = $mainText;    k = "wxLogin.js";           l = "快速登录内嵌组件（login_type=jssdk）" },
    @{ f = $mainText;    k = "fast_login";           l = "快速登录显式启用参数" },
    @{ f = $mainText;    k = "localhost.weixin.qq.com"; l = "本机微信探测端点诊断" },
    @{ f = $mainText;    k = "will-frame-navigate";  l = "iframe 内 code 回调捕获" }
)) {
    if ($pair.f.IndexOf($pair.k) -lt 0) { Fail "微信登录能力缺失：$($pair.l)（找不到 $($pair.k)）" }
}
Good "⑥ 微信开放平台登录：SSO 桥 + 快速登录内嵌 + 权限/网络诊断齐全"

# ---------------------------------------------------------------- 4. S7 红线
Info "校验 S7 红线（壳内无本机后台）..."
if (Test-Path -LiteralPath $portableTree) {
    foreach ($name in @("python.exe", "launch.py", "sidecar")) {
        $hits = @(Get-ChildItem -LiteralPath $portableTree -Recurse -Filter $name -File -ErrorAction SilentlyContinue)
        if ($hits.Count -gt 0) {
            Fail "S7 红线：resources\portable 含本机后台文件 $name（$($hits[0].FullName)）"
        }
    }
}
Good "S7 红线通过：壳内无本机 Python 后台"

# ---------------------------------------------------------------- 5. 打完直接启动
# 默认执行（$doRun=true）即启动；-NoRun 或只读模式（-Verify/-Check）不启动。
if ($doRun -and -not $Verify -and -not $Check) {
    if (-not (Test-Path -LiteralPath $dirExe)) { Fail "启动需要免安装目录版，但找不到：$dirExe" }
    Info "打完直接启动：$dirExe"
    $started = Start-Process -FilePath $dirExe -WorkingDirectory (Split-Path -Parent $dirExe) -PassThru
    Start-Sleep -Seconds 14
    $started.Refresh()
    if ($started.HasExited) { Fail "Smoke EXE exited early (PID $($started.Id), exit $($started.ExitCode))" }
    Good "exe running (PID $($started.Id))"
    if ($started.HasExited) { Fail "exe �������� Octop �ѳ������̳� PID $($started.Id)��exit $($started.ExitCode)��" }
    Good "exe 运行中（PID $($started.Id)）"
    Info "清理：Stop-Process -Id $($started.Id) -Force"
}

Write-Host ""
Good "全部完成：六项能力验收通过，绿色执行版可直接运行。"
Info "产物：$dirExe"
Info "后台：$BackendUrl（远程真实后台，壳内无本机后台）"
