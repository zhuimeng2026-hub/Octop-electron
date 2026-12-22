#requires -Version 5.1
<#
  重新打包 rea-video / capsule-cinema 视频组件（管理员权限执行）。

  用法：
    1. 打开文件资源管理器，进入 D:\Octop-electron\scripts
    2. 右键 run-component-export-admin.ps1 -> "使用 PowerShell 运行"
       若右键菜单没有该项：先以管理员身份打开 PowerShell，再执行
       powershell -NoProfile -ExecutionPolicy Bypass -File "D:\Octop-electron\scripts\run-component-export-admin.ps1"

  日志固定写到：
    logs\component-export-admin-LATEST.log   （覆盖，便于监控）
    logs\component-export-admin-<时间戳>.log （历史留存）

  产物目录：
    desktop\src\release\video-components-dist\
#>

$ErrorActionPreference = 'Continue'

$repo = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repo 'logs'
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir | Out-Null
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$latestLog = Join-Path $logDir 'component-export-admin-LATEST.log'
$archiveLog = Join-Path $logDir "component-export-admin-$stamp.log"

$principal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '[run] 需要管理员权限。请右键 -> 以管理员身份运行 PowerShell 后再执行本脚本。' -ForegroundColor Red
    exit 1
}

Write-Host "[run] 日志：$latestLog" -ForegroundColor Cyan
Write-Host '[run] 开始打包视频组件（约 1.7 GB，请耐心等待）…' -ForegroundColor Cyan

$buildScript = Join-Path $PSScriptRoot 'build-exe.ps1'
# -SkipDashboardSync：组件包只含 Python 运行时 + 组件代码，与 Dashboard 静态资源无关。
# Dashboard 已在开发态同步完成，跳过可省一次完整前端构建。
& powershell -NoProfile -ExecutionPolicy Bypass -File $buildScript -ExportVideoComponents -SkipDashboardSync 2>&1 |
    Tee-Object -FilePath $latestLog

if ($null -eq $LASTEXITCODE) {
    $exitCode = 1
    Write-Host '[run] 错误：打包进程没有返回退出码（脚本可能在启动阶段失败）。' -ForegroundColor Red
}
else {
    $exitCode = $LASTEXITCODE
}
if (Test-Path -LiteralPath $latestLog) {
    Copy-Item -LiteralPath $latestLog -Destination $archiveLog -Force
}

$dist = Join-Path $repo 'desktop\src\release\video-components-dist'
Write-Host ''
Write-Host '[run] ================= 结果摘要 =================' -ForegroundColor Cyan
Write-Host "[run] build-exe 退出码：$exitCode"

if (Test-Path -LiteralPath $dist) {
    # 排除手动调试留下的 *-test.zip，只列正式组件包。
    $zips = Get-ChildItem -LiteralPath $dist -Filter '*.zip' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike '*-test.zip' }
    if ($zips) {
        foreach ($z in $zips) {
            $hash = (Get-FileHash -LiteralPath $z.FullName -Algorithm SHA256).Hash.ToLower()
            Write-Host ("[run] ZIP {0}  {1} MB  sha256={2}" -f $z.Name, [math]::Round($z.Length / 1MB, 1), $hash)
        }
    }
    else {
        Write-Host '[run] 警告：没有生成任何组件 ZIP。' -ForegroundColor Yellow
    }
    $manifest = Join-Path $dist 'release-manifest.json'
    Write-Host ("[run] release-manifest.json 存在：{0}" -f (Test-Path -LiteralPath $manifest))
}
else {
    Write-Host "[run] 警告：产物目录不存在：$dist" -ForegroundColor Yellow
}

Write-Host "[run] 完整日志：$latestLog"
exit $exitCode
