<#
.SYNOPSIS
  为 aistudio-mcp 启动一个启用了远程调试的专用 Chrome。

.DESCRIPTION
  使用项目本地的配置文件目录（.chrome-profile），使 Google 登录状态得以保留，
  同时不影响你正常的浏览器配置文件。启动后，请在 .env 中设置
  AISTUDIO_CDP_URL=http://127.0.0.1:<Port>，让 aistudio-mcp 附加到
  这个 Chrome，而不是自行启动一个。

.EXAMPLE
  npm run start-chrome
  npm run explore -- pages
#>
param(
  [int]$Port = 9333,
  [string]$Url = "https://aistudio.google.com/",
  [switch]$Headless
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$profileDir = Join-Path $projectRoot ".chrome-profile"
$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$chrome = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $chrome) {
  throw "Chrome not found. Install Google Chrome or start it yourself with --remote-debugging-port."
}

New-Item -ItemType Directory -Force -Path $profileDir | Out-Null
$chromeArgs = @(
  "--remote-debugging-port=$Port",
  "--user-data-dir=$profileDir",
  "--no-first-run",
  "--no-default-browser-check"
)
if ($Headless) { $chromeArgs += "--headless=new" }
$chromeArgs += $Url

Start-Process -FilePath $chrome -ArgumentList $chromeArgs | Out-Null
Write-Host "Dedicated Chrome started on debugging port $Port."
Write-Host "Profile: $profileDir"
Write-Host "Tip: put this line in .env so aistudio-mcp attaches to it:"
Write-Host "  AISTUDIO_CDP_URL=http://127.0.0.1:$Port"
