<#
.SYNOPSIS
    给「已装 rea-video 组件、但缺 OCR/ASR」的机器单独补依赖，不重新下载 155MB 整包。

.DESCRIPTION
    从 CNB 私有仓库下载轻量 extras 包（约 28MB，解压即用的 site-packages 镜像），
    解压到已装 rea-video 组件的 python/Lib/ 下。全程不调用 pip，绕开 PEP668 / 公网 PyPI。

    凭据走 scripts/cnb_npc_token.py 解析 ~/.ssh/.cnb_token，与发布脚本一致。

    用法：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-rea-video-extras.ps1
      # 或指定组件目录 / 本地已有的 zip：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-rea-video-extras.ps1 `
        -ComponentDir "C:\path\to\components\rea-video\<sha>" -LocalZip "C:\path\rea-video-extras-*.zip"
#>
[CmdletBinding()]
param(
    # rea-video 组件根目录（含 python/ 的那层）。默认自动在常见位置搜索最新版本。
    [string]$ComponentDir = "",
    # 本地已有的 extras zip；不传则从 CNB 下载。
    [string]$LocalZip = "",
    [string]$Slug = "mengxa.com/octop-electron-deploy",
    [string]$Tag = "dist-2026-12-09",
    # 留空则从仓库根 component-locks.json 读取 rea-video 版本锁（唯一来源）。
    [string]$ExtrasVersion = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
function Info([string]$m) { Write-Host "[extras] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[extras] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[extras] ERROR: $m" -ForegroundColor Red; exit 1 }

# --- 版本锁（唯一来源：仓库根 component-locks.json）------------------------
if (-not $ExtrasVersion) {
    $locksFile = Join-Path (Split-Path -Parent $PSScriptRoot) "component-locks.json"
    if (-not (Test-Path -LiteralPath $locksFile)) { Fail "找不到组件版本锁：$locksFile" }
    try {
        $locks = Get-Content -LiteralPath $locksFile -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        Fail "component-locks.json 无法解析：$($_.Exception.Message)"
    }
    if ($locks.schema -ne "octop-component-locks/1") { Fail "component-locks.json schema 不符：$($locks.schema)" }
    $ExtrasVersion = [string]$locks.components.'rea-video'.version
    if ($ExtrasVersion -notmatch '^[0-9a-f]{40}$') { Fail "component-locks.json 的 rea-video.version 不是 40 位小写 hex：$ExtrasVersion" }
    Info "版本锁（component-locks.json）：rea-video=$ExtrasVersion"
}

# --- 定位组件目录 --------------------------------------------------------
if (-not $ComponentDir) {
    $roots = @(
        (Join-Path $env:APPDATA "Octop\components\rea-video"),
        (Join-Path $env:LOCALAPPDATA "Octop\components\rea-video"),
        (Join-Path (Get-Location) "desktop\src\release\win-unpacked\data\components\rea-video")
    )
    foreach ($r in $roots) {
        if (Test-Path -LiteralPath $r) {
            $cand = Get-ChildItem -LiteralPath $r -Directory |
                Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "python\Lib\site-packages") } |
                Sort-Object Name -Descending | Select-Object -First 1
            if ($cand) { $ComponentDir = $cand.FullName; break }
        }
    }
}
if (-not $ComponentDir -or -not (Test-Path -LiteralPath $ComponentDir)) {
    Fail "找不到已装的 rea-video 组件目录，请用 -ComponentDir 指定（目录内应有 python\Lib\site-packages）"
}
$lib = Join-Path $ComponentDir "python\Lib"
if (-not (Test-Path -LiteralPath $lib)) { Fail "组件目录缺少 python\Lib：$lib" }
Info "组件目录：$ComponentDir"

# --- 取 extras zip -------------------------------------------------------
$zipName = "rea-video-extras-$ExtrasVersion.zip"
if ($LocalZip) {
    if (-not (Test-Path -LiteralPath $LocalZip)) { Fail "找不到本地 zip：$LocalZip" }
    $zip = (Resolve-Path -LiteralPath $LocalZip).Path
    Info "使用本地 zip：$zip"
} else {
    $scriptsDir = Join-Path (Split-Path -Parent $PSScriptRoot) "scripts"
    $tokenModule = Join-Path $scriptsDir "cnb_npc_token.py"
    if (-not (Test-Path -LiteralPath $tokenModule)) { Fail "找不到凭据解析模块：$tokenModule" }
    $pyCode = "import sys; sys.path.insert(0, r'$scriptsDir'); from cnb_npc_token import resolve_cnb_token; print(resolve_cnb_token())"
    $token = (& python -c $pyCode 2>&1 | Select-Object -Last 1).Trim()
    if (-not $token -or $token -notmatch '^[A-Za-z0-9]{27}$') { Fail "解析 CNB token 失败：$token" }
    $url = "https://api.cnb.cool/$Slug/-/releases/download/$Tag/$zipName"
    $zip = Join-Path $env:TEMP $zipName
    Info "下载 extras 包（约 28MB）：$url"
    $headers = @{ Authorization = "Bearer $token" }
    try {
        Invoke-WebRequest -Uri $url -Headers $headers -OutFile $zip -TimeoutSec 300 -UseBasicParsing
    } catch {
        Fail "下载失败：$($_.Exception.Message)"
    }
}
$sizeMB = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
Good "extras 包就绪（$sizeMB MB）"

# --- 解压到 site-packages（zip 顶层是 site-packages/）----------------------
$tmp = Join-Path $env:TEMP ("rea-video-extras-unpack-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
    $src = Join-Path $tmp "site-packages"
    if (-not (Test-Path -LiteralPath $src)) { Fail "zip 结构异常：缺少 site-packages/ 顶层目录" }
    Info "覆盖到 $lib（只新增/覆盖 extras 模块，不动 numpy/cv2 等已有依赖）"
    Copy-Item -LiteralPath (Join-Path $src "*") -Destination $lib -Recurse -Force
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

# --- 验证 ----------------------------------------------------------------
$py = Join-Path $ComponentDir "python\python.exe"
if (Test-Path -LiteralPath $py) {
    $check = & $py -c "import sys; sys.path.insert(0, r'$ComponentDir'); from rea_video import api; d=api.call('capabilities',{}); d=d.get('data',d); print('ocr=%s asr=%s' % (d.get('ocr'), d.get('asr')))" 2>&1
    Write-Output "  $check"
}
Good "完成。若 shell 仍在运行，重开拆解会话后 capabilities 即生效。"
