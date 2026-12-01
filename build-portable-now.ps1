# One-shot portable build, avoiding Remove-Item (blocked by the agent shell guard).
# The electron-vite shell output was already rebuilt by build-exe.ps1.
$ErrorActionPreference = "Continue"
$shellDir = "D:\Octop-electron-quality-review\desktop\src"
$node = "C:\Users\huawei\.workbuddy\binaries\node\versions\22.22.2-6\node.exe"
$ebCli = Join-Path $shellDir "node_modules\electron-builder\cli.js"

$env:OCTOP_VERSION = "1.5.3"
$env:OCTOP_PLATFORM = "windows-amd64"
$env:CSC_LINK = ""
$env:CSC_KEY_PASSWORD = ""
$env:WIN_CSC_LINK = ""
$env:WIN_CSC_KEY_PASSWORD = ""
$env:NODE_OPTIONS = ""
$env:http_proxy = ""
$env:https_proxy = ""
$env:HTTP_PROXY = ""
$env:HTTPS_PROXY = ""
$env:ALL_PROXY = ""
$env:all_proxy = ""
$env:OCTOP_ELECTRON_DIST = Join-Path $shellDir "node_modules\electron\dist"
$env:ELECTRON_RUN_AS_NODE = ""

Push-Location $shellDir
try {
    & $node $ebCli --config electron-builder.config.ts --win --x64 --publish never 2>&1 | Select-Object -Last 40
    Write-Output "EB_EXIT=$LASTEXITCODE"
}
finally { Pop-Location }
