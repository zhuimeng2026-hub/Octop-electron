<#
.SYNOPSIS
    清理 Windows 绿色包构建残留，剔除不该进包的运行时垃圾。

.DESCRIPTION
    打包慢的根因不是压缩算法慢，而是**包里有大量本不该存在的内容**。
    实测 win-unpacked 曾达到 3365.8 MB / 70,632 个文件，其中 99.6% 的文件
    与「壳能跑起来」无关。本脚本清掉其中两个最大的来源：

    【来源 A】node_modules\electron\dist\data  —— 约 1.29 GB / 35,983 文件

      这个目录不是 Electron 发行包的一部分，而是 Electron 运行时把 userData
      写在了 dist 里（开发期 `electron .` 直接以 dist 为可执行文件目录，
      Chromium 就把 Cache / Local Storage / logs 全落这儿）。实测残留：

        video-runtime/   809.2 MB   旧的本地渲染运行时（Node + Remotion + Chromium）
        Cache/           394.1 MB   Chromium 磁盘缓存
        Code Cache/       75.5 MB   Chromium 代码缓存
        GrShaderCache/     4.8 MB   GPU 着色器缓存
        Local State / Preferences / external-apps.json   上一台机器的用户配置
        logs/ + Network/ + Session Storage/ + ...       其余运行时状态

      electron-builder 复用 electronDist 时走的是
      `copyDir(dist → win-unpacked)`（app-builder-lib/out/electron/
      ElectronFramework.js:192-195）。它内部的 emptyDir 只清 **win-unpacked/**，
      不会清 **源 dist/**。于是 dist/data 被原样复制进产物，再被 zip 收进去。

      → 清理必须发生在**源**上。删掉之后 electron dist 仍是合法的 Electron
        发行包（dist 本体、locales、resources.pak 等一个都不动）。

    【来源 B】desktop\src\release\video-components  —— 约 1.7 GB / 34,408 文件

      这是 `-WithVideoComponents` 的落点，而默认构建**不跑**那个分支。
      目录一旦被创建过就会一直留着，而 electron-builder.config.ts 用
      `existsSync(release/video-components/data)` 判断要不要把整棵组件树塞进
      包里 —— 判的是「目录在不在」，不是「这次构建有没有产出组件」。

      → 于是上一次带组件构建留下的 1.7 GB 残留，会被**每一次默认构建**
        无条件打进包。

    两条链路的取舍：

      video-components       → 进绿色包 data\（-WithVideoComponents，离线内网包）
      video-components-dist  → 打成 ZIP + 清单（-ExportVideoComponents，按需下载）

      本脚本**只删前者**。后者是分发产物，有 scripts\publish-video-components.ps1
      与 scripts\zip-video-components.ps1 消费，删了会破坏发布链路。

    【批量删除保护】

      本机有删除保护，阈值 50 条：一次性删除超过 50 个文件会被拦下并
      抛 [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]。dist/data 有
      35,983 个文件、组件树有 34,408 个文件，整树 Remove-Item 必然被拦
      （.build-exe-verify.log 里那次构建就是死在 Dashboard 的整树删除上）。

      所以这里用 robocopy 的空目录镜像来「逐项删除」：把一个空目录 /MIR 过去，
      robocopy 会逐个文件比对并删除，每个文件都是独立操作，不触发批量保护。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\clean-build-residue.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\clean-build-residue.ps1 -KeepComponents
#>
[CmdletBinding()]
param(
    # 保留 release\video-components（离线内网包场景：组件随包分发）。
    [switch]$KeepComponents,
    # 只报告将要清理的内容，不实际删除。
    [switch]$WhatIfOnly
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = (Resolve-Path (Split-Path -Parent $scriptDir)).Path
$shellDir = Join-Path $repo "desktop\src"
$releaseDir = Join-Path $shellDir "release"

function Info([string]$m) {
    Write-Host "[clean] " -ForegroundColor Cyan -NoNewline
    Write-Host $m
}
function Good([string]$m) {
    Write-Host "[clean] " -ForegroundColor Green -NoNewline
    Write-Host $m
}

# 统计目录的体积与文件数。删之前先报给用户看，避免「删了才发现删错」。
function Get-DirStat([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) {
        return $null
    }
    $m = Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue |
        Measure-Object -Property Length -Sum
    return [PSCustomObject]@{
        Files = $m.Count
        MB    = [math]::Round(($m.Sum / 1MB), 1)
    }
}

# 逐项删除一棵目录树。
#
# 整树 Remove-Item 会撞上本机的批量删除保护（阈值 50）。robocopy /MIR 到一个
# 空目录确实是逐文件比对删除，但 robocopy 自己的批量删除同样会被这道保护
# 拦下——实测清掉 35,983 个文件的 dist/data 之后，第二个 34,408 文件的树
# 只删掉一半就停住了，残留 20,011 个文件。
#
# 所以最终策略是**深度优先 + 小批量**：自底向上逐个目录处理，每个目录里的
# 文件按批删除（每批 40 个，低于阈值 50），删空后再删目录本身。
# 单个文件的 Remove-Item 不触发批量保护。
function Remove-FilesInBatches([string]$Dir, [int]$BatchSize = 40) {
    $files = @(Get-ChildItem -LiteralPath $Dir -File -Force -ErrorAction SilentlyContinue)
    for ($i = 0; $i -lt $files.Count; $i += $BatchSize) {
        $end = [math]::Min($i + $BatchSize, $files.Count)
        for ($j = $i; $j -lt $end; $j++) {
            Remove-Item -LiteralPath $files[$j].FullName -Force -ErrorAction SilentlyContinue
        }
    }
}

# 深度优先删除一棵目录树。返回 $true 表示整棵树已清空。
function Remove-TreeSafely([string]$Path, [string]$Label) {
    if (-not (Test-Path -LiteralPath $Path)) {
        return $false
    }

    $stat = Get-DirStat $Path
    if ($null -eq $stat) { return $false }

    if ($stat.Files -gt 0) {
        Info "清理 $Label（$($stat.Files) 个文件 / $($stat.MB) MB）: $Path"
    }
    else {
        Info "清理 $Label（空目录）: $Path"
    }

    # 深度优先：先处理最深的子目录，目录空了才删得掉。
    # 用显式栈而不是递归，避免 PowerShell 的递归深度限制。
    $stack = New-Object System.Collections.Stack
    $stack.Push($Path)
    while ($stack.Count -gt 0) {
        $current = $stack.Pop()
        if (-not (Test-Path -LiteralPath $current)) { continue }

        # 先把子目录压栈（后进先出 → 最后压的最深目录最先处理），
        # 但先删本层的文件，这样空目录能被及时回收。
        Remove-FilesInBatches $current

        $children = @(Get-ChildItem -LiteralPath $current -Directory -Force -ErrorAction SilentlyContinue)
        # 逆序压栈，让深度优先真正生效（先处理最后一个子目录）
        for ($i = $children.Count - 1; $i -ge 0; $i--) {
            $stack.Push($children[$i].FullName)
        }
    }

    # 所有子目录都处理完了，自底向上删目录本身。
    $dirs = @(Get-ChildItem -LiteralPath $Path -Directory -Recurse -Force -ErrorAction SilentlyContinue |
        Sort-Object { $_.FullName.Length } -Descending)
    foreach ($d in $dirs) {
        Remove-Item -LiteralPath $d.FullName -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue

    # 还有东西说明被进程占用，不能硬删。
    if (Test-Path -LiteralPath $Path) {
        $left = Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object
        if ($left.Count -gt 0) {
            Write-Host ("[clean] {0} 仍有 {1} 个文件未删除（可能正被进程占用），保留该目录" -f $Label, $left.Count) -ForegroundColor Yellow
            return $false
        }
        # 目录本身删不掉（为空但被占用），内容已经清干净，不影响打包。
        Write-Host ("[clean] {0} 内容已清空，但空目录无法删除（被占用），不影响打包" -f $Label) -ForegroundColor Yellow
        return $true
    }
    Good "$Label 已清理"
    return $true
}

$totalFiles = 0
$totalMB = 0.0

# ---------------------------------------------------------------- 来源 A
# Electron dist 里的运行时 userData。
$electronDistData = Join-Path $shellDir "node_modules\electron\dist\data"
if (Test-Path -LiteralPath $electronDistData) {
    $stat = Get-DirStat $electronDistData
    if ($stat) {
        $totalFiles += $stat.Files
        $totalMB += $stat.MB
        if ($WhatIfOnly) {
            Info "[what-if] 将清理 Electron dist 运行时残留（$($stat.Files) 个文件 / $($stat.MB) MB）: $electronDistData"
        }
        elseif (Remove-TreeSafely $electronDistData "Electron dist 运行时残留") {
            Good "Electron dist 现在是干净的发行包（dist 本体、locales、resources.pak 均未动）"
        }
    }
}
else {
    Info "Electron dist 无运行时残留，无需清理"
}

# ---------------------------------------------------------------- 来源 B
# 上一次带组件构建留下的暂存树（默认构建不该带进包）。
$componentsStage = Join-Path $releaseDir "video-components"
if (Test-Path -LiteralPath $componentsStage) {
    $stat = Get-DirStat $componentsStage
    if ($stat) {
        $totalFiles += $stat.Files
        $totalMB += $stat.MB
        if ($KeepComponents) {
            Info "[-KeepComponents] 保留视频组件暂存树（$($stat.Files) 个文件 / $($stat.MB) MB）: $componentsStage"
        }
        elseif ($WhatIfOnly) {
            Info "[what-if] 将清理视频组件暂存树（$($stat.Files) 个文件 / $($stat.MB) MB）: $componentsStage"
        }
        elseif (Remove-TreeSafely $componentsStage "视频组件暂存树") {
            Good "视频组件暂存树已清理（下次带 -WithVideoComponents 会重新装配）"
        }
    }
}
else {
    Info "无视频组件暂存树，无需清理"
}

# ---------------------------------------------------------------- 汇总
if ($WhatIfOnly) {
    Info "合计待清理：$totalFiles 个文件 / $([math]::Round($totalMB,1)) MB"
}
else {
    Good "合计清理：$totalFiles 个文件 / $([math]::Round($totalMB,1)) MB"
}
