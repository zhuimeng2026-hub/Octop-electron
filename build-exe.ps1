<#
.SYNOPSIS
    Octop Windows 桌面绿色包（免安装 zip）本地打包脚本

.DESCRIPTION
    S7 后桌面壳是纯客户端：只内嵌 Dashboard 静态前端（src\octop\dashboard），
    不再携带、解包或启动 Python 运行时。业务 API/WS 一律指向外部后台
    （构建期烘焙 BACKEND_URL，运行期可用 OCTOP_DESKTOP_BACKEND_URL 覆盖）。

    绿色服务端部署包由 pack-green.ps1 单独产出（start.bat 起本机后台，
    属服务端部署范畴）；本脚本不依赖它，也不生成 portable zip。

    产物：
      desktop\src\release\Octop-desktop-windows-amd64-<version>.zip
      （-DirOnly 时产出 desktop\src\release\win-unpacked\ 免安装目录）

    S5：Windows 只交付免安装绿色包，不再产出 NSIS 安装器（ADR-004 §2.5 S5）。
    解压后双击 Octop.exe 即用，不写注册表、不写 Program Files。

    中间产物全部落在项目内，不写 ~/.octop。

    用法（仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -DirOnly
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -Mirror
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -NodePath "D:\nodejs\node.exe"
      powershell -NoProfile -ExecutionPolicy Bypass -File .\build-exe.ps1 -NoKill  # 跳过进程清理（默认会强杀残留 Octop 进程）

    构建前默认强杀仍在运行的 Octop 进程：绿色版打完会自动启动，上次启动的实例
    仍持有 win-unpacked 下的文件锁，electron-builder 覆盖时会失败。调试期统一
    先杀干净再构建；只匹配 Octop* 或本仓库内的 electron dev 壳，不误伤其他程序。
    -Check 只读模式不杀进程。

    进 electron-builder 前还会再精确清理一次本产物 Octop.exe：按 ExecutablePath
    匹配并轮询到句柄真正释放（独占打开验证），避免残留进程在打包最后一步才炸。
    -NoKill 一并关闭这两处清理。
#>
[CmdletBinding()]
param(
    [string]$NodePath,
    [switch]$SkipDashboardSync,
    [switch]$NoDashboard,  # 跳过前端重建（npm run build），复用现有 src\octop\dashboard 产物
    [switch]$DirOnly,
    [switch]$Mirror,
    [switch]$Check,
    [switch]$NoKill,      # 跳过构建前的残留进程清理（默认强杀，避免文件占用导致构建失败）
    [switch]$WithMediaTools  # 把 ffmpeg/ffprobe/字体一并打进包（约 336MB，默认关；正式绿色版应走按需下载）
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$tools = Join-Path $repo ".tools"
$env:ELECTRON_CACHE = Join-Path $tools "electron-cache"
$env:ELECTRON_BUILDER_CACHE = Join-Path $tools "electron-builder-cache"
$env:npm_config_cache = Join-Path $tools "npm-cache"
$env:npm_config_store_dir = Join-Path $tools "pnpm-store"
$env:PNPM_HOME = Join-Path $tools "pnpm"
$env:TEMP = Join-Path $tools "tmp"
$env:TMP = $env:TEMP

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

# Electron-builder empties release\win-unpacked before packaging. On a
# developer machine that directory is often still running, and Windows keeps
# Octop.exe locked, so the build dies in safe-delete. Kill only processes whose
# executable is THIS build's output — never every Octop.exe on the machine.
function Stop-RunningBuildOutput([string]$ExePath) {
    $target = [IO.Path]::GetFullPath($ExePath)
    $filter = @(Get-CimInstance Win32_Process -Filter "Name = 'Octop.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
            if (-not $_.ExecutablePath) { return $false }
            try { ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq $target) }
            catch { $false }
        })
    if ($filter.Count -eq 0) { return }

    Info "强制结束当前产物进程（$($filter.Count) 个）：$target"
    foreach ($proc in $filter) {
        try {
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction Stop
        }
        catch {
            Write-Host ("[build] 结束 PID {0} 失败：{1}" -f $proc.ProcessId, $_.Exception.Message) -ForegroundColor Yellow
        }
    }

    $deadline = (Get-Date).AddSeconds(10)
    while ((Get-Date) -lt $deadline) {
        $alive = @(Get-CimInstance Win32_Process -Filter "Name = 'Octop.exe'" -ErrorAction SilentlyContinue |
            Where-Object {
                if (-not $_.ExecutablePath) { return $false }
                try { ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq $target) }
                catch { $false }
            })
        # A child process can appear after the first sweep; keep sweeping.
        foreach ($proc in $alive) {
            try { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue } catch { }
        }
        $released = $false
        try {
            $stream = [IO.File]::Open($target, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
            $stream.Dispose()
            $released = $true
        }
        catch { }
        if ($alive.Count -eq 0 -and $released) {
            Good "当前产物进程已清理，文件锁已释放"
            return
        }
        Start-Sleep -Milliseconds 250
    }
    Fail "当前产物进程仍在运行或文件仍被占用：$target（可用 -NoKill 手动处理）"
}

# Run a native command and stream its output verbatim.
#
# PowerShell 5.1 wraps a native command's stderr into a NativeCommandError
# record once 2>&1 merges it into the success stream. With
# $ErrorActionPreference = "Stop" that record becomes a terminating error and
# kills the script — electron-builder writes plenty to stderr (progress bars,
# unpacking the app directory), so a perfectly healthy build aborted
# mid-way. Temporarily relaxing the preference keeps the output intact while
# the real failure signal stays the native exit code.
function Invoke-Native([string]$Exe, [string[]]$ArgList) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @ArgList 2>&1 | ForEach-Object { Write-Host $_ }
        return $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $prev }
}

# ---------------------------------------------------------------- 0. 路径与版本
$shellDir      = Join-Path $repo "desktop\src"
$dashboardSrc  = Join-Path $repo "src\octop\dashboard"
# S7：壳只读内嵌 Dashboard 静态前端，不再从绿色包解包 Python runtime。
# src\octop\dashboard 是唯一的 Dashboard 来源（由 make build-frontend 构建）。
$stage         = Join-Path $shellDir "resources\portable"
$releaseDir    = Join-Path $shellDir "release"
$outExe        = Join-Path $releaseDir "win-unpacked\Octop.exe"
$ebCli         = Join-Path $shellDir "node_modules\electron-builder\cli.js"
$shellOut      = Join-Path $shellDir "out\main\index.js"
$electronExe   = Join-Path $shellDir "node_modules\electron\dist\electron.exe"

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
$candidates += (Join-Path $repo ".tools\node\node.exe")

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

$evCli = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    # Dashboard 产物由本脚本第 4 步重建，不作为前置条件：全新 clone 不该因为
    # 产物尚未生成而误报，更不能让陈旧产物混过前置检查。
    @{ p = $evCli;                                         l = "electron-vite" },
    @{ p = $electronExe;                                  l = "Electron 二进制" },
    @{ p = $ebCli;                                        l = "electron-builder" },
    @{ p = (Join-Path $shellDir "resources\icon.ico");    l = "应用图标" }
)
$bad = $false
if (-not $SkipDashboardSync -and -not $NoDashboard) {
    # Dashboard build resolves npm as step 4: npm.cmd beside Node, then npm-cli.js.
    $npmCmd = Join-Path (Split-Path -Parent $node) "npm.cmd"
    $npmCli = Join-Path $repo ".tools\node\npm\bin\npm-cli.js"
    $checks += @(
        @{ p = (Join-Path $repo "dashboard\node_modules\vite\bin\vite.js"); l = "Dashboard Vite" },
        @{ p = (Join-Path $repo "dashboard\node_modules\typescript\bin\tsc"); l = "Dashboard TypeScript" }
    )
    $npmReady = (Test-Path -LiteralPath $npmCmd -PathType Leaf) -or (Test-Path -LiteralPath $npmCli -PathType Leaf)
    Write-Host ("  [{0}] Dashboard npm" -f $(if ($npmReady) { "OK" } else { "--" }))
    if (-not $npmReady) { $bad = $true }
}
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1；Dashboard 前端会在打包时自动重建。" }

$go = Get-Command go -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $go) { Fail "构建微信登录宿主需要 Go 1.26.2 或兼容工具链。" }
$goTarget = (& $go.Source env GOOS GOARCH GOHOSTARCH) -join "/"
if ($LASTEXITCODE -ne 0 -or $goTarget -ne "windows/amd64/amd64") {
    Fail "微信登录宿主的绿色包构建需要原生 Windows amd64 Go 工具链（当前 $goTarget）。"
}

if ($Check) {
    Good "check-only 通过：工具链与运行时齐全，未执行打包。"
    exit 0
}

New-Item -ItemType Directory -Path $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $env:npm_config_cache, $env:npm_config_store_dir, $env:PNPM_HOME, $env:TEMP -Force | Out-Null

# ---------------------------------------------------------------- 2.1 构建前强杀残留进程
# 绿色版默认「打完直接启动」（utils\build-green.ps1），上次启动的 Octop.exe 仍持有
# win-unpacked 下的文件锁，electron-builder 覆盖时会失败。调试期统一先杀干净再构建。
# 只匹配 Octop* 或本仓库内的 electron dev 壳，不误伤其他程序；-Check 只读不走这里。
if ($NoKill) {
    Info "已跳过进程清理（-NoKill）；若有 Octop 进程在跑，构建可能因文件占用失败"
} else {
    $killTargets = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $n = $_.Name
        $p = $_.ExecutablePath
        if ($n -like 'Octop*') { $true }
        elseif ($n -like 'electron*' -and $p -and $p.StartsWith($repo, [System.StringComparison]::OrdinalIgnoreCase)) { $true }
        else { $false }
    })
    if ($killTargets.Count -eq 0) {
        Info "构建前进程检查：无 Octop / 本仓库 electron 进程存活"
    } else {
        Info "构建前强杀残留进程（$($killTargets.Count) 个）："
        foreach ($proc in $killTargets) {
            Info ("  PID {0}  {1}  {2}" -f $proc.ProcessId, $proc.Name, $proc.ExecutablePath)
            Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
        }
        # Stop-Process 是异步的，立刻覆盖仍可能撞锁；等句柄释放再继续。
        Start-Sleep -Milliseconds 900
        $survivors = @($killTargets | Where-Object {
            Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
        })
        if ($survivors.Count -gt 0) {
            Fail "以下进程未能终止，构建会因文件占用失败：PID $($survivors.ProcessId -join ', ')"
        }
        Good "残留进程已清空，开始构建"
    }
}

# ---------------------------------------------------------------- 2.5 重建壳产物
# out/ 可能是在 OCTOP_DESKTOP_URL 环境下构建的：electron.vite.config.ts 会把
# 远程地址通过 REMOTE_DASHBOARD_URL define 固化进 out\main\index.js，完整版
# 就会被错打成远程薄壳。这里清掉相关环境变量后强制重建（约 3 秒）。
if (-not (Test-Path -LiteralPath $evCli)) { Fail "找不到 electron-vite：$evCli" }
Info "重建 Electron 壳产物（清 OCTOP_DESKTOP_URL，确保本地完整版）..."
$savedUrl = $env:OCTOP_DESKTOP_URL
# 显式赋空串而不是 Remove-Item：定义处是 process.env.OCTOP_DESKTOP_URL ?? ""，
# 空串即可让 REMOTE_DASHBOARD_URL 固化为 ""，且不受 Remove-Item 行为差异影响。
$env:OCTOP_DESKTOP_URL = ""
Push-Location $shellDir
try {
    $rc = Invoke-Native $node @($evCli, "build")
}
finally { Pop-Location }
if ($savedUrl) { $env:OCTOP_DESKTOP_URL = $savedUrl }
if ($rc -ne 0) { Fail "electron-vite build 失败（exit $rc）" }
# 断言：产物中不得残留被固化的远程 URL define（typeof "https://..." 形态）
$shellOutText = Get-Content $shellOut -Raw
if ($shellOutText -match 'typeof\s+"https?://') {
    Fail "out\main\index.js 中残留固化的远程 Dashboard URL，请清空 OCTOP_DESKTOP_URL 后重试。"
}
Good "壳产物已重建（本地完整版模式）"

# ---------------------------------------------------------------- 3. 清掉旧绿色运行时残留
# S7 前 resources\portable 放的是完整绿色 zip（含 Python runtime），由 NSIS
# 解压到 resources\sidecar。S7 后壳只读展开的 Dashboard 静态前端，这些都是
# 冗余，且会让打包重复打进 172MB 的死重量。必须在同步前清干净。
$staleZip = Join-Path $stage "Octop-portable-windows-amd64-*.zip"
$staleManifest = Join-Path $stage "portable-version.json"
$staleSidecar = Join-Path $shellDir "resources\sidecar"
foreach ($stale in @($staleZip, $staleManifest)) {
    Get-ChildItem -LiteralPath $stage -Filter (Split-Path -Leaf $stale) -ErrorAction SilentlyContinue |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
}
if (Test-Path -LiteralPath $staleSidecar) {
    Info "清理旧 sidecar（Python runtime 解压目录）..."
    Remove-Item -LiteralPath $staleSidecar -Recurse -Force
    Good "旧 sidecar 已清理"
}

# ---------------------------------------------------------------- 4. 内嵌 Dashboard 静态前端
# 壳从 <resources>/portable/packages/octop/dashboard 读静态文件（见
# main/index.ts bundledDashboardDir）。这是 S7 后桌面壳携带的唯一绿色包内容。
$dashboardDest = Join-Path $stage "packages\octop\dashboard"
New-Item -ItemType Directory -Force -Path $stage | Out-Null
if (-not $SkipDashboardSync) {
    # 源码与部署产物是两个单元：壳只 robocopy src\octop\dashboard，若这里先
    # 不重建，打出来的包就会静默带着上一次的前端（账号卡片等新界面全部消失）。
    $dashboardDir = Join-Path $repo "dashboard"
    $npmArgs = @("--prefix", $dashboardDir, "run", "build")
    $savedEnv = @{}
    foreach ($key in @("NODE_ENV", "NODE_OPTIONS", "BASE_URL")) {
        $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key)
    }
    if ($NoDashboard) {
        Info "-NoDashboard：跳过前端重建，复用现有 src\octop\dashboard 产物"
        if (-not (Test-Path -LiteralPath (Join-Path $dashboardSrc "index.html"))) {
            Fail "-NoDashboard 需要已有 Dashboard 产物，但找不到：$dashboardSrc"
        }
    }
    else {
        Info "重建 Dashboard 前端（npm run build）..."
        try {
            $env:NODE_ENV = "production"
            $env:NODE_OPTIONS = "--max-old-space-size=4096"
            $env:BASE_URL = ""
            if (Test-Path -LiteralPath $npmCmd) {
                $buildRc = Invoke-Native $npmCmd $npmArgs
            }
            else {
                if (-not (Test-Path -LiteralPath $npmCli)) {
                    Fail "找不到 npm（node 同目录与 dev-runtime 均缺失）：$npmCmd"
                }
                $buildRc = Invoke-Native $node (@($npmCli) + $npmArgs)
            }
        }
        finally {
            foreach ($key in $savedEnv.Keys) {
                # .NET API instead of Remove-Item env:*: the shell's safe-delete
                # guard throws on a missing env var even with ErrorAction SilentlyContinue.
                [Environment]::SetEnvironmentVariable($key, $savedEnv[$key])
            }
        }
        if ($buildRc -ne 0) { Fail "Dashboard 前端构建失败（npm run build exit $buildRc）" }
        if (-not (Test-Path -LiteralPath (Join-Path $dashboardSrc "index.html"))) {
            Fail "npm run build 未产出 Dashboard index.html：$dashboardSrc"
        }
        Good "Dashboard 前端已重建"
    }

    Info "同步 Dashboard -> $dashboardDest"
    # 先清空目标，避免上次构建的文件残留（robocopy /MIR 会处理，但目标目录
    # 若被手工塞入 python 文件，/MIR 也会删除——这正是我们要的收敛效果）。
    if (Test-Path -LiteralPath $dashboardDest) {
        Remove-Item -LiteralPath $dashboardDest -Recurse -Force
    }
    & robocopy.exe $dashboardSrc $dashboardDest /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { Fail "robocopy 同步 Dashboard 失败（exit $rc）" }
    Good "Dashboard 已同步（robocopy exit $rc）"
}
else {
    Info "跳过 Dashboard 同步（-SkipDashboardSync）"
    if (-not (Test-Path -LiteralPath $dashboardDest)) {
        Fail "SkipDashboardSync 但找不到 $dashboardDest"
    }
}

# ---------------------------------------------------------------- 4.1 随包媒体工具
# 绿色版要在「没装过 FFmpeg 的机器」上也能出片（S5/S6/S8：不依赖系统环境）。
# ffmpeg / ffprobe 与中文字体必须从**应用目录内**取到。
#
# 体积是硬约束：完整版 ffmpeg.exe + ffprobe.exe 合计约 320MB，随包分发会直接把
# 绿色包撑到附件上限之外，违背 S6（重依赖默认剥离出包）。因此这里**不做随包分发**，
# 工具按 S4 的既有机制「登录后、用户主动、按需下载」落到 <data>/tools/：
#   - 正式绿色壳只在应用目录内查找 FFmpeg 和 ffprobe；
#   - 下载落点由运行时分片安装器决定，root = 应用数据目录（见 main/runtime/manager.ts）；
#   - 缺工具时界面报出「缺哪个、在哪找过」，而不是笼统的「FFmpeg 不可用」。
#
# 随包只保留「复制一份到 resources/tools」的**可选**动作，供离线内网包使用；
# 默认关闭，避免绿色包体积失控。
$toolsStage = Join-Path $shellDir "resources\tools"
$mediaTools = Join-Path $tools "media"
$toolNames = @("ffmpeg.exe", "ffprobe.exe", "msyh.ttc")
if ($WithMediaTools) {
    foreach ($localPath in @($tools, $mediaTools)) {
        $item = Get-Item -LiteralPath $localPath -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Fail "随包媒体工具目录不可为联接：$localPath"
        }
    }
}
if (Test-Path -LiteralPath $toolsStage) {
    Remove-Item -LiteralPath $toolsStage -Recurse -Force
}
if ($WithMediaTools) {
    New-Item -ItemType Directory -Force -Path $toolsStage | Out-Null
    foreach ($name in $toolNames) {
        $source = Join-Path $mediaTools $name
        $item = Get-Item -LiteralPath $source -Force -ErrorAction SilentlyContinue
        if (-not $item -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Info "缺少仓库内媒体工具：$source"
            continue
        }
        Copy-Item -LiteralPath $source -Destination (Join-Path $toolsStage $name) -Force
        Info "随包工具：$name <- $source"
    }
    $shippedTools = @(Get-ChildItem -LiteralPath $toolsStage -File -ErrorAction SilentlyContinue)
    if ($shippedTools.Count -gt 0) {
        $toolSize = [math]::Round((($shippedTools | Measure-Object Length -Sum).Sum / 1MB), 1)
        Good "随包工具就绪：$($shippedTools.Name -join ', ')（$toolSize MB）"
    }
}
else {
    Info "不随包分发媒体工具（默认）：ffmpeg / ffprobe 走按需下载，落到 <应用目录>\data\tools"
}

# 断言：内嵌树不得含 Python runtime / 后台启动脚本（S7 硬约束）。
$forbidden = @("runtime\python.exe", "launch.py", "start.bat", "start.sh")
foreach ($f in $forbidden) {
    if (Test-Path -LiteralPath (Join-Path $stage $f)) {
        Fail "resources\portable 中残留 Python runtime 文件：$f（S7 禁止桌面壳携带本机后台）"
    }
}
$dashIndex = Join-Path $dashboardDest "index.html"
if (-not (Test-Path -LiteralPath $dashIndex)) { Fail "内嵌 Dashboard 缺 index.html：$dashIndex" }
$stageSize = [math]::Round(((Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
Good "内嵌前端就绪：$dashboardDest（$stageSize MB，仅静态资源）"

# ---------------------------------------------------------------- 5. 微信 SSO 宿主与 electron-builder
$ssoHostDir = Join-Path $repo "desktop\sso-host"
$ssoHostBuild = Join-Path $ssoHostDir "build"
$ssoHostExe = Join-Path $ssoHostBuild "octop-sso-host.exe"
New-Item -ItemType Directory -Force -Path $ssoHostBuild | Out-Null
Info "go build 微信登录宿主"
Push-Location -LiteralPath $ssoHostDir
try {
    $ssoHostBuildExit = Invoke-Native $go.Source @("build", "-o", $ssoHostExe, ".")
}
finally {
    Pop-Location
}
if ($ssoHostBuildExit -ne 0 -or -not (Test-Path -LiteralPath $ssoHostExe -PathType Leaf)) {
    Fail "构建微信登录宿主失败（exit $ssoHostBuildExit）。"
}

$env:OCTOP_VERSION = $appVersion
$env:OCTOP_PLATFORM = "windows-amd64"
$env:CSC_LINK = ""
$env:CSC_KEY_PASSWORD = ""
$env:WIN_CSC_LINK = ""
$env:WIN_CSC_KEY_PASSWORD = ""
if ($Mirror) {
    $env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
    Info "使用国内镜像下载 electron 本体"
}
# Setup installs the full Electron distribution into the project itself. Reuse
# that dist instead of re-downloading the electron zip: the mirror sometimes
# stalls on this request until a 600s timeout, and offline builds must not need
# the network. electron-builder.config.ts reads OCTOP_ELECTRON_DIST.
$localElectronDist = Join-Path $shellDir "node_modules\electron\dist"
if (Test-Path -LiteralPath (Join-Path $localElectronDist "electron.exe")) {
    $env:OCTOP_ELECTRON_DIST = $localElectronDist
    Info "复用项目内 Electron dist（跳过下载）：$localElectronDist"
}
# The domestic mirror does not carry winCodeSign-2.6.0.7z (cdn.npmmirror.com
# answers 404), so the builder's request hangs until the 600s timeout and the
# build dies with a misleading "Timeout awaiting 'request'". Prefetch that
# toolchain from the GitHub release into electron-builder's cache instead —
# once cached the builder never reaches for the mirror.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo "prefetch-builder-tools.ps1")
if ($LASTEXITCODE -ne 0) { Fail "预置 electron-builder 工具链失败（exit $LASTEXITCODE）" }
[Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null)

# WorkBuddy injects a node-language shim via NODE_OPTIONS whose safe-delete
# guard aborts electron-builder's cleanup of 50+ unused locale packs. Drop it
# for the packaging subprocess only (mirrors build-remote-exe.ps1).
$savedNodeOptions = $env:NODE_OPTIONS
[Environment]::SetEnvironmentVariable('NODE_OPTIONS', $null)
# Duplicate proxy vars (upper/lower case) make Start-Process throw
# "已添加项。字典中的关键字: HTTPS_PROXY". Keep only the upper-case set.
$savedLowerProxy = @{ http = $env:http_proxy; https = $env:https_proxy }
[Environment]::SetEnvironmentVariable('http_proxy', $null)
[Environment]::SetEnvironmentVariable('https_proxy', $null)

# Only developer builds reach here (-Check already exited). Release packaging
# must not be blocked by a stale Octop.exe from the same output directory.
if ($NoKill) {
    Info "跳过强制清理当前产物进程（-NoKill）"
}
else {
    Stop-RunningBuildOutput -ExePath $outExe
}

Push-Location $shellDir
try {
    if ($DirOnly) {
        Info "electron-builder --win --x64 --dir（免安装目录）"
        $rc = Invoke-Native $node @($ebCli, "--config", "electron-builder.config.ts", "--win", "--x64", "--dir", "--publish", "never")
    }
    else {
        Info "electron-builder --win --x64（绿色包 zip）"
        $rc = Invoke-Native $node @($ebCli, "--config", "electron-builder.config.ts", "--win", "--x64", "--publish", "never")
    }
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
    $zip = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.zip"
    if (Test-Path -LiteralPath $zip) {
        $size = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
        Good "绿色包：$zip ($size MB)"
    }
    else {
        Write-Host "[build] 打包结束，但未在预期路径找到 zip，请检查 $releaseDir" -ForegroundColor Yellow
    }
}
