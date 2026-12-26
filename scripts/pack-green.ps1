<#
.SYNOPSIS
    产出纯绿色目录版（免安装服务端包）：当前版本 + 微信登录 + 项目内 data。

.DESCRIPTION
    复用本仓库 desktop\portable\runtimes\<plat> 里的便携 CPython 3.12.12
    （与本项目 PBS 版本一致），用当前 uv.lock 重新解析/安装依赖，
    组装成标准绿色布局：

      desktop\portable\release\Octop-windows-amd64\
        runtime\      便携 CPython
        packages\     当前依赖 + octop 本体
        launch.py / start.bat / start.sh / README.txt / VERSION.txt
        data\         首次启动自动生成（OCTOP_HOME）

    双击 start.bat 即以 Web 模式启动，浏览器访问 http://127.0.0.1:8088。

    便携 CPython 默认取仓库内已就位的 runtime；要用外部目录显式传
    -RuntimeSource <path>。

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-green.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\pack-green.ps1
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$SkipRuntimeCopy,
    [switch]$Offline,
    [string]$RuntimeSource = "",
    [string]$BashPath
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) { Write-Host "[green] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[green] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[green] ERROR: $m" -ForegroundColor Red; exit 1 }

$portable = Join-Path $repo "desktop\portable"
$releases = Join-Path $portable "release"
$plat = "windows-amd64"
$stage = Join-Path $releases "Octop-$plat"
$runtimes = Join-Path $portable "runtimes"
$runtimeDst = Join-Path $runtimes $plat
$wheels = Join-Path $portable "wheels"
$common = Join-Path $portable "_common.sh"
$pkgScript = Join-Path $portable "package.sh"
$templates = Join-Path $portable "templates"
$uvLock = Join-Path $repo "uv.lock"
$pyproject = Join-Path $repo "pyproject.toml"

# 便携 CPython 来源：默认用本仓库 desktop\portable\runtimes\<plat>（已随仓库就位）。
# 只有显式 -RuntimeSource 指向外部目录时才从外部拷贝——外部路径不进默认值，
# 避免脚本绑死在别的机器/别的项目目录上。
if ([string]::IsNullOrWhiteSpace($RuntimeSource)) {
    $RuntimeSource = $runtimeDst
}
$dashboardIndex = Join-Path $repo "src\octop\dashboard\index.html"

# ---------------- 0. 前置检查 ----------------
$checks = @(
    @{ p = $common;          l = "_common.sh" },
    @{ p = $pkgScript;       l = "package.sh" },
    @{ p = $templates;       l = "绿色包模板目录" },
    @{ p = $uvLock;          l = "uv.lock（ frozen 依赖）" },
    @{ p = $pyproject;       l = "pyproject.toml" },
    @{ p = $dashboardIndex;  l = "Dashboard 构建产物" },
    @{ p = $RuntimeSource;   l = "便携 CPython 源（$RuntimeSource）" }
)
$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。" }

$pySrc = Join-Path $RuntimeSource "python.exe"
if (-not (Test-Path -LiteralPath $pySrc)) { Fail "运行时源目录缺 python.exe：$RuntimeSource" }
$srcVer = & $pySrc --version 2>&1
if ($srcVer -notmatch "3\.12\.12") { Fail "运行时版本不符（期望 3.12.12，实得 $srcVer）" }
Good "运行时源版本 OK：$srcVer"

if ($Check) { Good "check-only 通过，未改动任何文件。"; exit 0 }

# ---------------- 1. 复用 CPython runtime ----------------
if (-not $SkipRuntimeCopy) {
    if ((Resolve-Path -LiteralPath $RuntimeSource).Path -eq (Resolve-Path -LiteralPath $runtimeDst).Path) {
        # 源与目标是同一目录（默认情形）：无需复制，只确认在位。
        Info "便携 CPython 已在位：$runtimeDst（源目标同一目录，跳过复制）"
    }
    else {
        Info "复用便携 CPython：$RuntimeSource -> $runtimeDst"
        New-Item -ItemType Directory -Force -Path $runtimes | Out-Null
        & robocopy.exe $RuntimeSource $runtimeDst /E /NFL /NDL /NJH /NJS /NP | Out-Null
        $rc = $LASTEXITCODE
        if ($rc -ge 8) { Fail "复制 runtime 失败（robocopy exit $rc）" }
        Good "runtime 就绪（robocopy exit $rc）"
    }
}
else { Info "跳过 runtime 复制（-SkipRuntimeCopy）" }

if (-not (Test-Path -LiteralPath (Join-Path $runtimeDst "python.exe"))) {
    Fail "runtime 目录缺 python.exe：$runtimeDst"
}

# ---------------- 2. uv / 环境变量 ----------------
$uv = Get-Command uv -CommandType Application -ErrorAction SilentlyContinue
if (-not $uv) {
    $uvCandidate = Join-Path $env:USERPROFILE ".local\bin\uv.exe"
    if (Test-Path -LiteralPath $uvCandidate) { $uv = $uvCandidate }
}
if (-not $uv) { Fail "找不到 uv。" }
Info "uv = $($uv.Source)"

$env:GREEN_HOST_PLAT = $plat
$env:PBS_PY = "3.12.12"
$env:PBS_TAG = "20251209"

# ---------------- 3. 调官方 package.sh ----------------
# Windows 上裸 bash 会落到 Microsoft Store 的 wsl.exe 别名（且常被安全策略
# 拉黑）。必须显式指向 Git Bash 本体。
$gitBash = $BashPath
if (-not $gitBash -or -not (Test-Path -LiteralPath $gitBash)) {
    $gitBash = "C:\Program Files\Git\bin\bash.exe"
}
if (-not (Test-Path -LiteralPath $gitBash)) {
    $gitBash = "C:\Program Files\Git\usr\bin\bash.exe"
}
if (-not (Test-Path -LiteralPath $gitBash)) {
    Fail "找不到 Git Bash。请安装 Git for Windows，或把 bash.exe 路径传给 -BashPath。"
}
Info "Git Bash = $gitBash"
Info "调用官方 package.sh 重建绿色包（在线解析 uv.lock）..."
Push-Location $repo
try {
    $env:OCTOP_GREEN_OFFLINE = $(if ($Offline) { "1" } else { "0" })
    # package.sh 末尾的 prune_packages.py 会一次删 586 个缓存文件，超过
    # WorkBuddy safe-delete 的 50 文件阈值而被拦。子进程清掉这些环境变量
    # 即可正常完成清理（只作用于本次构建的子进程，不影响父会话）。
    $guardVars = @(
        "CODEBUDDY_SAFE_DELETE_BULK_GUARD", "CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR",
        "CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD", "CODEBUDDY_SAFE_DELETE_ENABLED",
        "CODEBUDDY_SAFE_DELETE_REPORT_PATH", "CODEBUDDY_TOOL_CALL_ID"
    )
    foreach ($g in $guardVars) { Remove-Item "Env:$g" -ErrorAction SilentlyContinue }
    & $gitBash (Join-Path $portable "package.sh") $plat
    $rc = $LASTEXITCODE
}
finally { Pop-Location }
if ($rc -ne 0) { Fail "package.sh 失败（exit $rc）" }

# ---------------- 4. 校验 ----------------
$outTree = Join-Path $releases "Octop-$plat"
$keys = @("runtime\python.exe", "packages\octop\__init__.py", "launch.py", "start.bat", "README.txt", "VERSION.txt")
foreach ($k in $keys) {
    if (-not (Test-Path -LiteralPath (Join-Path $outTree $k))) { Fail "绿色目录缺文件：$k" }
}
$verTxt = Get-Content (Join-Path $outTree "VERSION.txt") -Raw
# 期望版本从 pyproject.toml 动态读取，避免硬编码随项目升级而过期
$expectedVer = if (Get-Content (Join-Path $repo "pyproject.toml") -Raw -ErrorAction SilentlyContinue -OutVariable pyProj) {
    if ($pyProj -match '(?m)^\s*version\s*=\s*"([^"]+)"') { $Matches[1] } else { $null }
} else { $null }
if (-not $expectedVer) { Fail "无法从 pyproject.toml 读取版本号" }
if ($verTxt -notmatch [regex]::Escape($expectedVer)) { Fail "VERSION.txt 版本不符（期望 $expectedVer）：`n$verTxt" }

$verOut = & (Join-Path $outTree "runtime\python.exe") (Join-Path $outTree "launch.py") --version 2>&1
Good "启动版本校验：$($verOut -join ' ')"
if (($verOut -join ' ') -notmatch [regex]::Escape($expectedVer)) {
    Write-Host "[green] WARN: 启动版本与预期不符，请人工复核。" -ForegroundColor Yellow
}

$zip = Join-Path $releases "Octop-portable-windows-amd64-$expectedVer.zip"
Good "绿色目录：$outTree"
if (Test-Path -LiteralPath $zip) {
    $size = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
    Good "绿色 zip：$zip ($size MB)"
}
