<#
.SYNOPSIS
    一次性完整打包：走镜像 + 绿色包 zip（参数已固化）

.DESCRIPTION
    包装 build-exe.ps1，固化以下参数：
      -Mirror   走 npmmirror 镜像下载 Electron / winCodeSign（国内网络必开）
      完整打包  产出 desktop\src\release\Octop-desktop-windows-amd64-<version>.zip
                （不是 -DirOnly 免安装目录）

    S5：Windows 只交付免安装绿色包，不再产出 NSIS 单文件安装器。

    产物：desktop\src\release\Octop-desktop-windows-amd64-<version>.zip

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-once.ps1

    看参数细节或改选项请直接调 build-exe.ps1。
#>
$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$root = (Resolve-Path (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))).Path
$builder = Join-Path $root "scripts\build-exe.ps1"

Write-Host "[pack-once] 走镜像打完整绿色包 zip ..." -ForegroundColor Cyan
& $builder -Mirror
$rc = $LASTEXITCODE
if ($null -ne $rc -and $rc -ne 0) {
    Write-Host "[pack-once] 打包失败（exit $rc）" -ForegroundColor Red
}
exit $rc
