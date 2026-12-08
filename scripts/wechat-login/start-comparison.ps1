param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('bridge', 'qr')]
    [string]$Mode
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$desktop = Join-Path $repo 'desktop\src'
$candidate = Join-Path $desktop 'out\wechat-login-ab'
$electron = Join-Path $desktop 'node_modules\electron\dist\electron.exe'
$dashboard = Join-Path $candidate 'dashboard'
$hostExe = Join-Path $candidate 'octop-sso-host.exe'

foreach ($path in @($electron, $hostExe, (Join-Path $candidate 'package.json'),
        (Join-Path $candidate 'out\main\index.js'), (Join-Path $dashboard 'index.html'))) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Missing comparison build file: $path"
    }
}

$runName = '{0}-{1}-{2}' -f [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'), $Mode, $PID
$runDir = Join-Path $repo "logs\wechat-login-ab\$runName"
New-Item -ItemType Directory -Path $runDir -Force | Out-Null

$env:OCTOP_WECHAT_LOGIN_BENCHMARK = $Mode
$env:OCTOP_SSO_HOST = $hostExe
$env:OCTOP_DASHBOARD_DIR = $dashboard
$env:OCTOP_DASHBOARD_DEV = '0'
$env:OCTOP_DASHBOARD_UPDATE = '0'
$env:OCTOP_HOME = Join-Path $runDir 'home'
$env:OCTOP_DESKTOP_DATA_DIR = Join-Path $runDir 'desktop-data'
$env:OCTOP_LOG_DIR = $runDir
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:OCTOP_DESKTOP_URL, Env:OCTOP_DESKTOP_BACKEND_URL -ErrorAction SilentlyContinue

Write-Host "WeChat login comparison: $Mode"
Write-Host "Log: $(Join-Path $runDir 'desktop.log')"
$process = Start-Process -FilePath $electron -ArgumentList ('"{0}"' -f $candidate) -WorkingDirectory $desktop -PassThru -Wait
exit $process.ExitCode
