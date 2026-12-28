<#
.SYNOPSIS
    一键把「最新生产代码」打成 Windows 单文件 portable exe，并发布到 cnb.cool 公开仓库 Release。

.DESCRIPTION
    流程（全部在一个脚本里）：
      1) 保存当前工作区改动（默认自动 stash）→ fetch github/main 并以 detached HEAD 检出构建；
      2) 调用底层打包脚本 build-exe.ps1 -Target both，一次产出
        Octop-desktop-windows-amd64-<version>.zip 与 .exe；
      3) 校验两个产物（体积 / SHA256；exe 另验 PE 头 / 后台地址烘焙）；
      4) 调 CNB OpenAPI 建或复用 Release，逐个上传两个附件
         （asset-upload-url → 预签名 PUT → verify_url 确认）；
      5) finally 里还原 electron-builder 配置、切回原分支并恢复 stash
         （工作区若已脏则跳过 pop，stash 原样保留供人工核对，不影响发布结果）。

    一次构建同时产出 zip（绿色包）与单个 portable exe，两个附件都发布到 Release。
    不产出 NSIS 安装器；exe 双击即跑（portable 自解压到临时目录）。

    ⚠️ 版本号必须 bump：脚本在构建前会检查 Tag 是否已发布过。若 Tag 已存在且带附件，
    直接停住——因为同名附件会被跳过上传，用户会拿到上一次的旧代码而全程无报错。
    确实要重发同一版本才加 -Overwrite。

    出包基线默认 github/develop（不再默认 main）：main 只收 PR 且长期落后 develop，
    一份旧的打包脚本 / 兜底分发 URL / 组件版本锁就能让绿包「能下载、装不上」。
    因此构建前会做基线预检并硬拦：打包脚本解析错误、兜底 tag 404、版本锁≠线上清单。
    确实要出 main 的包，显式传 -Branch main。

    发布目标（默认 $Repo = mengxa.com/ZHIYINGJIANG）是**公开发布仓库**：
    任何人都能匿名下载 Release 附件。
    注意：桌面端受管组件（rea-video / capsule-cinema 的 ZIP）走**另一个私有仓库**
    （mengxa.com/octop-electron-deploy），由 scripts\publish-video-components.ps1 发布，
    只在桌面端内部下载、不对外公开 —— 两者不要混。

    用法（在仓库根目录，直接跑，不需要任何参数）：
      .\scripts\publish-green-release.ps1              # 拉最新 main → 构建 → 发布，一条命令到底
      .\scripts\publish-green-release.ps1 -DryRun      # 只预演，不构建、不发请求
      .\scripts\publish-green-release.ps1 -SkipBuild   # 复用已有的同版本 exe，只补发布
      .\scripts\publish-green-release.ps1 -CheckToken  # 只读验证 CNB 令牌是否可用

    不需要再套 `powershell -NoProfile -ExecutionPolicy Bypass -File`：
    本机 CurrentUser 执行策略为 RemoteSigned，仓库内本地脚本可直接执行；
    脚本自身也不依赖 profile 与当前目录（路径全部按脚本位置推导）。

    token 顺序：-Token → $env:CNB_TOKEN → ~/.git-credentials → ~/.cnb_token
    （CNB token 按仓库授权，需 repo-release:r / repo-release:rw 权限；
      前一个若失效会在只读探测阶段被自动跳过。）

    接口与踩坑：docs/cnb-openapi.md；所有 CNB API 请求必须带 Accept: application/json，
    verify_url 确认请求必须带 Authorization，asset-upload-url 的 size 必须等于实际字节数。
#>
[CmdletBinding()]
param(
    [string]$Version,                       # 默认读 pyproject.toml 的 version
    [string]$Tag,                           # 默认 v<version>
    # 默认基线是 develop，不是 main。
    # main 只收 PR（分支保护 strict=true + 6 项必需检查），长期落后 develop；
    # 2026-12-09 实测 main 上的 build-exe.ps1 还有 PS 5.1 解析错误、兜底分发 URL
    # 指向已删除的 tag、capsule 版本锁是旧值 —— 从 main 出包会静默产出「装不上组件」
    # 的公开包（详见 §1.6 基线预检）。要出 main 的包就显式 -Branch main。
    [string]$Branch = "develop",
    [string]$Repo = "mengxa.com/ZHIYINGJIANG",   # 发布目标：公开仓库，任何人可下载 Release 附件
    [string]$DistRepo = "mengxa.com/octop-electron-deploy",  # 分发产物仓（组件/Remotion/runtime 清单与 ZIP）
    [string]$Api = "https://api.cnb.cool",
    [string]$Token,
    [string]$BackendUrl = "https://ocbot.aixifs.com/videogen",
    [string]$BodyFile,                      # Release 说明文件；不传则生成含 SHA256 的默认说明
    [switch]$Overwrite,                     # 覆盖同名附件（默认：内容一致则跳过，内容不同则报错要求 bump 版本）
    [int]$Ttl = 0,                          # 附件保留天数：0=永久，最大 180
    [switch]$SkipBuild,                     # 只发布已有的 exe（调试用）
    [switch]$NoFetch,                       # 不 fetch / 不切分支，用当前工作区代码构建
    [switch]$NoStash,                       # 不自动 stash；工作区脏时直接中止
    [switch]$CheckToken,                    # 只读探测 token 后退出（排障用）
    [switch]$DryRun                         # 只打印计划，不改代码、不构建、不发请求
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Off                        # 直接运行时若 profile 开了 StrictMode，访问缺失属性会抛错
$ProgressPreference = "SilentlyContinue"   # Invoke-WebRequest 的大响应进度条不刷屏
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# PS 5.1 默认按本机 ANSI(GBK) 解码原生命令输出；node/electron-builder 写的是 UTF-8，
# 中文会被解成「鍘嬬缉妗′綅」这类乱码，并经 Invoke-LoggedNative 一路写进日志。
# 控制台切到 UTF-8 后子进程继承（build-exe.ps1 / node 均如此），捕获与落盘的中文才正确。
# 脚本独立进程运行，退出即还原，不污染调用方控制台。
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

$scriptDir   = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$repoRoot    = Split-Path -Parent $scriptDir
$shellDir    = Join-Path $repoRoot "desktop\src"
$releaseDir  = Join-Path $shellDir "release"
$builderCfg  = Join-Path $shellDir "electron-builder.config.ts"
$pyproject   = Join-Path $repoRoot "pyproject.toml"

# 底层打包脚本的位置**随分支而变**，所以必须在切分支之后才解析（见 Resolve-Builder）。
#
#   main（生产分支）：build-exe.ps1 在**仓库根目录**
#   develop（开发分支）：build-exe.ps1 迁到了 scripts\ 下
#
# 早期版本把路径写死成 scripts\build-exe.ps1 或 utils\build-exe.ps1，脚本切到 main 后就找不到脚本，
# 报「找不到底层打包脚本」——文件明明在，只是换了位置。
$builder = $null

# ---------------------------------------------------------------- 日志
# 每次运行追加，出错时把 $LogPath 发给维护者即可复盘完整构建/API 输出。
$logDir  = Join-Path $scriptDir "logs"
$LogPath = Join-Path $logDir "publish-green-release.log"
try { New-Item -ItemType Directory -Force -Path $logDir | Out-Null } catch { }

function Log-Line([string]$m) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"
    try { Add-Content -LiteralPath $LogPath -Value $line -Encoding UTF8 } catch { }
}
function Info([string]$m) { Write-Host "[publish] $m" -ForegroundColor Cyan; Log-Line "INFO  $m" }
function Good([string]$m) { Write-Host "[publish] $m" -ForegroundColor Green; Log-Line "OK    $m" }
function Warn([string]$m) { Write-Host "[publish] WARN: $m" -ForegroundColor Yellow; Log-Line "WARN  $m" }
function Fail([string]$m) {
    Write-Host "[publish] ERROR: $m" -ForegroundColor Red
    Log-Line "ERROR $m"
    Write-Host "[publish] 完整日志：$LogPath" -ForegroundColor Yellow
    throw $m
}

# PowerShell 5.1 的 Get-Content 会按本机 ANSI 解读无 BOM 的 UTF-8，
# 把 —/§/× 变成乱码；配置备份与还原必须显式走 UTF-8。
function Read-Utf8([string]$path) { return [IO.File]::ReadAllText($path, (New-Object Text.UTF8Encoding($false))) }
function Write-Utf8NoBom([string]$path, [string]$text) {
    [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

# 原生命令（git / powershell）stdout+stderr 全量镜像到屏幕和日志。
# 临时放开 ErrorActionPreference，否则 PS 5.1 会把 stderr 当终止错误。
function Invoke-LoggedNative([string]$Exe, [string[]]$ArgList) {
    Log-Line "RUN   $Exe $($ArgList -join ' ')"
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Exe @ArgList 2>&1 | ForEach-Object {
            $line = [string]$_
            Write-Host $line
            Log-Line "OUT   $line"
        }
        return $LASTEXITCODE
    }
    finally { $ErrorActionPreference = $prev }
}

Log-Line "===== publish 运行开始 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ====="

# ---------------------------------------------------------------- 版本与产物路径
function Read-ProjectVersion {
    if (-not (Test-Path -LiteralPath $pyproject)) { Fail "找不到 $pyproject" }
    $match = [regex]::Match((Get-Content -LiteralPath $pyproject -Raw), '(?m)^\s*version\s*=\s*"([^"]+)"')
    if (-not $match.Success) { Fail "pyproject.toml 中没有 version 行" }
    return $match.Groups[1].Value
}

# 解析底层打包脚本的位置。
#
# 打包脚本在两个分支里的位置不一样：
#   main（生产分支）    → <仓库根>\build-exe.ps1
#   develop（开发分支） → <仓库根>\scripts\build-exe.ps1
#
# 发布流程会切分支，所以解析必须发生在切分支之后，否则切到 main 就会
# 拿着 develop 的路径去找脚本，报「找不到底层打包脚本」。
#
# 两个位置都试一遍：切分支后哪个存在就用哪个。都不存在才报错，并把
# 当前分支名一起打出来——这类问题多半是分支布局变了，不是文件丢了。
function Resolve-Builder {
    $candidates = @(
        (Join-Path $repoRoot "build-exe.ps1"),
        (Join-Path $repoRoot "scripts\build-exe.ps1"),
        (Join-Path $repoRoot "utils\build-exe.ps1")
    )
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c) { return $c }
    }
    $branch = ""
    try { $branch = (git -C $repoRoot rev-parse --abbrev-ref HEAD 2>$null).Trim() } catch { }
    $tried = ($candidates | ForEach-Object { "  - $_" }) -join "`n"
    Fail "找不到底层打包脚本。当前分支：$branch`n已尝试：`n$tried"
}

# 出包前必须确认「这份代码能打出可用的包」。三条都是 2026-12-09 实测踩过的故障，
# 而且原脚本对它们全部静默：
#   ① 打包脚本无法被 PS 5.1 解析（如 `$groupsLiteral:` 被当成驱动器限定符）
#      → 构建一次都不执行，日志里只有一堆看不出根因的 ParserError；
#   ② 壳里烤的兜底清单 URL 指向已被删除的 Release tag
#      → 客户端 404，组件永远下载不到（main 上就是这个状态）；
#   ③ 组件版本锁 ≠ 线上清单里的 version → 客户端报 PACKAGE_INVALID。
# 宁可在这里停下，也不要发出一个「能下载、装不上」的公开包。
function Assert-DistributionBaseline([string]$BuilderPath) {
    $tokens = $null
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($BuilderPath, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors -and $parseErrors.Count -gt 0) {
        $firstError = $parseErrors[0]
        Fail ("打包脚本无法被 PowerShell 解析（$($parseErrors.Count) 个错误" +
              "，首个在第 $($firstError.Extent.StartLineNumber) 行）：$($firstError.Message)`n" +
              "文件：$BuilderPath")
    }
    Good "打包脚本解析通过：$BuilderPath"

    $viteCfg = Join-Path $shellDir "electron.vite.config.ts"
    if (-not (Test-Path -LiteralPath $viteCfg)) { Fail "找不到 $viteCfg" }
    $tagList = @([regex]::Matches((Read-Utf8 $viteCfg), "releases/download/([^/""']+)/") |
                 ForEach-Object { $_.Groups[1].Value } | Select-Object -Unique)
    if ($tagList.Count -eq 0) {
        Fail "$viteCfg 里没有 releases/download 兜底 URL：壳拿不到下载坐标，组件永远装不上。"
    }
    foreach ($t in $tagList) {
        $probeTag = Invoke-CnbApi "GET" "$Api/$DistRepo/-/releases/tags/$([Uri]::EscapeDataString($t))"
        if ($probeTag.Status -eq 404) {
            Fail ("壳烤进去的分发 tag 不存在：$t（仓库 $DistRepo）`n" +
                  "客户端会 404 → 组件永远下载不到。把 $viteCfg 的兜底 URL 换成现存 tag。")
        }
        if ($probeTag.Status -ne 200) { Fail "查询分发 Release $t 失败（HTTP $($probeTag.Status)）：$($probeTag.Text)" }
    }
    Good "兜底分发 tag 全部存在：$($tagList -join ', ')"

    # 版本锁 vs 线上清单：任一侧读不到就只告警（不阻断发布），读到且不一致就硬拦。
    # 版本锁唯一来源是仓库根 component-locks.json；壳的 managed-registry.ts 从它派生。
    $lockFile = Join-Path $repoRoot "component-locks.json"
    $manifestTag = $tagList[0]
    $manifestResp = Invoke-CnbApi "GET" "$Api/$DistRepo/-/releases/download/$([Uri]::EscapeDataString($manifestTag))/manifest.json"
    $distManifest = $null
    if ($manifestResp.Status -eq 200) {
        try { $distManifest = $manifestResp.Text | ConvertFrom-Json } catch { }
    }
    if ($distManifest -and (Test-Path -LiteralPath $lockFile)) {
        $onlineVersions = @(@($distManifest.components) | Where-Object { $_.id } | ForEach-Object { [string]$_.version })
        $lockData = Get-Content -LiteralPath $lockFile -Raw -Encoding utf8 | ConvertFrom-Json
        $locks = @($lockData.components.PSObject.Properties | ForEach-Object { [string]$_.Value.version })
        $missing = @($locks | Where-Object { $onlineVersions -notcontains $_ })
        if ($missing.Count -gt 0) {
            Fail ("组件版本锁与线上清单不一致：`n" +
                  "  锁（component-locks.json）：$($locks -join ', ')`n" +
                  "  线上（manifest.json）     ：$($onlineVersions -join ', ')`n" +
                  "  锁里有、线上没有          ：$($missing -join ', ')`n" +
                  "客户端会报 PACKAGE_INVALID。先按组件版本锁更新分发包与清单。")
        }
        Good "组件版本锁与线上清单一致（$($locks.Count) 个）"
    }
    else {
        Warn "跳过版本锁核对（取不到线上 manifest.json 或找不到 component-locks.json）"
    }
    return $tagList
}

# 启动时读到的版本只是预演值；切到生产分支后必须重读（见下方同步后对齐）。
$versionExplicit = [bool]$Version
$tagExplicit     = [bool]$Tag
if (-not $Version) { $Version = Read-ProjectVersion }
if (-not $Tag) { $Tag = "v$Version" }
if ($Ttl -lt 0 -or $Ttl -gt 180) { Fail "-Ttl 必须是 0（永久）到 180 之间的天数" }

$versionBase = "Octop-desktop-windows-amd64-$Version"
$assets = @(
    @{ Name = "$versionBase.zip"; Path = (Join-Path $releaseDir "$versionBase.zip"); Min = 50MB; Kind = "zip 绿色包" },
    @{ Name = "$versionBase.exe"; Path = (Join-Path $releaseDir "$versionBase.exe"); Min = 50MB; Kind = "portable exe" }
)
$mainBundle = Join-Path $shellDir "out\main\index.js"

Info "日志     = $LogPath"
Info "版本     = $Version"
Info "Tag      = $Tag"
Info "代码基线 = github/$Branch（主干源；origin 只是 CNB 镜像，可能落后并分叉）"
Info "仓库     = $Repo"
Info "后台     = $BackendUrl"
Info "产物     = $($assets.Name -join ', ')"
Info "模式     = $(if ($DryRun) { 'DryRun（只读）' } elseif ($CheckToken) { 'token 自检（只读）' } elseif ($SkipBuild) { '只发布，不构建' } else { '拉代码 + 构建 + 发布' })"

if (-not $BackendUrl.StartsWith("https://")) { Fail "后台必须是 https:// 地址：$BackendUrl" }

# ---------------------------------------------------------------- token（永不打印明文）
# 只收集候选；实际可用性在 API 函数定义后用只读请求逐个探测（见下方 Resolve token）。
function Get-CnbTokenCandidates([string]$Explicit) {
    $list = @()
    if ($Explicit) { $list += @{ Token = $Explicit; Source = "-Token" } }
    if ($env:CNB_TOKEN) { $list += @{ Token = $env:CNB_TOKEN; Source = "CNB_TOKEN" } }
    # git 凭据与 API 令牌同体系，且本机实测它对发布仓库有效；优先于 ~/.cnb_token。
    $store = Join-Path $HOME ".git-credentials"
    if (Test-Path -LiteralPath $store) {
        $best = $null
        foreach ($line in (Get-Content -LiteralPath $store)) {
            if ($line -match '^https://([^:/@]+):([^@]+)@cnb\.cool(/[^?]*)?$') {
                # 可选组未参与匹配时 $matches 根本没有索引 3（不是空串而是 $null）。
                $pathRaw = if ($matches.Count -gt 3) { [string]$matches[3] } else { "" }
                $path = $pathRaw.Trim('/')
                # path 级条目只对匹配仓库生效；host 级作为兜底。
                if ($path -and $path -ne $Repo -and $path -ne "$Repo.git") { continue }
                $score = if ($path) { 1 } else { 0 }
                if (-not $best -or $score -gt $best.Score) {
                    $best = @{ Token = [Uri]::UnescapeDataString($matches[2]); Score = $score; Source = "~/.git-credentials ($(if ($path) { 'path' } else { 'host' }) 级)" }
                }
            }
        }
        if ($best) { $list += @{ Token = $best.Token; Source = $best.Source } }
    }
    # 短期/别的仓库的令牌会在这里出现；探测阶段会自动跳过 401/403。
    $localToken = Join-Path $HOME ".cnb_token"
    if (Test-Path -LiteralPath $localToken) {
        $value = (Get-Content -LiteralPath $localToken -Raw).Trim()
        if ($value) { $list += @{ Token = $value; Source = "$localToken" } }
    }
    return $list
}
$secret = $null

# ---------------------------------------------------------------- CNB API
function Invoke-CnbApi {
    param(
        [string]$Method,
        [string]$Url,
        [object]$Body,
        [int]$TimeoutSec = 60,
        [string]$Token                      # 探测候选 token 时显式传入，不打印明文
    )
    $headers = @{ "Accept" = "application/json" }
    $authToken = if ($Token) { $Token } else { $secret }
    if ($authToken) { $headers["Authorization"] = "Bearer $authToken" }
    $params = @{ Method = $Method; Uri = $Url; Headers = $headers; TimeoutSec = $TimeoutSec; UseBasicParsing = $true }
    if ($null -ne $Body) {
        $headers["Content-Type"] = "application/json; charset=utf-8"
        # 必须把 body 转成 UTF-8 字节再传，不能直接传字符串。
        # Windows PowerShell 5.1 的 Invoke-WebRequest 在 Content-Type 不带 charset 时
        # 会用 ASCII 编码字符串 body——不可映射的中文字符被替换成 '?'，
        # 服务端收到的就是 {"body":"???"}，页面显示全是问号（不是乱码方块，
        # 那种才是 UTF-8 被当 latin-1 解码）。传 byte[] 则不做任何编码转换。
        $json = ($Body | ConvertTo-Json -Depth 10 -Compress)
        $params["Body"] = [Text.Encoding]::UTF8.GetBytes($json)
    }
    try {
        $resp = Invoke-WebRequest @params
        Log-Line "API   $Method $Url -> HTTP $([int]$resp.StatusCode)"
        return @{ Status = [int]$resp.StatusCode; Text = [string]$resp.Content }
    }
    catch {
        $code = 0
        $text = $_.Exception.Message
        if ($_.Exception.Response) {
            $code = [int]$_.Exception.Response.StatusCode.value__
            try {
                $stream = $_.Exception.Response.GetResponseStream()
                $reader = New-Object IO.StreamReader($stream)
                $text = $reader.ReadToEnd()
                $reader.Dispose()
            } catch { }
        }
        Log-Line "API   $Method $Url -> HTTP $code : $text"
        return @{ Status = $code; Text = $text }
    }
}

function Parse-JsonOrFail([string]$Text, [string]$What) {
    if (-not $Text -or $Text.Trim().Length -eq 0) { Fail "$What 返回空响应" }
    try { return ($Text | ConvertFrom-Json) } catch { Fail "$What 返回的不是 JSON：$($Text.Substring(0, [Math]::Min(300, $Text.Length)))" }
}

function Get-ReleaseByTag([string]$ReleaseTag) {
    $url = "$Api/$Repo/-/releases/tags/$([Uri]::EscapeDataString($ReleaseTag))"
    $result = Invoke-CnbApi "GET" $url
    if ($result.Status -eq 200) { return (Parse-JsonOrFail $result.Text "查询 Release") }
    if ($result.Status -eq 404) { return $null }
    if ($result.Status -eq 401 -or $result.Status -eq 403) {
        Fail "CNB 拒绝令牌（HTTP $($result.Status)）。token 需对 $Repo 有 repo-release:r / repo-release:rw 权限；令牌按仓库授权，换仓库会 403。"
    }
    Fail "查询 Release 失败：$($result.Status) $($result.Text.Substring(0, [Math]::Min(300, $result.Text.Length)))"
}

# 解析创建 Release 用的 target_commitish。
# CNB 只接受**发布仓库自身**的 commit（分支名或完整 SHA），否则报 400 "invalid commit revision"。
# 优先用发布仓库的默认分支名（最稳，不受远端 SHA 变化影响）；拿不到分支时退回 HEAD 提交号。
function Resolve-ReleaseTargetCommitish {
    $branches = Invoke-CnbApi "GET" "$Api/$Repo/-/git/branches"
    if ($branches.Status -eq 200) {
        try {
            $list = $branches.Text | ConvertFrom-Json
            $main = @($list) | Where-Object { $_.name -eq "main" } | Select-Object -First 1
            if ($main) { return "main" }
            $any = @($list) | Select-Object -First 1
            if ($any -and $any.name) { return [string]$any.name }
        } catch { }
    }
    # 兜底：直接问仓库 HEAD。
    $head = Invoke-CnbApi "GET" "$Api/$Repo/-/git/head"
    if ($head.Status -eq 200) {
        try {
            $info = $head.Text | ConvertFrom-Json
            if ($info.name) { return [string]$info.name }
        } catch { }
    }
    Fail "无法确定发布仓库 $Repo 的基准提交（分支列表与 HEAD 都取不到）。该仓库可能还没有任何提交；请先推一个初始提交再发布。"
}

# ---------------------------------------------------------------- 选定可用 token
if (-not $DryRun) {
    try {
        $candidates = @(Get-CnbTokenCandidates $Token)
        if ($candidates.Count -eq 0) {
            Fail "找不到 CNB token：用 -Token、CNB_TOKEN、~/.git-credentials 或 ~/.cnb_token 提供。"
        }
        # 令牌按仓库授权：~/.cnb_token 可能是短期/别的仓库的凭证（401），逐个只读探测并跳过失效者。
        $probeUrl = "$Api/$Repo/-/releases/tags/$([Uri]::EscapeDataString($Tag))"
        foreach ($c in $candidates) {
            $probe = Invoke-CnbApi "GET" $probeUrl -Token $c.Token
            if ($probe.Status -eq 200 -or $probe.Status -eq 404) {
                $secret = $c.Token
                Info "token 来源 = $($c.Source)（探测 HTTP $($probe.Status)）"
                Log-Line "TOKEN  $($c.Source) -> 可用（HTTP $($probe.Status)）"
                break
            }
            $excerpt = $probe.Text.Substring(0, [Math]::Min(120, $probe.Text.Length))
            Log-Line "TOKEN  $($c.Source) -> 跳过（HTTP $($probe.Status)：$excerpt）"
        }
        if (-not $secret) {
            Fail "所有 CNB token 候选均不可用。请在 cnb.cool 生成对 $Repo 有 repo-release:r/rw 权限的 API 令牌，再用 -Token 或 CNB_TOKEN 提供；详情见 $LogPath。"
        }
    }
    catch {
        Fail "token 探测阶段异常：$($_.Exception.Message)"
    }
    if ($CheckToken) {
        Good "token 自检完成；未发布、未改动文件。"
        Log-Line "===== publish 运行结束 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ====="
        Write-Host "[publish] 完整日志：$LogPath" -ForegroundColor Yellow
        exit 0
    }
}

# ---------------------------------------------------------------- DryRun
if ($DryRun) {
    Info "DryRun：将 fetch github/$Branch 并以 detached HEAD 检出构建（本次不执行）"
    Info "DryRun：将用 build-exe.ps1 -Target both 打 zip + portable exe（本次不执行）"
    Info "DryRun：将创建/复用 Release $Tag，并上传附件 $($assets.Name -join ', ')"
    Info "DryRun：API = $Api/$Repo/-/releases"
    foreach ($a in $assets) {
        Info "DryRun：产物$(if (Test-Path -LiteralPath $a.Path) { '已存在' } else { '不存在（需先构建）' })：$($a.Path)"
    }
    Good "DryRun 结束，未修改任何文件、未发起网络请求。"
    Log-Line "===== publish 运行结束 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ====="
    Write-Host "[publish] 完整日志：$LogPath" -ForegroundColor Yellow
    exit 0
}

# ---------------------------------------------------------------- 1. 同步最新生产代码
# 主干源是 github；origin 只是 CNB 镜像，可能落后几十个提交，还可能带镜像侧独有
# 提交而与本地分叉（2026-12-08 实测：本地 main 与 github/main 一致，却与
# origin/main 呈 ahead 30 / behind 1，--ff-only 必然失败）。
# 因此发布基线取 github/$Branch，并检出 FETCH_HEAD 的 detached HEAD 来构建：
#   * 不改动本地分支指针，分叉不再阻塞发布；
#   * 构建用的确实是远程主干最新代码，而不是可能落后的本地工作区。
# finally 会切回原分支，脚本结束后工作区状态与运行前一致。
$sourceRemote = "github"
$originalBranch = (git -C $repoRoot rev-parse --abbrev-ref HEAD).Trim()
$headDetached = $false
$stashed = $false
$cfgChanged = $false
$configBackup = $null

try {
    if (-not $NoFetch) {
        $dirty = (git -C $repoRoot status --porcelain)
        if ($dirty -and $NoStash) {
            Fail "工作区有未提交改动，且指定了 -NoStash。先提交/stash，或去掉 -NoStash 让脚本自动保存。"
        }
        if ($dirty) {
            $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
            Info "工作区不干净，自动 stash：$dirty"
            $rc = Invoke-LoggedNative git @('-C', $repoRoot, 'stash', 'push', '-u', '-m', "publish-green-release auto-stash $stamp")
            if ($rc -ne 0) { Fail "git stash 失败（exit $rc）" }
            $stashed = $true
        }
        Info "fetch $sourceRemote/$Branch ..."
        $rc = Invoke-LoggedNative git @('-C', $repoRoot, 'fetch', $sourceRemote, $Branch)
        if ($rc -ne 0) { Fail "git fetch $sourceRemote $Branch 失败（exit $rc）" }
        # 以远程主干为基线：detached HEAD 不碰本地分支，也没有 ff-only 的分叉前提。
        $rc = Invoke-LoggedNative git @('-C', $repoRoot, 'checkout', '--detach', 'FETCH_HEAD')
        if ($rc -ne 0) { Fail "git checkout --detach FETCH_HEAD 失败（exit $rc）" }
        $headDetached = $true
        $head = (git -C $repoRoot rev-parse --short HEAD).Trim()
        Good "已检出 $sourceRemote/$Branch @ $head（detached HEAD；原分支 $originalBranch 不变）"
    }

    # 切分支后版本可能变了（例如当前分支 1.5.3、origin/main 已到 1.5.4）：
    # 一律以同步后的代码为准重算 Version / Tag / 产物名，不能拿旧版本号去发新版。
    $versionNow = Read-ProjectVersion
    if ($versionExplicit -and $versionNow -ne $Version) {
        Fail "你指定了 -Version $Version，但同步后的 $Branch 代码版本是 $versionNow。去掉 -Version 让脚本用最新代码版本。"
    }
    if ($versionNow -ne $Version) {
        Warn "代码同步后版本从 $Version 变为 $versionNow，按最新代码更新 Tag 与产物名"
        $Version = $versionNow
        $versionBase = "Octop-desktop-windows-amd64-$Version"
        $assets = @(
            @{ Name = "$versionBase.zip"; Path = (Join-Path $releaseDir "$versionBase.zip"); Min = 50MB; Kind = "zip 绿色包" },
            @{ Name = "$versionBase.exe"; Path = (Join-Path $releaseDir "$versionBase.exe"); Min = 50MB; Kind = "portable exe" }
        )
        if (-not $tagExplicit) { $Tag = "v$Version" }
        Info "更新后：版本=$Version，Tag=$Tag，产物=$($assets.Name -join ', ')"
    }

    # ---------------------------------------------------------------- 1.5 版本号预检
    # 在耗时构建之前先确认这个 Tag 是不是已经被发过。
    #
    # 最容易踩的坑：代码变了但 pyproject.toml 的 version 没 bump。此时 Tag 沿用
    # 旧版本，脚本会复用旧 Release、沿用旧附件名——同名同内容就跳过上传，
    # 用户下载到的还是上一次的旧代码，而且全程没有任何报错。
    # 与其等 8 分钟构建完才发现发不出去，不如在这里就停住。
    #
    # 两个例外，都不是「忘了 bump」：
    #   -Overwrite  显式要求覆盖同一 tag 下的附件
    #   -SkipBuild  补传漏掉的附件（复用本地已构建的产物）
    # 这两种情况交给后面的上传阶段按 SHA256 逐个附件比对。
    if (-not $Overwrite -and -not $SkipBuild) {
        $existingRelease = Get-ReleaseByTag $Tag
        if ($null -ne $existingRelease) {
            $remoteAssets = @($existingRelease.assets | Where-Object { $_.name })
            if ($remoteAssets.Count -gt 0) {
                $remoteNames = ($remoteAssets | ForEach-Object { $_.name }) -join ', '
                Fail ("Release $Tag 已存在且带附件：$remoteNames`n" +
                      "这个 Tag 之前发布过。若本次代码有改动，必须先 bump pyproject.toml 的 version " +
                      "（否则会复用旧附件名，用户拿到的是旧代码）。`n" +
                      "若本次就是要重发同一版本，加 -Overwrite 覆盖附件。`n" +
                      "若只是补传漏掉的附件，用 -SkipBuild 复用本地已构建的产物。")
            }
            Warn "Release $Tag 已存在但没有附件，继续上传。"
        }
    }

    # ---------------------------------------------------------------- 2. 构建 zip + portable exe
    if (-not $SkipBuild) {
        # 打包脚本的位置随分支而变（main 在根目录、develop 在 scripts\），
        # 所以到这里——切分支已经完成——才解析路径。
        $builder = Resolve-Builder
        Info "打包脚本 = $builder"
        if (-not (Test-Path -LiteralPath $builderCfg)) { Fail "找不到 electron-builder 配置：$builderCfg" }

        # 1.6 分发基线预检：解析 / 兜底 tag 存在性 / 版本锁对齐（见函数注释）
        $distributionTags = @(Assert-DistributionBaseline $builder)

        # 新版 build-exe.ps1 用 -Target both 经 OCTOP_WIN_TARGETS 一次产出 zip + exe，
        # 不再改文件。旧分支两边缺任一边就退回「临时改配置」——只支持一半会静默
        # 只出 zip，所以这里必须同时检测脚本与配置，不能只看其中一个。
        $supportsTargetParam = [bool](Select-String -LiteralPath $builder -Pattern 'OCTOP_WIN_TARGETS' -Quiet)
        $supportsTargetCfg   = [bool](Select-String -LiteralPath $builderCfg -Pattern 'OCTOP_WIN_TARGETS' -Quiet)
        $buildArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $builder, '-Mirror')
        if ($supportsTargetParam -and $supportsTargetCfg) {
            $buildArgs += @('-Target', 'both')
            Info "新版打包链：build-exe.ps1 -Target both（zip + exe，不改写 electron-builder 配置）"
        }
        else {
            Fail "打包脚本或 electron-builder 配置不支持 OCTOP_WIN_TARGETS，无法一键产出双产物；请先把 develop 的打包链合过来。"
        }
        Info "调用 build-exe.ps1 打 zip + portable exe（可能几分钟）..."
        # build-exe.ps1 没有 -BackendUrl 参数：后台地址由 electron.vite.config.ts
        # 从 OCTOP_DESKTOP_BACKEND_URL 烘焙进 out/main/index.js，所以用环境变量传。
        $savedBackend = $env:OCTOP_DESKTOP_BACKEND_URL
        $rc = -1
        try {
            $env:OCTOP_DESKTOP_BACKEND_URL = $BackendUrl
            # 这里必须传整个数组变量。写成 @buildArgs 是 splatting，只会把第一个
            # 元素 -NoProfile 绑给 $ArgList，其余参数全丢——powershell 会以交互
            # 模式启动并永久等待 stdin，看起来像"构建很慢"（2026-12-08 实测卡死
            # 12 分钟，CPU 0.64s、无子进程、日志无输出）。
            $rc = Invoke-LoggedNative powershell $buildArgs
        }
        finally {
            if ($null -eq $savedBackend) {
                [Environment]::SetEnvironmentVariable('OCTOP_DESKTOP_BACKEND_URL', $null)
            } else {
                $env:OCTOP_DESKTOP_BACKEND_URL = $savedBackend
            }
        }
        if ($rc -ne 0) { Fail "build-exe.ps1 失败（exit $rc），完整构建输出见 $LogPath" }
        # 旧分支才需要还原；新分支压根没碰配置文件。还原后立即落盘，后续失败不留脏配置。
        if ($cfgChanged -and $configBackup) {
            Write-Utf8NoBom $builderCfg $configBackup
            $cfgChanged = $false
        }
        Good "portable exe 构建完成"
    }

    # ---------------------------------------------------------------- 3. 验收产物
    # 两个产物都要验收，缺一个就不发布——避免只发了 zip 没发 exe（或反之）。
    foreach ($a in $assets) {
        if (-not (Test-Path -LiteralPath $a.Path)) { Fail "找不到产物：$($a.Path)" }
        $a.Item = Get-Item -LiteralPath $a.Path
        if ($a.Item.Length -lt $a.Min) {
            Fail "$($a.Kind) 体积异常（$([math]::Round($a.Item.Length / 1MB, 1)) MB）：$($a.Path)"
        }
        $a.Hash = (Get-FileHash -LiteralPath $a.Path -Algorithm SHA256).Hash.ToLowerInvariant()
        Good "产物验收通过：$($a.Name)（$([math]::Round($a.Item.Length / 1MB, 1)) MB，SHA256 $($a.Hash)）"
    }
    # exe 额外验 PE 头，挡住半截下载/中断产生的坏文件。
    $exeAsset = $assets | Where-Object { $_.Name -like '*.exe' } | Select-Object -First 1
    $stream = [IO.File]::OpenRead($exeAsset.Path)
    try {
        $magic = New-Object byte[] 2
        [void]$stream.Read($magic, 0, 2)
    } finally { $stream.Dispose() }
    if ($magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) { Fail "不是 PE 可执行文件（MZ 头缺失）：$($exeAsset.Path)" }
    if (Test-Path -LiteralPath $mainBundle) {
        $bundleText = Get-Content -LiteralPath $mainBundle -Raw
        if ($bundleText.IndexOf($BackendUrl) -lt 0) {
            Fail "真实后台未烘焙进 main bundle：$BackendUrl。检查 OCTOP_DESKTOP_BACKEND_URL 是否被覆盖。"
        }
        Good "后台地址已烘焙：$BackendUrl"
        # 预检查的是「工作区里的配置」，这里查「真的进包的那份」——两者不一致
        # 只能是 out\main 用了旧构建残留，或者 vite 没被重新编译。
        foreach ($t in $distributionTags) {
            if ($bundleText.IndexOf("releases/download/$t/") -lt 0) {
                Fail "产物里的分发坐标不含 $t：out\main 可能是旧构建残留，或 electron.vite.config.ts 没被重新编译。"
            }
        }
        if ($distributionTags.Count -gt 0) { Good "分发坐标已烘焙：$($distributionTags -join ', ')" }
    }

    # ---------------------------------------------------------------- 4. 发布到 CNB Release
    if ($BodyFile) {
        if (-not (Test-Path -LiteralPath $BodyFile)) { Fail "找不到 Release 说明文件：$BodyFile" }
        $body = (Get-Content -LiteralPath $BodyFile -Raw) -replace "`r", ""
    } else {
        $rows = ($assets | ForEach-Object { "| ``$($_.Name)`` | $($_.Kind) | $([math]::Round($_.Item.Length / 1MB, 1)) MB | `n$($_.Hash) |" }) -join "`n"
        # 这里不写后台地址：Release 是公开页面，任何人都能匿名下载，
        # 后台 URL 属于内部信息，不该出现在上面。后台地址只用于构建时烘焙
        # 进 main bundle 与产物校验（见上面两处），不进说明文字。
        $body = @"
## Octop Windows 绿色版 $Version

两种形态任选：zip 解压即用，exe 双击自解压到临时目录运行。都无需安装。

| 文件 | 说明 | 大小 | SHA256 |
| --- | --- | --- | --- |
$rows

- 构建基线：$sourceRemote/$Branch @ $(if ($NoFetch) { '当前工作区' } else { (git -C $repoRoot rev-parse --short HEAD).Trim() })
"@
    }

    $release = Get-ReleaseByTag $Tag
    if ($null -eq $release) {
        $payload = @{ tag_name = $Tag; name = $Tag; body = $body; make_latest = "true" }
        # CNB 强制要求 target_commitish 指向**发布仓库内**真实存在的 commit（否则报
        # 400 "invalid commit revision"）。发布仓库与代码仓库是两个不同的仓库，
        # 本地代码仓库的提交号在发布仓库里不存在，因此这里取发布仓库自己的 HEAD 分支。
        $headRef = Resolve-ReleaseTargetCommitish
        $payload["target_commitish"] = $headRef
        Info "target_commitish = $headRef（发布仓库 $Repo 的基准）"
        $created = Invoke-CnbApi "POST" "$Api/$Repo/-/releases" $payload
        if ($created.Status -ne 201 -and $created.Status -ne 200) {
            Fail "创建 Release 失败（HTTP $($created.Status)）：$($created.Text.Substring(0, [Math]::Min(500, $created.Text.Length)))"
        }
        $release = Parse-JsonOrFail $created.Text "创建 Release"
        Good "Release 已创建：$Tag（id=$($release.id)）"
    } else {
        $releaseId = $release.id
        if ($BodyFile) {
            $patchedBody = Invoke-CnbApi "PATCH" "$Api/$Repo/-/releases/$releaseId" @{ body = $body }
            if ($patchedBody.Status -ne 200) { Warn "更新 Release 说明失败（HTTP $($patchedBody.Status)），继续上传附件。" }
        }
        Info "复用已有 Release：$Tag（id=$releaseId）"
        $release = Get-ReleaseByTag $Tag
    }

    $releaseId = $release.id
    $existing = @{}
    foreach ($x in @($release.assets)) { if ($x.name) { $existing[$x.name] = $x } }

    # 逐个上传两个附件。注意：这里不能用 exit 0 跳过已存在附件——那会让后续
    # 附件根本不上传；用 continue 才只跳过当前这一个。
    foreach ($a in $assets) {
        $aName = $a.Name
        $aItem = $a.Item
        if ($existing.ContainsKey($aName)) {
            # 用 SHA256 而不是文件大小判断「是不是同一个东西」。
            # 只比大小会把「代码变了但恰好字节数相同」的旧包当成同一个而跳过上传，
            # 用户下载到的还是旧代码；反之大小不同就报错，又会挡住「确实换了内容」
            # 的正常重发。CNB 的附件接口返回 hash_algo / hash_value（sha256），
            # 可以直接跟本地算出的摘要精确比对。
            $remoteHash = $existing[$aName].hash_value
            if (-not $remoteHash) {
                $remoteHash = $existing[$aName].digest
            }
            $localHash = $a.Hash
            if ($remoteHash) {
                $remoteHashNorm = ([string]$remoteHash).ToLowerInvariant().Trim()
                # 远端可能是 "sha256:xxx" 形式，去掉前缀再比。
                if ($remoteHashNorm -like "sha256:*") { $remoteHashNorm = $remoteHashNorm.Substring(7) }
                if ($remoteHashNorm -eq $localHash -and -not $Overwrite) {
                    Good "附件已存在且内容一致（SHA256 $localHash），跳过：$aName（要重传加 -Overwrite）"
                    continue
                }
                if ($remoteHashNorm -ne $localHash -and -not $Overwrite) {
                    # 同名但内容不同：多半是版本号没 bump。这是最容易踩的坑——
                    # 脚本会复用旧 Release、旧附件名，用户拿到的还是旧代码。
                    Fail ("同名附件内容不同：$aName`n" +
                          "  远端 SHA256 = $remoteHashNorm`n" +
                          "  本地 SHA256 = $localHash`n" +
                          "这通常说明版本号没变但代码变了。请先 bump pyproject.toml 的 version 再发；" +
                          "若确认要覆盖同一个 tag 下的附件，加 -Overwrite。")
                }
            }
            else {
                # 拿不到远端摘要时退回大小判断（老接口可能不返回 hash 字段）。
                $remoteSize = $existing[$aName].size
                if ($remoteSize -eq $aItem.Length -and -not $Overwrite) {
                    Good "附件已存在且大小一致，跳过：$aName（要重传加 -Overwrite）"
                    continue
                }
                if (-not $Overwrite) {
                    Fail "同名附件已存在（远端 $remoteSize / 本地 $($aItem.Length) 字节）。确认替换就加 -Overwrite。"
                }
            }
        }

        $uploadReq = Invoke-CnbApi "POST" "$Api/$Repo/-/releases/$releaseId/asset-upload-url" @{
            asset_name = $aName; size = $aItem.Length; overwrite = [bool]$Overwrite; ttl = $Ttl
        }
        if ($uploadReq.Status -ne 201 -and $uploadReq.Status -ne 200) {
            Fail "获取上传地址失败（HTTP $($uploadReq.Status)）：$($uploadReq.Text.Substring(0, [Math]::Min(500, $uploadReq.Text.Length)))"
        }
        $upload = Parse-JsonOrFail $uploadReq.Text "获取上传地址"
        $uploadUrl = $upload.upload_url
        $verifyUrl = $upload.verify_url
        if (-not $uploadUrl -or -not $verifyUrl) { Fail "上传地址响应缺少 upload_url / verify_url" }

        # 预签名上传 token 是一次性的：一旦某次 PUT 被拒就不能复用，必须重新申请。
        # 偶发 400（服务端/网络瞬时问题）靠这里自动重取地址重试一次，避免整包白传。
        $maxAttempts = 2
        for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
            # 必须用 FileInfo.FullName：Join-Path 返回的字符串取 .FullName 恒为 $null，
            # -InFile $null 会发空 body 的 PUT，服务端随即回 400「大小不符」。
            $uploadFile = $aItem.FullName
            if (-not (Test-Path -LiteralPath $uploadFile)) { Fail "上传文件不存在：$uploadFile" }
            if ((Get-Item -LiteralPath $uploadFile).Length -ne $aItem.Length) {
                Fail "上传文件大小与已声明的 $($aItem.Length) 字节不一致：$uploadFile"
            }
            Info "PUT 上传 $aName（$([math]::Round($aItem.Length / 1MB, 1)) MB，第 $attempt/$maxAttempts 次）..."
            Log-Line "PUT   文件 = $uploadFile（$($aItem.Length) 字节）"
            try {
                # 预签名地址不带鉴权头；-InFile 流式上传，避免整包进内存。
                Invoke-WebRequest -Method Put -Uri $uploadUrl -InFile $uploadFile -TimeoutSec 900 -UseBasicParsing | Out-Null
                Log-Line "PUT   $aName 上传成功（第 $attempt 次）"
                break
            }
            catch {
                $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode.value__ } else { 0 }
                $errBody = ""
                if ($_.Exception.Response) {
                    try {
                        $stream = $_.Exception.Response.GetResponseStream()
                        $reader = New-Object IO.StreamReader($stream)
                        $errBody = $reader.ReadToEnd()
                        $reader.Dispose()
                    } catch { }
                }
                Warn "PUT 第 $attempt 次失败：HTTP $code $errBody"
                if ($attempt -ge $maxAttempts) { Fail "PUT 上传失败（HTTP $code）：$errBody" }
                $uploadReq = Invoke-CnbApi "POST" "$Api/$Repo/-/releases/$releaseId/asset-upload-url" @{
                    asset_name = $aName; size = $aItem.Length; overwrite = $true; ttl = $Ttl
                }
                if ($uploadReq.Status -ne 201 -and $uploadReq.Status -ne 200) {
                    Fail "重新获取上传地址失败（HTTP $($uploadReq.Status)）：$($uploadReq.Text)"
                }
                $upload = Parse-JsonOrFail $uploadReq.Text "重新获取上传地址"
                $uploadUrl = $upload.upload_url
                $verifyUrl = $upload.verify_url
                if (-not $uploadUrl -or -not $verifyUrl) { Fail "上传地址响应缺少 upload_url / verify_url" }
            }
        }
        $confirm = Invoke-CnbApi "POST" $verifyUrl   # verify_url 必须带 Authorization，否则 401
        if ($confirm.Status -ne 200) { Fail "确认上传失败（HTTP $($confirm.Status)）：$($confirm.Text.Substring(0, [Math]::Min(500, $confirm.Text.Length)))" }
        Good "附件发布成功：$aName"
    }

    # $Repo 形如 mengxa.com/ZHIYINGJIANG；页面路径是 /<org>/-/repos/<name>/...（注意与 API 路径形状相反）。
    # 这里只是打印用，任何意外都不该把已经成功的发布判成失败。
    $page = $null
    try {
        $parts = $Repo.Split('/', 2)
        if ($parts.Count -eq 2) { $page = "https://cnb.cool/$($parts[0])/-/repos/$($parts[1])/-/releases/tag/$Tag" }
    } catch { }
    Good "发布完成：$($assets.Name -join ', ') → $Tag"
    if ($page) { Info "Release 页面：$page" }
    foreach ($a in $assets) { Info "SHA256 $($a.Name)：$($a.Hash)" }
}
catch {
    # Fail() 抛出的异常已写日志；这里兜住未预期异常（如 $_.Trim 空引用），
    # 否则 finally 会静默清理，终端之外看不到任何错误痕迹。
    Log-Line "ERROR 发布流程异常：$($_.Exception.Message)"
    throw
}
finally {
    # 顺序有讲究：先还原配置，再切回原分支，最后恢复 stash。
    if ($cfgChanged -and $configBackup) {
        Write-Utf8NoBom $builderCfg $configBackup
        Warn "已还原 electron-builder.config.ts"
    }
    # 原分支可能就等于 $Branch（本次失败场景：已在 main 上发布 main）；
    # 只要检出过 detached HEAD，就必须无条件切回，否则脚本结束会停在游离 HEAD。
    if ($headDetached -and $originalBranch -and $originalBranch -ne 'HEAD') {
        $rc = Invoke-LoggedNative git @('-C', $repoRoot, 'checkout', $originalBranch)
        if ($rc -ne 0) { Warn "切回原分支 $originalBranch 失败（exit $rc），请人工处理。" }
    }
    if (-not $NoFetch) {
        if ($stashed) {
            # 构建常耗时十几分钟，期间并行会话可能在同一工作区继续编辑。
            # 此时工作区是 dirty 的，stash pop 必然冲突 abort——但发布早已完成，
            # 这条 WARN 只会让人误以为脚本失败。工作区脏就直接跳过 pop：改动
            # 原封不动留在 stash 里（不会丢），交给人工核对合并；工作区干净才恢复。
            $dirtyAfter = (git -C $repoRoot status --porcelain)
            if ($dirtyAfter) {
                Info "工作区有改动，跳过 stash pop（避免与并行改动冲突）；stash 保留，请人工核对：$dirtyAfter"
            }
            else {
                $rc = Invoke-LoggedNative git @('-C', $repoRoot, 'stash', 'pop')
                if ($rc -ne 0) { Warn "stash pop 失败（exit $rc），改动仍在 stash 里，请人工处理。" }
            }
        }
    }
    Log-Line "===== publish 运行结束 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ====="
    Write-Host "[publish] 完整日志：$LogPath" -ForegroundColor Yellow
}
