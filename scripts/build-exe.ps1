<#
.SYNOPSIS
    Octop Windows 桌面免安装包本地打包脚本：绿色 zip + 单文件 portable exe

.DESCRIPTION
    S7 后桌面壳是纯客户端：只内嵌 Dashboard 静态前端（src\octop\dashboard），
    不再携带、解包或启动 Python 运行时。业务 API/WS 一律指向外部后台
    （构建期烘焙 BACKEND_URL，运行期可用 OCTOP_DESKTOP_BACKEND_URL 覆盖）。

    绿色服务端部署包由 pack-green.ps1 单独产出（start.bat 起本机后台，
    属服务端部署范畴）；本脚本不依赖它，也不生成 portable zip。

    产物（-Target 默认 both，两种形态一次构建同时产出，供用户自选）：
      desktop\src\release\Octop-desktop-windows-amd64-<version>.zip    绿色包
      desktop\src\release\Octop-desktop-windows-amd64-<version>.exe    单文件 portable exe
      （-DirOnly 时只产出 desktop\src\release\win-unpacked\ 免安装目录）

    S5：Windows 不产出带安装向导的 NSIS 安装器（ADR-004 §2.5 S5）。
    两种形态都不写注册表、不写 Program Files：
      zip      解压到任意可写目录后双击 Octop.exe；
      portable 双击 exe 自解压到临时目录运行，壳通过 PORTABLE_EXECUTABLE_DIR
               把 data\ 指回 exe 所在目录（desktop/src/main/index.ts）。

    中间产物全部落在项目内，不写 ~/.octop。

    用法（仓库根目录打开 PowerShell）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -Target zip   # 只要 zip
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -Target exe   # 只要单文件 exe
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -DirOnly
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -Mirror
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -NodePath "D:\nodejs\node.exe"
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -NoKill  # 跳过进程清理（默认会强杀残留 Octop 进程）
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -ExportVideoComponents  # 导出可分发的视频组件包（不进安装包）
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-exe.ps1 -ZipCompressionLevel 3  # 更快的 zip 压缩（体积大 ~5%）

    -ExportVideoComponents：把两个视频组件（rea-video 拆解 / capsule-cinema 重新渲染）
    连同各自的 Python 运行时打成 ZIP，并生成一份分发清单。

    产物供「按需下载」使用：桌面壳在用户第一次用到拆解或重渲染时，从分发
    仓库拉取这些 ZIP，解压到 data\components\<id>\<版本>\。组件树约 1.7GB，
    远超绿色包体积预算（ADR-004 §3.3），所以不进安装包。

    产物目录：desktop\src\release\video-components-dist\
      ├── rea-video-<版本>.zip
      ├── capsule-cinema-<版本>.zip
      ├── SHA256SUMS.txt
      └── release-manifest.json     ← 客户端读取的清单

    构建前默认强杀仍在运行的 Octop 进程：绿色版打完会自动启动，上次启动的实例
    仍持有 win-unpacked 下的文件锁，electron-builder 覆盖时会失败。调试期统一
    先杀干净再构建；只匹配 Octop* 或本仓库内的 electron dev 壳，不误伤其他程序。
    -Check 只读模式不杀进程。

    进 electron-builder 前还会再精确清理一次本产物 Octop.exe：按 ExecutablePath
    匹配并轮询到句柄真正释放（独占打开验证），避免残留进程在打包最后一步才炸。
    -NoKill 一并关闭这两处清理。

    打包瘦身（第 3.1 步，默认开启，可 -SkipResidueClean 关闭）：

      打包慢的根因不是压缩算法慢，而是包里有大量本不该存在的内容。实测
      win-unpacked 曾达 3366 MB / 70,632 文件，其中 99.6% 与「壳能跑起来」无关：

        A. node_modules\electron\dist\data（1.29 GB / 35,983 文件）
           Electron 把 userData 写在了 dist 里（video-runtime 809 MB、Cache 394 MB、
           Code Cache 75 MB、Local State、logs）。electron-builder 复用 electronDist
           时是 copyDir 整个 dist 进 win-unpacked，其内部 emptyDir 只清输出目录、
           不清源目录，于是这些垃圾被原样打进包。清理必须做在源上。

        B. release\video-components（1.7 GB / 34,408 文件）
           -WithVideoComponents 的落点，默认构建不跑那个分支；目录一旦建过就一直
           留着，而配置用 existsSync 判断要不要把组件树塞进包里——判的是「目录在不
           在」，不是「这次构建有没有产出组件」。上次残留会被每次默认构建打进包。

      清理由 scripts\clean-build-residue.ps1 执行（独立脚本，可单独运行）。
      -WithVideoComponents 模式下组件暂存树是本次产物，脚本会跳过它。

    压缩档位（-ZipCompressionLevel，默认 5）：

      electron-builder 的 compression 配置项对 zip 无效——app-builder-lib 对 zip
      硬编码 -mx=7，除非取 "maximum"（-mx=9 + 额外参数）或 "store"（-mx=0）。
      真正能调档位的是 ELECTRON_BUILDER_COMPRESSION_LEVEL 环境变量，
      本脚本据此暴露 -ZipCompressionLevel（0/1/3/5/7/9）。

      体积/速度权衡（瘦身后的真实产物树，约 361 MB）见
      docs\desktop-build-perf-analysis.md §3.2：
        -mx=0 → store，不压缩，最快，体积最大
        -mx=1 → 最快的有压缩档
        -mx=5 → 默认，体积接近 -mx=7 但快数倍
        -mx=7 → electron-builder 默认
        -mx=9 → 最慢，体积收益很小
#>
[CmdletBinding()]
param(
    [string]$NodePath,
    [switch]$SkipDashboardSync,
    [switch]$NoDashboard,  # 跳过前端重建（npm run build），复用现有 src\octop\dashboard 产物
    [switch]$DirOnly,
    [ValidateSet("zip", "exe", "both")]
    [string]$Target = "both",  # 产物形态：zip=绿色包，exe=单文件 portable，both=两者都出（默认）
    [switch]$Mirror,
    [switch]$Check,
    [switch]$NoKill,      # 跳过构建前的残留进程清理（默认强杀，避免文件占用导致构建失败）
    [switch]$WithMediaTools,  # 把 ffmpeg/ffprobe/字体一并打进包（约 336MB，默认关；正式绿色版应走按需下载）
    [switch]$WithVideoComponents,  # 把 rea-video + capsule-cinema 一并打进包（约 1.7GB，默认关；正式版应走按需下载）
    [switch]$ExportVideoComponents,  # 导出可分发的视频组件 ZIP + 清单（不进包，供按需下载用）
    [string]$ReaVideoSource = "",  # 组件源码目录；默认 <仓库>\rea-video
    [string]$CapsuleCinemaSource = "",  # 组件源码目录；默认 <仓库>\capsule-cinema
    [string]$VideoComponentsPythonSource = "",  # 共享 base python 源目录；默认取 desktop\portable\runtimes\<plat>
    [string]$VideoExtrasWheelDir = "",  # rea-video 的 OCR/ASR 离线 wheel 目录；默认 <仓库>\scripts\video-extras-wheels
    [ValidateSet("0", "1", "3", "5", "7", "9")]
    [string]$ZipCompressionLevel = "5",  # zip 压缩档位（7z -mx）。默认 5：与 7 同体积但快 2.8 倍
    [switch]$SkipResidueClean  # 跳过构建残留清理（默认清理；仅在调试 electron dist 时用）
)

$ErrorActionPreference = "Stop"
# 脚本在 scripts\ 下，仓库根 = 脚本目录的上一级。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path
$tools = Join-Path $repo ".tools"
$env:ELECTRON_CACHE = Join-Path $tools "electron-cache"
$env:ELECTRON_BUILDER_CACHE = Join-Path $tools "electron-builder-cache"
$env:npm_config_cache = Join-Path $tools "npm-cache"
$env:npm_config_store_dir = Join-Path $tools "pnpm-store"
$env:PNPM_HOME = Join-Path $tools "pnpm"
$env:TEMP = Join-Path $tools "tmp"
$env:TMP = $env:TEMP
New-Item -ItemType Directory -Path $env:ELECTRON_CACHE, $env:ELECTRON_BUILDER_CACHE, $env:npm_config_cache, $env:npm_config_store_dir, $env:PNPM_HOME, $env:TEMP -Force | Out-Null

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

# 把 node 目录置顶 PATH。
#
# npm 的 run-script 不会把 npm 自身的 node 目录传进子进程：@npmcli/run-script
# 的 set-path.js 只拼 node_modules/.bin + 原始 PATH。于是 dashboard\node_modules\
# .bin\tsc.cmd / vite.cmd 找不到同目录的 node.exe，就回退到 PATH 里的 "node"——
# 而 WorkBuddy 托管的 Node 只在 WorkBuddy 自己的 shell 里进 PATH，用户新开的
# PowerShell 里没有 node，npm run build 于是报 '"node" 不是内部或外部命令'。
#
# 置顶同时解决第二个隐患：PATH 里若已有别的 node（旧版本），tsc/vite 会用它，
# 与壳构建用的 node 版本不一致，可能直接语法报错。
$nodeDir = Split-Path -Parent $node
$pathParts = @($env:PATH -split ';' | Where-Object { $_ -and ($_ -ine $nodeDir) })
$env:PATH = (@($nodeDir) + $pathParts) -join ';'
Info "PATH      = node 目录已置顶：$nodeDir"

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    # Dashboard 产物由本脚本第 4 步重建，不作为前置条件：全新 clone 不该因为
    # 产物尚未生成而误报，更不能让陈旧产物混过前置检查。
    @{ p = $shellOut;                                     l = "Electron 壳构建产物" },
    @{ p = $electronExe;                                  l = "Electron 二进制" },
    @{ p = $ebCli;                                        l = "electron-builder" },
    @{ p = (Join-Path $shellDir "resources\icon.ico");    l = "应用图标" }
)
$bad = $false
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

# ---------------------------------------------------------------- 2.1 构建前强杀残留进程
# 绿色版默认「打完直接启动」（scripts\build-green.ps1），上次启动的 Octop.exe 仍持有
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
$evCli = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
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

# ---------------------------------------------------------------- 3.1 清理构建残留
# 打包慢的根因不是压缩算法慢，而是**包里有大量本不该存在的内容**。
# 实测 win-unpacked 曾达 3366 MB / 70,632 文件，其中 99.6% 与「壳能跑起来」无关：
#
#   A. node_modules\electron\dist\data —— 约 1.29 GB / 35,983 文件
#      Electron 把 userData 写在了 dist 里（开发期 `electron .` 以 dist 为可执行
#      文件目录，Chromium 就把 Cache / Local Storage / logs 全落这儿）。实测：
#      video-runtime 809 MB、Cache 394 MB、Code Cache 75 MB、Local State、logs。
#      electron-builder 复用 electronDist 时走 copyDir(dist → win-unpacked)
#      （ElectronFramework.js:192-195），它内部的 emptyDir 只清 win-unpacked/，
#      **不清源 dist/**，于是 dist/data 原样进包。清理必须做在**源**上。
#
#   B. release\video-components —— 约 1.7 GB / 34,408 文件
#      这是 -WithVideoComponents 的落点，默认构建不跑那个分支；目录一旦建过
#      就一直留着，而 electron-builder.config.ts 用 existsSync 判断要不要把整棵
#      组件树塞进包里——判的是「目录在不在」，不是「这次构建有没有产出组件」。
#      于是上次的残留会被**每一次默认构建**无条件打进包。
#
# 清理放在这里（第 3 步）而不是打包前，因为组件装配在第 4.2 步：放在打包前
# 会把本次刚装配好的组件树又删掉。
#
# -WithVideoComponents 模式下组件暂存树是本次构建的产物，不能删——跳过它。
$cleanArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $repo "scripts\clean-build-residue.ps1"))
if ($WithVideoComponents) {
    $cleanArgs += "-KeepComponents"
}
if ($SkipResidueClean) {
    Info "跳过构建残留清理（-SkipResidueClean）"
}
else {
    Info "清理构建残留（Electron dist 运行时垃圾 + 过期组件暂存树）..."
    & powershell @cleanArgs
    if ($LASTEXITCODE -ne 0) { Fail "清理构建残留失败（exit $LASTEXITCODE）" }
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
    $npmCmd = Join-Path (Split-Path -Parent $node) "npm.cmd"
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
                # node 同目录没有 npm.cmd 时，用 npm 自带的 npm-cli.js。
                # 真实布局是 <node>\node_modules\npm\bin\npm-cli.js（npm 11 自带）；
                # 旧的 .tools\node\npm\bin\npm-cli.js 路径从未存在，是条死路。
                $npmCli = Join-Path (Split-Path -Parent $node) "node_modules\npm\bin\npm-cli.js"
                if (-not (Test-Path -LiteralPath $npmCli)) {
                    Fail "找不到 npm（node 同目录与 node 内置 npm 均缺失）：$npmCmd"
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

# ---------------------------------------------------------------- 4.2 随包视频组件
# 把 rea-video（拆解）与 capsule-cinema（重新渲染）连同它们的 Python 运行时
# 一起放进绿色包的 data\ 目录。
#
# 为什么必须这么做：打包版 Windows 启用严格绿色模式（main/index.ts 的
# strictWindowsGreen = app.isPackaged && win32），此时 external-apps 的
# preset 解析不再回退到 D:\rea-video 这类 legacy 手工路径，只认应用目录内的
# components\ 与 runtime\python\。用户自己配是配不进去的——validate.ts 要求
# path / command / cwd 都物理位于应用目录内。
#
# 目标布局（版本目录名必须等于清单里的 SHA，否则注册器解析出的路径对不上）：
#   data\components\rea-video\<sha>\          组件代码 + 自带 python\
#   data\components\capsule-cinema\<sha>\    组件代码 + 自带 python\
#   data\runtime\python\                      清单声明的共享 base python
#   data\components-data\<id>\                运行时可写数据
#   data\cache\<id>\                          运行时缓存
#
# 为什么每个组件自带解释器，而不是合并成一个共享 site-packages：两个组件既
# ABI 不兼容又 API 冲突。rea-video 的编译扩展全是 cp313（需要 Python 3.13），
# capsule 是 cp312（需要 3.12）；MCP 主版本也不同（rea-video 用 2.x 的
# MCPServer，capsule 用 1.x 的 FastMCP）。合并后一个能 import 另一个就崩。
#
# venv 为什么不能直接搬：pyvenv.cfg 的 home 指向构建机绝对路径，换机必失效；
# 实测 home 也不支持相对路径（CPython 报 No Python at '"..\base\python.exe'"）。
# 所以随包的是「base python 整体 + 该组件自己的 site-packages」，
# 放在组件目录内的 python\ 下，由注册器优先选用（managed-registry.ts）。
if ($WithVideoComponents -or $ExportVideoComponents) {
 try {
    # 组件源码默认就在本仓库内。放在仓库里而不是仓库外，是为了让「组件
    # 分发」这条链路的源码、依赖和打包脚本在同一个 checkout 里可复现。
    #
    # 默认值必须在下面的组件定义之前算好：数组字面量会立刻捕获当时的值，
    # 之后再改 $ReaVideoSource 就来不及了（source 会是空串）。
    if (-not $ReaVideoSource) { $ReaVideoSource = Join-Path $repo "rea-video" }
    if (-not $CapsuleCinemaSource) { $CapsuleCinemaSource = Join-Path $repo "capsule-cinema" }

    # 依赖模块名的单一来源：与消费它的 rea_video/api.py 同仓库、同提交，
    # 打包自检与运行时能力探测读的是同一份文件，结构上不存在漂移。
    # rea-video 的 OCR/ASR 模块名是「别名组」（任一可 import 即可用），这也
    # 声明式地覆盖了 Python 版本分支（3.12 用 rapidocr_onnxruntime，3.13 用
    # rapidocr），两边都不再各写一份版本判断。
    $depsFile = Join-Path $ReaVideoSource "video-component-deps.json"
    if (-not (Test-Path -LiteralPath $depsFile)) {
        Fail "缺少依赖模块清单：$depsFile"
    }
    try {
        $deps = Get-Content -LiteralPath $depsFile -Raw -Encoding utf8 | ConvertFrom-Json
    }
    catch {
        Fail "解析依赖模块清单失败（$depsFile）：$($_.Exception.Message)"
    }
    $reaVideoDeps = $deps.components.'rea-video'
    if (-not $reaVideoDeps) {
        Fail "依赖模块清单缺少 rea-video 条目：$depsFile"
    }
    # 扁平的「必须全部可 import」模块 + 每个能力一个别名组（任一可 import）。
    $reaVideoRequired = @($reaVideoDeps.required)
    $reaVideoGroups = @()
    foreach ($prop in $reaVideoDeps.capabilities.PSObject.Properties) {
        $reaVideoGroups += ,@($prop.Value)
    }

    # 组件清单。版本号唯一来源是仓库根的 component-locks.json（schema
    # octop-component-locks/1）：managed-registry.ts、本脚本、绿色版脚本和发布
    # 清单都读同一份，不要在这里硬编码 commit 号。注册器按
    # <appData>/components/<id>/<manifest.version> 解析，对不上就会报 missing。
    $lockFile = Join-Path $repo "component-locks.json"
    if (-not (Test-Path -LiteralPath $lockFile)) {
        Fail "缺少组件版本锁：$lockFile（唯一来源，需包含 rea-video / capsule-cinema）"
    }
    $componentLocks = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
    if ($componentLocks.schema -ne "octop-component-locks/1") {
        Fail "component-locks.json schema 不符：$($componentLocks.schema)"
    }
    function Get-StagedVideoComponentVersion([string]$Id) {
        $entry = $componentLocks.components.PSObject.Properties[$Id]
        if (-not $entry -or [string]$entry.Value.version -notmatch '^[0-9a-f]{40}$') {
            Fail "component-locks.json 缺少 $Id 的 40 位 version"
        }
        return [string]$entry.Value.version
    }
    $reaVideoLock = Get-StagedVideoComponentVersion "rea-video"
    $capsuleCinemaLock = Get-StagedVideoComponentVersion "capsule-cinema"
    $components = @(
        @{
            id = "rea-video"
            version = $reaVideoLock
            source = $ReaVideoSource
            entry = "scripts\rea_video_mcp.py"
            pythonVersion = "3.13"
            # 组件代码：只取运行时真正需要的部分。dist/ 与 out/ 是历史产物
            # （合计 1.2GB），docs/ 与 tests/ 不参与运行。
            code = @("rea_video", "scripts", "i18n", "skills")
            codeFiles = @("pyproject.toml")
            excludeDirs = @("dist", "out", "build", "docs", "tests", "eval", ".git", "__pycache__", ".venv")
            excludeNames = @("*.egg-info", "__pycache__", "*.pyc")
            # 必须全部可 import 的模块（来自单一来源 rea-video/video-component-deps.json）。
            requiredModules = $reaVideoRequired
            # 每个能力一组别名模块，任一可 import 即视为可用（同 rea_video/api.py）。
            # OCR/ASR 必须是随包依赖，否则一键安装按钮要联网装、capabilities 报未安装。
            requiredGroups = $reaVideoGroups
        },
        @{
            id = "capsule-cinema"
            version = $capsuleCinemaLock
            source = $CapsuleCinemaSource
            entry = "scripts\mcp_server.py"
            pythonVersion = "3.12"
            code = @("lib", "capsules", "scripts", "skills", "references", "local-channels")
            codeFiles = @("index.js", "package.json")
            excludeDirs = @("output", "tests", "examples", "docs", ".git", "__pycache__", ".venv")
            excludeNames = @("__pycache__", "*.pyc")
            requiredModules = @("moviepy", "mcp", "pydub", "imageio_ffmpeg", "numpy", "PIL", "cv2", "yaml")
            requiredGroups = @()
        }
    )

    # 暂存根。两种输出模式共用同一套装配逻辑，只是落点不同：
    #   -WithVideoComponents    → 装进绿色包的 data\（离线内网包用）
    #   -ExportVideoComponents  → 打成 ZIP + 清单（按需下载用，正式路径）
    if ($WithVideoComponents) {
        $componentsStage = Join-Path $releaseDir "video-components"
        $componentsDataStage = Join-Path $componentsStage "data"
    }
    else {
        $componentsStage = Join-Path $releaseDir "video-components-dist"
        $componentsDataStage = Join-Path $componentsStage "staging"
    }
    New-Item -ItemType Directory -Force -Path $componentsDataStage | Out-Null

    Info "视频组件：装配 rea-video + capsule-cinema 到 $componentsStage"

    # 清理旧的组件版本目录。
    #
    # 这里只删 components\<id>\ 下的内容，不删整个暂存树：整树删除在几千个
    # 文件的组件树上会触发批量删除保护而失败，留下的旧版本目录又会被打进
    # 包里（产物中多出几百 MB 的死代码）。逐个组件清理既精确又能走通。
    foreach ($c in $components) {
        $componentRoot = Join-Path $componentsDataStage "components\$($c.id)"
        if (Test-Path -LiteralPath $componentRoot) {
            Get-ChildItem -LiteralPath $componentRoot -Directory -Force -ErrorAction SilentlyContinue |
                ForEach-Object {
                    Info "清理旧版本目录：$($_.FullName)"
                    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
        }
        New-Item -ItemType Directory -Force -Path $componentRoot | Out-Null
    }

    # --- 4.2.1 复制组件代码 -------------------------------------------------
    foreach ($c in $components) {
        $src = $c.source
        if (-not (Test-Path -LiteralPath $src)) {
            Fail "随包视频组件缺少源码目录：$src（$($c.id)）"
        }
        $dest = Join-Path $componentsDataStage "components\$($c.id)\$($c.version)"
        New-Item -ItemType Directory -Force -Path $dest | Out-Null

        foreach ($d in @($c.code)) {
            $from = Join-Path $src $d
            if (-not (Test-Path -LiteralPath $from)) {
                Info "组件 $($c.id) 缺少目录 $d（跳过）"
                continue
            }
            $to = Join-Path $dest $d
            # /XD 排除历史产物与缓存，/XF 排除 pyc。
            # robocopy 的退出码 <8 才是成功（1 = 有文件被复制，0 = 无变化）。
            # 注意：退出码必须从 $LASTEXITCODE 取。把输出接到 Out-Null 会让
            # $rc 变成 $null，失败判断就永远不会触发。
            & robocopy.exe $from $to /E /NFL /NDL /NJH /NJS /NP `
                /XD @($c.excludeDirs) `
                /XF @($c.excludeNames) | Out-Null
            $rc = $LASTEXITCODE
            if ($rc -ge 8) {
                Fail "复制组件 $($c.id) 的 $d 失败（robocopy exit $rc）"
            }
        }
        foreach ($f in @($c.codeFiles)) {
            $from = Join-Path $src $f
            if (Test-Path -LiteralPath $from) {
                Copy-Item -LiteralPath $from -Destination (Join-Path $dest $f) -Force
            }
        }
        # 把依赖模块清单的单一来源打进组件根。rea_video/api.py 用
        # project_root() / "video-component-deps.json" 读它（project_root 就是组件根），
        # 从此能力探测与打包自检读的是同一份文件，不再各写一份硬编码。
        if ($c.id -eq "rea-video") {
            Copy-Item -LiteralPath $depsFile `
                -Destination (Join-Path $dest "video-component-deps.json") -Force
        }

        # 清单 entry 必须真的在包里，否则注册器报 missing 而不是 invalid，
        # 排查起来会绕远路。
        $entryPath = Join-Path $dest $c.entry
        if (-not (Test-Path -LiteralPath $entryPath)) {
            Fail "组件 $($c.id) 缺少清单入口：$entryPath"
        }
        Info "组件代码就绪：$($c.id)@$($c.version)"
    }

    # --- 4.2.2 每个组件组装自己的 Python 运行时 ----------------------------
    # 结构：<组件目录>\python\ = base python 整体 + 该组件 venv 的 site-packages。
    # base python 取 uv 缓存里已下载的解释器（与组件 venv 同版本），
    # 组件 venv 自身的 .venv 不直接搬运——它的 pyvenv.cfg 绑死构建机路径。
    $uvPythonRoot = Join-Path $repo ".tools\uv-python"
    foreach ($c in $components) {
        $componentDir = Join-Path $componentsDataStage "components\$($c.id)\$($c.version)"
        $pythonDest = Join-Path $componentDir "python"

        # base python：优先用组件 venv 自己的 pyvenv.cfg 里的 home（版本必然匹配），
        # 找不到再退回仓库内的 uv 缓存。
        $venvCfg = Join-Path $c.source ".venv\pyvenv.cfg"
        $basePython = ""
        if (Test-Path -LiteralPath $venvCfg) {
            $homeLine = Get-Content -LiteralPath $venvCfg -Encoding utf8 |
                Where-Object { $_ -match '^\s*home\s*=' } |
                Select-Object -First 1
            if ($homeLine) {
                $basePython = ($homeLine -replace '^\s*home\s*=\s*', '').Trim()
            }
        }
        if (-not $basePython -or -not (Test-Path -LiteralPath (Join-Path $basePython "python.exe"))) {
            $match = Get-ChildItem -LiteralPath $uvPythonRoot -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -like "cpython-$($c.pythonVersion)*" -and (Test-Path (Join-Path $_.FullName "python.exe")) } |
                Select-Object -First 1
            if ($match) { $basePython = $match.FullName }
        }
        if (-not $basePython -or -not (Test-Path -LiteralPath (Join-Path $basePython "python.exe"))) {
            Fail "组件 $($c.id) 找不到 Python $($c.pythonVersion) base runtime（uv 缓存：$uvPythonRoot）"
        }

        New-Item -ItemType Directory -Force -Path $pythonDest | Out-Null
        & robocopy.exe $basePython $pythonDest /E /NFL /NDL /NJH /NJS /NP | Out-Null
        $rc = $LASTEXITCODE
        if ($rc -ge 8) {
            Fail "复制组件 $($c.id) 的 base python 失败（robocopy exit $rc）：$basePython"
        }

        # 该组件的依赖
        $venvSite = Join-Path $c.source ".venv\Lib\site-packages"
        if (-not (Test-Path -LiteralPath $venvSite)) {
            Fail "组件 $($c.id) 缺少 .venv\Lib\site-packages，无法组装随包运行时"
        }
        $siteDest = Join-Path $pythonDest "Lib\site-packages"
        New-Item -ItemType Directory -Force -Path $siteDest | Out-Null
        & robocopy.exe $venvSite $siteDest /E /NFL /NDL /NJH /NJS /NP `
            /XD __pycache__ `
            /XF "*.pyc" "__pycache__" "pip" "pip-*" "setuptools" "setuptools-*" "wheel" "wheel-*" `
                "__editable__*" "*.dist-info" "distutils-precedence.pth" | Out-Null
        $rc = $LASTEXITCODE
        if ($rc -ge 8) {
            Fail "复制组件 $($c.id) 的依赖失败（robocopy exit $rc）：$venvSite"
        }

        # --- rea-video: 离线预装 OCR/ASR 可选依赖 ---------------------------
        # OCR/ASR 不在 required 里（它们在 video-component-deps.json 的
        # capabilities 里），过去靠 install_extras 走公网 PyPI 现场装，而且受管
        # python 带 uv 的 EXTERNALLY-MANAGED 标记会被 PEP 668 直接拒绝。这里在
        # 打包阶段从保留的原始 wheel 离线装进随包 site-packages，让 capabilities
        # 出厂即为 true，用户端零联网、零 pip。
        #
        # --no-index + --find-links：只用本地 wheel，绝不回公网。
        # --no-deps：numpy / onnxruntime / PIL / cv2(headless) / pyyaml 已在包里；
        #            rapidocr 会带 GUI 版 opencv-python 覆盖 headless cv2，必须挡住。
        # --break-system-packages：base python 带 EXTERNALLY-MANAGED。
        if ($c.id -eq "rea-video") {
            if (-not $VideoExtrasWheelDir) {
                $VideoExtrasWheelDir = Join-Path $repo "scripts\video-extras-wheels"
            }
            if (-not (Test-Path -LiteralPath $VideoExtrasWheelDir)) {
                Fail "rea-video OCR/ASR wheel 目录不存在：$VideoExtrasWheelDir（用 -VideoExtrasWheelDir 指定）"
            }
            $stagedPython = Join-Path $pythonDest "python.exe"
            $extras = @(
                "rapidocr_onnxruntime", "sherpa_onnx", "sherpa_onnx_core",
                "shapely", "pyclipper", "protobuf", "tqdm", "six"
            )
            # 子进程 stderr 在 Stop 模式下会变成终止错误，就地降级 preference 再恢复。
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            try {
                $extrasOut = & $stagedPython -m pip install `
                    --no-index --find-links=$VideoExtrasWheelDir --no-deps --break-system-packages `
                    $extras 2>&1 | Out-String
                $extrasRc = $LASTEXITCODE
            }
            finally { $ErrorActionPreference = $prevEap }
            if ($extrasRc -ne 0) {
                Fail "rea-video OCR/ASR 离线预装失败（pip exit $extrasRc）：$extrasOut"
            }
            Info "rea-video OCR/ASR 离线预装完成（8 包，来自 $VideoExtrasWheelDir）"
        }

        Info "组件运行时就绪：$($c.id) → python\（base $([IO.Path]::GetFileName($basePython))）"
    }

    # --- 4.2.3 清单声明的共享 base python -----------------------------------
    # 注册器会检查 runtime.executable（runtime/python/python.exe）存在。它不参与
    # 组件的实际执行（组件用自己的 python\），但缺失会让组件状态报 missing。
    $runtimeStage = Join-Path $componentsDataStage "runtime\python"
    $sharedPythonSource = $VideoComponentsPythonSource
    if (-not $sharedPythonSource) {
        $sharedPythonSource = Join-Path $repo "desktop\portable\runtimes\windows-amd64"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $sharedPythonSource "python.exe"))) {
        Fail "随包视频组件需要共享 base python，但找不到：$sharedPythonSource"
    }
    New-Item -ItemType Directory -Force -Path $runtimeStage | Out-Null
    & robocopy.exe $sharedPythonSource $runtimeStage /E /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) {
        Fail "复制共享 base python 失败（robocopy exit $rc）：$sharedPythonSource"
    }

    # 运行时可写目录。壳启动时会检查这些名字，缺失会导致组件被判为 invalid。
    #
    # 这些目录是空的，而 electron-builder 不复制空目录——少了占位文件，
    # 产物里就没有 components-data\，组件运行时写数据时会失败。
    foreach ($c in $components) {
        foreach ($kind in @("components-data", "cache")) {
            $dir = Join-Path $componentsDataStage "$kind\$($c.id)"
            New-Item -ItemType Directory -Force -Path $dir | Out-Null
            $placeholder = Join-Path $dir ".keep"
            if (-not (Test-Path -LiteralPath $placeholder)) {
                Set-Content -LiteralPath $placeholder -Value "" -Encoding utf8
            }
        }
    }

    # --- 4.2.4 验收：装得上不等于跑得起来 ---------------------------------
    # 这里必须真的跑一次 import。缺一个包的话，组件会在用户点「开始拆解」时
    # 才炸，而那时候用户已经等了很久。
    foreach ($c in $components) {
        $componentDir = Join-Path $componentsDataStage "components\$($c.id)\$($c.version)"
        $stagedPython = Join-Path $componentDir "python\python.exe"
        if (-not (Test-Path -LiteralPath $stagedPython)) {
            Fail "组件 $($c.id) 的随包运行时缺少 python.exe：$stagedPython"
        }

        $moduleList = (@($c.requiredModules) | ForEach-Object { "'$_'" }) -join ", "
        # 别名组序列化成 Python 的 list（单元素组不能用 tuple 字面量——
        # ('sherpa_onnx') 是字符串而不是元组）：每组任一可 import 即算通过，
        # 与 api.py 的 any(find_spec(mod) is not None for mod in mods) 一致。
        $groupLines = @()
        foreach ($group in @($c.requiredGroups)) {
            $mods = (@($group) | ForEach-Object { "'$_'" }) -join ", "
            $groupLines += "    [$mods],"
        }
        $groupsLiteral = "[$($groupLines -join "`n")]"
        $probe = @"
import sys
failed = []
for m in [$moduleList]:
    try:
        __import__(m)
    except Exception as exc:
        failed.append(f"{m}: {type(exc).__name__}")
for mods in ${groupsLiteral}:
    ok = False
    for mod in mods:
        try:
            __import__(mod)
            ok = True
            break
        except Exception:
            pass
    if not ok:
        failed.append("one of " + "/".join(mods))
if failed:
    print("MISSING " + "; ".join(failed))
    sys.exit(1)
print("DEPS_OK " + sys.version.split()[0])
"@
        $probeFile = Join-Path $env:TEMP "octop-component-probe.py"
        Set-Content -LiteralPath $probeFile -Value $probe -Encoding utf8
        # 同 Invoke-Native：子进程 stderr 在 Stop 模式下会变成终止错误。
        # 这里要拿到输出文本做判定，所以就地降级 preference 再恢复。
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            $probeOut = & $stagedPython $probeFile 2>&1 | Out-String
            $probeExit = $LASTEXITCODE
        }
        finally { $ErrorActionPreference = $prevEap }
        if ($probeExit -ne 0 -or $probeOut -notmatch "DEPS_OK") {
            Fail "组件 $($c.id) 的随包依赖不完整，它将无法启动：$probeOut`n提示：检查 $stagedPython 的 site-packages 是否复制完整"
        }
        # 第三方库（如 pydub）会在 stderr 打 SyntaxWarning，2>&1 会把它们
        # 一起收进 $probeOut。成功时只展示 DEPS_OK 行；失败路径仍保留全文
        # 供诊断。
        $probeSummary = (($probeOut -split "`r?`n" | Where-Object { $_ -match 'DEPS_OK' }) -join "").Trim()
        Good "组件依赖自检通过：$($c.id)（$probeSummary）"

        # 组件入口文件必须真实存在。原来的做法是把路径塞进 sys.path 再
        # print("ENTRY_PATH_OK")——它并不 import 入口，验证强度等同于检查
        # 文件存在，却要多起一次子进程，还会踩 5.1 stderr→SwitchParameter
        # 的坑。依赖自检已经证明解释器与全部必需模块可用，这里直接查文件即可。
        $entryAbs = Join-Path $componentDir $c.entry
        if (-not (Test-Path -LiteralPath $entryAbs -PathType Leaf)) {
            Fail "组件 $($c.id) 缺少入口脚本：$entryAbs"
        }
    }

    $componentSize = [math]::Round(((Get-ChildItem -LiteralPath $componentsStage -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
    Good "视频组件装配完成：$componentsStage（$componentSize MB）"

    # --- 4.2.5 导出可分发的组件包（按需下载路径） ---------------------------
    # 每个组件打成一个 ZIP，内容是该组件的完整目录（代码 + 自己的 python\）。
    # 客户端解压到 data\components\<id>\<版本>\，正好是注册器解析的路径。
    #
    # 清单里的 part.target 指向组件目录，stripRoot 剥掉 ZIP 的顶层目录——
    # 两者必须配套，否则解压出来会多一层目录，注册器就找不到入口脚本了。
    if ($ExportVideoComponents) {
        Info "导出可分发组件包…"
        $distManifest = @{
            schema = "octop-video-components/1"
            components = @()
        }
        $sums = @()

        foreach ($c in $components) {
            $componentDir = Join-Path $componentsDataStage "components\$($c.id)\$($c.version)"
            $zipName = "$($c.id)-$($c.version).zip"
            $zipPath = Join-Path $componentsStage $zipName
            if (Test-Path -LiteralPath $zipPath) {
                Remove-Item -LiteralPath $zipPath -Force
            }
            # -Path <内容目录> 的父目录会被写进 ZIP，所以先切到父目录再压，
            # 这样 ZIP 里顶层就是组件目录本身，解压时 stripRoot 才能剥掉它。
            Push-Location (Split-Path -Parent $componentDir)
            try {
                # 与依赖自检同样就地降级 preference：tar 的 stderr 在 Stop
                # 模式下会被包装成终止错误，导致「字符串无法转换为 SwitchParameter」。
                $prevTarEap = $ErrorActionPreference
                $ErrorActionPreference = "Continue"
                try {
                    $tarOut = & tar.exe -a -c -f $zipPath (Split-Path -Leaf $componentDir) 2>&1 | Out-String
                    $tarExit = $LASTEXITCODE
                }
                finally { $ErrorActionPreference = $prevTarEap }
                if ($tarExit -ne 0) {
                    Fail "打包组件 $($c.id) 失败（tar exit $tarExit）：$tarOut"
                }
            }
            finally {
                Pop-Location
            }

            # 校验产物真的是一个完整的 ZIP。
            #
            # tar 被中断时可能留下一个头是 PK、却没有中央目录的半截文件——
            # 那种文件会在客户端解压时才炸，而那时用户已经等了很久。
            # EOCD 记录（PK\x05\x06）必须在文件尾部才说明 ZIP 是完整的。
            $zipBytes = [System.IO.File]::ReadAllBytes($zipPath)
            $eocd = $false
            for ($i = [Math]::Max(0, $zipBytes.Length - 65557); $i -lt $zipBytes.Length - 3; $i++) {
                if ($zipBytes[$i] -eq 0x50 -and $zipBytes[$i + 1] -eq 0x4B -and
                    $zipBytes[$i + 2] -eq 0x05 -and $zipBytes[$i + 3] -eq 0x06) {
                    $eocd = $true
                    break
                }
            }
            if (-not $eocd) {
                Fail "组件包不完整（缺少 ZIP 中央目录，可能是打包被中断）：$zipPath"
            }

            $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLower()
            $zipSize = (Get-Item -LiteralPath $zipPath).Length
            $sums += "$hash  $zipName"
            $distManifest.components += @{
                id = $c.id
                version = $c.version
                parts = @(
                    @{
                        id = "$($c.id)-bundle"
                        urls = @()
                        size = $zipSize
                        sha256 = $hash
                        format = "zip"
                        target = "components/$($c.id)/$($c.version)"
                        stripRoot = $true
                        required = $true
                    }
                )
            }
            Good "组件包就绪：$zipName（$([math]::Round($zipSize / 1MB, 1)) MB）"
        }

        # 清单里的 urls 留空，由发布环节填入真实地址（CNB Release 附件直链）。
        # 客户端会把它当成相对路径拼到 manifestURL 的同目录下。
        $catalogPath = Join-Path $componentsStage "release-manifest.json"
        Set-Content -LiteralPath $catalogPath -Value (ConvertTo-Json $distManifest -Depth 8) -Encoding utf8
        $sumsPath = Join-Path $componentsStage "SHA256SUMS.txt"
        Set-Content -LiteralPath $sumsPath -Value ($sums -join "`n") -Encoding utf8
        Good "分发清单就绪：$catalogPath"
        Info "把 $componentsStage 下的 ZIP 与清单上传到分发仓库的 Release 附件（清单另存为 manifest.json）"
    }
}
 catch {
    Fail ("视频组件装配失败（第 {0} 行）：{1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message)
 }
}
else {
    Info "不随包分发视频组件（默认）：rea-video / capsule-cinema 走按需下载或手工配置"
}

# 断言：内嵌树不得含 Python runtime / 后台启动脚本（S7 硬约束）。
# 注意这条只针对 resources\portable（Dashboard 内嵌树）——随包组件的 Python
# 运行时是放在 data\runtime\python 的应用根目录，不在 portable 里。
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
    # The runtime userData inside dist/ was already removed in step 3.1, so the
    # dist we reuse here is a clean Electron distribution. Reusing it skips the
    # electron zip download entirely (the mirror can stall on that request until
    # its 600s timeout, and an offline build must not need the network).
    # electron-builder.config.ts reads OCTOP_ELECTRON_DIST.
    $env:OCTOP_ELECTRON_DIST = $localElectronDist
    Info "复用项目内 Electron dist（跳过下载）：$localElectronDist"
}
# The domestic mirror does not carry winCodeSign-2.6.0.7z (cdn.npmmirror.com
# answers 404), so the builder's request hangs until the 600s timeout and the
# build dies with a misleading "Timeout awaiting 'request'". Prefetch that
# toolchain from the GitHub release into electron-builder's cache instead —
# once cached the builder never reaches for the mirror.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo "scripts\prefetch-builder-tools.ps1")
if ($LASTEXITCODE -ne 0) { Fail "预置 electron-builder 工具链失败（exit $LASTEXITCODE）" }
[Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null)

# Zip compression level.
#
# electron-builder's `compression` config option does NOT give zip a lower
# level: app-builder-lib hardcodes -mx=7 for zip unless the option is
# "maximum" (which switches to -mx=9 plus extra flags) or "store". The only
# knob that reaches 7z is the ELECTRON_BUILDER_COMPRESSION_LEVEL env var.
#
# Measured on the SLIMMED product tree (361 MB / 247 files, 2026-12-08):
#   -mx=5 → 154 MB / 101 s      -mx=7 → 154 MB / ~135 s   (electron-builder default)
#   -mx=0 → 361 MB /   <1 s     (store, no compression at all)
# Level 5 gives the SAME archive size as 7 at a fraction of the time, so it is
# the default.
#
# CAVEAT — read docs\desktop-build-exclude-list.md §4.3 before tuning this.
# These numbers only hold when the package is slim. If the tree still carries
# tens of thousands of small files (e.g. the video component tree was not
# cleaned), every level slows down — the bottleneck moves from compression CPU
# to per-file I/O, and `store` only buys ~29% instead of ~100x. Clean first,
# then tune the level.
$env:ELECTRON_BUILDER_COMPRESSION_LEVEL = $ZipCompressionLevel
Info "zip 压缩档位：-mx=$ZipCompressionLevel"

# 产物形态。electron-builder.config.ts 读 OCTOP_WIN_TARGETS 决定 win.target，
# 默认只有 zip（CI/其他调用方不受影响）；这里由 -Target 显式选一次出哪些。
# portable 是 NSIS 自解压单文件 exe，不是带向导的安装器，不写注册表。
$winTargets = switch ($Target) {
    "zip"  { "zip" }
    "exe"  { "portable" }
    "both" { "zip,portable" }
}
$savedWinTargets = $env:OCTOP_WIN_TARGETS
$env:OCTOP_WIN_TARGETS = $winTargets
if ($DirOnly) {
    Info "产物形态：dir（--dir 覆盖 -Target $Target）"
}
else {
    Info "产物形态：$Target（electron-builder targets: $winTargets）"
}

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
        Info "electron-builder --win --x64（$Target：$winTargets）"
        $rc = Invoke-Native $node @($ebCli, "--config", "electron-builder.config.ts", "--win", "--x64", "--publish", "never")
    }
}
finally {
    Pop-Location
    if ($savedNodeOptions) { $env:NODE_OPTIONS = $savedNodeOptions }
    if ($savedLowerProxy.http) { $env:http_proxy = $savedLowerProxy.http }
    if ($savedLowerProxy.https) { $env:https_proxy = $savedLowerProxy.https }
    if ($null -eq $savedWinTargets) {
        [Environment]::SetEnvironmentVariable('OCTOP_WIN_TARGETS', $null)
    }
    else {
        $env:OCTOP_WIN_TARGETS = $savedWinTargets
    }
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
    if ($Target -in @("zip", "both")) {
        $zip = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.zip"
        if (Test-Path -LiteralPath $zip) {
            $size = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1)
            Good "绿色包：$zip ($size MB)"
        }
        else {
            Write-Host "[build] 打包结束，但未在预期路径找到 zip，请检查 $releaseDir" -ForegroundColor Yellow
        }
    }
    if ($Target -in @("exe", "both")) {
        $singleExe = Join-Path $releaseDir "Octop-desktop-windows-amd64-$appVersion.exe"
        if (-not (Test-Path -LiteralPath $singleExe)) {
            Fail "未找到单文件 exe：$singleExe（检查 electron-builder 是否拉到了 NSIS 工具链）"
        }
        # 半截下载/构建中断的文件也会是 .exe 后缀；至少验 MZ 头，避免把坏产物发出去。
        $stream = [IO.File]::OpenRead($singleExe)
        try {
            $magic = New-Object byte[] 2
            [void]$stream.Read($magic, 0, 2)
        }
        finally { $stream.Dispose() }
        if ($magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) {
            Fail "产物不是 PE 可执行文件（MZ 头缺失）：$singleExe"
        }
        $size = [math]::Round((Get-Item -LiteralPath $singleExe).Length / 1MB, 1)
        Good "单文件 portable exe：$singleExe ($size MB，PE 头 OK)"
    }
}
