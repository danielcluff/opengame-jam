# Opens the game from the Mac in a separate browser profile with WebGPU allowed, and sends what Windows knows
# (graphics cards, drivers, driver resets, the browser's own log) to the same startup log.
#   powershell -ExecutionPolicy Bypass -File run.ps1            first-visit load (empty browser caches)
#   powershell -ExecutionPolicy Bypass -File run.ps1 -Warm      second visit (keeps the caches of the last run)
# Only touches its own folder: %LOCALAPPDATA%\ForcedUplinkDiag
param(
  [string]$Server = 'http://MAC:4180',
  [ValidateSet('chrome', 'edge')][string]$Browser = 'chrome',
  [string]$Query = '',
  [int]$Seconds = 90,
  [switch]$Warm
)
$ErrorActionPreference = 'Stop'
$started = Get-Date

if ($Browser -eq 'edge') { $tail = 'Microsoft\Edge\Application\msedge.exe' } else { $tail = 'Google\Chrome\Application\chrome.exe' }
$exe = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) | Where-Object { $_ } |
  ForEach-Object { Join-Path $_ $tail } | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { throw "$Browser not found. Try -Browser edge." }

$folder = Join-Path $env:LOCALAPPDATA 'ForcedUplinkDiag'
$userData = Join-Path $folder $Browser
$browserLog = Join-Path $folder "$Browser.log"

# A window left from the last run would swallow the new flags. Only windows using our own profile are closed.
$name = Split-Path $exe -Leaf
Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($userData) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
if (-not $Warm -and (Test-Path $userData)) { Remove-Item $userData -Recurse -Force }
if (Test-Path $browserLog) { Remove-Item $browserLog -Force }
New-Item -ItemType Directory -Force $userData | Out-Null

if ($Warm) { $kind = 'warm' } else { $kind = 'cold' }
$session = '{0}-pc-{1}-{2}' -f $started.ToString('yyyy-MM-dd-HH-mm-ss'), $Browser, $kind

function Send-Event($data) {
  $json = ($data | ConvertTo-Json -Compress -Depth 6)
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  Invoke-RestMethod -Method Post -Uri "$Server/__diag/session/$session/log" -Body $bytes -ContentType 'text/plain' | Out-Null
}

$cards = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  @{ name = $_.Name; driver = $_.DriverVersion; driverDate = "$($_.DriverDate)"; mode = $_.VideoModeDescription } })
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
Send-Event @{ type = 'machine'; cards = $cards; os = "$($os.Caption) $($os.Version)"; cpu = $cpu.Name
  memoryGB = [math]::Round($os.TotalVisibleMemorySize / 1MB); browser = (Get-Item $exe).VersionInfo.ProductVersion; run = $kind }

$url = "$Server/?session=$session"
if ($Query) { $url += "&$($Query.TrimStart('?', '&'))" }
$flags = @(
  "--user-data-dir=`"$userData`"", '--no-first-run', '--no-default-browser-check', '--new-window',
  "--unsafely-treat-insecure-origin-as-secure=$Server",   # WebGPU over plain http, this profile only
  '--remote-debugging-port=9333',                          # this PC only: DevTools for the page
  '--enable-logging', "--log-file=`"$browserLog`"", "`"$url`"")
Start-Process -FilePath $exe -ArgumentList $flags
Write-Host "Session: $session"
Write-Host "Watching for $Seconds s. Play as usual; the window stays open afterwards."
Start-Sleep -Seconds $Seconds

# Windows logs a driver reset (the screen or canvas goes black) as Display event 4101
$resets = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $started } -ErrorAction SilentlyContinue |
  Where-Object { $_.ProviderName -match '^(Display|nvlddmkm|amdkmdag|amdwddmg|igfx)' } | Select-Object -First 10)
foreach ($r in $resets) { Send-Event @{ type = 'gpu-reset'; id = $r.Id; provider = $r.ProviderName; time = "$($r.TimeCreated)"; message = "$($r.Message)" } }
if (Test-Path $browserLog) {
  $lines = @(Get-Content $browserLog -Tail 4000 -ErrorAction SilentlyContinue | Where-Object { $_ -match 'gpu|dawn|d3d|dxgi|ERROR|FATAL' } | Select-Object -Last 60 | ForEach-Object { "$_" })
  if ($lines.Count) { Send-Event @{ type = 'browser-log'; lines = $lines } }
}
Invoke-RestMethod "$Server/__diag/session/$session"
