<#
.SYNOPSIS
    构建绿色版 Octop 并安装组件（仓库根目录入口）。

.DESCRIPTION
    这是 utils\fix-green-capsule-cinema.ps1 的转发脚本，放在仓库根目录，
    这样在仓库根的 PowerShell 里可以直接：

        .\fix-green-capsule-cinema.ps1

    真正的实现与完整说明在 utils\fix-green-capsule-cinema.ps1，
    本文件只做定位与参数转发，不含任何逻辑。

    参数与 utils 下的脚本完全一致：
      -GreenRoot      绿色版根目录（含 Octop.exe 的那一层），默认自动查找
      -CapsuleSource  Capsule Cinema 源码目录（默认用 <repo>\capsule-cinema）
      -ReaVideoSource rea-video 源码目录（默认用 <repo>\rea-video）
      -PythonSource   便携 Python 运行时来源
      -PackagesSource 第三方包目录（site-packages 内容）
      -SkipBuild      跳过「构建绿色版」，只在已有产物上安装
      -NoRun          装完不启动
      -Check          只检查不修改
      -Force          已就位也强制重新安装
#>
[CmdletBinding()]
param(
    [string]$GreenRoot = "",
    [string]$CapsuleSource = "",
    [string]$ReaVideoSource = "",
    [string]$PythonSource = "",
    [string]$PackagesSource = "",
    [switch]$SkipBuild,
    [switch]$NoRun,
    [switch]$Check,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$target = Join-Path $scriptDir "utils\fix-green-capsule-cinema.ps1"
if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
    Write-Host "[fix-capsule] ERROR: 找不到实现脚本：$target" -ForegroundColor Red
    exit 1
}

# 原样转发全部参数
$forward = @{
    GreenRoot = $GreenRoot
    CapsuleSource = $CapsuleSource
    ReaVideoSource = $ReaVideoSource
    PythonSource = $PythonSource
    PackagesSource = $PackagesSource
}
if ($SkipBuild) { $forward["SkipBuild"] = $true }
if ($NoRun) { $forward["NoRun"] = $true }
if ($Check) { $forward["Check"] = $true }
if ($Force) { $forward["Force"] = $true }

& $target @forward
exit $LASTEXITCODE
