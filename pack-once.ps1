<#
.SYNOPSIS
    一次性完整打包：走镜像 + NSIS 单文件 exe（参数已固化）

.DESCRIPTION
    包装 build-exe.ps1，固化以下参数：
      -Mirror   走 npmmirror 镜像下载 NSIS / winCodeSign（国内网络必开）
      完整打包  产出 desktop\src\release\Octop-desktop-windows-amd64-<version>.exe
                （不是 -DirOnly 免安装目录）

    产物：desktop\src\release\Octop-desktop-windows-amd64-<version>.exe

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\pack-once.ps1

    看参数细节或改选项请直接调 build-exe.ps1。
#>
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$builder = Join-Path $root "build-exe.ps1"

Write-Host "[pack-once] 走镜像打完整 NSIS 单文件 exe ..." -ForegroundColor Cyan
& $builder -Mirror
$rc = $LASTEXITCODE
if ($null -ne $rc -and $rc -ne 0) {
    Write-Host "[pack-once] 打包失败（exit $rc）" -ForegroundColor Red
}
exit $rc
