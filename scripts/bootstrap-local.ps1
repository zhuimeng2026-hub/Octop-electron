<#
.SYNOPSIS
    一键自举本机依赖，全部落在当前应用目录内（零系统依赖）。

.DESCRIPTION
    解决两类“本机依赖坏掉”的情况：
      1) dashboard/node_modules 或 desktop/src/node_modules 被换成占位文件
         （例如内容指向 /opt/... 的 Linux 路径）。npm ci / pnpm install
         都不会删除“文件形态”的 node_modules，只会直接失败。
         本脚本会把它们隔离到 <repo>\.tools\quarantine\<时间戳>\ 再重建。
      2) 系统里找不到可用的 Node/npm/pnpm/uv。本脚本会把 Node 与 uv
         下载到 <repo>\.tools\ 内，并把所有包管理器缓存也重定向到该目录，
         全过程不写全局、不依赖系统 PATH / 注册表。

    安装流程复用仓库根的 setup-local-deps.ps1（Python venv、Dashboard、
    Electron 壳构建），最后用 build-green.ps1 -Check 验证产物就绪。

    用法（在仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -NoBuild
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -UseSystemNode
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\bootstrap-local.ps1 -ForceNode

    注意：脚本只准备依赖，不打包、不启动应用。打包请用 scripts\build-green.ps1。
#>
[CmdletBinding()]
param(
    [switch]$PrepareOnly,
    [switch]$DesktopOnly,  # 只准备桌面构建需要的 Node / npm 工具链，跳过 Python / uv
    [switch]$Check,        # 只检测并报告状态，不修改任何文件
    [switch]$NoBuild,      # 只装依赖，跳过 Dashboard / Electron 构建
    [switch]$UseSystemNode,# 复用系统里已有的 Node（默认强制使用项目内 Node）
    [switch]$ForceNode,    # 强制重新下载项目内 Node（忽略已有）
    [string]$NodePath      # 手动指定 node.exe
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) { Write-Host "[boot] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Warn([string]$m) { Write-Host "[boot] WARN: $m" -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host "[boot] ERROR: $m" -ForegroundColor Red; exit 1 }

function Get-NodeVer([string]$exe) {
    if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return $null }
    try {
        $out = @(& $exe "--version" 2>$null)
        if ($LASTEXITCODE -ne 0 -or $out.Count -eq 0) { return $null }
        return (($out[0] -replace '^v', '').Trim())
    }
    catch { return $null }
}

function Test-UsableNode([string]$exe) {
    $v = Get-NodeVer $exe
    if (-not $v) { return $false }
    try { return ([version]$v -ge [version]"22.12.0") } catch { return $false }
}

# 缓存可以链接到本机共享缓存根（默认 C:\mainCache，环境变量 OCTOP_MAIN_CACHE 可改）：
# 多个仓库共用同一份 npm/uv/electron/pnpm 缓存，避免每个仓库各下一份。
# 只认指向该根目录的链接；指向别处（例如另一个仓库的 node_modules）仍然拒绝——
# 那种链接会把本仓库的安装写进别人的目录里。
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

function Test-BrokenNodeModules([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return $false }
    $item = Get-Item -LiteralPath $path -Force
    # 文件形态（含指向 /opt/... 的占位文本）必然是坏的：包管理器不会清理它。
    if (-not $item.PSIsContainer) { return $true }
    # Junction/Symlink 指向不存在的目标也是坏的。
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        try {
            $target = $item.Target
            if ($target -and -not (Test-Path -LiteralPath $target)) { return $true }
        }
        catch { }
    }
    return $false
}

function Show-Status {
    Info "repo  = $repo"
    Info "tools = $tools (all dependencies/caches stay here)"
    foreach ($rel in @("dashboard\node_modules", "desktop\src\node_modules")) {
        $p = Join-Path $repo $rel
        if (Test-BrokenNodeModules $p) {
            $kind = if (Test-Path -LiteralPath $p -PathType Leaf) { "FILE" } else { "DANGLING LINK" }
            $hint = if (Test-Path -LiteralPath $p -PathType Leaf) { " -> $((Get-Content -LiteralPath $p -TotalCount 1))" } else { "" }
            Write-Host ("  [BROKEN {0}] {1}{2}" -f $kind, $rel, $hint) -ForegroundColor Red
        }
        elseif (Test-Path -LiteralPath $p -PathType Container) {
            Write-Host ("  [OK     ] {0}" -f $rel) -ForegroundColor Green
        }
        else {
            Write-Host ("  [MISSING] {0}" -f $rel) -ForegroundColor Yellow
        }
    }
    foreach ($rel in @(".tools\node\node.exe", ".tools\uv\uv.exe", ".venv\Scripts\python.exe")) {
        $p = Join-Path $repo $rel
        Write-Host ("  [{0,8}] {1}" -f $(if (Test-Path -LiteralPath $p) { "OK" } else { "--" }), $rel)
    }
}

# ---------------------------------------------------------------- 0. 目录与环境
$tools = Join-Path $repo ".tools"
$nodeTools = Join-Path $tools "node"
$uvTools = Join-Path $tools "uv"
$quarantine = Join-Path $tools ("quarantine\" + (Get-Date -Format "yyyyMMdd-HHmmss"))

if ($Check) {
    Show-Status
    Info "check-only: no changes made."
    exit 0
}

foreach ($rel in @(".tools", ".tools\node", ".tools\uv", ".tools\node-extract",
        ".tools\quarantine", ".tools\uv-python", ".tools\uv-python-bin", ".tools\uv-cache",
        ".tools\npm-cache", ".tools\electron-cache", ".tools\electron-builder-cache", ".tools\tmp",
        ".tools\playwright", ".tools\pnpm-home", ".tools\pnpm-store")) {
    $full = Join-Path $repo $rel
    $item = Get-Item -LiteralPath $full -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        if (Test-SharedCacheLink $full) { continue }
        Fail "refusing to write through reparse point: $($item.FullName)"
    }
}

# 所有包管理器/构建工具的缓存与安装目录都固定在应用目录内。
$env:UV_INSTALL_DIR = $uvTools
$env:UV_UNMANAGED_INSTALL = $uvTools
$env:UV_PYTHON_INSTALL_DIR = Join-Path $tools "uv-python"
$env:UV_PYTHON_BIN_DIR = Join-Path $tools "uv-python-bin"
$env:UV_CACHE_DIR = Join-Path $tools "uv-cache"
$env:UV_PROJECT_ENVIRONMENT = Join-Path $repo ".venv"
$env:UV_NO_CONFIG = "1"
$env:UV_PYTHON_PREFERENCE = "only-managed"
$env:ELECTRON_CACHE = Join-Path $tools "electron-cache"
$env:ELECTRON_BUILDER_CACHE = Join-Path $tools "electron-builder-cache"
$env:npm_config_cache = Join-Path $tools "npm-cache"
$env:npm_config_update_notifier = "false"
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $tools "playwright"
foreach ($d in @(
        $tools, $nodeTools, $uvTools, $env:UV_PYTHON_INSTALL_DIR, $env:UV_PYTHON_BIN_DIR, $env:UV_CACHE_DIR,
        $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $env:npm_config_cache)) {
    New-Item -ItemType Directory -Force -Path $d | Out-Null
}
$env:OCTOP_LOCAL_TEMP = Join-Path $tools "tmp"
New-Item -ItemType Directory -Force -Path $env:OCTOP_LOCAL_TEMP | Out-Null
$env:TEMP = $env:OCTOP_LOCAL_TEMP
$env:TMP = $env:OCTOP_LOCAL_TEMP

Show-Status

# ---------------------------------------------------------------- 1. 隔离坏掉的 node_modules
foreach ($rel in @("dashboard\node_modules", "desktop\src\node_modules")) {
    $p = Join-Path $repo $rel
    if (Test-BrokenNodeModules $p) {
        New-Item -ItemType Directory -Force -Path $quarantine | Out-Null
        $dest = Join-Path $quarantine ($rel -replace '\\', '__')
        Info "quarantining broken tree: $rel -> $dest"
        Move-Item -LiteralPath $p -Destination $dest -Force
    }
}

# ---------------------------------------------------------------- 2. 项目内 Node
$nodeExe = $null
if ($NodePath) {
    $candidate = if (Test-Path -LiteralPath $NodePath -PathType Container) {
        Join-Path $NodePath "node.exe"
    }
    else { $NodePath }
    if (Test-UsableNode $candidate) { $nodeExe = (Resolve-Path -LiteralPath $candidate).Path }
    else { Fail "-NodePath is not a usable Node >= 22.12: $candidate" }
}

if (-not $nodeExe -and -not $UseSystemNode) {
    $projectNode = Join-Path $nodeTools "node.exe"
    if ($ForceNode -and (Test-Path -LiteralPath $projectNode)) {
        Info "ForceNode: removing previous project Node"
        Remove-Item -LiteralPath $nodeTools -Recurse -Force
        New-Item -ItemType Directory -Force -Path $nodeTools | Out-Null
    }
    if (Test-UsableNode $projectNode) {
        $nodeExe = $projectNode
        Info "project Node = $(Get-NodeVer $nodeExe) ($nodeExe)"
    }
}

if (-not $nodeExe -and $UseSystemNode) {
    try {
        $cmd = Get-Command node -ErrorAction Stop
        if (Test-UsableNode $cmd.Source) { $nodeExe = $cmd.Source }
    }
    catch { }
    if (-not $nodeExe) { Warn "no usable system Node found; falling back to project Node" }
}

# 还没有可用 Node -> 下载 Node 24 LTS 到项目内。
if (-not $nodeExe) {
    Info "downloading Node 24 LTS into project (.tools\node)..."
    try {
        $progressPref = $ProgressPreference
        $ProgressPreference = "SilentlyContinue"
        $index = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json" -TimeoutSec 60
        $release = $index | Where-Object { $_.version -match '^v24\.' } | Select-Object -First 1
        if (-not $release) { throw "no v24 release found in nodejs.org/dist/index.json" }
        $ver = $release.version
        $zipName = "node-$ver-win-x64.zip"
        $zip = Join-Path $env:TEMP ("octop-" + $zipName)
        Invoke-WebRequest -Uri "https://nodejs.org/dist/$ver/$zipName" -OutFile $zip -UseBasicParsing -TimeoutSec 300
        $extract = Join-Path $tools "node-extract"
        if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
        Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
        $inner = Get-ChildItem -LiteralPath $extract -Directory | Select-Object -First 1
        if (-not $inner) { throw "empty Node zip" }
        if (Test-Path -LiteralPath $nodeTools) { Remove-Item -LiteralPath $nodeTools -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $nodeTools | Out-Null
        Get-ChildItem -LiteralPath $inner.FullName | Copy-Item -Destination $nodeTools -Recurse -Force
        Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
        $ProgressPreference = $progressPref
    }
    catch {
        if ($progressPref) { $ProgressPreference = $progressPref }
        Fail "failed to provision project Node: $_"
    }
    $nodeExe = Join-Path $nodeTools "node.exe"
    if (-not (Test-UsableNode $nodeExe)) { Fail "downloaded Node is not usable: $nodeExe" }
    Info "project Node = $(Get-NodeVer $nodeExe) ($ver)"
}

# 把项目 Node 目录放到 PATH 最前，确保 npm/pnpm 子进程都用它。
$nodeDir = Split-Path -Parent $nodeExe
if (($NodePath -or $UseSystemNode) -and ((Resolve-Path -LiteralPath $nodeExe).Path -ne (Resolve-Path -LiteralPath (Join-Path $nodeTools "node.exe") -ErrorAction SilentlyContinue).Path)) {
    New-Item -ItemType Directory -Force -Path $nodeTools | Out-Null
    Copy-Item -LiteralPath $nodeExe -Destination (Join-Path $nodeTools "node.exe") -Force
    $nodeExe = Join-Path $nodeTools "node.exe"
    $nodeDir = $nodeTools
}
$env:PATH = (@($nodeDir) + @($env:PATH -split ';' | Where-Object { $_ -and $_ -ne $nodeDir })) -join ';'
Info "node = $(Get-NodeVer $nodeExe) ($nodeExe)"

# ---------------------------------------------------------------- 3. 项目内 uv
# -DesktopOnly skips the Python side entirely: a Windows green build only needs
# Node / npm / electron-vite, and installing uv would fail on a machine that has
# no Python backend to run.
if (-not $DesktopOnly) {
    $uvExe = Join-Path $uvTools "uv.exe"
    if (-not (Test-Path -LiteralPath $uvExe)) {
        Info "installing uv into project tools (.tools\uv)..."
        try {
            # Never pass the installer body via -Command: PowerShell re-parses the
            # string and apostrophes in HelpMessage text (e.g. "Don't add ...")
            # break the script. Write it to a file and execute with -File instead.
            $installer = Invoke-RestMethod -Uri "https://astral.sh/uv/install.ps1" -TimeoutSec 60
            $installerFile = Join-Path $env:TEMP "octop-uv-install.ps1"
            [System.IO.File]::WriteAllText($installerFile, $installer, (New-Object System.Text.UTF8Encoding($true)))
            & powershell -NoProfile -ExecutionPolicy Bypass -File $installerFile
            $installerExit = $LASTEXITCODE
            Remove-Item -LiteralPath $installerFile -Force -ErrorAction SilentlyContinue
            if ($installerExit -ne 0) { throw "installer exit $installerExit" }
        }
        catch { Fail "failed to provision project uv: $_" }
    }
    if (-not (Test-Path -LiteralPath $uvExe)) { Fail "uv missing after install: $uvExe" }
    $env:PATH = (@($uvTools) + @($env:PATH -split ';' | Where-Object { $_ -and $_ -ne $uvTools })) -join ';'
    Info "uv = $(& $uvExe --version) ($uvExe)"
}
if ($PrepareOnly) {
    Info "prepare-only: project-local tools and caches are ready; skipping dependency setup."
    exit 0
}

# ---------------------------------------------------------------- 4. 复用现有安装脚本
# WorkBuddy 注入的 NODE_OPTIONS shim 会拦 npm 清理 node_modules；setup 脚本
# 自己会处理，这里同样移除，避免 project-local 安装被拦一半。
$savedNodeOptions = $env:NODE_OPTIONS
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
try {
    $setup = Join-Path $repo "scripts\setup-local-deps.ps1"
    if (-not (Test-Path -LiteralPath $setup)) { Fail "missing $setup" }
    $setupArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $setup,
        "-NodePath", $nodeExe)
    if ($NoBuild) { $setupArgs += "-NoBuild" }
    Info "running setup-local-deps.ps1 ..."
    & powershell @setupArgs
    if ($LASTEXITCODE -ne 0) { Fail "setup-local-deps.ps1 failed (exit $LASTEXITCODE)" }
}
finally {
    if ($savedNodeOptions) { $env:NODE_OPTIONS = $savedNodeOptions }
}

# ---------------------------------------------------------------- 5. 验证
Info "verifying with build-green.ps1 -Check ..."
$green = Join-Path $scriptDir "build-green.ps1"
& powershell -NoProfile -ExecutionPolicy Bypass -File $green -Check
if ($LASTEXITCODE -ne 0) { Fail "build-green.ps1 -Check failed - dependencies not ready" }

Show-Status
Write-Host ""
Write-Host "=== 依赖已就绪（全部在应用目录内）===" -ForegroundColor Green
Write-Host "  打包: powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-green.ps1"
Info "done."
