<#
.SYNOPSIS
    一键构建「当前代码」的可用 Windows exe（S7 主推形态：绿色执行版）

.DESCRIPTION
    封装 build-exe.ps1（S7 后唯一主推的桌面打包入口），在其上加：
      1. 前置 -Check（工具链 / Dashboard 产物 / 图标）
      2. 构建（默认绿色包 zip；-Quick 只出免安装目录版，构建快）
      3. 产物校验：zip 体积、目录版 PE 头、runtime 分片模块进包、S7 红线（无本机后台）
      4. 可选 -Run：构建后启动目录版 exe 做冒烟（不写本机后台）

    S5：Windows 只交付免安装绿色包（zip），不再产出 NSIS 安装器。
    electron-builder 打 zip 前会先生成 win-unpacked 目录，因此一次构建同时得到
    「绿色包 zip」和「免安装目录版 Octop.exe」两种可执行形态。

    产物（desktop\src\release\）：
      Octop-desktop-windows-amd64-<version>.zip   绿色包（用户下载这个）
      win-unpacked\Octop.exe                      免安装目录版（双击即跑）

    业务 API/WS 走构建期烘焙的外部后台（默认 https://ocbot.aixifs.com/videogen），
    -BackendUrl 可覆盖；运行期可用 OCTOP_DESKTOP_BACKEND_URL 覆盖。

    用法（仓库根目录 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-current.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-current.ps1 -Quick -Run
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-current.ps1 -Mirror
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-current.ps1 -BackendUrl "http://127.0.0.1:8088"
#>
[CmdletBinding()]
param(
    [switch]$Quick,       # 只出免安装目录版（electron-builder --dir），构建快
    [switch]$Run,         # 构建后启动目录版 exe 冒烟
    [switch]$Mirror,      # 传给 build-exe.ps1：用国内镜像下载 Electron / winCodeSign
    [switch]$SkipCheck,   # 跳过前置 -Check
    [string]$BackendUrl,  # 覆盖外部后台地址（构建期烘焙）
    [switch]$Check        # 只做前置检查，不构建
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$shellDir = Join-Path $repo "desktop\src"
$releaseDir = Join-Path $shellDir "release"
$buildScript = Join-Path $repo "build-exe.ps1"

function Info([string]$m) { Write-Host "[current] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[current] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[current] ERROR: $m" -ForegroundColor Red; exit 1 }

# ---------------------------------------------------------------- 0. 版本与产物路径
$pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
$verMatch = [regex]::Match($pyproject, '(?m)^version\s*=\s*"([^"]+)"')
if (-not $verMatch.Success) { Fail "pyproject.toml 中找不到 version 字段" }
$appVersion = $verMatch.Groups[1].Value
$greenZip = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.zip"
$dirExe = Join-Path $releaseDir "win-unpacked\Octop.exe"
$mainBundle = Join-Path $shellDir "out\main\index.js"
$preloadBundle = Join-Path $shellDir "out\preload\index.js"

Info "版本 = $appVersion"
Info "形态 = $(if ($Quick) { '免安装目录版（--dir）' } else { '绿色包 zip + 免安装目录版' })"

# ---------------------------------------------------------------- 1. 前置检查
if (-not $SkipCheck) {
    Info "前置检查（build-exe.ps1 -Check）..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File $buildScript -Check
    if ($LASTEXITCODE -ne 0) { Fail "前置检查失败（exit $LASTEXITCODE）" }
    Good "前置检查通过"
}
if ($Check) { Good "check-only 完成，未执行构建"; exit 0 }

# ---------------------------------------------------------------- 2. 外部后台地址
if ($BackendUrl) {
    $env:OCTOP_DESKTOP_BACKEND_URL = $BackendUrl
    Info "构建期烘焙外部后台 = $BackendUrl"
}

# ---------------------------------------------------------------- 3. 构建
# -SkipCheck 只跳过本脚本的前置检查；build-exe.ps1 没有这个参数，不要传过去。
$buildArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $buildScript)
if ($Quick) { $buildArgs += "-DirOnly" }
if ($Mirror) { $buildArgs += "-Mirror" }
Info "开始构建（这可能几分钟，日志见上）..."
& powershell @buildArgs
if ($LASTEXITCODE -ne 0) { Fail "build-exe.ps1 失败（exit $LASTEXITCODE）" }
Good "构建命令执行完成"

# ---------------------------------------------------------------- 4. 产物校验
# 绿色包是 zip（PK 头），目录版是可执行文件（MZ 头）——两者验的不是同一种东西。
if (-not $Quick) {
    if (-not (Test-Path -LiteralPath $greenZip)) { Fail "产物缺失：$greenZip" }
    $zipItem = Get-Item -LiteralPath $greenZip
    $zs = [System.IO.File]::OpenRead($greenZip)
    try {
        $zipMagic = New-Object byte[] 4
        [void]$zs.Read($zipMagic, 0, 4)
    } finally { $zs.Dispose() }
    if ($zipMagic[0] -ne 0x50 -or $zipMagic[1] -ne 0x4B) { Fail "不是 zip 文件（PK 头缺失）：$greenZip" }
    Good "绿色包 OK：$greenZip ($([math]::Round($zipItem.Length / 1MB, 1)) MB)"
}
if (-not (Test-Path -LiteralPath $dirExe)) { Fail "产物缺失：$dirExe" }
$dirItem = Get-Item -LiteralPath $dirExe
$fs = [System.IO.File]::OpenRead($dirExe)
try {
    $magic = New-Object byte[] 2
    [void]$fs.Read($magic, 0, 2)
} finally { $fs.Dispose() }
if ($magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) { Fail "非 PE 可执行文件（MZ 头缺失）：$dirExe" }
Good "目录版 OK：$dirExe ($([math]::Round($dirItem.Length / 1MB, 1)) MB)"

# Dashboard 静态入口必须落在 <resources>/portable/packages/octop/dashboard；
# 少一层 portable 时首屏文档会直接 404（S7 路径回归防护）。
$packagedDashboardEntry = Join-Path (Split-Path -Parent $dirExe) "resources\portable\packages\octop\dashboard\index.html"
if (-not (Test-Path -LiteralPath $packagedDashboardEntry)) {
    Fail "Dashboard 入口缺失：$packagedDashboardEntry（首屏会 404）"
}
Good "Dashboard 入口已进包：$packagedDashboardEntry"

# 关键字符串：runtime 分片模块 / IPC 通道 / bridge 必须进包
Info "校验 runtime 分片模块与 IPC 通道进包..."
foreach ($pair in @(
    @{ f = $mainBundle;    k = "octop:runtime:request";  l = "主进程 IPC 通道" },
    @{ f = $mainBundle;    k = "runtime-shards";         l = "runtime 分片缓存路径" },
    @{ f = $mainBundle;    k = "install_part";           l = "分片安装动作" },
    @{ f = $preloadBundle; k = "octopDesktopRuntime";    l = "渲染进程 bridge" }
)) {
    if (-not (Test-Path -LiteralPath $pair.f)) { Fail "bundle 缺失：$($pair.f)" }
    if (-not (Select-String -Path $pair.f -Pattern $pair.k -Quiet)) {
        Fail "$($pair.l) 未进包（$($pair.f) 中找不到 $($pair.k)）"
    }
    Good "已进包：$($pair.l)"
}

# S7 红线：resources\portable 不得含本机 Python 后台
Info "校验 S7 红线（无本机 Python 后台）..."
$portable = Join-Path $shellDir "resources\portable"
$forbidden = @("python.exe", "launch.py", "sidecar")
foreach ($name in $forbidden) {
    $hits = @(Get-ChildItem -LiteralPath $portable -Recurse -Filter $name -File -ErrorAction SilentlyContinue)
    if ($hits.Count -gt 0) {
        Fail "S7 红线：resources\portable 含本机后台文件 $name（$($hits[0].FullName)）"
    }
}
Good "S7 红线通过：resources\portable 无本机后台"

# ---------------------------------------------------------------- 5. 冒烟启动
if ($Run) {
    if (-not (Test-Path -LiteralPath $dirExe)) { Fail "-Run 需要免安装目录版，但找不到：$dirExe" }
    Info "启动冒烟：$dirExe"

    # Electron 主进程会立即 fork 渲染/GPU 子进程，Start-Process 返回的父 PID
    # 可能先退出，直接用它的 HasExited 判断会误报。用一次性计划任务脱离当前
    # 会话启动（某些受限 shell 下 Start-Process 的窗口无法持续），再按进程名核对。
    $taskName = "OctopBuildCurrentVerify"
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    $action = New-ScheduledTaskAction -Execute $dirExe -WorkingDirectory (Split-Path -Parent $dirExe)
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(-1)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 14

    $procs = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'Octop*' })
    if ($procs.Count -gt 0) {
        $mem = [math]::Round((($procs | Measure-Object -Property WorkingSetSize -Sum).Sum / 1MB))
        Good "exe 运行中（$($procs.Count) 进程，合计 $mem MB；PID $($procs[0].ProcessId)）"
        Info "冒烟实例由计划任务 $taskName 启动；清理命令："
        Info "  Stop-ScheduledTask -TaskName '$taskName'; Unregister-ScheduledTask -TaskName '$taskName' -Confirm:`$false; Get-Process Octop | Stop-Process -Force"
    } else {
        Fail "exe 启动后无 Octop 进程存活（计划任务状态：$( (Get-ScheduledTask -TaskName $taskName).State )）"
    }
}

Good "全部完成"
