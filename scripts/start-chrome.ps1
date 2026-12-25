<#
.SYNOPSIS
  Starts a dedicated Chrome for aistudio-mcp with remote debugging enabled.

.DESCRIPTION
  Uses the project-local profile (.chrome-profile) so Google sign-in persists
  while your normal browser profile stays untouched. After starting it, set
  AISTUDIO_CDP_URL=http://127.0.0.1:<Port> in .env so aistudio-mcp attaches to
  this Chrome instead of launching its own.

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
