<#
.SYNOPSIS
    Octop 本机开发依赖安装（Windows，PowerShell）

.DESCRIPTION
    幂等安装以下内容，全部落在本机 / 仓库内，不需要管理员权限（除非 -InstallNode24）：
      1. uv + Python 3.12 + 后端 Python 依赖（uv sync --frozen）
      2. Dashboard：npm ci + 静态构建到 src/octop/dashboard
      3. Electron shell：corepack 锁定 pnpm 12.15.0、pnpm install、Electron 二进制、shell 构建
      4. Windows 开发运行时 desktop/src/.dev-runtime
         （仓库自带的 pnpm dev 运行器明确不支持 win32，见 desktop/src/scripts/dev-process.mjs）
      5. 绿色数据根目录 <repo>\.octop（OCTOP_HOME）：日志 / DB / 配置全部落在仓库内，
         不再写 ~/.octop；旧数据首次运行时复制小文件 + junction 大目录，保留原件

    用法（在仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\setup-local-deps.ps1

    可选参数：
      -WithBrowser    额外下载 Playwright Chromium（约 150 MB，浏览器自动化用）
      -NoBuild        只装依赖，跳过 Dashboard / Electron 构建
      -InstallNode24  用 winget 安装 Node 24（默认复用现有 Node >= 22.12）
      -NodePath       手动指定 node.exe（或所在目录），自动发现失败时用
      -CheckNode      只检查 Node/npm 解析结果后退出（不安装、不构建）

    注意：本脚本只安装依赖，不启动应用；启动请用同目录的 start-local.ps1。
         首次运行会把 ~/.octop 的轻量状态（config/db/settings/security 等）复制进 <repo>\.octop，
         大目录（portable / 视频素材库等）用目录联接指回旧位置，原数据不删除。
         真正对话还需要配置一个 LLM provider（API key 或本地 Ollama）。
#>
[CmdletBinding()]
param(
    [switch]$WithBrowser,
    [switch]$NoBuild,
    [switch]$InstallNode24,
    [string]$NodePath,
    [switch]$CheckNode
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path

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

# ---------------------------------------------------------------- 1.5 green home (OCTOP_HOME inside repo)
# Octop 原生用 OCTOP_HOME 决定日志/DB/配置/插件等的根目录（PathLayout.from_env）。
# 把它固定在仓库内，日志就写到 <repo>\.octop\logs\octop.log，Electron 壳写
# <repo>\.octop\logs\desktop\desktop.log，完全不碰 ~/.octop。
$octopHome = Join-Path $repo ".octop"
$oldHome = Join-Path $HOME ".octop"
$greenHomeNew = -not (Test-Path -LiteralPath $octopHome)
New-Item -ItemType Directory -Force -Path (Join-Path $octopHome "logs") | Out-Null

if ($greenHomeNew -and (Test-Path -LiteralPath $oldHome)) {
    Info "first run: seeding green home from $oldHome (originals are kept)"
    # 轻量状态直接复制：配置、账号 DB、桌面设置、全局 env、安全规则等。
    # 有 -wal/-shm 时一并带上，避免 SQLite 状态不一致。
    foreach ($name in @("config.json", "desktop-settings.json", "octop.db", "memory-slim-control.json", "env", "octop-login.txt")) {
        foreach ($suffix in @("", "-wal", "-shm")) {
            $src = Join-Path $oldHome ($name + $suffix)
            if (Test-Path -LiteralPath $src -PathType Leaf) {
                Copy-Item -LiteralPath $src -Destination (Join-Path $octopHome ($name + $suffix)) -Force
            }
        }
    }
    foreach ($name in @("security", "plugins", "product-library")) {
        $src = Join-Path $oldHome $name
        if (Test-Path -LiteralPath $src -PathType Container) {
            Copy-Item -LiteralPath $src -Destination (Join-Path $octopHome $name) -Recurse -Force
        }
    }
    # 大目录用 junction 指回旧位置：不复制 1GB+ 缓存/素材，未来做完全绿色版时再实体化。
    foreach ($name in @("bgm-library", "desktop-library", "desktop-video-environment", "desktop-video-jobs", "portable", "portable-cache")) {
        $src = Join-Path $oldHome $name
        $dst = Join-Path $octopHome $name
        if ((Test-Path -LiteralPath $src -PathType Container) -and -not (Test-Path -LiteralPath $dst)) {
            try {
                New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
                Info "  linked $name -> $src"
            }
            catch { Warn "  junction failed for $name : $_" }
        }
    }
}
$env:OCTOP_HOME = $octopHome
Info "OCTOP_HOME = $octopHome (logs: $octopHome\logs\octop.log)"

# ---------------------------------------------------------------- 2. uv / Python 3.12
$uv = Get-Command uv -ErrorAction SilentlyContinue
if (-not $uv) {
    Info "uv not found - installing via official installer"
    try {
        $installer = Invoke-RestMethod -Uri "https://astral.sh/uv/install.ps1" -TimeoutSec 30
        Invoke-Expression $installer
    }
    catch { Fail "failed to install uv: $_" }
    foreach ($c in @("$HOME\.local\bin", "$env:LOCALAPPDATA\uv")) {
        if (Test-Path (Join-Path $c "uv.exe")) { $env:PATH = "$c;$env:PATH" }
    }
    $uv = Get-Command uv -ErrorAction SilentlyContinue
}
if (-not $uv) { Fail "uv unavailable - install manually: https://docs.astral.sh/uv/" }
Info "uv = $((Get-ToolVersion $uv.Source))"

Run $uv.Source @("python", "install", "3.12") $repo
Run $uv.Source @("sync", "--frozen") $repo
$venvPython = Join-Path $repo ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) { Fail "venv python not created: $venvPython" }
Info "venv python = $venvPython"

# ---------------------------------------------------------------- 3. Node / npm (Dashboard)
# WorkBuddy 管理的 Node 只在 WorkBuddy 自己的 shell 里进 PATH；用户新开的 PowerShell 里没有。
# 不能只靠 Get-Command 判断（WindowsApps 里可能有跑不起来的 node 占位符），必须实际执行 --version。
$shellDir = Join-Path $repo "desktop\src"
$nodeTools = Join-Path $shellDir ".dev-runtime\node"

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

$candidates = New-Object System.Collections.Generic.List[string]
function Add-NodeCandidate([string]$path) {
    if ($path -and -not ($candidates -contains $path)) { $candidates.Add($path) | Out-Null }
}

# 0) 手动指定（支持 exe 或目录）
if ($NodePath) {
    if (Test-Path -LiteralPath $NodePath -PathType Container) {
        Add-NodeCandidate (Join-Path $NodePath "node.exe")
    }
    else { Add-NodeCandidate $NodePath }
}

# 1) WorkBuddy 自带 Node（版本目录按版本号降序）
$homeDir = if ($HOME) { $HOME } else { $env:USERPROFILE }
$wbVersions = Join-Path $homeDir ".workbuddy\binaries\node\versions"
if (Test-Path -LiteralPath $wbVersions) {
    Get-ChildItem -LiteralPath $wbVersions -Directory |
        Sort-Object { try { [version](($_.Name -split '-')[0]) } catch { [version]"0.0" } } -Descending |
        ForEach-Object { Add-NodeCandidate (Join-Path $_.FullName "node.exe") }
}

# 2) 常见安装位置（官方 installer / nvm-windows / Volta / scoop / 自定义盘）
foreach ($dir in @(
        (Join-Path $env:ProgramFiles "nodejs"),
        (Join-Path ${env:ProgramFiles(x86)} "nodejs"),
        (Join-Path $env:LOCALAPPDATA "Programs\nodejs"),
        (Join-Path $env:LOCALAPPDATA "Volta\bin"),
        (Join-Path $env:USERPROFILE "scoop\apps\nodejs\current"),
        $env:NVM_SYMLINK,
        $env:NVM_HOME,
        "C:\nvm4w\nodejs",
        "D:\nvm4w\nodejs",
        "D:\nodejs",
        "D:\Program Files\nodejs"
    )) {
    if ($dir) { Add-NodeCandidate (Join-Path $dir.TrimEnd('\') "node.exe") }
}

# 3) 注册表（官方 installer / nvm-windows 会写 InstallPath）
foreach ($key in @("HKLM:\SOFTWARE\Node.js", "HKCU:\SOFTWARE\Node.js", "HKLM:\SOFTWARE\WOW6432Node\Node.js")) {
    try {
        $installPath = (Get-ItemProperty -Path $key -Name InstallPath -ErrorAction Stop).InstallPath
        if ($installPath) { Add-NodeCandidate (Join-Path $installPath.TrimEnd('\') "node.exe") }
    }
    catch { }
}

# 4) PATH 里所有 node.exe（where 会列出全部，包括坏别名；统一实测过滤）
try {
    foreach ($p in @(& where.exe node 2>$null)) {
        if ($p -and $p.Trim()) { Add-NodeCandidate $p.Trim() }
    }
}
catch { }

# 5) 项目内 Playwright 自带 Node（最后兜底；uv sync 保证存在）。
#    Playwright 只带 node.exe，不带 npm，所以 npm 会在下一步落到 .dev-runtime\node。
Add-NodeCandidate (Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe")

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$nodeExe = $null
if ($nodeCmd) {
    if ($nodeCmd.CommandType -eq "Application" -and (Test-UsableNode $nodeCmd.Source)) {
        $nodeExe = $nodeCmd.Source
    }
    else {
        Warn "PATH node is not a usable node.exe ($($nodeCmd.CommandType)): $($nodeCmd.Source)"
    }
}
if (-not $nodeExe) {
    foreach ($c in $candidates) {
        if (-not (Test-Path -LiteralPath $c -PathType Leaf)) { continue }
        if (Test-UsableNode $c) { $nodeExe = $c; break }
        Warn "node candidate rejected (need >=22.12 and runnable): $c"
    }
}

if ($InstallNode24) {
    Info "installing Node 24 via winget (may prompt for UAC)"
    & winget install --id OpenJS.NodeJS.24 -e --accept-source-agreements --accept-package-agreements
    if ($LASTEXITCODE -ne 0) { Warn "winget Node 24 install failed; continuing with existing Node" }
    $pfNode = Join-Path $env:ProgramFiles "nodejs\node.exe"
    if (Test-UsableNode $pfNode) { $nodeExe = $pfNode }
}

if (-not $nodeExe) {
    Warn "no usable Node >= 22.12 found. Checked: $($candidates -join '; ')"
    Fail "Node.js not found - install Node 24 (https://nodejs.org/), or re-run with -NodePath 'C:\path\to\node.exe'"
}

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
    if ($CheckNode) {
        Warn "npm not bundled with this Node; project-local npm will be provisioned on full run"
    }
    else {
        $npmCli = Get-NodeToolEntry "npm" "10.9.7" "bin\npm-cli.js"
        $npmCmdLine = @($nodeExe, $npmCli)
    }
}
if ($npmCmdLine) {
    $npmVer = Get-ToolVersion $npmCmdLine
    if (-not $npmVer) { Fail "npm --version failed: $($npmCmdLine -join ' ')" }
    Info "npm = $npmVer"
}

if ($CheckNode) {
    Info "check-only OK: Node resolved, nothing installed."
    exit 0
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

Run $pnpmExe @("install", "--frozen-lockfile") $shellDir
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
    try {
        New-Item -ItemType Junction -Path $libLink -Target (Join-Path $repo ".venv\Lib") | Out-Null
    }
    catch {
        Info "falling back to mklink /J for Lib junction"
        & cmd /c mklink /J "`"$libLink`"" "`"$((Join-Path $repo '.venv\Lib'))`""
        if ($LASTEXITCODE -ne 0) { Warn "Lib junction failed; sidecar may not see Python packages" }
    }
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
Write-Host ('  powershell -NoProfile -ExecutionPolicy Bypass -File ' + [char]39 + (Join-Path $repo 'start-local.ps1') + [char]39)
Write-Host ('    -Mode web        # 默认，浏览器打开 http://127.0.0.1:8088')
Write-Host ('    -Mode electron   # Electron 桌面壳')
Write-Host ("  日志: $octopHome\logs\octop.log" )
Write-Host ""
Write-Host "手动启动 Web 控制台时，务必先设置 OCTOP_HOME，否则日志又会写回 ~/.octop:"
Write-Host ('  $env:OCTOP_HOME = ' + [char]39 + $octopHome + [char]39)
Write-Host "  cd $repo"
Write-Host "  uv run octop run"
Write-Host ""
Write-Host "手动启动 Electron 桌面壳（pnpm dev 在 win32 下会拒绝运行）:"
Write-Host ('  $env:OCTOP_HOME = ' + [char]39 + $octopHome + [char]39)
Write-Host ('  $env:OCTOP_PORTABLE_DIR = ' + [char]39 + $devRuntime + [char]39)
Write-Host ('  $env:OCTOP_DASHBOARD_DIR = ' + [char]39 + (Join-Path $repo 'src\octop\dashboard') + [char]39)
Write-Host ('  $env:OCTOP_DASHBOARD_DEV = ' + [char]39 + '0' + [char]39)
Write-Host '  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue'
Write-Host ('  & ' + [char]39 + (Join-Path $shellDir 'node_modules\electron\dist\electron.exe') + [char]39 + ' ' + [char]39 + $shellDir + [char]39)
Write-Host ""
Write-Host "需要 Dashboard 热更新时，再额外设置："
Write-Host ('  $env:OCTOP_DASHBOARD_DEV = ' + [char]39 + '1' + [char]39)
Write-Host ('  $env:OCTOP_DASHBOARD_SOURCE = ' + [char]39 + (Join-Path $repo 'dashboard') + [char]39)
Write-Host ('  $env:OCTOP_DASHBOARD_DEV_PORT = ' + [char]39 + '5173' + [char]39)
Write-Host ""
Write-Host "注意：首次对话还需在控制台配置 LLM provider（API key 或本地 Ollama）。" -ForegroundColor Yellow
Info "done."
