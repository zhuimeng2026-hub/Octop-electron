<#
.SYNOPSIS
    把导出的视频组件 ZIP 上传到 CNB 私有仓库的 Release。

.DESCRIPTION
    走 CNB OpenAPI 的三步上传：创建 Release → 取预签名上传地址 → PUT + 确认。
    凭据直接调用 scripts/cnb_npc_token.py 的 resolve_cnb_token() 解析，
    数据源是 ~/.ssh/.cnb_token（"令牌:" 标签，自动取第一个有效 token），
    不再读 ~/.cnb_token，避免手写文本混入换行/中文导致 URL 非法。

    用法（仓库根目录）：
      powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\publish-video-components.ps1 `
        -Slug mengxa.com/octop-electron-deploy -Tag components-v2 `
        -Files "desktop\src\release\video-components-dist\rea-video-<sha>.zip"
#>
[CmdletBinding()]
param(
    # 仓库 slug，例如 mengxa.com/octop-electron-deploy
    [Parameter(Mandatory = $true)]
    [string]$Slug,
    # Release 的 tag。组件分发建议用 components-<版本> 这类固定前缀。
    [string]$Tag = "components",
    # 要上传的文件（相对仓库根或绝对路径）
    [Parameter(Mandatory = $true)]
    [string[]]$Files,
    # Release 说明
    [string]$Body = "",
    # 已存在的同 tag Release 是删除重建，还是复用
    [switch]$Replace,
    # 只更新已存在 Release 的附件，不删除重建
    [switch]$UpdateOnly
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"  # 关闭进度条，避免日志被刷屏

function Info([string]$m) { Write-Host "[publish] " -ForegroundColor Cyan -NoNewline; Write-Host $m }
function Good([string]$m) { Write-Host "[publish] " -ForegroundColor Green -NoNewline; Write-Host $m }
function Fail([string]$m) { Write-Host "[publish] ERROR: $m" -ForegroundColor Red; exit 1 }

# --- 凭据 ---------------------------------------------------------------
# 统一走 scripts/cnb_npc_token.py：从 ~/.ssh/.cnb_token 的「令牌:」标签解析，
# 返回干净的 27 位 token。避免再读手写 ~/.cnb_token（换行/中文会污染 URL）。
$tokenModule = Join-Path (Split-Path -Parent $PSScriptRoot) "scripts\cnb_npc_token.py"
if (-not (Test-Path -LiteralPath $tokenModule)) {
    Fail "找不到凭据解析模块：$tokenModule"
}
$pyCode = "import sys; sys.path.insert(0, r'$($PSScriptRoot | Split-Path -Parent)\scripts'); from cnb_npc_token import resolve_cnb_token; print(resolve_cnb_token())"
$token = (& python -c $pyCode 2>&1 | Select-Object -Last 1).Trim()
if (-not $token -or $token -notmatch '^[A-Za-z0-9]{27}$') {
    Fail "解析 CNB token 失败（来自 ~/.ssh/.cnb_token）：$token"
}
Info "CNB token 已从 ~/.ssh/.cnb_token 解析（前缀 $($token.Substring(0,6))）"
$user = "cnb"

$headers = @{
    Authorization  = "Bearer $token"
    Accept         = "application/json"
    "Content-Type" = "application/json; charset=utf-8"
}
$api = "https://api.cnb.cool/$Slug"

# Windows PowerShell 5.1 的 Invoke-RestMethod 对字符串 body 会用 ASCII 编码，
# 中文被替换成 '?'。统一在这里把 JSON 转成 UTF-8 字节再发。
function ConvertTo-Utf8Json($value) {
    $json = $value | ConvertTo-Json -Depth 10 -Compress
    # PowerShell 的 return 会枚举 byte[]，让 Invoke-RestMethod 收到一串数字
    # 而不是单个字节数组（API 报 "cannot unmarshal number into ...Form"）。
    # 前置逗号强制作为单个对象返回。
    return ,([Text.Encoding]::UTF8.GetBytes($json))
}

# --- 校验文件 -----------------------------------------------------------
$resolved = @()
foreach ($f in $Files) {
    $path = if ([IO.Path]::IsPathRooted($f)) { $f } else { Join-Path (Get-Location) $f }
    if (-not (Test-Path -LiteralPath $path)) { Fail "找不到文件：$path" }
    $resolved += (Resolve-Path -LiteralPath $path).Path
}

# --- 填清单里的下载地址 ---------------------------------------------------
# 打包阶段（build-exe.ps1）只写版本、大小和 SHA256，urls 留空，因为那时还不知道
# Release 的 tag 和附件名。客户端把清单里的相对地址拼到「清单自身的目录」上
# 去下载，所以这里必须补上附件名，否则客户端拿到的是零个下载地址。
# 写全 URL 而不是相对文件名：清单可能被镜像到别的目录，相对路径会指错地方。
$catalog = $resolved | Where-Object { (Split-Path -Leaf $_) -eq "manifest.json" } | Select-Object -First 1
if ($catalog) {
    # 按字节读再剥 BOM：打包阶段用 Set-Content -Encoding utf8 生成的文件带
    # UTF-8 BOM（EF BB BF），不剥掉的话 ConvertFrom-Json 会直接报
    # 「无效的 JSON 基元」。Get-Content 的编码推断在这台机器上不可靠，
    # 所以自己按字节处理。
    $catalogBytes = [System.IO.File]::ReadAllBytes($catalog)
    $catalogText = [System.Text.Encoding]::UTF8.GetString($catalogBytes)
    if ($catalogText.Length -gt 0 -and [int]$catalogText[0] -eq 0xFEFF) {
        $catalogText = $catalogText.Substring(1)
    }
    $catalogJson = ConvertFrom-Json -InputObject $catalogText
    # 发布清单里的组件版本必须等于仓库根 component-locks.json（唯一版本锁），
    # 否则客户端按壳里编译进去的锁校验时会报 PACKAGE_INVALID。
    $lockFile = Join-Path (Split-Path -Parent $PSScriptRoot) "component-locks.json"
    if (-not (Test-Path -LiteralPath $lockFile)) { Fail "缺少组件版本锁：$lockFile" }
    $locks = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
    foreach ($component in $catalogJson.components) {
        $lockedEntry = $locks.components.PSObject.Properties[[string]$component.id]
        if (-not $lockedEntry) { Fail "component-locks.json 缺少组件 $($component.id)" }
        if ([string]$component.version -ne [string]$lockedEntry.Value.version) {
            Fail ("发布清单版本与 component-locks.json 不一致：`n" +
                  "  manifest: $($component.id)=$($component.version)`n" +
                  "  lock    : $($component.id)=$($lockedEntry.Value.version)`n" +
                  "先按锁定提交更新清单（zip/dist 装配与清单版本必须一致）再发布。")
        }
        foreach ($part in $component.parts) {
            # 附件名就是 <组件 id>-<版本>.zip，与打包阶段的命名一致。
            $assetName = "$($component.id)-$($component.version).zip"
            $part.urls = @("$api/-/releases/download/$Tag/$assetName")
        }
    }
    # 用 UTF-8（无 BOM）写回：BOM 会让部分 JSON 解析器直接失败。
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($catalog, ($catalogJson | ConvertTo-Json -Depth 12), $utf8NoBom)
    Info "清单已写入下载地址（$Tag）"
}

# --- 取仓库 HEAD（target_commitish 必填） --------------------------------
$env:GIT_TERMINAL_PROMPT = "0"
$headLine = & git -c "credential.helper=" ls-remote "https://${user}:${token}@cnb.cool/$Slug.git" HEAD 2>&1 | Select-Object -First 1
$head = ($headLine -split "`t")[0].Trim()
if ($head -notmatch "^[0-9a-f]{40}$") {
    Fail "取不到仓库 HEAD（无法作为 target_commitish）：$headLine"
}
Info "repo = $Slug"
Info "head = $head"

# --- 同 tag 的 Release 是否已存在 ------------------------------------------
$existing = $null
try {
    $existing = Invoke-RestMethod -Uri "$api/-/releases/tags/$Tag" -Headers $headers -TimeoutSec 30
} catch {
    $existing = $null
}
if ($existing) {
    if ($UpdateOnly) {
        Info "复用已存在的 Release（id=$($existing.id)），只更新附件"
    } else {
        if (-not $Replace) {
            Fail "tag=$Tag 的 Release 已存在（id=$($existing.id)）。加 -Replace 可删除重建。"
        }
        Info "删除已存在的 Release（id=$($existing.id)）"
        Invoke-RestMethod -Uri "$api/-/releases/$($existing.id)" -Method Delete -Headers $headers -TimeoutSec 30 | Out-Null
    }
}

# --- 创建 Release ---------------------------------------------------------
if ($UpdateOnly) {
    if (-not $existing) { Fail "-UpdateOnly 要求 tag=$Tag 的 Release 已存在，但没找到" }
    $release = $existing
} else {
    $releaseBody = @{
        tag_name         = $Tag
        target_commitish = $head
        name             = $Tag
        body             = if ($Body) { $Body } else { "视频组件分发产物" }
    }
    $release = Invoke-RestMethod -Uri "$api/-/releases" -Method Post -Headers $headers -Body (ConvertTo-Utf8Json $releaseBody) -TimeoutSec 30
    Good "Release 已创建：id=$($release.id) tag=$($release.tag_name)"
}

# --- 上传每个文件 ---------------------------------------------------------
foreach ($path in $resolved) {
    $name = Split-Path -Leaf $path
    $size = (Get-Item -LiteralPath $path).Length

    $uploadBody = ConvertTo-Utf8Json @{ asset_name = $name; size = $size; overwrite = $true }
    $slot = Invoke-RestMethod -Uri "$api/-/releases/$($release.id)/asset-upload-url" -Method Post -Headers $headers -Body $uploadBody -TimeoutSec 30

    # 预签名地址不需要鉴权头。
    # 大文件（400MB+）用 Invoke-WebRequest -InFile 容易在中途断连，改用 curl.exe
    # 并重试：每次重试都重新取上传槽位，避免用失效的预签名 URL。
    $putOk = $false
    $putError = ""
    for ($attempt = 1; $attempt -le 3 -and -not $putOk; $attempt++) {
        if ($attempt -gt 1) {
            Info ("  重试上传 {0}（第 {1}/3 次）" -f $name, $attempt)
            $slot = Invoke-RestMethod -Uri "$api/-/releases/$($release.id)/asset-upload-url" -Method Post -Headers $headers -Body $uploadBody -TimeoutSec 30
        }
        $curl = "C:\Windows\system32\curl.exe"
        if (-not (Test-Path -LiteralPath $curl)) { $curl = "curl.exe" }
        & $curl -sS -L -X PUT -T $path --max-time 900 --retry 2 -o NUL -w "%{http_code}" $slot.upload_url 2>&1 | ForEach-Object { $putError = $_.Trim() }
        $putStatus = 0
        [int]::TryParse($putError, [ref]$putStatus) | Out-Null
        if ($putStatus -ge 200 -and $putStatus -lt 300) { $putOk = $true }
    }
    if (-not $putOk) { Fail "上传 $name 失败（PUT $putError，已重试 3 次）" }
    # 确认要带鉴权头。
    $verifyStatus = (Invoke-WebRequest -Uri $slot.verify_url -Method Post -Headers $headers -TimeoutSec 60 -UseBasicParsing).StatusCode
    if ($verifyStatus -lt 200 -or $verifyStatus -ge 300) {
        Fail "确认 $name 失败（POST $verifyStatus）"
    }
    Good ("已上传 {0}（{1:N1} MB）" -f $name, ($size / 1MB))
}

# --- 打印下载地址 ---------------------------------------------------------
Info ""
Info "下载地址（客户端用 Bearer token 访问）："
foreach ($path in $resolved) {
    $name = Split-Path -Leaf $path
    Info "  $api/-/releases/download/$Tag/$name"
}
Info ""
Info "清单已作为本 Release 的 manifest.json 附件下发，客户端用它取各组件的分片地址。"
