<#
.SYNOPSIS
    产出桌面壳的「纯绿色目录版」：解压即用，配置随目录搬迁。

.DESCRIPTION
    桌面壳（Electron）的绿色版就是一个免安装目录：

      Octop-desktop-windows-amd64-<version>\
        Octop.exe
        resources\        内嵌 Dashboard 静态前端
        data\             本机配置（首次启动自动生成）
        使用说明.txt

    所有本机状态都写在 data\ 里：外部应用配置、客户端设置、日志、
    运行时分片、视频作业缓存。把整个目录拷到另一台机器（或 U 盘），
    插上就能继续用，不需要安装、不写注册表、不依赖系统 Python。

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-green-desktop.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-green-desktop.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-green-desktop.ps1 -SkipBuild
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$SkipBuild,
    [switch]$DirOnly,
    # 重新打包时保留已有的 data 目录（本机配置不丢）。默认保留，
    # 只有显式 -ResetData 才会清空。
    [switch]$ResetData
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) { Write-Host "[green-desktop] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[green-desktop] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[green-desktop] ERROR: $m" -ForegroundColor Red; exit 1 }

$shellDir   = Join-Path $repo "desktop\src"
$releaseDir = Join-Path $shellDir "release"
$unpacked   = Join-Path $releaseDir "win-unpacked"
$exe        = Join-Path $unpacked "Octop.exe"
$distDir    = Join-Path $releaseDir "green"

# ---------------- 0. 版本 ----------------
$pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
$verMatch = [regex]::Match($pyproject, '(?m)^version\s*=\s*"([^"]+)"')
if (-not $verMatch.Success) { Fail "pyproject.toml 中找不到 version 字段" }
$appVersion = $verMatch.Groups[1].Value

# ---------------- 1. 前置检查 ----------------
$checks = @(
    @{ p = $exe;                              l = "免安装目录 (win-unpacked\Octop.exe)" },
    @{ p = (Join-Path $unpacked "resources");  l = "内嵌前端 (resources)" }
)
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) {
    Fail "缺少免安装目录。先跑：powershell -File .\scripts\build-exe.ps1 -DirOnly"
}
if ($Check) {
    Good "check-only 通过：免安装目录齐全。"
    exit 0
}

# ---------------- 2. 构建免安装目录 ----------------
if (-not $SkipBuild) {
    Info "构建免安装目录（build-exe.ps1 -DirOnly）..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo "scripts\build-exe.ps1") -DirOnly
    if ($LASTEXITCODE -ne 0) { Fail "build-exe.ps1 -DirOnly 失败（exit $LASTEXITCODE）" }
}

# ---------------- 3. 准备绿色目录 ----------------
$stageName = "Octop-desktop-windows-amd64-$appVersion"
$stage = Join-Path $distDir $stageName
Info "准备绿色目录：$stage"

$dataDir = Join-Path $stage "data"

# 本机配置不随重新打包丢失：先把已有的 data 目录挪到一边，程序文件替换
# 完成后再放回去。
$keptData = $null
if ((Test-Path -LiteralPath $dataDir) -and -not $ResetData) {
    $keptData = Join-Path $distDir "_data-keep"
    if (Test-Path -LiteralPath $keptData) {
        Remove-Item -LiteralPath $keptData -Recurse -Force
    }
    Move-Item -LiteralPath $dataDir -Destination $keptData
    Info "已保留原有 data 目录（配置不丢）"
}

if (Test-Path -LiteralPath $stage) {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $stage | Out-Null

# 复制免安装目录的全部内容（exe / resources / 依赖）
& robocopy.exe $unpacked $stage /E /NFL /NDL /NJH /NJS /NP | Out-Null
$rc = $LASTEXITCODE
if ($rc -ge 8) { Fail "复制免安装目录失败（robocopy exit $rc）" }
Good "程序文件已复制"

# 放回本机配置
if ($keptData) {
    Move-Item -LiteralPath $keptData -Destination $dataDir
    Good "本机配置已保留"
}

# 预置 data 目录 —— 本机配置都落在这里，随目录一起搬走
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $dataDir "README.txt"))) {
@"
# 这个目录存放本机配置（外部应用、客户端设置、日志、运行时分片）。
# 整个目录可以连同程序一起拷贝到别的机器或 U 盘，插上即用。
# 删除这个目录等于恢复出厂设置。
"@ | Set-Content -LiteralPath (Join-Path $dataDir "README.txt") -Encoding UTF8
}
Good "data 目录已就绪"

# 使用说明
@"
Octop 桌面版（绿色目录版） $appVersion

启动方式
--------
双击 Octop.exe 即可，无需安装、无需 Python、无需联网安装依赖。

目录结构
--------
  Octop.exe        主程序
  resources\       内嵌的网页前端
  data\            本机配置（外部应用、设置、日志、缓存）
  使用说明.txt      本文件

搬迁到别的机器
--------------
把整个目录复制过去即可。data\ 里的配置会跟着走。

常见问题
--------
1. 提示「未找到外部应用」？
   左侧栏点「外部应用」→「自动配置」，或手动添加 MCP 应用的
   目录、启动命令与参数。配置保存在 data\external-apps.json。

2. 想恢复出厂设置？
   删除整个 data\ 目录后重新启动。

3. 装在 Program Files 下启动不了写配置？
   请将整个目录移到当前用户可写的位置，再运行 Octop.exe。
   绿色目录版请解压到有写权限的位置（如 D 盘或桌面）。
"@ | Set-Content -LiteralPath (Join-Path $stage "使用说明.txt") -Encoding UTF8

# ---------------- 4. 打包 zip ----------------
$zip = Join-Path $distDir "$stageName.zip"
if (Test-Path -LiteralPath $zip) {
    Remove-Item -LiteralPath $zip -Force
}
Info "压缩为 zip：$zip"
# Compress-Archive prints a progress bar that floods the log; -Confirm:$false
# keeps it non-interactive. The archive is built from the directory itself so
# the zip contains one top-level folder, not a bare file tree.
$progress = $ProgressPreference
$ProgressPreference = "SilentlyContinue"
try {
    Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal -Confirm:$false
}
finally { $ProgressPreference = $progress }
if (-not (Test-Path -LiteralPath $zip)) { Fail "压缩失败" }
$zipSize = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
$stageSize = [math]::Round(((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)

# ---------------- 5. 结果 ----------------
Good "绿色目录：$stage ($stageSize MB)"
Good "绿色压缩包：$zip ($zipSize MB)"
Write-Host ""
Write-Host "  分发方式：把 zip 解压到任意可写目录，双击 Octop.exe 即可。" -ForegroundColor Cyan
Write-Host "  本机配置全部在 data\ 目录，随目录一起搬迁。" -ForegroundColor Cyan
