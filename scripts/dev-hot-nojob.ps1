<#
.SYNOPSIS
    调试热加载启动器：Electron 直跑源码，Dashboard 走 Vite HMR（参数已固化）

.DESCRIPTION
    重要约束：壳代码写死了 `app.isPackaged ? null : readDashboardDev(...)`，
    热加载（Vite HMR）只在【未打包】的 Electron 里生效。因此这个脚本启动的是
    node_modules 里的 electron.exe + desktop/src 源码目录，不是打出来的 exe。
    热加载两条链路（保存即生效，不用手动停止再启动）：
      改 dashboard/ 源码           → Vite HMR，浏览器即时热更新，不重启 Electron
      改 desktop/src/**            → 1.5s debounce 后 electron-vite build，然后自动重启 Electron
                                     （main / preload / shared / renderer 都在此列）

    「已生效」的判据是 **Electron 进程 PID 换了**，不是原地热替换：
    壳的 main 代码没法在不重启进程的情况下换掉，所以观测量就是 PID。
    重启前会先等旧实例退出（单实例锁 requestSingleInstanceLock 随之释放），
    再拉起新进程；否则会出现第二个实例 / 第二个托盘图标。

    已固化的环境变量：
      OCTOP_HOME               = <repo>\.octop
      OCTOP_PORTABLE_DIR       = <repo>\.octop\portable （完整绿色 runtime，已验证可 import octop）
      OCTOP_DASHBOARD_DEV      = 1
      OCTOP_DASHBOARD_SOURCE   = <repo>\dashboard （Vite 从这里读源码）
      OCTOP_DASHBOARD_DEV_PORT = 5173
      OCTOP_LOG_DIR            = <repo>\logs   （壳日志 → logs\desktop.log）
      ELECTRON_RUN_AS_NODE     = 清除（否则 Electron 退化成 node）

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1 -Check
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\dev-hot.ps1 -SyncBackend -RebuildShell
      或直接双击 scripts\dev-hot.cmd

    脚本路径按自身位置推导（$repo = 脚本目录的上一级），不依赖当前工作目录。

    可选：
      -SyncBackend   改了 src/octop 下的 Python 后，先同步到绿色运行时包
      -RebuildShell  强制重新 electron-vite build（默认会按时间戳自动判断）
      -NoRebuild     跳过启动前的时间戳自动重建
      -Port 5174     换 Vite 端口
      -Watch         启动后监听源码，改动自动重建并重启（默认开启，保留此开关便于显式书写）
      -NoWatch       只启动，不监听（等价于改造前的行为）
      -DebounceMs N  debounce 窗口，默认 1500，允许 1000-2000

    不变式：只监听源码目录；desktop/src/out、desktop/src/node_modules、dashboard/node_modules、
    logs/、.octop/ 等产物/日志/运行时目录一律不监听（否则写产物会触发下一次重启，形成死循环）。
    判定规则与单测在 desktop/src/scripts/dev-watch-rules.mjs（node --test 覆盖）。
#>
[CmdletBinding()]
param(
    [int]$Port = 5173,
    [switch]$SyncBackend,
    [switch]$RebuildShell,
    [switch]$NoRebuild,
    [switch]$Watch,
    [switch]$NoWatch,
    [int]$DebounceMs = 1500,
    [switch]$Check
)

$ErrorActionPreference = "Stop"
# 脚本住在 scripts/ 下，仓库根是它的上一级（与 scripts/bootstrap-local.ps1 同一约定）。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path

# ---------------------------------------------------------------- 0a. Job Object P/Invoke
# 只需要三个入口：创建作业、设置 KILL_ON_JOB_CLOSE、把进程塞进作业。
# 放在这里而不是加载外部程序集，是为了让脚本在 .cmd 双击与 -File 两种方式下
# 行为一致（不依赖调用方的执行策略或 PATH）。
if (-not ("OctopJobObject" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public sealed class OctopJobObject : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const int JobObjectExtendedLimitInformation = 9;

    private IntPtr handle;

    public OctopJobObject()
    {
        handle = CreateJobObject(IntPtr.Zero, null);
        if (handle == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }

    public void SetKillOnClose()
    {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buffer = Marshal.AllocHGlobal(length);
        try
        {
            Marshal.StructureToPtr(info, buffer, false);
            if (!SetInformation(handle, JobObjectExtendedLimitInformation, buffer, (uint)length))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    public bool Assign(ProcessAccess process)
    {
        return AssignProcessToJobObject(handle, process.Handle);
    }

    public void Dispose()
    {
        if (handle != IntPtr.Zero)
        {
            CloseHandle(handle);
            handle = IntPtr.Zero;
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", EntryPoint = "SetInformationJobObject", SetLastError = true)]
    private static extern bool SetInformation(IntPtr job, int infoClass, IntPtr info, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    public sealed class ProcessAccess
    {
        public IntPtr Handle { get; set; }
    }
}
"@
}

function Info([string]$m) {
    Write-Host "[dev-hot] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[dev-hot] " -ForegroundColor Green -NoNewline
    Write-Host $m
}
function Fail([string]$m) {
    Write-Host "[dev-hot] ERROR: $m" -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- 0b. 进程组（Job Object）
# 为什么要这个：脚本的 `finally` 只在**正常退出**路径上跑。关掉窗口、Ctrl+C、
# 被任务管理器结束、或者脚本自己 `exit` 之后，finally 里的 Kill 可能根本没机会
# 执行——结果是一个"孤儿" Electron：它继续活着、继续占用 5173、继续占着单实例
# 锁，但**watcher 已经随脚本一起没了**，于是主进程再也不会自动重建。
#
# 那个孤儿比崩溃更难查：界面一切正常，只有主进程停在旧版本。所以这里用
# Windows 的 Job Object 做 OS 级保证——把 Electron 放进一个带
# KILL_ON_JOB_CLOSE 的作业，作业句柄随脚本进程一起消失，Windows 随即杀掉
# 作业里的所有进程。这样无论脚本怎么死（窗口关闭、Ctrl+C、exit、崩溃），
# Electron 都不会留下。
#
# Job Object 只影响本脚本拉起的进程，不会波及机器上其它 Electron。
function New-KillOnCloseJob {
    try {
        $job = New-Object OctopJobObject
        $job.SetKillOnClose()
        return $job
    }
    catch {
        # 拿不到作业对象不致命：退回 finally 里的 Kill（覆盖正常退出路径）。
        return $null
    }
}

function Add-ToJob($process, $job) {
    if ($null -eq $job -or $null -eq $process) { return $false }
    try {
        $access = New-Object OctopJobObject+ProcessAccess
        $access.Handle = $process.Handle
        return $job.Assign($access)
    }
    catch {
        return $false
    }
}

# ---------------------------------------------------------------- 0. 路径
$shellDir       = Join-Path $repo "desktop\src"
$dashboardSrc   = Join-Path $repo "dashboard"
$octopHome      = Join-Path $repo ".octop"
$portableDir    = Join-Path $octopHome "portable"
$backendSrc     = Join-Path $repo "src\octop"
$backendDst     = Join-Path $portableDir "packages\octop"
$electronExe    = Join-Path $shellDir "node_modules\electron\dist\electron.exe"
$eviteJs        = Join-Path $shellDir "node_modules\electron-vite\bin\electron-vite.js"
$viteJs         = Join-Path $dashboardSrc "node_modules\vite\bin\vite.js"
$shellOut       = Join-Path $shellDir "out\main\index.js"
$shellLogDir    = Join-Path $repo "logs"
$watchRules     = Join-Path $shellDir "scripts\dev-watch-rules.mjs"

# 壳源码目录：这些变了就要重建 out/ 产物。
# renderer/ 也在其中 —— 它是壳自己的 splash / error 页，不是 Dashboard。
$shellSourceDirs = @("main", "preload", "shared", "renderer")

# ---------------------------------------------------------------- 1b. 壳源码是否比产物新
# 壳代码没有热更新：Electron 启动时加载 out/ 里的产物，改了 desktop/src/main
# 却没重建，跑的还是旧壳。所以启动前必须比对时间戳。
#
# 用「源码最新修改时间 vs 产物最早修改时间」而不是逐文件比对：一次重建要
# 9 秒，逐文件比对在这个量级上没有额外收益，而时间戳判断的误判方向是
# 「多重建一次」，代价远小于「漏重建、跑着旧壳」。
function Get-LatestWrite([string]$dir) {
    if (-not (Test-Path -LiteralPath $dir)) { return [datetime]::MinValue }
    $latest = [datetime]::MinValue
    Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '[\\/](node_modules|out)[\\/]' } |
        ForEach-Object {
            if ($_.LastWriteTime -gt $latest) { $latest = $_.LastWriteTime }
        }
    return $latest
}

function Get-ShellBuildAge {
    # 产物时间取整个 out/ 树里最早的那一个：只要有一份产物比源码旧，
    # 就说明这次构建没有覆盖到全部改动，需要重来。
    if (-not (Test-Path -LiteralPath (Join-Path $shellDir "out"))) { return $null }
    $oldest = [datetime]::MaxValue
    Get-ChildItem -LiteralPath (Join-Path $shellDir "out") -Recurse -File -Force -ErrorAction SilentlyContinue |
        ForEach-Object {
            if ($_.LastWriteTime -lt $oldest) { $oldest = $_.LastWriteTime }
        }
    if ($oldest -eq [datetime]::MaxValue) { return $null }
    return $oldest
}

function Test-ShellOutdated {
    $built = Get-ShellBuildAge
    if ($null -eq $built) { return $true }   # 还没有产物，必须建
    foreach ($d in $shellSourceDirs) {
        $src = Get-LatestWrite (Join-Path $shellDir $d)
        if ($src -gt $built) { return $true }
    }
    return $false
}

# watcher 默认开；-NoWatch 显式关掉（等价于改造前「启动后不管了」的行为）。
$watchEnabled = -not $NoWatch
if ($DebounceMs -lt 1000 -or $DebounceMs -gt 2000) {
    Write-Host "[dev-hot] ERROR: -DebounceMs 必须在 1000-2000 之间（收到 $DebounceMs）" -ForegroundColor Red
    exit 1
}

# ---------------------------------------------------------------- 1. Node（仅重建壳/启动 Vite 需要）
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
try {
    $cmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
}
catch { }
$wbNodes = @(Get-ChildItem (Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions\*\node.exe') -ErrorAction SilentlyContinue | Sort-Object FullName -Descending)
foreach ($n in $wbNodes) { $candidates += $n.FullName }
$candidates += (Join-Path $repo ".venv\Lib\site-packages\playwright\driver\node.exe")
foreach ($c in $candidates) {
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $v = Get-NodeVersion $c
    if ($null -ne $v) { $node = $c; $nodeVer = $v; break }
}
if (-not $node) { Fail "找不到 Node.js（Vite 热加载需要）。请先装 Node 22+。" }

# ---------------------------------------------------------------- 2. 前置检查
$checks = @(
    @{ p = $electronExe;                                              l = "Electron 二进制" },
    @{ p = $viteJs;                                                   l = "Vite（dashboard/node_modules）" },
    @{ p = (Join-Path $portableDir "runtime\python.exe");             l = "绿色 Python runtime" },
    @{ p = (Join-Path $portableDir "packages\octop\__init__.py");      l = "绿色 octop 包" },
    @{ p = (Join-Path $dashboardSrc "index.html");                    l = "Dashboard 源码入口" },
    @{ p = (Join-Path $shellDir "package.json");                      l = "Electron 壳源码" },
    @{ p = $eviteJs;                                                  l = "electron-vite（重建壳用）" },
    @{ p = $watchRules;                                               l = "热加载监听规则（dev-watch-rules.mjs）" }
)

$bad = $false
foreach ($c in $checks) {
    $ok = Test-Path -LiteralPath $c.p
    Write-Host ("  [{0}] {1}" -f $(if ($ok) { "OK" } else { "--" }), $c.l)
    if (-not $ok) { $bad = $true }
}
if ($bad) { Fail "缺少前置文件。先跑 setup-local-deps.ps1 与 npm ci。" }
Info "node = $node (v$nodeVer)，Vite 端口 = $Port"

# 壳产物是自动重建的，所以「产物不存在」不是前置失败，只是待重建。
$shellOutdated = Test-ShellOutdated
if ($shellOutdated) {
    Info "壳源码有更新（或产物缺失）→ 启动前自动重建"
}
else {
    Info "壳源码无更新，复用现有 out/ 产物"
}

if ($Check) {
    Good "check-only 通过：热加载环境齐全，未启动。"
    exit 0
}

# ---------------------------------------------------------------- 3. 可选：同步后端源码
if ($SyncBackend) {
    Info "同步后端源码 $backendSrc -> $backendDst"
    & robocopy.exe $backendSrc $backendDst /MIR /XD __pycache__ /XF *.pyc /NFL /NDL /NJH /NJS /NP | Out-Null
    $syncRc = $LASTEXITCODE
    if ($syncRc -ge 8) { Fail "robocopy 后端同步失败（exit $syncRc）" }
    Good "后端源码已同步（robocopy exit $syncRc）"
}

function Rebuild-Shell {
    Info "重建 Electron 壳（electron-vite build）"
    Push-Location $shellDir
    # `| Out-Host` 是必须的：electron-vite 的 stdout 会被 PowerShell 当成
    # **函数输出**收集，和 $buildRc 一起变成一个数组。返回数组时
    # `$rc -ne 0` 走的是数组比较语义（过滤掉等于 0 的元素后非空即为真），
    # 于是构建成功也会被判成失败。Out-Host 把 stdout 写回控制台、
    # 不进管道，函数就只返回退出码这一个值。
    try { & $node $eviteJs build | Out-Host; $buildRc = $LASTEXITCODE }
    finally { Pop-Location }
    return [int]$buildRc
}

# ---------------------------------------------------------------- 4. 重建壳（有变化就重建）
# 壳代码没有热更新 —— Electron 启动时就把 out/ 读进内存了。改了
# desktop/src/main 而不重建，跑的还是旧壳，前端却已经是新的，两边对不上。
# 一次重建约 10 秒，换来「改了壳代码，重启就一定生效」，值得。
$shouldRebuild = ($shellOutdated -or $RebuildShell) -and (-not $NoRebuild)
if ($shouldRebuild) {
    # 复用 Rebuild-Shell（与 watcher 触发的重建同一条路径），不另写一份 build 调用。
    $rebuildRc = Rebuild-Shell
    if ($rebuildRc -ne 0) { Fail "electron-vite build 失败（exit $rebuildRc）" }
    Good "壳已重建"
}

# ---------------------------------------------------------------- 5. 固化环境变量并启动
$env:OCTOP_HOME                  = $octopHome
$env:OCTOP_PORTABLE_DIR          = $portableDir
$env:OCTOP_DASHBOARD_DIR         = (Join-Path $repo "src\octop\dashboard")
$env:OCTOP_DASHBOARD_DEV         = "1"
$env:OCTOP_DASHBOARD_SOURCE      = $dashboardSrc
$env:OCTOP_DASHBOARD_DEV_PORT    = [string]$Port
# 壳日志钉在仓库里，而不是 .octop 下：一次诊断要的就是「当前目录里那一份」。
# 未打包模式才会尊重这个变量 —— 打包的 Windows 绿色版会强制清除它
# （见 desktop/src/main/index.ts 的 green 分支），日志固定写到应用目录旁。
$env:OCTOP_LOG_DIR               = $shellLogDir
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
# 重启握手：启动器写这个 marker，壳看到就以退出码 3 自己退出，然后由启动器以新 PID 重拉。
# 壳里对应 desktop/src/main/dev/dev-restart.ts（DEV_RESTART_MARKER_ENV / DEV_RELAUNCH_EXIT_CODE）。
$devRestartMarker = Join-Path $shellLogDir ".dev-restart"
$env:OCTOP_DEV_RESTART_MARKER    = $devRestartMarker
Remove-Item -LiteralPath $devRestartMarker -Force -ErrorAction SilentlyContinue

Info "启动热加载调试壳（未打包模式，Dashboard 走 Vite HMR）"
Info "  Vite    : http://127.0.0.1:$Port"
Info "  runtime : $portableDir"
Info "  home    : $octopHome"
Info "  日志    : $(Join-Path $shellLogDir 'desktop.log')"
Info "  监听    : $(if ($watchEnabled) { "开（debounce ${DebounceMs}ms）" } else { "关（-NoWatch）" })"

# ---------------------------------------------------------------- 6. 壳进程托管（重启 = 换 PID）
# 记录当前 Electron 的 PID，重启即「旧 PID 退出 → 新 PID 启动」。
# 判据就是 PID 变化，不做原地替换：main 代码没法在不重启进程时换掉。
$script:electron = $null
# 作业对象在脚本进程里持有；脚本一死，Windows 随即杀掉作业里的 Electron。
$script:shellJob = $null
if ($null -eq $script:shellJob) {
    Info "警告：无法创建进程作业，脚本异常退出时可能留下孤儿 Electron"
}
else {
    Info "进程作业已就绪：脚本退出即回收 Electron"
}

function Start-Shell {
    $proc = Start-Process -FilePath $electronExe -ArgumentList @($shellDir) -WorkingDirectory $repo -PassThru
    if ($null -ne $script:shellJob -and $null -ne $proc) {
        if (-not (Add-ToJob $proc $script:shellJob)) {
            # 作业可能拒绝接收（嵌套作业等）。这不影响本次运行，只是失去
            # "脚本死即回收"的保证——如实告诉用户，别让它默默失效。
            Info "提示：Electron 未加入进程作业（pid $($proc.Id)）"
        }
    }
    return $proc
}

function Restart-Shell {
    param([string]$Reason)

    if ($null -ne $script:electron -and -not $script:electron.HasExited) {
        $oldPid = $script:electron.Id
        Info "重启 Electron（$Reason）：请 pid=$oldPid 自己退出"
        # 先落 marker：壳轮询到就以退出码 3 走正常关闭路径（销毁托盘、释放单实例锁）。
        # 这样新进程拉起来时锁一定已经空出来，不会出现第二实例/第二托盘。
        Set-Content -LiteralPath $devRestartMarker -Value $Reason -Encoding UTF8
        if (-not $script:electron.WaitForExit(15000)) {
            Info "  pid=$oldPid 15 秒未退出，强杀（单实例锁随进程结束释放）"
            try { $script:electron.Kill() } catch { }
            $null = $script:electron.WaitForExit(5000)
        }
        Remove-Item -LiteralPath $devRestartMarker -Force -ErrorAction SilentlyContinue
        # WaitForExit 返回即代表进程已终止；置空后由下面统一拉起新 PID。
        $script:electron = $null
    }
    else {
        $oldPid = 0
    }

    $script:electron = Start-Shell
    if ($null -eq $script:electron) { Fail "重启失败：Electron 未启动（$Reason）" }
    Good "Electron 已重启：pid $oldPid -> $($script:electron.Id)（$Reason）"
}

# ---------------------------------------------------------------- 7. 首次启动
$script:electron = Start-Shell
if ($null -eq $script:electron) { Fail "Electron 启动失败" }
Good "Electron 已启动：pid $($script:electron.Id)"

# ---------------------------------------------------------------- 8. 源码监听（保存即生效）
# 监听范围、排除清单、debounce 语义的**判定规则**只有一份出处：
#   desktop/src/scripts/dev-watch-rules.mjs（node --test 覆盖：dev-watch-rules.test.mjs）
# 这里只做两件事：挂哪些目录（与 watchRoots() 同一份清单）、判完类目后做什么动作。
# 规则表用纯数据镜像一份（Test-RestartSource），不依赖 node 才能在 .cmd 双击下也稳。

$script:Watchers = @()

# 与 dev-watch-rules.mjs 的 RESTART_ROOTS / HMR_ROOT / SOURCE_EXTENSIONS 对齐。
$script:RestartRoots = @("main", "preload", "shared", "renderer")
$script:SourceExt = @(".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json",
                      ".css", ".less", ".scss", ".sass", ".svg", ".html")
# 与 IGNORED_SEGMENTS 对齐：产物 / 依赖 / 运行时状态 / 日志，命中即不看。
$script:IgnoredSegments = @("node_modules", "out", "dist", "build", ".octop", "logs", "release", ".git")

function Test-RestartSource([string]$fullPath) {
    # 判据：仓库相对路径下，desktop/src/{main,preload,shared,renderer}/** + 源码扩展名。
    $root = $repo.TrimEnd('\', '/') + '\'
    if (-not $fullPath.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
    $relative = $fullPath.Substring($root.Length) -replace '/', '\'
    $segments = @($relative.Split('\') | Where-Object { $_ -ne "" -and $_ -ne "." })
    if ($segments.Count -lt 4) { return $false }
    foreach ($segment in $segments) {
        if ($script:IgnoredSegments -contains $segment.ToLowerInvariant()) { return $false }
    }
    if ($segments[0].ToLowerInvariant() -ne "desktop" -or $segments[1].ToLowerInvariant() -ne "src") { return $false }
    if ($script:RestartRoots -notcontains $segments[2].ToLowerInvariant()) { return $false }
    $extension = [System.IO.Path]::GetExtension($relative).ToLowerInvariant()
    if ($extension -eq "") { return $false }
    return ($script:SourceExt -contains $extension)
}

function Test-IgnoredHotPath([string]$fullPath) {
    # 热路径上的快速否决：日志与 out/ 是本次改造要防的死循环源头，先判掉再谈其它。
    $lower = $fullPath.ToLowerInvariant()
    foreach ($noise in @("\logs\", "\out\", "\node_modules\", "\.octop\", "\release\")) {
        if ($lower.Contains($noise)) { return $true }
    }
    return $false
}

# 事件的回调跑在后台线程，不在脚本作用域里：那里用 $script: 既读不到也写不到状态，
# 更不能在里面等子进程。所以只做「判定 + 入队」，状态改动一律回主线程。
$script:OnFileChanged = {
    param($sender, $eventArgs)
    try {
        $full = $eventArgs.FullPath
        if ([string]::IsNullOrEmpty($full)) { return }
        if (Test-IgnoredHotPath $full) { return }
        if (-not (Test-RestartSource $full)) { return }
        $script:ChangeQueue.Enqueue($full)
    }
    catch {
        # 事件线程里抛异常会静默带走 watcher；记录一行，不中断监听。
        Write-Host "[dev-hot] watcher 事件处理异常：$($_.Exception.Message)" -ForegroundColor Yellow
    }
}

# 变更一律经这条队列回到主线程再处理（后台线程碰不到 $script: 状态）。
$script:ChangeQueue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()

function Invoke-SourceRestart {
    $relative = $script:LastChange
    if ($relative.StartsWith((($repo.TrimEnd('\', '/')) + '\'), [System.StringComparison]::OrdinalIgnoreCase)) {
        $relative = $relative.Substring(($repo.TrimEnd('\', '/')).Length + 1)
    }
    Info "检测到壳源码变更（debounce ${DebounceMs}ms 后合并）：$relative"

    $rc = Rebuild-Shell
    if ($rc -ne 0) {
        # 构建失败保留旧进程：编译错误不该把正在调试的窗口杀掉。
        Write-Host "[dev-hot] ERROR: 重建失败（exit $rc），保留当前 Electron pid=$($script:electron.Id)" -ForegroundColor Red
        return
    }
    Good "壳已重建（electron-vite build exit 0）"
    Restart-Shell "源码变更：$relative"
}

function Start-SourceWatcher {
    # 与 dev-watch-rules.mjs 的 watchRoots() 同一份清单：四个壳源码树 + dashboard。
    $roots = @(
        (Join-Path $shellDir "main"),
        (Join-Path $shellDir "preload"),
        (Join-Path $shellDir "shared"),
        (Join-Path $shellDir "renderer"),
        $dashboardSrc
    )
    foreach ($rootPath in $roots) {
        if (-not (Test-Path -LiteralPath $rootPath)) {
            Info "跳过不存在的监听根：$rootPath"
            continue
        }
        $watcher = New-Object System.IO.FileSystemWatcher
        $watcher.Path = $rootPath
        $watcher.IncludeSubdirectories = $true
        $watcher.Filter = "*"
        $watcher.NotifyFilter = [System.IO.NotifyFilters]::LastWrite -bor [System.IO.NotifyFilters]::FileName -bor [System.IO.NotifyFilters]::DirectoryName
        # 默认 8KB 缓冲，一次 electron-vite build 的写入量就能把它撑爆（溢出即丢事件）。
        $watcher.InternalBufferSize = 64KB
        $watcher.add_Changed($script:OnFileChanged)
        $watcher.add_Created($script:OnFileChanged)
        $watcher.add_Deleted($script:OnFileChanged)
        $watcher.add_Renamed($script:OnFileChanged)
        $watcher.EnableRaisingEvents = $true
        $script:Watchers += $watcher
        Info "监听源码：$rootPath"
    }
}

if ($watchEnabled) {
    Start-SourceWatcher
    Good "热加载就绪：改 desktop/src/{main,preload,shared,renderer} → 重建并重启（换 PID）；改 dashboard/ → Vite HMR 不重启"
}
else {
    Info "-NoWatch：只启动不监听（改造前行为）"
}
Info "关掉窗口即退出"

# ---------------------------------------------------------------- 9. 主循环（debounce + 托管）
# 主线程做的三件事：攒队列里的变更（debounce）、安静够久就重建+重启、Electron 退出就跟着退出。
# 重启一律走 marker 握手（旧进程退出 → 新 PID 拉起），这里不判断「为什么要重启」。
$script:LastChange = ""
$script:PendingDeadline = $null

try {
    while ($true) {
        Start-Sleep -Milliseconds 100

        # --- debounce：队列里每来一条就把截止时间往后推，安静 $DebounceMs 才动作
        if ($watchEnabled) {
            $changed = ""
            $drained = ""
            while ($script:ChangeQueue.TryDequeue([ref]$drained)) { $changed = $drained }
            if ($changed -ne "") {
                $script:LastChange = $changed
                $script:PendingDeadline = [DateTime]::UtcNow.AddMilliseconds($DebounceMs)
            }
        }

        if ($null -ne $script:PendingDeadline -and [DateTime]::UtcNow -ge $script:PendingDeadline) {
            $script:PendingDeadline = $null
            Invoke-SourceRestart
        }

        # --- 托管：用户关掉窗口（或壳自己放弃）就退出，不再拉起
        if ($null -ne $script:electron -and $script:electron.HasExited) {
            $exitedCode = $script:electron.ExitCode
            $script:electron = $null
            if ($exitedCode -ne 0) { Write-Host "[dev-hot] Electron 退出码 $exitedCode" -ForegroundColor Yellow }
            $global:LASTEXITCODE = $exitedCode
            exit $exitedCode
        }
    }
}
finally {
    foreach ($watcher in $script:Watchers) {
        if ($null -ne $watcher) {
            $watcher.EnableRaisingEvents = $false
            $watcher.Dispose()
        }
    }
    Remove-Item -LiteralPath $devRestartMarker -Force -ErrorAction SilentlyContinue
    # 先杀当前这一份，再释放作业。顺序有讲究：先 Kill 是为了给壳一点时间走
    # 正常关闭路径（销毁托盘、释放单实例锁）；释放作业则保证即使这份 Electron
    # 已经自己跑了，作业里的其它进程（渲染进程、GPU 进程）也会一起回收。
    if ($null -ne $script:electron -and -not $script:electron.HasExited) {
        try { $script:electron.Kill() } catch { }
    }
    if ($null -ne $script:shellJob) {
        try {
            $script:shellJob.Dispose()
            $script:shellJob = $null
        }
        catch { }
    }
}
