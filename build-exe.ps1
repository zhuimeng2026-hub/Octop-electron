<#
.SYNOPSIS
    Octop Windows 桌面安装包（NSIS exe）本地打包脚本

.DESCRIPTION
    复用本机重建的真 1.0.3b8 绿色目录（desktop\portable\release\Octop-windows-amd64，
    由 pack-green.ps1 从当前源码产出），把最新 Dashboard 构建产物同步进去，
    打成 portable zip，再用 electron-builder 打 NSIS exe。

    产物：
      desktop\src\release\Octop-desktop-windows-amd64-<version>.exe
      （-DirOnly 时产出 desktop\src\release\win-unpacked\ 免安装目录）

    中间产物全部落在项目内，不写 ~/.octop。

    用法（仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -DirOnly
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Mirror
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -NodePath "D:\nodejs\node.exe"
#>
[CmdletBinding()]
param(
    [string]$NodePath,
    [switch]$SkipDashboardSync,
    [switch]$SkipZip,
    [switch]$DirOnly,
    [switch]$Mirror,
    [switch]$Check
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path

function Info([string]$m) {
    Write-Host "[build] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[build] " -ForegroundColor Green -NoNewline
    Write-Host $m
}
function Fail([string]$m) {
    Write-Host "[build] ERROR: $m" -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- 0. 路径与版本
$shellDir      = Join-Path $repo "desktop\src"
$dashboardSrc  = Join-Path $repo "src\octop\dashboard"
# 真 1.0.3b8 绿色包（含产品库 A 组 + B/C 组），由 pack-green.ps1 从当前源码重建。
# 旧 .octop\portable 是 1.4.0 遗留，不要用它打本地完整版。
$greenRoot     = Join-Path $repo "desktop\portable\release\Octop-windows-amd64"
$stage         = Join-Path $shellDir "resources\portable"
$releaseDir    = Join-Path $shellDir "release"
$venvPython    = Join-Path $repo ".venv\Scripts\python.exe"
$ebCli         = Join-Path $shellDir "node_modules\electron-builder\cli.js"
$shellOut      = Join-Path $shellDir "out\main\index.js"
$electronExe   = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$tmpDir        = Join-Path $repo ".build-tmp"

$pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
$verMatch = [regex]::Match($pyproject, '(?m)^version\s*=\s*"([^"]+)"')
if (-not $verMatch.Success) { Fail "pyproject.toml 中找不到 version 字段" }
$appVersion = $verMatch.Groups[1].Value

# ---------------------------------------------------------------- 1. Node
function Get-NodeVersion([string]$path) {
    try {
        $out = @(& $path --version 2>$null)
        if ($LASTEXITCODE -ne 0 -or $out.Count -eq 0) { return $null }
        $v = ($out[0] -replace '^v', '').Trim()
        if ($v -notmatch '^\d+\.\d+\.\d+') { return $null }
        return $v
    }
    catch { return $null }
}

$node = $null
$nodeVer = $null
$candidates = @()
if ($NodePath) { $candidates += $NodePath }
try {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
}
catch { }
$candidates += (Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe")
$wbNodes = @(Get-ChildItem "C:\Users\huawei\.workbuddy\binaries\node\versions\*\node.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)
foreach ($n in $wbNodes) { $candidates += $n.FullName }

foreach ($c in $candidates) {
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $v = Get-NodeVersion $c
    if ($null -ne $v) { $node = $c; $nodeVer = $v; break }
}
if (-not $node) {
    Fail "找不到可用的 Node.js。请用 -NodePath 指定 node.exe 完整路径。"
}
$major = [int]($nodeVer.Split('.')[0])
if ($major -lt 22) {
    Fail "Node $nodeVer 过低，Electron 壳需要 >= 22.6（推荐 24）：$node"
}
Info "node      = $node (v$nodeVer)"
Info "version   = $appVersion"

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    @{ p = $venvPython;                                  l = "Python venv" },
    @{ p = (Join-Path $dashboardSrc "index.html");        l = "Dashboard 构建产物" },
    @{ p = $shellOut;                                     l = "Electron 壳构建产物" },
    @{ p = $electronExe;                                  l = "Electron 二进制" },
    @{ p = $ebCli;                                        l = "electron-builder" },
    @{ p = (Join-Path $greenRoot "runtime\python.exe");   l = "绿色 Python runtime" },
    @{ p = (Join-Path $greenRoot "launch.py");            l = "绿色 launch.py" },
    @{ p = (Join-Path $greenRoot "packages\octop\dashboard\index.html"); l = "绿色包内 Dashboard" },
    @{ p = (Join-Path $shellDir "resources\icon.ico");    l = "应用图标" },
    @{ p = (Join-Path $shellDir "build\installer.nsh");   l = "NSIS 安装脚本" }
)
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1 并确认 npm run build 已完成。" }

if ($Check) {
    Good "check-only 通过：工具链与运行时齐全，未执行打包。"
    exit 0
}

# ---------------------------------------------------------------- 3. 同步 Dashboard
$dashboardDest = Join-Path $greenRoot "packages\octop\dashboard"
if (-not $SkipDashboardSync) {
    Info "同步 Dashboard -> $dashboardDest"
    & robocopy.exe $dashboardSrc $dashboardDest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { Fail "robocopy 同步 Dashboard 失败（exit $rc）" }
    Good "Dashboard 已同步（robocopy exit $rc）"
}
else {
    Info "跳过 Dashboard 同步（-SkipDashboardSync）"
}

# ---------------------------------------------------------------- 4. staging + 绿色 zip
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$zipName = "Octop-portable-windows-amd64-$appVersion.zip"
$zipPath = Join-Path $stage $zipName
$manifest = Join-Path $stage "portable-version.json"

if (-not $SkipZip) {
    Info "压缩绿色运行时（约 4 万文件，可能需要几分钟）..."
    New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
    $packScript = Join-Path $tmpDir "pack_green_zip.py"
    @'
import hashlib, json, pathlib, sys, zipfile

root = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2])
version = sys.argv[3]
manifest_path = pathlib.Path(sys.argv[4])
base = "Octop-windows-amd64"

tmp = out.with_name(out.name + ".tmp")
if tmp.exists():
    tmp.unlink()
count = 0
with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
    z.writestr(base + "/", b"")
    for p in root.rglob("*"):
        if p.is_symlink():
            continue
        rel = p.relative_to(root).as_posix()
        if p.is_dir():
            z.writestr(base + "/" + rel + "/", b"")
        elif p.is_file():
            z.write(p, base + "/" + rel)
            count += 1
tmp.replace(out)
digest = hashlib.sha256(out.read_bytes()).hexdigest()
manifest_path.write_text(
    json.dumps({"version": version, "sha256": digest}) + "\n", encoding="utf-8"
)
print("files=%d size=%d sha256=%s" % (count, out.stat().st_size, digest))
'@ | Set-Content -Path $packScript -Encoding UTF8

    & $venvPython $packScript $greenRoot $zipPath $appVersion $manifest
    if ($LASTEXITCODE -ne 0) { Fail "生成绿色 zip 失败" }
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
else {
    if (-not (Test-Path -LiteralPath $zipPath)) { Fail "SkipZip 但找不到 $zipPath" }
    if (-not (Test-Path -LiteralPath $manifest)) { Fail "SkipZip 但找不到 $manifest" }
    Info "复用已有 zip：$zipPath"
}

Good "绿色包就绪：$zipName"

# ---------------------------------------------------------------- 5. electron-builder
$env:OCTOP_VERSION = $appVersion
$env:OCTOP_PLATFORM = "windows-amd64"
$env:CSC_LINK = ""
$env:CSC_KEY_PASSWORD = ""
$env:WIN_CSC_LINK = ""
$env:WIN_CSC_KEY_PASSWORD = ""
if ($Mirror) {
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
    Info "使用国内镜像下载 NSIS / winCodeSign 二进制"
}
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

# WorkBuddy injects a node-language shim via NODE_OPTIONS whose safe-delete
# guard aborts electron-builder's cleanup of 50+ unused locale packs. Drop it
# for the packaging subprocess only (mirrors build-remote-exe.ps1).
$savedNodeOptions = $env:NODE_OPTIONS
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
# Duplicate proxy vars (upper/lower case) make Start-Process throw
# "已添加项。字典中的关键字: HTTPS_PROXY". Keep only the upper-case set.
$savedLowerProxy = @{ http = $env:http_proxy; https = $env:https_proxy }
Remove-Item Env:http_proxy -ErrorAction SilentlyContinue
Remove-Item Env:https_proxy -ErrorAction SilentlyContinue

Push-Location $shellDir
try {
    if ($DirOnly) {
        Info "electron-builder --win --x64 --dir（免安装目录）"
        & $node $ebCli --config electron-builder.config.ts --win --x64 --dir --publish never 2>&1 | ForEach-Object { Write-Host $_ }
    }
    else {
        Info "electron-builder --win --x64（NSIS 安装包）"
        & $node $ebCli --config electron-builder.config.ts --win --x64 --publish never 2>&1 | ForEach-Object { Write-Host $_ }
    }
    $rc = $LASTEXITCODE
}
finally {
    Pop-Location
    if ($savedNodeOptions) { $env:NODE_OPTIONS = $savedNodeOptions }
    if ($savedLowerProxy.http) { $env:http_proxy = $savedLowerProxy.http }
    if ($savedLowerProxy.https) { $env:https_proxy = $savedLowerProxy.https }
}
if ($rc -ne 0) { Fail "electron-builder 失败（exit $rc）" }

# ---------------------------------------------------------------- 6. 结果
if ($DirOnly) {
    $outDir = Join-Path $releaseDir "win-unpacked"
    if (Test-Path -LiteralPath $outDir) {
        Good "免安装目录：$outDir"
    }
}
else {
    $exe = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.exe"
    if (Test-Path -LiteralPath $exe) {
        $size = [math]::Round((Get-Item -LiteralPath $exe).Length / 1MB, 1)
        Good "安装包：$exe ($size MB)"
    }
    else {
        Write-Host "[build] 打包结束，但未在预期路径找到 exe，请检查 $releaseDir" -ForegroundColor Yellow
    }
}
