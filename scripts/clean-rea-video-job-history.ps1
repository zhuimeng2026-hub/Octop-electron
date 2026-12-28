<#
.SYNOPSIS
  清理 rea-video 的「拆解历史」——把 .mcp_jobs 里的垃圾任务记录移走。

.DESCRIPTION
  rea-video 把每一次后台拆解都记成 .mcp_jobs\<job_id>.json，桌面端面板上的
  「拆解历史」就是这个目录的全量枚举。本机在 2026-12-08 的一次调试里连续起了
  146 次重复任务，加上测试残留，一共 154 条记录，真正跑过的源文件只有 3 个。

  本脚本按规则挑出垃圾记录，默认只打印计划（dry-run）；加 -Execute 才动手，
  而且是「移到隔离目录」而不是删除：
    · 同一个输出目录挂着 5 条以上记录 —— 重复任务风暴
    · 单元测试 / e2e 测试留下的记录
    · 调试探针目录里失败的任务
  剩下的记录（正在跑的、产物齐全的）一律保留。

  移走而不是删除：这台机器有批量删除保护（阈值 50 个文件），而且先隔离再删，
  删错了还能从 .mcp_jobs\_trash-<时间戳> 里捞回来。

.PARAMETER Execute
  真正执行。缺省只打印将要处理什么。

.PARAMETER PurgeScratch
  额外把调试探针的输出目录（probe-mcp / probe-job / probe-direct / probe-spawn）
  移到隔离目录，腾出磁盘。probe-live 不动——它对应一条保留的真实任务。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts/clean-rea-video-job-history.ps1
  powershell -ExecutionPolicy Bypass -File scripts/clean-rea-video-job-history.ps1 -Execute
#>
[CmdletBinding()]
param(
    [string]$JobsDir = '',
    [string]$ScratchRoot = '',
    [switch]$Execute,
    [switch]$PurgeScratch
)

$ErrorActionPreference = 'Stop'

# $PSScriptRoot is empty inside a param default, so the defaults are resolved here.
if (-not $JobsDir) { $JobsDir = Join-Path $PSScriptRoot '..\rea-video\.mcp_jobs' }
if (-not $ScratchRoot) { $ScratchRoot = Join-Path $PSScriptRoot '..\.octop\desktop-data\rea-video' }

# 同一个输出目录挂超过这么多条记录，就是重复任务风暴，不是正常历史。
$StormThreshold = 5
# 调试探针目录：名字以 probe- 开头。
$ProbePrefix = 'probe-'
# 测试用的素材名（rea-video 单测夹具 + Octop e2e 脚本）。
$FixtureVideos = @('repro.mp4', 'salted_egg.mp4', 'dual_role.mp4')
# e2e / 单测的临时输出根。
$TempRoots = @('octop-e2e', 'jobstatus-')

function Get-JobRecords {
    param([string]$Path)

    $records = @()
    foreach ($file in Get-ChildItem -LiteralPath $Path -Filter '*.json' -File) {
        try {
            $data = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        } catch {
            Write-Warning ("读不出任务记录 " + $file.Name + "，跳过。")
            continue
        }
        $video = if ($data.video) { [string]$data.video } else { '' }
        $out = if ($data.out) { [string]$data.out } else { '' }
        $records += [PSCustomObject]@{
            Id        = [string]$data.id
            Status    = [string]$data.status
            Video     = $video
            VideoLeaf = if ($video) { Split-Path -Leaf $video } else { '' }
            Out       = $out
            OutLeaf   = if ($out) { Split-Path -Leaf $out } else { '' }
            Json      = $file.FullName
            Log       = if ($data.log) { [string]$data.log } else { '' }
            Reason    = ''
        }
    }
    return $records
}

function Test-Fixture {
    param($Record)

    if ($Record.Id -eq 'repro001') { return $true }
    if ($FixtureVideos -contains $Record.VideoLeaf) { return $true }
    foreach ($root in $TempRoots) {
        if ($Record.Out -like ('*' + $root + '*')) { return $true }
    }
    return $false
}

function Get-DirectorySize {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    $total = (Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum).Sum
    if ($null -eq $total) { return 0 }
    return [int64]$total
}

if (-not (Test-Path -LiteralPath $JobsDir)) {
    Write-Error ("找不到任务目录：" + $JobsDir)
    exit 1
}
$JobsDir = (Resolve-Path -LiteralPath $JobsDir).Path

$records = Get-JobRecords $JobsDir
if ($records.Count -eq 0) {
    Write-Host "没有任务记录，无需清理。"
    exit 0
}

# 同一个输出目录挂了多少条记录。
$byOut = @{}
foreach ($record in $records) {
    if (-not $record.Out) { continue }
    if (-not $byOut.ContainsKey($record.Out)) { $byOut[$record.Out] = @() }
    $byOut[$record.Out] += $record
}
$stormOuts = @($byOut.Keys | Where-Object { $byOut[$_].Count -ge $StormThreshold })

$junk = @()
$keep = @()
foreach ($record in $records) {
    if ($stormOuts -contains $record.Out) {
        $record.Reason = '重复任务风暴（同一输出目录 ' + $record.OutLeaf + '）'
        $junk += $record
    }
    elseif (Test-Fixture $record) {
        $record.Reason = '测试残留'
        $junk += $record
    }
    elseif ($record.OutLeaf.StartsWith($ProbePrefix) -and $record.Status -ne 'completed') {
        $record.Reason = '调试探针失败任务'
        $junk += $record
    }
    else {
        $keep += $record
    }
}

Write-Host ''
Write-Host ('任务记录总数：' + $records.Count + '    将要移走：' + $junk.Count + '    保留：' + $keep.Count)
Write-Host ''
Write-Host '── 将要移走的记录 ──'
foreach ($record in $junk) {
    Write-Host ('  ' + $record.Id.PadRight(14) + $record.Status.PadRight(11) + $record.VideoLeaf + '   [' + $record.Reason + ']')
}
Write-Host ''
Write-Host '── 保留的记录 ──'
foreach ($record in $keep) {
    Write-Host ('  ' + $record.Id.PadRight(14) + $record.Status.PadRight(11) + $record.VideoLeaf + '   out=' + $record.OutLeaf)
}

if ($PurgeScratch) {
    Write-Host ''
    Write-Host '── 探针输出目录 ──'
    foreach ($name in @('probe-mcp', 'probe-job', 'probe-direct', 'probe-spawn')) {
        $path = Join-Path $ScratchRoot $name
        if (Test-Path -LiteralPath $path) {
            Write-Host ('  ' + $name + '  ' + [math]::Round((Get-DirectorySize $path) / 1MB, 1) + ' MB')
        }
    }
}

if (-not $Execute) {
    Write-Host ''
    Write-Host '（dry-run）加 -Execute 才真正执行。'
    exit 0
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$trash = Join-Path $JobsDir ('_trash-' + $stamp)
New-Item -ItemType Directory -Path $trash -Force | Out-Null

$moved = 0
$skipped = @()
foreach ($record in $junk) {
    foreach ($path in @($record.Json, $record.Log)) {
        if (-not $path) { continue }
        if (-not (Test-Path -LiteralPath $path)) { continue }
        if ([System.IO.Path]::GetDirectoryName($path) -ne $JobsDir) {
            $skipped += $path
            continue
        }
        Move-Item -LiteralPath $path -Destination $trash -Force
        $moved++
    }
}

Write-Host ''
Write-Host ('已移到隔离目录：' + $trash + '（' + $moved + ' 个文件）')
if ($skipped.Count -gt 0) {
    Write-Host '下列文件不在任务目录里，没有动：'
    foreach ($path in $skipped) { Write-Host ('  ' + $path) }
}

if ($PurgeScratch -and (Test-Path -LiteralPath $ScratchRoot)) {
    $scratchTrash = Join-Path $ScratchRoot ('_trash-' + $stamp)
    New-Item -ItemType Directory -Path $scratchTrash -Force | Out-Null
    foreach ($name in @('probe-mcp', 'probe-job', 'probe-direct', 'probe-spawn')) {
        $path = Join-Path $ScratchRoot $name
        if (Test-Path -LiteralPath $path) {
            Move-Item -LiteralPath $path -Destination $scratchTrash -Force
            Write-Host ('已移走探针目录：' + $name)
        }
    }
    Write-Host ('探针隔离目录：' + $scratchTrash)
}

Write-Host ''
Write-Host '剩下的任务记录：'
foreach ($file in Get-ChildItem -LiteralPath $JobsDir -Filter '*.json' -File) {
    Write-Host ('  ' + $file.BaseName)
}
Write-Host ''
Write-Host '确认没问题后，用下面这条把隔离目录彻底删掉：'
Write-Host ('  Remove-Item -LiteralPath "' + $trash + '" -Recurse -Force')
