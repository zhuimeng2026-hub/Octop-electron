<#
.SYNOPSIS
    只给 capsule-cinema 组件补齐随包 Python 运行时，然后交给 zip-video-components.ps1 打包。

.DESCRIPTION
    build-exe.ps1 -ExportVideoComponents 会把两个组件一起装配，其中 rea-video
    需要 scripts\video-extras-wheels（本地保留的离线 wheel）来预装 OCR/ASR。
    那个目录不在仓库里（体积大、被忽略），缺它整条构建就会中止 —— 而它跟
    capsule-cinema 一点关系都没有。

    本脚本只做 capsule-cinema 这一半：
      1. 复制 base python（组件 .venv 的 pyvenv.cfg 指向它，版本必然匹配）；
      2. 把组件 .venv 的 site-packages 合进随包运行时；
      3. 校验清单入口存在、依赖模块可 import。

    逻辑与 build-exe.ps1 的 4.2.2 节逐条对齐，差别只有两点：
      - 不动 rea-video（沿用 staging 里已装配好的那份，版本未变）；
      - 不做 OCR/ASR 离线预装（那是 rea-video 专属能力）。

.PARAMETER StageRoot
    staging 根目录；默认取 build-exe.ps1 的标准产物路径。
#>
[CmdletBinding()]
param(
    [string]$StageRoot = "",
    [string]$CapsuleCinemaSource = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Info([string]$m) { Write-Host ("[stage] " + $m) -ForegroundColor Cyan }
function Good([string]$m) { Write-Host ("[stage] " + $m) -ForegroundColor Green }
function Fail([string]$m) { Write-Host ("[stage] ERROR: " + $m) -ForegroundColor Red; exit 1 }

$scriptDir = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$repo = (Get-Item (Join-Path $scriptDir "..")).FullName
if (-not $StageRoot) {
    $StageRoot = Join-Path $repo "desktop\src\release\video-components-dist"
}
if (-not $CapsuleCinemaSource) {
    $CapsuleCinemaSource = Join-Path $repo "capsule-cinema"
}

$componentsRoot = Join-Path $StageRoot "staging\components"
if (-not (Test-Path -LiteralPath $componentsRoot)) {
    Fail "找不到装配目录：$componentsRoot"
}

# 版本号唯一来源：仓库根 component-locks.json（managed-registry.ts 也从它派生），不硬编码。
$lockFile = Join-Path $repo "component-locks.json"
if (-not (Test-Path -LiteralPath $lockFile)) {
    Fail "缺少组件版本锁：$lockFile"
}
$locks = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
$capsuleLock = $locks.components.PSObject.Properties["capsule-cinema"]
if (-not $capsuleLock -or [string]$capsuleLock.Value.version -notmatch '^[0-9a-f]{40}$') {
    Fail "component-locks.json 缺少 capsule-cinema 的 40 位 version"
}
$version = [string]$capsuleLock.Value.version
Info "版本锁：$version"

$componentDir = Join-Path $componentsRoot "capsule-cinema\$version"
if (-not (Test-Path -LiteralPath $componentDir)) {
    Fail "组件代码目录不存在：$componentDir`n请先跑 build-exe.ps1 -ExportVideoComponents 完成代码装配。"
}
$pythonDest = Join-Path $componentDir "python"

# --- base python：组件 venv 的 pyvenv.cfg 指向它，版本必然匹配 -------------
$venvCfg = Join-Path $CapsuleCinemaSource ".venv\pyvenv.cfg"
if (-not (Test-Path -LiteralPath $venvCfg)) {
    Fail "组件缺少 .venv\pyvenv.cfg：$venvCfg"
}
$homeLine = Get-Content -LiteralPath $venvCfg -Encoding utf8 |
    Where-Object { $_ -match '^\s*home\s*=' } |
    Select-Object -First 1
if (-not $homeLine) { Fail "pyvenv.cfg 里没有 home 行：$venvCfg" }
$basePython = ($homeLine -replace '^\s*home\s*=\s*', '').Trim()
if (-not (Test-Path -LiteralPath (Join-Path $basePython "python.exe"))) {
    Fail "base python 不存在：$basePython"
}
Info "base python：$basePython"

# --- 复制 base python ------------------------------------------------------
if (Test-Path -LiteralPath $pythonDest) {
    # 随包运行时里有 onnxruntime 这类深层路径，Remove-Item -Recurse 会撞上
    # Windows 的长路径限制。用 robocopy 镜像一个空目录把它清空。
    Info "清掉旧的随包运行时"
    $empty = Join-Path $env:TEMP ("stage-empty-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $empty | Out-Null
    & robocopy.exe $empty $pythonDest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    Remove-Item -LiteralPath $empty -Recurse -Force -ErrorAction SilentlyContinue
    if ($rc -ge 8) { Fail "清理旧的随包运行时失败（robocopy exit $rc）" }
}
New-Item -ItemType Directory -Force -Path $pythonDest | Out-Null
& robocopy.exe $basePython $pythonDest /E /NFL /NDL /NJH /NJS /NP | Out-Null
$rc = $LASTEXITCODE
if ($rc -ge 8) { Fail "复制 base python 失败（robocopy exit $rc）：$basePython" }
Good "base python 就绪"

# --- 合入组件依赖 ----------------------------------------------------------
$venvSite = Join-Path $CapsuleCinemaSource ".venv\Lib\site-packages"
if (-not (Test-Path -LiteralPath $venvSite)) {
    Fail "组件缺少 .venv\Lib\site-packages，无法组装随包运行时"
}
$siteDest = Join-Path $pythonDest "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $siteDest | Out-Null
& robocopy.exe $venvSite $siteDest /E /NFL /NDL /NJH /NJS /NP `
    /XD __pycache__ `
    /XF "*.pyc" "__pycache__" "pip" "pip-*" "setuptools" "setuptools-*" "wheel" "wheel-*" `
        "__editable__*" "*.dist-info" "distutils-precedence.pth" | Out-Null
$rc = $LASTEXITCODE
if ($rc -ge 8) { Fail "复制组件依赖失败（robocopy exit $rc）：$venvSite" }
Good "组件依赖就绪"

# --- 自检：入口存在、依赖模块可 import -------------------------------------
$entry = Join-Path $componentDir "scripts\mcp_server.py"
if (-not (Test-Path -LiteralPath $entry)) {
    Fail "组件缺少清单入口：$entry"
}
$stagedPython = Join-Path $pythonDest "python.exe"
$required = @("moviepy", "mcp", "pydub", "imageio_ffmpeg", "numpy", "PIL", "cv2", "yaml")
$probe = "import importlib,sys`nmods = " + (($required | ForEach-Object { "'" + $_ + "'" }) -join ", ") + "`nmissing = []`nfor m in mods:`n    try:`n        importlib.import_module(m)`n    except Exception as e:`n        missing.append(m + ': ' + str(e))`nprint('MISSING=' + ';'.join(missing))`nsys.exit(1 if missing else 0)"
# 子进程 stderr 在 Stop 模式下会变成终止错误（依赖里的 SyntaxWarning 就是这种情况），
# 就地降级 preference 再恢复。
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    $out = & $stagedPython -c $probe 2>&1 | Out-String
    $probeRc = $LASTEXITCODE
}
finally { $ErrorActionPreference = $prevEap }
if ($probeRc -ne 0) {
    Fail "随包运行时缺少依赖模块：$out"
}
Good "依赖自检通过（$($required.Count) 个模块）"

# --- 自检：本轮新增的商品镜头识别器能被 import ----------------------------
# 探针在组件目录下跑，sys.path 用绝对路径 —— 否则 `from src import ...`
# 会因为相对路径落在仓库根而找不到包。
$probe2 = "import sys`nsys.path.insert(0, r'" + (Join-Path $componentDir "lib") + "')`nfrom src import product_shots`nprint('OK', product_shots.DEFAULT_MODEL)"
$prevEap2 = $ErrorActionPreference
$ErrorActionPreference = "Continue"
try {
    Push-Location $componentDir
    try {
        $out2 = & $stagedPython -c $probe2 2>&1 | Out-String
        $probe2Rc = $LASTEXITCODE
    }
    finally { Pop-Location }
}
finally { $ErrorActionPreference = $prevEap2 }
if ($probe2Rc -ne 0) {
    Fail "组件里 import 不了商品镜头识别器：$out2"
}
Good "商品镜头识别器在随包运行时里可用：$($out2.Trim())"

Info "完成：$componentDir"
