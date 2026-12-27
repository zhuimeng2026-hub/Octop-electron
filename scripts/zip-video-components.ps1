<#
.SYNOPSIS
    只做「打包 + 校验」这一小步，用于手工验证视频组件 ZIP 导出链路。

.DESCRIPTION
    build-exe.ps1 -ExportVideoComponents 会从源码重新装配两个组件（含 1.2GB
    Python 运行时），然后才打包，之后还会继续跑完整安装包构建——对「只想验证
    打包是否成功」来说太重。

    本脚本跳过装配和完整构建，直接拿 build-exe.ps1 已经装配好的 staging 目录，
    逐个打成 ZIP，做与 build-exe.ps1 相同的 EOCD / SHA256 校验，并生成分发清单。
    版本目录从 staging 里实际扫出来，不硬编码，因此能容忍旧版本号。

    产物与 build-exe.ps1 完全一致，落在 desktop\src\release\video-components-dist\：
      rea-video-<版本>.zip
      capsule-cinema-<版本>.zip
      release-manifest.json
      SHA256SUMS.txt

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\zip-video-components.ps1
#>

[CmdletBinding()]
param(
    # staging 根目录；默认取 build-exe.ps1 的标准产物路径。
    [string]$StageRoot = "",
    # 只打包指定组件（rea-video / capsule-cinema）；留空则两个都打。
    [string]$Only = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

function Info([string]$m) { Write-Host ("[zip] " + $m) -ForegroundColor Cyan }
function Good([string]$m) { Write-Host ("[zip] " + $m) -ForegroundColor Green }
function Fail([string]$m) { Write-Host ("[zip] " + $m) -ForegroundColor Red; exit 1 }

$repo = (Resolve-Path (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path
$repo = (Resolve-Path (Join-Path $repo "..")).Path
if (-not $StageRoot) {
    $StageRoot = Join-Path $repo "desktop\src\release\video-components-dist"
}
$componentsRoot = Join-Path $StageRoot "staging\components"

if (-not (Test-Path -LiteralPath $componentsRoot)) {
    Fail "找不到装配目录：$componentsRoot`n请先跑一次 build-exe.ps1 -ExportVideoComponents 完成装配，或确认路径。"
}
Info "装配目录：$componentsRoot"

# 版本号唯一来源：仓库根 component-locks.json（清单 version 必须与其一致，否则注册器报 missing）。
$lockFile = Join-Path $repo "component-locks.json"
if (-not (Test-Path -LiteralPath $lockFile)) {
    Fail "缺少组件版本锁：$lockFile"
}
$locks = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
if ($locks.schema -ne "octop-component-locks/1") {
    Fail "component-locks.json schema 不符：$($locks.schema)"
}
$lockVersions = @{}
foreach ($id in @("rea-video", "capsule-cinema")) {
    $entry = $locks.components.PSObject.Properties[$id]
    if (-not $entry -or [string]$entry.Value.version -notmatch '^[0-9a-f]{40}$') {
        Fail "component-locks.json 缺少 $id 的 40 位 version"
    }
    $lockVersions[$id] = [string]$entry.Value.version
}

$targets = @()
foreach ($id in @("rea-video", "capsule-cinema")) {
    if ($Only -and $Only -ne $id) { continue }
    $idRoot = Join-Path $componentsRoot $id
    if (-not (Test-Path -LiteralPath $idRoot)) {
        Info "跳过 $id（无装配目录）"
        continue
    }
    $versionDirs = @(Get-ChildItem -LiteralPath $idRoot -Directory -Force | Sort-Object Name)
    if ($versionDirs.Count -eq 0) { Fail "$id 下没有版本目录" }
    # 取最新的版本目录（按目录名排序，通常只有一个）。
    $ver = $versionDirs[-1].Name
    # 清单版本 = component-locks.json 的锁；staging 目录版本必须与之相等，
    # 防止旧版本目录的代码被打进新版本号的包（历史事故：文件名 A、内容 B）。
    $manifestVersion = $lockVersions[$id]
    if ($ver -ne $manifestVersion) {
        Fail "组件 $id 的 staging 目录版本（$ver）与 component-locks.json 版本锁（$manifestVersion）不一致；请先按锁定提交重新装配组件目录，再打包"
    }
    $targets += [pscustomobject]@{
        Id = $id
        Dir = $versionDirs[-1].FullName
        DirVersion = $ver
        Version = $manifestVersion
    }
}

if ($targets.Count -eq 0) { Fail "没有找到任何可打包的组件" }

$manifest = @{ schema = "octop-video-components/1"; components = @() }
$sums = @()

# 必须用 system32 的 bsdtar（-a 才产出真 ZIP）。Git Bash 的 GNU tar 不支持 -a，
# 会产出 ustar，客户端解压会失败。这里显式写全路径，避免 PATH 解析差异。
$tar = "C:\Windows\system32\tar.exe"
if (-not (Test-Path -LiteralPath $tar)) { Fail "找不到系统 tar.exe：$tar" }

foreach ($t in $targets) {
    $zipName = "$($t.Id)-$($t.Version).zip"
    $zipPath = Join-Path $StageRoot $zipName
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }

    Info "打包 $($t.Id)  [$($t.DirVersion) -> $($t.Version)]  这步较大组件可能要几分钟…"
    Push-Location (Split-Path -Parent $t.Dir)
    try {
        & $tar -a -c -f $zipPath (Split-Path -Leaf $t.Dir) 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail "打包 $($t.Id) 失败（tar exit $LASTEXITCODE）" }
    }
    finally { Pop-Location }

    # EOCD 校验：确认是真 ZIP 且中央目录完整（防止半截文件到客户端才炸）。
    $bytes = [IO.File]::ReadAllBytes($zipPath)
    $eocd = $false
    for ($i = [Math]::Max(0, $bytes.Length - 65557); $i -lt $bytes.Length - 3; $i++) {
        if ($bytes[$i] -eq 0x50 -and $bytes[$i + 1] -eq 0x4B -and
            $bytes[$i + 2] -eq 0x05 -and $bytes[$i + 3] -eq 0x06) {
            $eocd = $true; break
        }
    }
    if (-not $eocd) { Fail "组件包不完整（缺 ZIP 中央目录）：$zipPath" }

    $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLower()
    $size = (Get-Item -LiteralPath $zipPath).Length
    $sums += "$hash  $zipName"
    $manifest.components += @{
        id = $t.Id
        version = $t.Version
        parts = @(
            @{
                id = "$($t.Id)-bundle"
                urls = @()
                size = $size
                sha256 = $hash
                format = "zip"
                target = "components/$($t.Id)/$($t.Version)"
                stripRoot = $true
                required = $true
            }
        )
    }
    Good "$zipName  ($([math]::Round($size / 1MB, 1)) MB)  sha256=$($hash.Substring(0,16))…"
}

$catalogPath = Join-Path $StageRoot "release-manifest.json"
Set-Content -LiteralPath $catalogPath -Value (ConvertTo-Json $manifest -Depth 8) -Encoding utf8
$sumsPath = Join-Path $StageRoot "SHA256SUMS.txt"
Set-Content -LiteralPath $sumsPath -Value ($sums -join "`n") -Encoding utf8
Good "清单就绪：$catalogPath"
Good "全部完成。产物目录：$StageRoot"
