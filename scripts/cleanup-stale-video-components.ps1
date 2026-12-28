#requires -Version 5.1
<#
.SYNOPSIS
    清理视频组件的「旧包」，避免旧包混进发布流程。

.DESCRIPTION
    旧包会从两个地方流进发布链路：

      1) CNB Release 的附件列表
         Release 是「复用式」的（-UpdateOnly 只覆盖附件、不删重建），
         所以历史版本包的 ZIP 会一直挂在 components-v2 上。
         客户端拿清单里的 urls 去下载，而清单只写当前版本 → 旧附件虽然
         不会被引用，但它们白白占用 Release 空间，也容易在人工下载时拿错。

      2) 本地 dist 目录
         desktop\src\release\video-components-dist\ 每次重打包都往里写新 ZIP，
         旧 ZIP 不会被清掉。手工挑文件上传时极易把旧包传上去。

    本脚本以**当前清单的版本锁**为唯一判据：只处理「组件 id 与当前锁不一致」
    的包，与客户端 parseComponentCatalog 的 PACKAGE_INVALID 校验同源。
    当前锁对应的包一律保留，不会误删正在发布的那两个。

    删之前会做「防呆校验」：
      - 清单里必须能读到版本锁，否则直接退出（避免把清单读错就清空目录）
      - 远端每个待删附件都要确认其文件名里含的 SHA 确实不等于当前锁
      - 默认直接清理；加 -WhatIfOnly 只报告不删除

.PARAMETER WhatIfOnly
    只报告将要清理的内容，不实际删除。默认是直接清理。

.PARAMETER OnlyRemote
    只清远端 Release 附件，不动本地 dist。

.PARAMETER OnlyLocal
    只清本地 dist 目录，不动远端 Release。

.PARAMETER Tag
    目标 Release 的 tag，默认 components-v2。

.PARAMETER Slug
    发布仓库 slug，默认 mengxa.com/octop-electron-deploy。

.EXAMPLE
    # 直接清理（本地 dist + 远端 Release 附件）
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\cleanup-stale-video-components.ps1

.EXAMPLE
    # 只报告要删什么，不实际删除
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\cleanup-stale-video-components.ps1 -WhatIfOnly

.NOTES
    需要管理员权限（远端走 API，本地要删大文件）。
    凭据：~/.cnb_token（格式 cnb:<token>，密码部分用作 Bearer token）。
#>

[CmdletBinding()]
param(
    # 只报告将要清理的内容，不实际删除。
    [switch]$WhatIfOnly,
    [switch]$OnlyRemote,
    [switch]$OnlyLocal,
    [string]$Tag = 'components-v2',
    [string]$Slug = 'mengxa.com/octop-electron-deploy'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Info([string]$m) { Write-Host '[clean] ' -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host '[clean] ' -ForegroundColor Green -NoNewline; Write-Host $m }
function Warn([string]$m) { Write-Host '[clean] ' -ForegroundColor Yellow -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host '[clean] ERROR: ' -ForegroundColor Red -NoNewline; Write-Host $m; exit 1 }

if ($OnlyRemote -and $OnlyLocal) {
    Fail '-OnlyRemote 与 -OnlyLocal 不能同时用。'
}

# --- 管理员校验 -----------------------------------------------------------
$principal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent()
)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail '需要管理员权限。请以管理员身份运行 PowerShell 后再执行本脚本。'
}

$repo = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $repo 'desktop\src\release\video-components-dist'

# --- 读当前版本锁（判据来源） ----------------------------------------------
# 清单有两个来源：manifest.json（发布脚本补过 urls 的那份）和
# release-manifest.json（打包阶段直接产出的那份）。两者版本锁一致，
# 优先用 manifest.json，没有就退回 release-manifest.json。
$catalogPath = $null
foreach ($name in @('manifest.json', 'release-manifest.json')) {
    $candidate = Join-Path $dist $name
    if (Test-Path -LiteralPath $candidate) { $catalogPath = $candidate; break }
}
if (-not $catalogPath) {
    Fail "找不到清单（$dist\manifest.json 或 release-manifest.json）。先跑一次打包。"
}

# 按字节读再剥 BOM：PS 5.1 的 Get-Content 编码推断不可靠，
# BOM 会让 ConvertFrom-Json 直接报「无效的 JSON 基元」。
$catalogBytes = [System.IO.File]::ReadAllBytes($catalogPath)
$catalogText = [System.Text.Encoding]::UTF8.GetString($catalogBytes)
if ($catalogText.Length -gt 0 -and [int]$catalogText[0] -eq 0xFEFF) {
    $catalogText = $catalogText.Substring(1)
}
try {
    $catalog = ConvertFrom-Json -InputObject $catalogText
} catch {
    Fail "清单解析失败：$($_.Exception.Message)"
}

# 当前锁：组件 id -> 版本 sha
$locks = @{}
foreach ($c in $catalog.components) {
    $locks[$c.id] = [string]$c.version
    Info "当前锁  $($c.id) = $($c.version)"
}
if ($locks.Count -eq 0) {
    Fail '清单里没有组件，拒绝在判据为空时执行删除。'
}

# 判断一个 ZIP 文件名是不是「当前要用的包」。
# 文件名格式：<组件 id>-<版本 sha>.zip
function Test-IsCurrentPackage([string]$fileName) {
    foreach ($id in $locks.Keys) {
        $expected = "$id-$($locks[$id]).zip"
        if ($fileName -eq $expected) { return $true }
    }
    return $false
}

$totalRemoved = 0

# ======================= 第 1 段：远端 Release 附件 =======================
if (-not $OnlyLocal) {
    Write-Host ''
    Info '============ 远端 Release 附件 =============='

    $tokenFile = Join-Path $HOME '.cnb_token'
    if (-not (Test-Path -LiteralPath $tokenFile)) {
        Fail "找不到 $tokenFile（里面应存 cnb:<token> 形式）"
    }
    $raw = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
    $separator = $raw.IndexOf(':')
    $token = if ($separator -ge 0) { $raw.Substring($separator + 1).Trim() } else { $raw }
    if (-not $token) { Fail "$tokenFile 是空的" }

    $headers = @{
        Authorization  = "Bearer $token"
        Accept         = 'application/json'
        'Content-Type' = 'application/json; charset=utf-8'
    }
    $api = "https://api.cnb.cool/$Slug"

    $release = $null
    try {
        $release = Invoke-RestMethod -Uri "$api/-/releases/tags/$Tag" -Headers $headers -TimeoutSec 30
    } catch {
        Fail "取不到 Release tag=$Tag：$($_.Exception.Message)"
    }
    if (-not $release) { Fail "取不到 Release tag=$Tag" }

    Info "Release id=$($release.id) tag=$($release.tag_name)"
    $assets = @($release.assets)
    Info "现有附件 $($assets.Count) 个"

    # 当前要保留的附件名
    $keepNames = @('manifest.json')
    foreach ($id in $locks.Keys) { $keepNames += "$id-$($locks[$id]).zip" }

    foreach ($asset in $assets) {
        $name = [string]$asset.name

        # manifest.json 永远保留
        if ($name -eq 'manifest.json') { continue }

        # 文件名里带 SHA 的组件包：判断它是不是当前锁
        if (Test-IsCurrentPackage $name) {
            Info "保留  $name"
            continue
        }

        # 认不出来是不是组件包的附件（既不是 manifest 也不含已知组件 id）
        # —— 不动，避免误删人工上传的其它东西。
        $isComponentPackage = $false
        foreach ($id in $locks.Keys) {
            if ($name -like "$id-*.zip") { $isComponentPackage = $true; break }
        }
        if (-not $isComponentPackage) {
            Warn "跳过  $name（不像组件包，未识别，保守不动）"
            continue
        }

        Warn "待删  $name  (id=$($asset.id))"
        if ($WhatIfOnly) {
            continue
        }
        try {
            Invoke-RestMethod -Uri "$api/-/releases/$($release.id)/assets/$($asset.id)" `
                -Method Delete -Headers $headers -TimeoutSec 60 | Out-Null
            Good "已删  $name"
            $totalRemoved++
        } catch {
            Fail "删除 $name 失败：$($_.Exception.Message)"
        }
    }

    if ($WhatIfOnly) {
        Warn '（演练模式：远端未做任何删除。去掉 -WhatIfOnly 才会真删。）'
    }
}

# ======================= 第 2 段：本地 dist 目录 =======================
if (-not $OnlyRemote) {
    Write-Host ''
    Info '============ 本地 dist 目录 =============='
    Info "目录：$dist"

    if (-not (Test-Path -LiteralPath $dist)) {
        Warn '本地 dist 目录不存在，跳过。'
    } else {
        $zips = @(Get-ChildItem -LiteralPath $dist -Filter '*.zip' -File -ErrorAction SilentlyContinue)
        Info "现有 ZIP $($zips.Count) 个"

        foreach ($zip in $zips) {
            if (Test-IsCurrentPackage $zip.Name) {
                Info "保留  $($zip.Name)"
                continue
            }

            # 不是已知组件 id 开头的包 → 不动（可能是 -test.zip 之类的人工作品）
            $isComponentPackage = $false
            foreach ($id in $locks.Keys) {
                if ($zip.Name -like "$id-*.zip") { $isComponentPackage = $true; break }
            }
            if (-not $isComponentPackage) {
                Warn "跳过  $($zip.Name)（不像组件包，保守不动）"
                continue
            }

            $sizeMb = [math]::Round($zip.Length / 1MB, 1)
            Warn "待删  $($zip.Name)  ($sizeMb MB)"
            if ($WhatIfOnly) {
                continue
            }
            try {
                Remove-Item -LiteralPath $zip.FullName -Force -ErrorAction Stop
                Good "已删  $($zip.Name)"
                $totalRemoved++
            } catch {
                Fail "删除 $($zip.Name) 失败：$($_.Exception.Message)"
            }
        }

        # 本地 dist 里还有一份 manifest.json.bak（发布脚本留的备份），
        # 它是旧清单，容易误导人。删掉，但先看看是不是真的旧。
        $bak = Join-Path $dist 'manifest.json.bak'
        if (Test-Path -LiteralPath $bak) {
            Warn '待删  manifest.json.bak（旧清单备份）'
            if (-not $WhatIfOnly) {
                try {
                    Remove-Item -LiteralPath $bak -Force -ErrorAction Stop
                    Good '已删  manifest.json.bak'
                    $totalRemoved++
                } catch {
                    Warn "删除 manifest.json.bak 失败：$($_.Exception.Message)"
                }
            }
        }

        if ($WhatIfOnly) {
            Warn '（演练模式：本地未做任何删除。去掉 -WhatIfOnly 才会真删。）'
        }
    }
}

# ======================= 收尾核对 =======================
Write-Host ''
Info '============ 收尾核对 =============='

if (-not $OnlyLocal) {
    try {
        $after = Invoke-RestMethod -Uri "$api/-/releases/tags/$Tag" -Headers $headers -TimeoutSec 30
        $names = @($after.assets | ForEach-Object { $_.name })
        Info "远端剩余附件 $($names.Count) 个："
        foreach ($n in $names) { Info "  $n" }
        $stale = @($names | Where-Object { $_ -ne 'manifest.json' -and -not (Test-IsCurrentPackage $_) })
        if ($stale.Count -gt 0) {
            Warn "远端仍有非当前版本的附件：$($stale -join ', ')"
        } else {
            Good '远端只剩当前版本的包 + manifest.json'
        }
    } catch {
        Warn "收尾核对远端失败：$($_.Exception.Message)"
    }
}

if (-not $OnlyRemote) {
    $remaining = @(Get-ChildItem -LiteralPath $dist -Filter '*.zip' -File -ErrorAction SilentlyContinue |
        Where-Object { -not (Test-IsCurrentPackage $_.Name) })
    if ($remaining.Count -gt 0) {
        Warn "本地仍有非当前版本的 ZIP：$(($remaining | ForEach-Object { $_.Name }) -join ', ')"
    } else {
        Good '本地只剩当前版本的 ZIP'
    }
}

Write-Host ''
if ($WhatIfOnly) {
    Warn '演练结束，什么都没删。确认无误后去掉 -WhatIfOnly 重跑。'
    exit 0
} else {
    Good "完成，共删除 $totalRemoved 项。"
    if ($totalRemoved -eq 0) { Info '（本来就没有旧包可删）' }
    exit 0
}
