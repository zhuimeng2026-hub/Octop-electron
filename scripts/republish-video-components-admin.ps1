#requires -Version 5.1
<#
  重打包 + 重发布视频组件（管理员权限执行）。

  背景：组件版本锁已从 83011c0d 变为 f3665d0，components-v2 Release 里的 ZIP
  还是旧 SHA 对应的包。客户端安装走「清单 + ZIP + SHA256 校验」，不做 git clone，
  所以必须把 ZIP 和清单同批重出、再覆盖到同一个 Release。

  两步：
    1) build-exe.ps1 -ExportVideoComponents
       重新装配两个组件（含各自 Python 运行时），打 ZIP，写分发清单；
       同时会重出 Electron 壳与 Dashboard 前端（版本锁是编译进壳里的）。
    2) publish-video-components.ps1 -UpdateOnly
       复用已存在的 components-v2 Release，只覆盖附件，不删重建。

  日志：logs\republish-components-LATEST.log（覆盖）+ 带时间戳的历史留存。

  用法（管理员 PowerShell）：
    powershell -NoProfile -ExecutionPolicy Bypass -File "D:\Octop-electron\scripts\republish-video-components-admin.ps1"

  注意：脚本里对 publish 的调用用调用运算符 & + 数组变量，
  不能用 powershell -File（[string[]] 参数传不进去，会报「位置形式参数」）。
#>

$ErrorActionPreference = 'Continue'

$repo = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $repo 'logs'
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir | Out-Null
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$latestLog = Join-Path $logDir 'republish-components-LATEST.log'
$archiveLog = Join-Path $logDir "republish-components-$stamp.log"

$principal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '[run] 需要管理员权限。请以管理员身份运行 PowerShell 后再执行本脚本。' -ForegroundColor Red
    exit 1
}

$dist = Join-Path $repo 'desktop\src\release\video-components-dist'
$buildScript = Join-Path $PSScriptRoot 'build-exe.ps1'
$publishScript = Join-Path $PSScriptRoot 'publish-video-components.ps1'

Write-Host "[run] 日志：$latestLog" -ForegroundColor Cyan
Write-Host '[run] ================ 第 1 步：重打包组件 ================' -ForegroundColor Cyan
Write-Host '[run] 约 1.7 GB 装配 + 600 MB 压缩，请耐心等待…' -ForegroundColor Cyan

# 不加 -SkipDashboardSync：Dashboard 在 12-08 21:12 之后改过
#（VideoBreakdownModal 的「组件版本过旧」文案、legacy 条目清除按钮），
# 跳过同步会把旧的前端打进绿色包。
& powershell -NoProfile -ExecutionPolicy Bypass -File $buildScript -ExportVideoComponents 2>&1 |
    Tee-Object -FilePath $latestLog
$buildExit = $LASTEXITCODE

if ($null -eq $buildExit) {
    Write-Host '[run] 错误：打包进程没有返回退出码。' -ForegroundColor Red
    exit 1
}
if ($buildExit -ne 0) {
    Write-Host "[run] 打包失败（exit $buildExit），不发布。日志：$latestLog" -ForegroundColor Red
    exit $buildExit
}

Write-Host ''
Write-Host '[run] ================ 第 2 步：发布到 components-v2 ================' -ForegroundColor Cyan

# 客户端按附件名 manifest.json 取清单，不能传 release-manifest.json。
$manifestSrc = Join-Path $dist 'release-manifest.json'
$manifestDst = Join-Path $dist 'manifest.json'
if (-not (Test-Path -LiteralPath $manifestSrc)) {
    Write-Host "[run] 错误：找不到分发清单：$manifestSrc" -ForegroundColor Red
    exit 1
}
Copy-Item -LiteralPath $manifestSrc -Destination $manifestDst -Force

# 从清单派生要传的附件清单，避免手写版本号写错。
$catalog = Get-Content -LiteralPath $manifestSrc -Raw -Encoding utf8 | ConvertFrom-Json
$files = @()
foreach ($c in $catalog.components) {
    $zip = Join-Path $dist "$($c.id)-$($c.version).zip"
    if (-not (Test-Path -LiteralPath $zip)) {
        Write-Host "[run] 错误：清单里的组件包不存在：$zip" -ForegroundColor Red
        exit 1
    }
    $files += $zip
}
$files += $manifestDst

Write-Host "[run] 待发布附件 $($files.Count) 个：" -ForegroundColor Cyan
$files | ForEach-Object { Write-Host "[run]   $(Split-Path -Leaf $_)" -ForegroundColor DarkGray }

# 调用运算符 + 数组变量：powershell -File 传不进 [string[]]$Files。
& $publishScript `
    -Slug 'mengxa.com/octop-electron-deploy' `
    -Tag 'components-v2' `
    -UpdateOnly `
    -Files $files 2>&1 | Tee-Object -FilePath $latestLog -Append
$publishExit = $LASTEXITCODE

Write-Host ''
Write-Host '[run] ================= 结果摘要 =================' -ForegroundColor Cyan
Write-Host "[run] 打包退出码：$buildExit"
Write-Host "[run] 发布退出码：$publishExit"

if (Test-Path -LiteralPath $dist) {
    Get-ChildItem -LiteralPath $dist -Filter '*.zip' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike '*-test.zip' } |
        ForEach-Object {
            $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLower()
            Write-Host ("[run] ZIP {0}  {1} MB  sha256={2}" -f $_.Name, [math]::Round($_.Length / 1MB, 1), $hash)
        }
}

Write-Host "[run] 完整日志：$latestLog"
Copy-Item -LiteralPath $latestLog -Destination $archiveLog -Force

if ($publishExit -ne 0) {
    Write-Host '[run] 发布失败 —— 组件仍指向旧包。请查看上面的报错。' -ForegroundColor Red
    exit $publishExit
}

Write-Host ''
Write-Host '[run] ✅ 组件包与清单已更新到 components-v2。' -ForegroundColor Green
Write-Host '[run] 提醒：已构建的壳里烤的仍是旧版本锁，需要重出壳后才认新包。' -ForegroundColor Yellow
exit 0
