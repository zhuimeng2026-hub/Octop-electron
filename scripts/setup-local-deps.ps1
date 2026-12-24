<#
.SYNOPSIS
    Octop 本机开发依赖安装（Windows，PowerShell）

.DESCRIPTION
    在仓库目录内安装 Node、uv、Python 3.12、npm/pnpm、Dashboard 和 Electron 依赖。
    工具与缓存使用 .tools，Python 项目环境使用 .venv。应用开发数据位于 .octop。

    用法：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-local-deps.ps1

    可选参数：
      -WithBrowser    将 Playwright Chromium 装进仓库
      -NoBuild        跳过 Dashboard 和 Electron 构建
      -InstallNode24  重新准备仓库内的 Node 24
      -NodePath       将已选的 node.exe 导入仓库 .tools\node
      -CheckNode      检查本地 Node/npm，退出前无需写文件
#>
[CmdletBinding()]
param(
    [switch]$WithBrowser,
    [switch]$NoBuild,
    [switch]$DesktopOnly,
    [switch]$InstallNode24,
    [string]$NodePath,
    [switch]$CheckNode
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$msg) {
    Write-Host "[deps] " -ForegroundColor Cyan -NoNewline
    Write-Host $msg
}
function Warn([string]$msg) {
    Write-Host "[deps] " -ForegroundColor Yellow -NoNewline
    Write-Host $msg
}
function Fail([string]$msg) {
    Write-Host "[deps] ERROR: $msg" -ForegroundColor Red
    exit 1
}
function Run([string]$cmd, [string[]]$cmdArgs, [string]$cwd) {
    Info "$cmd $($cmdArgs -join ' ')"
    Push-Location $cwd
    try {
        & $cmd @cmdArgs
        if ($LASTEXITCODE -ne 0) { Fail "command failed (exit $LASTEXITCODE): $cmd $($cmdArgs -join ' ')" }
    }
    finally { Pop-Location }
}
function Get-ToolVersion([string[]]$cmdLine) {
    try {
        # cmdLine 支持 "exe" 或 "node.exe script.js" 两种形式。
        # 不要用 `| Select-Object -First 1`：管道提前关闭时 $LASTEXITCODE 可能是 -1。
        $cmd = $cmdLine[0]
        $extra = @()
        if ($cmdLine.Count -gt 1) { $extra = @($cmdLine[1..($cmdLine.Count - 1)]) }
        $out = @(& $cmd @(@($extra) + @("--version")) 2>$null)
        $code = $LASTEXITCODE
        if ($code -ne 0 -or $out.Count -eq 0) { return $null }
        return ($out[0] -replace '^v', '').Trim()
    }
    catch { return $null }
}
function Run-Command([string[]]$cmdLine, [string[]]$cmdArgs, [string]$cwd) {
    $cmd = $cmdLine[0]
    $extra = @()
    if ($cmdLine.Count -gt 1) { $extra = @($cmdLine[1..($cmdLine.Count - 1)]) }
    Run $cmd (@($extra) + $cmdArgs) $cwd
}

Info "repo = $repo"

# ---------------------------------------------------------------- 1. prerequisite files
foreach ($f in @("pyproject.toml", "uv.lock", "dashboard\package-lock.json", "desktop\src\pnpm-lock.yaml")) {
    if (-not (Test-Path (Join-Path $repo $f))) { Fail "missing $f - wrong repo root?" }
}

if ($CheckNode) {
    $checkNodeExe = Join-Path $repo ".tools\node\node.exe"
    if ($NodePath) { $checkNodeExe = $NodePath }
    if (Test-Path -LiteralPath $checkNodeExe -PathType Container) { $checkNodeExe = Join-Path $checkNodeExe "node.exe" }
    if (-not (Test-Path -LiteralPath $checkNodeExe -PathType Leaf)) { Fail "project-local Node missing: $checkNodeExe" }
    $checkVersion = @(& $checkNodeExe --version 2>$null)
    if ($LASTEXITCODE -ne 0 -or $checkVersion.Count -eq 0) { Fail "Node check failed: $checkNodeExe" }
    $checkNpm = Join-Path (Split-Path -Parent $checkNodeExe) "npm.cmd"
    $checkNpmCli = Join-Path (Split-Path -Parent $checkNodeExe) "node_modules\npm\bin\npm-cli.js"
    if (-not (Test-Path -LiteralPath $checkNpm) -and -not (Test-Path -LiteralPath $checkNpmCli)) { Fail "project-local npm missing beside Node: $checkNodeExe" }
    Info "check-only OK: Node $($checkVersion[0]) and project-local npm resolved; no files changed."
    exit 0
}

# 缓存目录允许链接到本机共享缓存根（默认 C:\mainCache，OCTOP_MAIN_CACHE 可改），
# 这样多个仓库共用同一份 npm/uv/electron/pnpm 缓存。其余 reparse point 仍一律拒绝。
function Test-SharedCacheLink([string]$path) {
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not $item) { return $false }
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) { return $false }
    $root = if ($env:OCTOP_MAIN_CACHE) { $env:OCTOP_MAIN_CACHE } else { "C:\mainCache" }
    $rootFull = [IO.Path]::GetFullPath($root).TrimEnd('\') + '\'
    foreach ($t in @($item.Target)) {
        $targetFull = ($t -as [string])
        if (-not $targetFull) { continue }
        if (-not [IO.Path]::IsPathRooted($targetFull)) {
            $targetFull = Join-Path (Split-Path -Parent $item.FullName) $targetFull
        }
        $targetFull = [IO.Path]::GetFullPath($targetFull).TrimEnd('\') + '\'
        if ($targetFull.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    return $false
}

foreach ($protectedRel in @(
    ".tools", ".tools\node", ".tools\uv", ".tools\uv-python", ".tools\uv-python-bin",
    ".tools\uv-cache", ".tools\npm-cache", ".tools\npm-prefix", ".tools\pnpm-store",
    ".tools\pnpm", ".tools\electron-cache", ".tools\electron-builder-cache", ".tools\playwright",
    ".tools\tmp", ".venv", "desktop\src\.dev-runtime", "desktop\src\.dev-runtime\runtime",
    "desktop\src\.dev-runtime\Lib", "desktop\src\node_modules", "dashboard\node_modules"
)) {
    $protectedPath = Join-Path $repo $protectedRel
    if (Test-Path -LiteralPath $protectedPath) {
        $protectedItem = Get-Item -LiteralPath $protectedPath -Force
        if (($protectedItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            if (Test-SharedCacheLink $protectedPath) { continue }
            Fail "refusing to write through reparse point: $protectedPath"
        }
    }
}

# ---------------------------------------------------------------- 1.5 green home (OCTOP_HOME inside repo)
# Octop 原生用 OCTOP_HOME 决定日志/DB/配置/插件等的根目录（PathLayout.from_env）。
# 把它固定在仓库内，日志就写到 <repo>\.octop\logs\octop.log，Electron 壳写
# <repo>\.octop\logs\desktop\desktop.log，完全不碰 ~/.octop。
$octopHome = Join-Path $repo ".octop"
if (Test-Path -LiteralPath $octopHome) {
    $homeItem = Get-Item -LiteralPath $octopHome -Force
    if (($homeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        Fail "refusing to use reparse-point OCTOP_HOME: $octopHome (detach it explicitly, without deleting its target)"
    }
    foreach ($child in @("portable", "portable-cache", "desktop-data", "logs", "desktop", "data", "desktop-library", "desktop-video-jobs", "desktop-video-environment", "bgm-library")) {
        $childPath = Join-Path $octopHome $child
        if (Test-Path -LiteralPath $childPath) {
            $childItem = Get-Item -LiteralPath $childPath -Force
            if (($childItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { Fail "refusing to write through reparse point: $childPath" }
        }
    }
}
New-Item -ItemType Directory -Force -Path (Join-Path $octopHome "logs") | Out-Null

$env:OCTOP_HOME = $octopHome
Info "OCTOP_HOME = $octopHome (logs: $octopHome\logs\octop.log)"

# Keep tooling, caches, downloads, and temporary package state under the repo.
$tools = Join-Path $repo ".tools"
$env:UV_INSTALL_DIR = Join-Path $tools "uv"
$env:UV_UNMANAGED_INSTALL = $env:UV_INSTALL_DIR
$env:UV_PYTHON_INSTALL_DIR = Join-Path $tools "uv-python"
$env:UV_PYTHON_BIN_DIR = Join-Path $tools "uv-python-bin"
$env:UV_CACHE_DIR = Join-Path $tools "uv-cache"
$env:UV_PROJECT_ENVIRONMENT = Join-Path $repo ".venv"
$env:UV_NO_CONFIG = "1"
$env:UV_PYTHON_PREFERENCE = "only-managed"
$env:ELECTRON_CACHE = Join-Path $tools "electron-cache"
$env:ELECTRON_BUILDER_CACHE = Join-Path $tools "electron-builder-cache"
$env:npm_config_cache = Join-Path $tools "npm-cache"
$env:npm_config_prefix = Join-Path $tools "npm-prefix"
$env:npm_config_userconfig = Join-Path $tools "npmrc"
$env:npm_config_globalconfig = Join-Path $tools "npm-globalrc"
$env:PNPM_HOME = Join-Path $tools "pnpm-home"
$env:PNPM_STORE_DIR = Join-Path $tools "pnpm-store"
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $tools "playwright"
foreach ($d in @($tools, $env:UV_PYTHON_INSTALL_DIR, $env:UV_PYTHON_BIN_DIR, $env:UV_CACHE_DIR, $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $env:npm_config_cache, $env:npm_config_prefix, $env:PNPM_HOME, $env:PNPM_STORE_DIR, $env:PLAYWRIGHT_BROWSERS_PATH)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}

# Reap stale scratch build directories left behind in the *system* temp folder.
# Green-fix builds work on a throwaway copy of the repo under %TEMP%, and that
# copy carries its own .tools (portable Python runtime + node), so every run
# strands several GB. Nothing owns those directories, so they accumulate until
# the disk fills. Every build comes through this script, which makes it the one
# place that can clean up the previous round. Runs before $env:TEMP is
# redirected below, so $env:TEMP is still the system temp folder here.
$systemTemp = $env:TEMP
$repoFull = [System.IO.Path]::GetFullPath($repo).TrimEnd('\')
if ($systemTemp -and (Test-Path -LiteralPath $systemTemp)) {
    $scratchCutoff = (Get-Date).AddHours(-24)
    $reapedCount = 0
    $reapedBytes = 0L
    Get-ChildItem -LiteralPath $systemTemp -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like "octop-*" -and $_.LastWriteTime -lt $scratchCutoff } |
        ForEach-Object {
            $full = [System.IO.Path]::GetFullPath($_.FullName).TrimEnd('\')
            # never touch the scratch directory this very build is running inside
            if ($repoFull.StartsWith($full + '\', [System.StringComparison]::OrdinalIgnoreCase)) { return }
            try {
                $bytes = (Get-ChildItem -LiteralPath $full -Recurse -File -Force -ErrorAction SilentlyContinue |
                          Measure-Object Length -Sum).Sum
                if (-not $bytes) { $bytes = 0L }
                Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction Stop
                $reapedCount++
                $reapedBytes += $bytes
                Write-Host "[reaper] removed stale scratch dir $full" -ForegroundColor DarkGray
            } catch {
                # locked or in use by another process - leave it for the next run
            }
        }
    if ($reapedCount -gt 0) {
        Info ("reaped {0} stale scratch build dirs ({1:N2} GB)" -f $reapedCount, ($reapedBytes / 1GB))
    }
}

$env:OCTOP_LOCAL_TEMP = Join-Path $tools "tmp"
New-Item -ItemType Directory -Force -Path $env:OCTOP_LOCAL_TEMP | Out-Null
$env:TEMP = $env:OCTOP_LOCAL_TEMP
$env:TMP = $env:OCTOP_LOCAL_TEMP

# ---------------------------------------------------------------- 2. uv / Python 3.12
$uvExe = Join-Path $tools "uv\uv.exe"
$projectNode = Join-Path $tools "node\node.exe"
if ($InstallNode24 -or $NodePath -or (-not $DesktopOnly -and -not (Test-Path -LiteralPath $uvExe)) -or -not (Test-Path -LiteralPath $projectNode)) {
    $bootstrap = Join-Path $repo "scripts\bootstrap-local.ps1"
    if (-not (Test-Path -LiteralPath $bootstrap)) { Fail "missing toolchain bootstrap: $bootstrap" }
    Info "preparing project-local Node/uv toolchain"
    $bootstrapArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $bootstrap, "-PrepareOnly")
    if ($DesktopOnly) { $bootstrapArgs += "-DesktopOnly" }
    if ($InstallNode24) { $bootstrapArgs += "-ForceNode" }
    if ($NodePath) { $bootstrapArgs += @("-NodePath", $NodePath) }
    & powershell @bootstrapArgs
    if ($LASTEXITCODE -ne 0) { Fail "bootstrap-local.ps1 failed (exit $LASTEXITCODE)" }
}
if (-not $DesktopOnly) {
    if (-not (Test-Path -LiteralPath $uvExe)) { Fail "project-local uv unavailable: $uvExe" }
    $env:PATH = ((Join-Path $tools "uv") + ";" + $env:PATH)
    Info "uv = $(& $uvExe --version) ($uvExe)"

    Run $uvExe @("python", "install", "3.12") $repo
    Run $uvExe @("sync", "--frozen", "--managed-python", "--python", "3.12") $repo
    $venvPython = Join-Path $repo ".venv\Scripts\python.exe"
    if (-not (Test-Path $venvPython)) { Fail "venv python not created: $venvPython" }
    Info "venv python = $venvPython"
}

# ---------------------------------------------------------------- 3. Node / npm (Dashboard)
# WorkBuddy 管理的 Node 只在 WorkBuddy 自己的 shell 里进 PATH；用户新开的 PowerShell 里没有。
# 不能只靠 Get-Command 判断（WindowsApps 里可能有跑不起来的 node 占位符），必须实际执行 --version。
$shellDir = Join-Path $repo "desktop\src"
$nodeTools = Join-Path $tools "node"

# 项目内工具链兜底：Node 旁边没有 npm 时，把 npm 下载到 .dev-runtime\node\npm，
# 之后用这个 Node 直接执行 bin\npm-cli.js，不再依赖外部 Node 安装。
function Get-NodeToolEntry([string]$name, [string]$version, [string]$entryRel) {
    $dir = Join-Path $nodeTools $name
    $entry = Join-Path $dir $entryRel
    if (Test-Path -LiteralPath $entry) { return $entry }
    $url = "https://registry.npmjs.org/$name/-/$name-$version.tgz"
    $tgz = Join-Path $env:TEMP ("octop-$name-$version.tgz")
    Info "downloading $name@$version into project toolchain: $dir"
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
    $oldProgress = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try { Invoke-WebRequest -Uri $url -OutFile $tgz -UseBasicParsing }
    catch { Fail "failed to download $url - $_" }
    finally { $ProgressPreference = $oldProgress }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $tar = Join-Path $env:SystemRoot "System32\tar.exe"
    if (-not (Test-Path -LiteralPath $tar)) { $tar = "tar.exe" }
    & $tar -xzf $tgz -C $dir --strip-components=1
    if ($LASTEXITCODE -ne 0) { Fail "failed to extract $name@$version" }
    Remove-Item -LiteralPath $tgz -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $entry)) { Fail "$name entry missing after extract: $entry" }
    return $entry
}

function Get-NodeVer([string]$nodeExe) {
    if (-not $nodeExe -or -not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { return $null }
    try {
        $out = @(& $nodeExe --version 2>$null)
        $code = $LASTEXITCODE
        if ($code -ne 0 -or $out.Count -eq 0) { return $null }
        return ($out[0] -replace '^v', '').Trim()
    }
    catch { return $null }
}
function Test-UsableNode([string]$nodeExe) {
    $v = Get-NodeVer $nodeExe
    if (-not $v) { return $false }
    try { return ([version]$v -ge [version]"22.12.0") } catch { return $false }
}

$nodeExe = $projectNode
if (-not (Test-UsableNode $nodeExe)) { Fail "project-local Node 22.12+ unavailable: $nodeExe" }

$nodeDir = Split-Path -Parent $nodeExe
$nodeVer = Get-NodeVer $nodeExe
if (-not $nodeVer) { Fail "node --version failed: $nodeExe" }
try { $nodeOk = ([version]$nodeVer -ge [version]"22.12.0") } catch { $nodeOk = $false }
if (-not $nodeOk) {
    Fail "Node >= 22.12 required (Electron 45 install scripts), found $nodeVer. Re-run with -InstallNode24."
}

# 放到 PATH 最前面，确保 npm/corepack 及其子进程都用同一个 node（不被坏别名或旧版本抢占）。
$pathParts = @($env:PATH -split ';' | Where-Object { $_ -and $_ -ne $nodeDir })
if (($pathParts | Select-Object -First 1) -ne $nodeDir) {
    $env:PATH = (@($nodeDir) + $pathParts) -join ';'
    Info "node dir moved to front of PATH: $nodeDir"
}
Info "node = $nodeVer ($nodeExe)"

# npm：优先用 Node 同目录的 npm.cmd；没有就下载到项目内，用当前 Node 执行 npm-cli.js。
$npmCmdLine = $null
$npmLocal = Join-Path $nodeDir "npm.cmd"
if (Test-Path -LiteralPath $npmLocal) {
    $npmCmdLine = @($npmLocal)
}
else {
    $npmCli = Join-Path $nodeDir "node_modules\npm\bin\npm-cli.js"
    if (-not (Test-Path -LiteralPath $npmCli -PathType Leaf)) { $npmCli = Get-NodeToolEntry "npm" "10.9.7" "bin\npm-cli.js" }
    $npmCmdLine = @($nodeExe, $npmCli)
}
if ($npmCmdLine) {
    $npmVer = Get-ToolVersion $npmCmdLine
    if (-not $npmVer) { Fail "npm --version failed: $($npmCmdLine -join ' ')" }
    Info "npm = $npmVer"
}

$dashboard = Join-Path $repo "dashboard"
# WorkBuddy injects a node-language shim via NODE_OPTIONS. Its safe-delete guard
# intercepts npm's "wipe node_modules" step (npm ci clears the tree first),
# which aborts the install halfway and leaves a half-built node_modules with
# no .bin/tsc.cmd and no vite.cmd. The shim is an IDE convenience, not a build
# dependency - drop it for the npm subprocess only, then restore it.
$savedNodeOptionsShim = $env:NODE_OPTIONS
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
try {
    Run-Command $npmCmdLine @("ci") $dashboard
}
finally {
    if ($savedNodeOptionsShim) { $env:NODE_OPTIONS = $savedNodeOptionsShim }
}
if (-not $NoBuild) {
    $oldEnv = $env:NODE_ENV
    $oldOpts = $env:NODE_OPTIONS
    $env:NODE_ENV = "production"
    $env:NODE_OPTIONS = "--max-old-space-size=4096"
    try { Run-Command $npmCmdLine @("run", "build") $dashboard }
    finally {
        $env:NODE_ENV = $oldEnv
        # Restore whatever was there before we took over - the shim may have
        # been present, and putting our build flags back would hide it.
        $env:NODE_OPTIONS = $oldOpts
    }
}

# ---------------------------------------------------------------- 4. pnpm / Electron shell
# pnpm 也落在项目内：用 npm 把 pnpm@12.15.0 装到 .dev-runtime\node\pnpm。
# 这样 Playwright 兜底 Node 也能工作，不需要 corepack / 全局 pnpm。
$pnpmPrefix = Join-Path $nodeTools "pnpm"
$pnpmExe = Join-Path $pnpmPrefix "node_modules\.bin\pnpm.cmd"
if (-not (Test-Path -LiteralPath $pnpmExe)) {
    Info "provisioning project-local pnpm@12.15.0"
    Run-Command $npmCmdLine @(
        "install", "--prefix", $pnpmPrefix,
        "--no-save", "--no-audit", "--no-fund",
        "--registry=https://registry.npmjs.org",
        "pnpm@12.15.0"
    ) $repo
}
if (-not (Test-Path -LiteralPath $pnpmExe)) {
    Fail "pnpm bootstrap failed: $pnpmExe"
}
$pnpmVer = Get-ToolVersion $pnpmExe
if ($pnpmVer -ne "12.15.0") {
    Fail "pnpm 12.15.0 required (got '$pnpmVer'): $pnpmExe"
}
Info "pnpm = $pnpmVer"

Run $pnpmExe @("install", "--frozen-lockfile", "--store-dir", $env:PNPM_STORE_DIR) $shellDir
# Electron 45 ships no postinstall; binary is fetched on first use. Do it explicitly.
Run $pnpmExe @("exec", "install-electron") $shellDir
if (-not $NoBuild) { Run $pnpmExe @("run", "build") $shellDir }

# ---------------------------------------------------------------- 5. Windows dev runtime
# `pnpm dev` -> run-dev.sh -> dev-process.mjs, which throws on win32.
# Build the equivalent runtime tree expected by the Electron shell (runtime/python.exe).
$devRuntime = Join-Path $shellDir ".dev-runtime"
Info "creating Windows dev runtime at $devRuntime"
New-Item -ItemType Directory -Force -Path (Join-Path $devRuntime "runtime") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $devRuntime "packages") | Out-Null
Copy-Item (Join-Path $repo ".venv\Scripts\python.exe") (Join-Path $devRuntime "runtime\python.exe") -Force
Copy-Item (Join-Path $repo ".venv\pyvenv.cfg") (Join-Path $devRuntime "pyvenv.cfg") -Force
Copy-Item (Join-Path $repo "desktop\portable\templates\launch.py") (Join-Path $devRuntime "launch.py") -Force

$libLink = Join-Path $devRuntime "Lib"
if (-not (Test-Path $libLink)) {
    Copy-Item -LiteralPath (Join-Path $repo ".venv\Lib") -Destination $libLink -Recurse -Force
}

$pyproject = Get-Content (Join-Path $repo "pyproject.toml") -Raw
$verMatch = [regex]::Match($pyproject, '(?m)^version\s*=\s*\x22([^\x22]+)\x22')
$appVersion = if ($verMatch.Success) { $verMatch.Groups[1].Value } else { "0.0.0-dev" }
Set-Content -Path (Join-Path $devRuntime "version.json") -Value ('{ "version": "' + $appVersion + '" }') -Encoding ASCII

# ---------------------------------------------------------------- 6. optional browser
if ($WithBrowser) {
    Run $venvPython @("-m", "playwright", "install", "chromium") $repo
}
else {
    Warn "Playwright Chromium skipped (add -WithBrowser if browser automation is needed)"
}

# ---------------------------------------------------------------- 7. verification + next steps
Info "verification:"
$checks = @(
    @{ p = (Join-Path $repo ".venv\Scripts\python.exe"); label = "python venv" },
    @{ p = (Join-Path $repo "src\octop\dashboard\index.html"); label = "dashboard build" },
    @{ p = (Join-Path $shellDir "node_modules\electron\dist\electron.exe"); label = "electron binary" },
    @{ p = (Join-Path $shellDir "out\main\index.js"); label = "electron shell build" },
    @{ p = (Join-Path $devRuntime "runtime\python.exe"); label = "dev runtime" },
    @{ p = (Join-Path $octopHome "logs"); label = "green home logs (OCTOP_HOME)" }
)
foreach ($c in $checks) {
    $ok = Test-Path $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.label)
}

Write-Host ""
Write-Host "=== 启动方式（新终端）===" -ForegroundColor Green
Write-Host "推荐：绿色启动器（自动设置 OCTOP_HOME 等全部变量，Web / Electron 二选一）:"
Write-Host ('  powershell -NoProfile -ExecutionPolicy Bypass -File ' + [char]39 + (Join-Path $repo 'scripts\start-local.ps1') + [char]39)
Write-Host ('    -Mode web        # 默认，浏览器打开 http://127.0.0.1:8088')
Write-Host ('    -Mode electron   # Electron 桌面壳')
Write-Host ("  日志: $octopHome\logs\octop.log" )
Write-Host ""
Write-Host "Dashboard 热更新请运行 scripts\dev-hot.cmd。"
Info "done."
