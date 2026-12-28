<#
.SYNOPSIS
    构建绿色版 Octop，并安装当前仓库目录里的 rea-video 与 Capsule Cinema。

.DESCRIPTION
    绿色版（免安装目录版）的受管组件只声明路径、不带安装器，所以首次启动后
    受管注册表永远报 missing：

      managed components: rea-video=missing (缺少 ...\data\components\rea-video\<sha>
      capsule-cinema=missing (缺少 ...\data\components\capsule-cinema\<sha>,
      ...\data\runtime\python\python.exe)

    「自动配置」写进 external-apps.json 的 preset-* 又指向机器上手工克隆的
    C:\rea-video / C:\capsule-cinema，用的是它们各自的 .venv 里的 Python。
    绿色版要求命令与工作目录都位于应用目录内（strictGreenRoot），这种手工配置
    既不满足绿色版约束，也意味着换台机器、换个盘符就彻底失效。

    弹窗报 "Capsule Cinema is not available" 有两个叠加原因：
      1. 受管条目是 CLI 入口（scripts\run_concat.py，只能直接重渲），
         而编辑功能要求 MCP 入口；
      2. preset-capsule-cinema 指向机器外部目录，走 strictGreenRoot 校验
         时被判为 invalid。

    本脚本按「构建 → 安装 → 启动」跑完整流程：

      1. **构建**纯绿色目录版（复用 scripts\build-green.ps1，不另起打包逻辑）；
      2. 把当前仓库目录里的 <repo>\rea-video 与 <repo>\capsule-cinema
         安装到 <应用目录>\data\components\<id>\<版本>\；
      3. 把便携 Python 装到 <应用目录>\data\runtime\python\，
         并把第三方包挂进它的 site-packages；
      4. 改写 external-apps.json：preset-* 全部指向应用目录内部，
         Capsule Cinema 的入口改成支持编辑的 scripts\mcp_server.py（MCP 服务）。

    **组件源目录**：默认用当前仓库目录下的 <repo>\capsule-cinema 与
    <repo>\rea-video（它们已经在这��了，就地使用，不重复复制）。
    找不到时才回退到机器上的 C:\capsule-cinema / C:\rea-video。

    脚本幂等：重复运行不会重复拷贝、不会重复改写，已就位的状态直接跳过。

    不修改仓库工作区源码，不触发任何渲染。

    关于便携 Python 的第三方包：绿色版启动子进程时会删除 PYTHONPATH
    （见 desktop/src/main/external-apps/manager.ts 的 childEnv），所以解释器
    必须能自己找到 site-packages。仓库自带的 .octop\portable\packages 就是那份
    site-packages，本脚本用目录联接（junction）把它挂进目标解释器，
    既避免 1.2 GB 拷贝，也保证 pywin32 的 .pth 钩子能正常执行。
    组件自己新增的依赖（如 filelock）不在那份基线里，会从组件的 .venv 补齐。

.PARAMETER GreenRoot
    绿色版根目录（含 Octop.exe 的那一层）。不给时自动在仓库的
    desktop\src\release\* 下找（已装组件的优先，其次最近修改过的）。

.PARAMETER CapsuleSource
    Capsule Cinema 源码目录（需含 scripts\mcp_server.py 与 lib\src\mcp_server\）。
    默认依次尝试 C:\capsule-cinema、D:\capsule-cinema。

.PARAMETER PythonSource
    便携 Python 运行时来源（需含 python.exe）。默认依次尝试仓库
    .octop\portable\runtime、手工虚拟环境。

.PARAMETER PackagesSource
    第三方包目录（site-packages 内容）。默认用仓库 .octop\portable\packages。

.PARAMETER ReaVideoSource
    rea-video 源码目录（需含 scripts\rea_video_mcp.py）。默认用当前仓库目录下的
    <repo>\rea-video；找不到时才回退到 C:\rea-video / D:\rea-video。

.PARAMETER SkipBuild
    跳过「构建绿色版」这一步，只在已有产物上安装组件与改配置。

.PARAMETER NoRun
    安装完成后不启动应用（默认构建完成后启动）。

.PARAMETER Check
    只检查不修改，打印将要执行的动作。

.PARAMETER Force
    已就位也强制重新安装（重新拷贝组件与运行时）。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\fix-green-capsule-cinema.ps1 -Check

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\fix-green-capsule-cinema.ps1
#>
[CmdletBinding()]
param(
    [string]$GreenRoot = "",
    [string]$CapsuleSource = "",
    [string]$ReaVideoSource = "",
    [string]$PythonSource = "",
    [string]$PackagesSource = "",
    [switch]$SkipBuild,
    [switch]$NoRun,
    [switch]$Check,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
# 本脚本住在 scripts\ 下，仓库根是它的上一级（与 dev-hot.ps1 一致）。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

function Info([string]$m) { Write-Host "[fix-capsule] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[fix-capsule] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Skip([string]$m) { Write-Host "[fix-capsule] " -ForegroundColor DarkGray -NoNewline; Write-Host $m }
function Warn([string]$m) { Write-Host "[fix-capsule] " -ForegroundColor Yellow -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[fix-capsule] ERROR: $m" -ForegroundColor Red; exit 1 }

# 受管组件版本唯一来源：仓库根 component-locks.json（壳 managed-registry.ts 也从它派生）。
# 曾经这里和 managed-registry.ts / build-exe.ps1 各写一份，本脚本落后导致装到旧组件；
# 现在只读这一份，改版本只改 component-locks.json，再跑 check-video-component-locks.py 自检。
$lockFile = Join-Path $repo "component-locks.json"
if (-not (Test-Path -LiteralPath $lockFile)) {
    Fail "缺少组件版本锁：$lockFile"
}
$componentLocks = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
if ($componentLocks.schema -ne "octop-component-locks/1") {
    Fail "component-locks.json schema 不符：$($componentLocks.schema)"
}
$capsuleLock = $componentLocks.components.PSObject.Properties["capsule-cinema"]
$reaVideoLock = $componentLocks.components.PSObject.Properties["rea-video"]
if (-not $capsuleLock -or -not $reaVideoLock) {
    Fail "component-locks.json 缺少 capsule-cinema / rea-video 条目"
}
$CapsuleVersion = [string]$capsuleLock.Value.version
$ReaVideoVersion = [string]$reaVideoLock.Value.version
if ($CapsuleVersion -notmatch '^[0-9a-f]{40}$' -or $ReaVideoVersion -notmatch '^[0-9a-f]{40}$') {
    Fail "component-locks.json 的 version 必须是 40 位小写 hex"
}

# --------------------------------------------------------------------------
# 1. 定位绿色版根目录
# --------------------------------------------------------------------------
function Resolve-GreenRoot {
    param([string]$Explicit)

    if ($Explicit) {
        if (-not (Test-Path -LiteralPath $Explicit -PathType Container)) {
            Fail "指定的绿色版目录不存在：$Explicit"
        }
        $resolved = (Resolve-Path -LiteralPath $Explicit).Path
        if (-not (Test-Path -LiteralPath (Join-Path $resolved "Octop.exe") -PathType Leaf)) {
            Fail "指定目录里没有 Octop.exe，不是绿色版根目录：$resolved"
        }
        return $resolved
    }

    $releaseDir = Join-Path $repo "desktop\src\release"
    if (-not (Test-Path -LiteralPath $releaseDir -PathType Container)) {
        Fail "找不到 desktop\src\release，请用 -GreenRoot 显式指定绿色版目录"
    }

    # 候选收集：绿色目录的特征是「Octop.exe 与 data\ 同层」。
    #   - release\green\Octop-desktop-windows-amd64-<版本>\  ← 打包脚本产出的绿色版
    #   - release\win-unpacked\                           ← electron-builder 的开发构建目录
    # 两者的目录形态一致，修复方式相同，只是来源不同。
    $candidates = @()
    $greenDir = Join-Path $releaseDir "green"
    if (Test-Path -LiteralPath $greenDir -PathType Container) {
        $candidates += @(Get-ChildItem -LiteralPath $greenDir -Directory -ErrorAction SilentlyContinue |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "Octop.exe") -PathType Leaf })
    }
    $unpacked = Join-Path $releaseDir "win-unpacked"
    if (Test-Path -LiteralPath (Join-Path $unpacked "Octop.exe") -PathType Leaf) {
        $candidates += Get-Item -LiteralPath $unpacked
    }

    if ($candidates.Count -eq 0) {
        Fail "release 下没有含 Octop.exe 的绿色目录，请用 -GreenRoot 显式指定"
    }
    if ($candidates.Count -eq 1) {
        return $candidates[0].FullName
    }

    # 多个候选时自动选优，不再报错让用户猜：
    #   1. 已经装过组件的优先（data\components\capsule-cinema 存在）；
    #   2. 同等条件下取最近修改过的（那才是用户正在用的那个）。
    # 选错的代价很低——脚本是幂等的，指定 -GreenRoot 重跑即可。
    $scored = foreach ($item in $candidates) {
        $dataDir = Join-Path $item.FullName "data"
        $hasComponents = Test-Path -LiteralPath (Join-Path $dataDir "components\capsule-cinema") -PathType Container
        $lastWrite = (Get-Item -LiteralPath $item.FullName).LastWriteTimeUtc
        [pscustomobject]@{
            Path = $item.FullName
            HasComponents = $hasComponents
            LastWrite = $lastWrite
        }
    }
    $best = $scored | Sort-Object -Property @{Expression = "HasComponents"; Descending = $true }, @{Expression = "LastWrite"; Descending = $true } | Select-Object -First 1

    Info "找到多个绿色目录，自动选用最近使用且已配置组件的那个："
    foreach ($item in $scored) {
        $marker = if ($item.Path -eq $best.Path) { "→ 选用" } else { "  " }
        $state = if ($item.HasComponents) { "已装组件" } else { "未配置" }
        Write-Host ("    {0} [{1}] {2}" -f $marker, $state, $item.Path) -ForegroundColor Cyan
    }
    if ($scored.Count -gt 1) {
        Skip "要改用其它目录请加 -GreenRoot <路径>"
    }
    return $best.Path
}

$greenRoot = Resolve-GreenRoot -Explicit $GreenRoot
$dataDir = Join-Path $greenRoot "data"
$componentsDir = Join-Path $dataDir "components"
$runtimeDir = Join-Path $dataDir "runtime"
$pythonTargetDir = Join-Path $runtimeDir "python"
$pythonTargetExe = Join-Path $pythonTargetDir "python.exe"
$pythonTargetSitePackages = Join-Path $pythonTargetDir "Lib\site-packages"
$capsuleTargetDir = Join-Path $componentsDir "capsule-cinema\$CapsuleVersion"
$capsuleTargetScript = Join-Path $capsuleTargetDir "scripts\mcp_server.py"
$reaVideoTargetDir = Join-Path $componentsDir "rea-video\$ReaVideoVersion"
$reaVideoTargetScript = Join-Path $reaVideoTargetDir "scripts\rea_video_mcp.py"
$externalAppsFile = Join-Path $dataDir "external-apps.json"
$backupDir = Join-Path $dataDir "fix-backups"

Info "绿色版根目录：$greenRoot"
Info "数据目录：$dataDir"

# --------------------------------------------------------------------------
# 2. 定位组件源码（优先当前仓库目录下的应用）
# --------------------------------------------------------------------------
function Resolve-ComponentSource {
    <#
      按优先级找一个组件源码目录：
        1. 显式指定；
        2. 当前仓库目录下的 <repo>\<组件名>（就地使用，不重复复制）；
        3. 机器上的历史克隆位置（C:\ / D:\）。
      每个候选都要通过入口文件校验，避免选到不完整的目录。
    #>
    param(
        [string]$Explicit,
        [string]$ComponentName,
        [string]$EntryFile
    )

    if ($Explicit) {
        if (-not (Test-Path -LiteralPath $Explicit -PathType Container)) {
            Fail "指定的 $ComponentName 目录不存在：$Explicit"
        }
        $resolved = (Resolve-Path -LiteralPath $Explicit).Path
        if (-not (Test-Path -LiteralPath (Join-Path $resolved $EntryFile) -PathType Leaf)) {
            Fail "指定的 $ComponentName 目录缺少入口文件 $EntryFile：$resolved"
        }
        return $resolved
    }

    $candidates = @(
        (Join-Path $repo $ComponentName),
        "C:\$ComponentName",
        "D:\$ComponentName"
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath (Join-Path $candidate $EntryFile) -PathType Leaf) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    Fail "找不到 $ComponentName 源码（需要 $EntryFile）。请用 -${ComponentName}Source 指定"
}

$capsuleSource = Resolve-ComponentSource -Explicit $CapsuleSource `
    -ComponentName "capsule-cinema" -EntryFile "scripts\mcp_server.py"
$capsuleMcpScript = Join-Path $capsuleSource "scripts\mcp_server.py"
$capsuleMcpModule = Join-Path $capsuleSource "lib\src\mcp_server"
if (-not (Test-Path -LiteralPath $capsuleMcpModule -PathType Container)) {
    Fail "Capsule Cinema 源码缺少 MCP 实现目录：$capsuleMcpModule"
}
Info "Capsule Cinema 源码：$capsuleSource"

$reaVideoSource = Resolve-ComponentSource -Explicit $ReaVideoSource `
    -ComponentName "rea-video" -EntryFile "scripts\rea_video_mcp.py"
Info "rea-video 源码：$reaVideoSource"

# --------------------------------------------------------------------------
# 3. 定位便携 Python 运行时与第三方包
# --------------------------------------------------------------------------
function Resolve-PythonSource {
    param([string]$Explicit)

    if ($Explicit) {
        if (-not (Test-Path -LiteralPath (Join-Path $Explicit "python.exe") -PathType Leaf)) {
            Fail "指定的 Python 运行时里没有 python.exe：$Explicit"
        }
        return (Resolve-Path -LiteralPath $Explicit).Path
    }
    # 仓库自带的便携运行时优先：它已经是免安装的完整解释器。
    $portable = Join-Path $repo ".octop\portable\runtime"
    if (Test-Path -LiteralPath (Join-Path $portable "python.exe") -PathType Leaf) {
        return $portable
    }
    foreach ($candidate in @("C:\capsule-cinema\.venv", "C:\rea-video\.venv")) {
        if (Test-Path -LiteralPath (Join-Path $candidate "Scripts\python.exe") -PathType Leaf) {
            Warn "仓库便携运行时不存在，回退到手工虚拟环境：$candidate"
            return $candidate
        }
    }
    Fail "找不到便携 Python 运行时，请用 -PythonSource 指定"
}

$pythonSource = Resolve-PythonSource -Explicit $PythonSource
Info "Python 运行时来源：$pythonSource"

if ($PackagesSource) {
    if (-not (Test-Path -LiteralPath $PackagesSource -PathType Container)) {
        Fail "指定的第三方包目录不存在：$PackagesSource"
    }
    $packagesSource = (Resolve-Path -LiteralPath $PackagesSource).Path
} else {
    $packagesSource = Join-Path $repo ".octop\portable\packages"
}
if (-not (Test-Path -LiteralPath $packagesSource -PathType Container)) {
    Fail "找不到第三方包目录（site-packages 内容）：$packagesSource。请用 -PackagesSource 指定"
}
Info "第三方包目录：$packagesSource"

# --------------------------------------------------------------------------
# 4. 复制组件与运行时
# --------------------------------------------------------------------------
function Copy-TreeContent {
    <#
      递归复制目录内容（不复制目录本身）。已存在且非 Force 时跳过（幂等）。
      返回 $true 表示本次真的写了东西。
    #>
    param(
        [string]$Source,
        [string]$Target,
        [string]$Label,
        [bool]$Force,
        [string]$ReadyMarker
    )

    if (-not (Test-Path -LiteralPath $Source -PathType Container)) {
        Fail "$Label 源目录不存在：$Source"
    }

    if (-not $Force -and
        (Test-Path -LiteralPath (Join-Path $Target $ReadyMarker) -PathType Leaf)) {
        Skip "$Label 已就位，跳过：$Target"
        return $false
    }

    Info "复制 $Label → $Target"
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
    & robocopy.exe $Source $Target /E /NFL /NDL /NJH /NJS /NP `
        /XD "__pycache__" ".git" ".uv-cache" "node_modules" /XF "*.pyc" | Out-Null
    $rc = $LASTEXITCODE
    if ($rc -ge 8) { Fail "复制 $Label 失败（robocopy exit $rc）" }
    Good "$Label 安装完成"
    return $true
}

function Install-SitePackages {
    <#
      把第三方包挂进目标解释器的 site-packages。

      用目录联接而不是拷贝：packages 有 1.2 GB，联接是零成本的，
      而且联接能让 pywin32.pth 这类「同目录相对路径」的钩子照常执行——
      单纯在 site-packages 里放一个指向绝对路径的 .pth 是不够的，
      那样 pywin32_bootstrap 不会被执行，import pywintypes 会失败。
    #>
    param(
        [string]$Packages,
        [string]$SitePackages,
        [bool]$Force
    )

    if (-not (Test-Path -LiteralPath $SitePackages -PathType Container)) {
        New-Item -ItemType Directory -Force -Path $SitePackages | Out-Null
    }

    $existing = @(Get-ChildItem -LiteralPath $SitePackages -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.LinkType -eq "Junction" })
    if ($existing.Count -gt 0 -and -not $Force) {
        Skip "第三方包已挂载（$($existing.Count) 个联接），跳过"
        return $false
    }
    if ($Force -and $existing.Count -gt 0) {
        Info "强制模式：移除旧的包联接"
        foreach ($link in $existing) {
            try {
                [System.IO.Directory]::Delete($link.FullName, $false)
            } catch {
                Warn "移除联接失败：$($link.FullName) — $($_.Exception.Message)"
            }
        }
    }

    Info "挂载第三方包 → $SitePackages"
    $linked = 0
    foreach ($item in Get-ChildItem -LiteralPath $Packages -Force) {
        $link = Join-Path $SitePackages $item.Name
        if (Test-Path -LiteralPath $link) { continue }
        try {
            if ($item.PSIsContainer) {
                New-Item -ItemType Junction -Path $link -Target $item.FullName | Out-Null
            } else {
                Copy-Item -LiteralPath $item.FullName -Destination $link -Force
            }
            $linked++
        } catch {
            Warn "挂载失败：$($item.Name) — $($_.Exception.Message)"
        }
    }
    Good "第三方包挂载完成（$linked 项）"
    return $true
}

function Install-MissingDependencies {
    <#
      补齐组件自己才需要的依赖。

      .octop\portable\packages 是 Octop 后端的一套依赖快照，不是 capsule 的依赖集。
      capsule 用到的 filelock、crewai、pandas、pymupdf 等只存在于它自己的
      .venv 里；缺了就会出现 "No module named 'filelock'" 这种运行期错误。

      这里从组件源码的 .venv 里把「目标 site-packages 还没有」的顶层条目补齐，
      同样是目录联接，不复制内容。
    #>
    param(
        [string]$SourceVenv,
        [string]$SitePackages,
        [bool]$Force
    )

    if (-not $SourceVenv) { return $false }
    $venvSite = Join-Path $SourceVenv "Lib\site-packages"
    if (-not (Test-Path -LiteralPath $venvSite -PathType Container)) {
        $venvSite = Join-Path $SourceVenv "lib\python3.12\site-packages"
    }
    if (-not (Test-Path -LiteralPath $venvSite -PathType Container)) {
        Warn "找不到组件虚拟环境的 site-packages，跳过依赖补齐：$SourceVenv"
        return $false
    }

    $missing = @(Get-ChildItem -LiteralPath $venvSite -Force -ErrorAction SilentlyContinue |
        Where-Object {
            $_.Name -notlike "*.dist-info" -and
            $_.Name -notlike "*.egg-info" -and
            $_.Name -ne "__pycache__" -and
            -not (Test-Path -LiteralPath (Join-Path $SitePackages $_.Name))
        })
    if ($missing.Count -eq 0) {
        Skip "组件依赖已齐备，跳过"
        return $false
    }

    Info "补齐组件专属依赖（$($missing.Count) 项）← $venvSite"
    $added = 0
    foreach ($item in $missing) {
        $link = Join-Path $SitePackages $item.Name
        if (Test-Path -LiteralPath $link) { continue }
        try {
            if ($item.PSIsContainer) {
                New-Item -ItemType Junction -Path $link -Target $item.FullName | Out-Null
            } else {
                Copy-Item -LiteralPath $item.FullName -Destination $link -Force
            }
            $added++
        } catch {
            Warn "补齐失败：$($item.Name) — $($_.Exception.Message)"
        }
    }
    Good "组件依赖补齐完成（$added 项）"
    return $true
}

function Install-ComponentVenv {
    <#
      给「需要独立 MCP 大版本」的组件建一个专属虚拟环境。

      为什么需要：capsule 要 mcp 1.x（mcp.server.fastmcp），rea-video 要 mcp 2.x
      （mcp.server.MCPServer）。同一个解释器装不了两个版本，
      混装会因为 pydantic_core 这类二进制扩展只认一套而直接崩。

      为什么不用组件自带的 .venv：rea-video 的 .venv 是 Python 3.13，
      而绿色版的便携运行时是 3.12 —— 二进制扩展跨版本加载不了，
      表现为 "cannot import name 'ArgsKwargs' from 'pydantic_core._pydantic_core'"。

      所以用便携解释器（3.12）当基底建一个新 venv，版本一致、隔离干净。
    #>
    param(
        [string]$BasePython,
        [string]$TargetVenv,
        [string]$UvPath,
        [string[]]$Requirements,
        [string]$Label,
        [bool]$Force
    )

    $venvPython = Join-Path $TargetVenv "Scripts\python.exe"
    if (-not $Force -and (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        Skip "$Label 专属虚拟环境已就位，跳过：$TargetVenv"
        return $false
    }
    if (-not (Test-Path -LiteralPath $UvPath -PathType Leaf)) {
        Fail "找不到 uv（建虚拟环境要用）：$UvPath"
    }

    if (Test-Path -LiteralPath $TargetVenv -PathType Container) {
        Info "清理旧的 $Label 虚拟环境"
        Remove-Item -LiteralPath $TargetVenv -Recurse -Force -ErrorAction SilentlyContinue
    }

    Info "为 $Label 建独立虚拟环境（基座：便携 Python 3.12）→ $TargetVenv"
    & $UvPath venv --python $BasePython $TargetVenv
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        Fail "$Label 虚拟环境创建失败"
    }

    Info "安装 $Label 依赖：$($Requirements -join ', ')"
    & $UvPath pip install --python $venvPython @Requirements
    if ($LASTEXITCODE -ne 0) {
        Fail "$Label 依赖安装失败（exit $LASTEXITCODE）"
    }
    Good "$Label 专属虚拟环境就绪"
    return $true
}

if ($Check) {
    Write-Host ""
    Info "检查模式（不会修改任何文件）。将要执行："
    if (-not $SkipBuild) {
        Write-Host "    1. 构建纯绿色目录版（scripts\build-green.ps1）"
    } else {
        Write-Host "    1. 跳过构建（-SkipBuild）"
    }
    Write-Host "    2. 复制 Capsule Cinema → $capsuleTargetDir"
    Write-Host "    3. 复制 rea-video → $reaVideoTargetDir"
    Write-Host "    4. 复制 Python 运行时 → $pythonTargetDir"
    Write-Host "    5. 挂载第三方包 → $pythonTargetSitePackages"
    Write-Host "    6. 为 rea-video 建专属虚拟环境（mcp 2.x）→ $reaVideoVenvDir"
    Write-Host "    7. 改写 $externalAppsFile 的 preset-* 指向应用目录内部"
    Write-Host ""
    if (Test-Path -LiteralPath $externalAppsFile -PathType Leaf) {
        Info "现有外部应用配置："
        Get-Content -LiteralPath $externalAppsFile -Raw | Write-Host
    } else {
        Info "尚未生成 external-apps.json"
    }
    exit 0
}

# --------------------------------------------------------------------------
# 4. 构建纯绿色目录版
# --------------------------------------------------------------------------
# 构建必须在安装之前：组件要装进绿色目录自己的 data\ 里。
# 复用 scripts\build-green.ps1（仓库唯一的绿色版打包入口），不另起打包逻辑。
if (-not $SkipBuild) {
    $buildScript = Join-Path $scriptDir "build-green.ps1"
    if (-not (Test-Path -LiteralPath $buildScript -PathType Leaf)) {
        Fail "找不到绿色版构建脚本：$buildScript"
    }
    Write-Host ""
    Info "构建纯绿色目录版（build-green.ps1）..."
    # -NoRun：启动由本脚本在组件装好之后统一做，避免装之前就起来一个坏的应用。
    & powershell -NoProfile -ExecutionPolicy Bypass -File $buildScript -NoRun
    if ($LASTEXITCODE -ne 0) {
        Fail "绿色版构建失败（exit $LASTEXITCODE）"
    }
    Good "绿色版构建完成"
} else {
    Skip "跳过构建（-SkipBuild）"
}

# --------------------------------------------------------------------------
# 5. 安装组件与运行时
# --------------------------------------------------------------------------
# --- Capsule Cinema ---
if ($Force -and (Test-Path -LiteralPath $capsuleTargetDir -PathType Container)) {
    Info "强制模式：清空旧的 Capsule Cinema 组件目录"
    Remove-Item -LiteralPath $capsuleTargetDir -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-TreeContent -Source $capsuleSource -Target $capsuleTargetDir `
    -Label "Capsule Cinema 组件" -Force $Force -ReadyMarker "scripts\mcp_server.py" | Out-Null

# --- rea-video ---
if ($Force -and (Test-Path -LiteralPath $reaVideoTargetDir -PathType Container)) {
    Info "强制模式：清空旧的 rea-video 组件目录"
    Remove-Item -LiteralPath $reaVideoTargetDir -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-TreeContent -Source $reaVideoSource -Target $reaVideoTargetDir `
    -Label "rea-video 组件" -Force $Force -ReadyMarker "scripts\rea_video_mcp.py" | Out-Null

# --- 便携 Python ---
# 便携运行时本身就是一个解释器目录（python.exe 与 Lib/ 平级），
# 所以这里复制的是目录内容，而不是目录本身。
if ($Force -and (Test-Path -LiteralPath $pythonTargetDir -PathType Container)) {
    Info "强制模式：清空旧的 Python 运行时"
    Remove-Item -LiteralPath $pythonTargetDir -Recurse -Force -ErrorAction SilentlyContinue
}
Copy-TreeContent -Source $pythonSource -Target $pythonTargetDir `
    -Label "便携 Python 运行时" -Force $Force -ReadyMarker "python.exe" | Out-Null

if (-not (Test-Path -LiteralPath $pythonTargetExe -PathType Leaf)) {
    Fail "便携 Python 安装后仍找不到解释器：$pythonTargetExe"
}
if (-not (Test-Path -LiteralPath $capsuleTargetScript -PathType Leaf)) {
    Fail "Capsule Cinema 安装后仍找不到 MCP 入口：$capsuleTargetScript"
}
if (-not (Test-Path -LiteralPath $reaVideoTargetScript -PathType Leaf)) {
    Fail "rea-video 安装后仍找不到 MCP 入口：$reaVideoTargetScript"
}

# --- 第三方包 ---
Install-SitePackages -Packages $packagesSource -SitePackages $pythonTargetSitePackages -Force $Force | Out-Null

# --- 组件专属依赖 ---
# 组件源码的 .venv 里有它自己才需要的依赖（filelock、crewai、pandas…），
# 仓库的 portable/packages 快照里没有，缺了会在运行期报 ModuleNotFoundError。
Install-MissingDependencies -SourceVenv (Join-Path $capsuleSource ".venv") `
    -SitePackages $pythonTargetSitePackages -Force $Force | Out-Null

# --- rea-video 专属虚拟环境 ---
# rea-video 要 mcp 2.x（mcp.server.MCPServer），capsule 要 mcp 1.x
# （mcp.server.fastmcp）。同一个 site-packages 装不了两个大版本，
# 而 rea-video 自带的 .venv 是 Python 3.13、与便携运行时 3.12 不兼容，
# 所以用便携解释器为它另建一个 3.12 的干净 venv。
$reaVideoVenvDir = Join-Path $runtimeDir "python-rea-video"
$reaVideoPython = Join-Path $reaVideoVenvDir "Scripts\python.exe"
$uvPath = Join-Path $repo ".tools\uv\uv.exe"
Install-ComponentVenv -BasePython $pythonTargetExe -TargetVenv $reaVideoVenvDir `
    -UvPath $uvPath -Label "rea-video" -Force $Force `
    -Requirements @(
        "mcp>=2,<3",
        "numpy>=1.24,<3",
        "opencv-python-headless>=4.8,<5",
        "Pillow>=9.0",
        "PyYAML>=6.0",
        "videomd>=1.2"
    ) | Out-Null

# --------------------------------------------------------------------------
# 5. 备份并改写 external-apps.json
# --------------------------------------------------------------------------
function Backup-File {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $name = [System.IO.Path]::GetFileName($Path)
    $dest = Join-Path $backupDir "$stamp-$name"
    Copy-Item -LiteralPath $Path -Destination $dest -Force
    Good "已备份配置：$dest"
    return $dest
}

$entries = @()
if (Test-Path -LiteralPath $externalAppsFile -PathType Leaf) {
    # 用 .NET API 读写，绕开 PowerShell 5.1 的 Get-Content/Set-Content 编码默认值：
    # 前者按系统 ANSI 解码会把中文读成乱码，后者会额外写一个 BOM。
    # 配置文件必须保持「无 BOM 的 UTF-8」，否则壳里读到的名字会变乱码。
    $utf8 = [System.Text.UTF8Encoding]::new($false)
    $raw = [System.IO.File]::ReadAllText($externalAppsFile, $utf8)
    if ($raw.Trim()) {
        try {
            $parsed = $raw | ConvertFrom-Json
        } catch {
            Fail "external-apps.json 不是合法 JSON，已中止（未修改任何文件）：$($_.Exception.Message)"
        }
        # PowerShell 5.1 的 ConvertFrom-Json 对顶层数组返回的是「数组对象本身」，
        # @() 包一层不会把它摊平——元素会变成一个，循环里只看到一个拼接的 id。
        # foreach 对数组和单个对象都按元素迭代，两种形态都正确。
        $entries = @()
        foreach ($item in $parsed) { $entries += $item }
    }
}

# 两个组件的目标配置。id → 目标目录 / 入口参数 / 解释器 / 显示名 / 说明。
# 解释器不同：capsule 用共享的便携 Python（mcp 1.x），
# rea-video 用自己的专属 venv（mcp 2.x）。
$componentTargets = @(
    [pscustomobject]@{
        Id = "preset-capsule-cinema"
        Name = "胶囊影棚"
        Path = $capsuleTargetDir
        Args = @("scripts\mcp_server.py")
        Command = $pythonTargetExe
        Description = "胶囊影棚（绿色版受管组件，MCP 编辑入口）"
    },
    [pscustomobject]@{
        Id = "preset-rea-video"
        Name = "rea-video"
        Path = $reaVideoTargetDir
        Args = @("scripts\rea_video_mcp.py")
        Command = $reaVideoPython
        Description = "逐镜头视频拆解（绿色版受管组件，MCP 入口）"
    }
)

$updated = @()
$changed = $false
$seenIds = @()

foreach ($entry in $entries) {
    $target = $componentTargets | Where-Object { $_.Id -eq $entry.id }
    if (-not $target) {
        $updated += $entry
        continue
    }
    $seenIds += $target.Id

    # 改写条件：
    #   - 目录不在应用目录内（绿色版约束）；
    #   - 命令不在应用目录内（绿色版约束）；
    #   - 命令不是这个组件**应该用**的解释器 —— 两个组件的 MCP 大版本不同，
    #     共用一个解释器必然有一个导入失败（capsule 要 mcp 1.x，rea-video 要 2.x）；
    #   - kind 不是 mcp（编辑功能要求 MCP 服务入口）。
    $path = [string]$entry.path
    $command = [string]$entry.command
    $needsPathFix = -not $path.StartsWith($greenRoot, [System.StringComparison]::OrdinalIgnoreCase)
    $needsCommandFix = -not $command.StartsWith($greenRoot, [System.StringComparison]::OrdinalIgnoreCase)
    $needsInterpreterFix = -not $command.Equals($target.Command, [System.StringComparison]::OrdinalIgnoreCase)
    $needsKindFix = $entry.kind -ne "mcp"

    if (-not ($needsPathFix -or $needsCommandFix -or $needsInterpreterFix -or $needsKindFix)) {
        $updated += $entry
        continue
    }

    Info "改写条目 $($entry.id)：path/command 指向应用目录外，kind=$($entry.kind)，解释器不匹配=$($needsInterpreterFix)"
    $entry.path = $target.Path
    $entry.command = $target.Command
    $entry.args = $target.Args
    $entry.cwd = $target.Path
    $entry.kind = "mcp"
    $entry.enabled = $true
    $entry.description = $target.Description
    $updated += $entry
    $changed = $true
}

foreach ($target in $componentTargets) {
    if ($seenIds -contains $target.Id) { continue }
    Warn "external-apps.json 里没有 $($target.Id) 条目，补一个"
    $newEntry = [pscustomobject]@{
        id = $target.Id
        name = $target.Name
        kind = "mcp"
        path = $target.Path
        command = $target.Command
        args = $target.Args
        cwd = $target.Path
        description = $target.Description
        enabled = $true
    }
    $updated += $newEntry
    $changed = $true
    Good "已新增 $($target.Id) 条目"
}

if ($changed) {
    Backup-File -Path $externalAppsFile | Out-Null
    $json = $updated | ConvertTo-Json -Depth 10
    # 原子落盘：先写临时文件再替换，避免中途失败留下半个 JSON。
    # 编码固定为无 BOM 的 UTF-8，与原文件保持一致。
    $tmp = "$externalAppsFile.tmp"
    [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tmp -Destination $externalAppsFile -Force
    Good "已写入 $externalAppsFile"
} else {
    Skip "external-apps.json 无需改写"
}

# --------------------------------------------------------------------------
# 6. 自检
# --------------------------------------------------------------------------
Write-Host ""
Info "自检："

function Invoke-Probe {
    <#
      跑一个外部命令并把 stdout / stderr / 退出码分开返回。

      不能用 `& $exe ... 2>&1`：PowerShell 5.1 会把 native 进程的 stderr
      包成 ErrorRecord 抛出，一次成功的检查会被显示成红色错误。
      Start-Process 配 RedirectStandardError 才能干净地分开两个流。
    #>
    param(
        [string]$FilePath,
        [string[]]$Arguments
    )

    $outFile = [System.IO.Path]::GetTempFileName()
    $errFile = [System.IO.Path]::GetTempFileName()
    try {
        $process = Start-Process -FilePath $FilePath -ArgumentList $Arguments `
            -NoNewWindow -Wait -PassThru `
            -RedirectStandardOutput $outFile -RedirectStandardError $errFile
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut = (Get-Content -LiteralPath $outFile -Raw -ErrorAction SilentlyContinue)
            StdErr = (Get-Content -LiteralPath $errFile -Raw -ErrorAction SilentlyContinue)
        }
    } finally {
        Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue
    }
}

# 便携解释器必须能自己找到第三方包——绿色版启动子进程时会删掉 PYTHONPATH。
# 注意：Start-Process 的 -ArgumentList 会按空格拆参数，含空格的 Python 代码
# 必须自己加引号，否则 python 收到的是被截断的 "-c from"。
$importProbe = Invoke-Probe -FilePath $pythonTargetExe `
    -Arguments @("-c", '"from mcp.server.fastmcp import FastMCP; print(''MCP_IMPORT_OK'')"')
if ($importProbe.ExitCode -eq 0 -and $importProbe.StdOut -match "MCP_IMPORT_OK") {
    Good "便携 Python 可导入 MCP 运行时"
} else {
    Warn "便携 Python 无法导入 MCP 运行时（exit $($importProbe.ExitCode)）："
    if ($importProbe.StdErr) { Write-Host "    $($importProbe.StdErr.Trim())" -ForegroundColor Yellow }
}

$mcpProbe = Invoke-Probe -FilePath $pythonTargetExe -Arguments @($capsuleTargetScript, "--check")
if ($mcpProbe.ExitCode -eq 0) {
    $detail = @($mcpProbe.StdOut, $mcpProbe.StdErr) |
        ForEach-Object { if ($_) { $_.Trim() } } |
        Where-Object { $_ } |
        Select-Object -First 1
    if (-not $detail) { $detail = "（无输出）" }
    Good "Capsule Cinema MCP 自检通过：$detail"
} else {
    Warn "Capsule Cinema MCP 自检未通过（exit $($mcpProbe.ExitCode)）："
    if ($mcpProbe.StdOut) { Write-Host "    $($mcpProbe.StdOut.Trim())" -ForegroundColor Yellow }
    if ($mcpProbe.StdErr) { Write-Host "    $($mcpProbe.StdErr.Trim())" -ForegroundColor Yellow }
    Warn "组件已安装；若 MCP 握手仍失败，请检查组件依赖是否完整"
}

# MCP 入口能起来不代表组件能干活：read_editable_project 还要用到组件自己的
# 依赖（filelock 等）。直接 import 一次，才能在装完的当下就发现缺依赖，
# 而不是等到用户在界面上点「编辑」才看到 ModuleNotFoundError。
$depProbe = Invoke-Probe -FilePath $pythonTargetExe -Arguments @(
    "-c",
    ('"import sys; sys.path.insert(0, r''{0}''); sys.path.insert(0, r''{1}''); ' +
     'from src.mcp_server import tools; import filelock; print(''DEPS_OK'')"') -f `
        (Join-Path $capsuleTargetDir "lib"), (Join-Path $capsuleTargetDir "scripts")
)
if ($depProbe.ExitCode -eq 0 -and $depProbe.StdOut -match "DEPS_OK") {
    Good "组件依赖导入正常"
} else {
    Warn "组件依赖导入失败（exit $($depProbe.ExitCode)）："
    if ($depProbe.StdOut) { Write-Host "    $($depProbe.StdOut.Trim())" -ForegroundColor Yellow }
    if ($depProbe.StdErr) { Write-Host "    $($depProbe.StdErr.Trim())" -ForegroundColor Yellow }
    Warn "编辑功能会失败；通常是组件新增了依赖但便携运行时里没有"
}

# rea-video 的 MCP 入口也要能起来：它不提供 --check，用「能 import」来判断。
# 用它自己的专属 venv 解释器 —— 共享的便携 Python 里是 mcp 1.x，导入会失败。
$reaProbe = Invoke-Probe -FilePath $reaVideoPython -Arguments @(
    "-c",
    ('"import sys; sys.path.insert(0, r''{0}''); sys.path.insert(0, r''{1}''); ' +
     'import rea_video_mcp; print(''REA_OK'')"') -f `
        (Join-Path $reaVideoTargetDir "scripts"), (Join-Path $reaVideoTargetDir "rea_video")
)
if ($reaProbe.ExitCode -eq 0 -and $reaProbe.StdOut -match "REA_OK") {
    Good "rea-video MCP 入口可导入（专属 venv，mcp 2.x）"
} else {
    Warn "rea-video MCP 入口导入失败（exit $($reaProbe.ExitCode)）："
    if ($reaProbe.StdOut) { Write-Host "    $($reaProbe.StdOut.Trim())" -ForegroundColor Yellow }
    if ($reaProbe.StdErr) { Write-Host "    $($reaProbe.StdErr.Trim())" -ForegroundColor Yellow }
}

# --------------------------------------------------------------------------
# 7. 启动
# --------------------------------------------------------------------------
# 组件装好、配置写好之后再启动，主进程才能读到正确的 external-apps.json。
if ($NoRun) {
    Write-Host ""
    Skip "按要求不启动应用（-NoRun）"
} else {
    Write-Host ""
    Info "启动绿色版 Octop..."
    $exe = Join-Path $greenRoot "Octop.exe"
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
        Fail "找不到绿色版可执行文件：$exe"
    }
    Start-Process -FilePath $exe -WorkingDirectory $greenRoot
    Good "已启动：$exe"
}

if ($changed) {
    Write-Host ""
    Good "修复完成。"
    Write-Host ""
    Write-Host "  受管入口已从 scripts\run_concat.py（仅直接重渲）" -ForegroundColor Green
    Write-Host "  调整为 scripts\mcp_server.py（支持编辑的 MCP 服务）。" -ForegroundColor Green
    Write-Host "  preset-rea-video 与 preset-capsule-cinema 现在都指向应用目录内部。" -ForegroundColor Green
} else {
    Write-Host ""
    Skip "未发现需要改写的配置，组件与运行时已就位。"
}

exit 0
