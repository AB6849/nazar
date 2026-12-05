# Nazar: turn this Windows laptop into an always-on home server.
# Only changes what happens while PLUGGED IN. On battery, the laptop behaves as before.
# Undo everything with undo.cmd.

# Re-run as administrator if needed (lid and update settings need it).
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  exit
}

$ErrorActionPreference = 'Continue'
function Ok($t)   { Write-Host "  [ok]   $t" -ForegroundColor Green }
function Todo($t) { Write-Host "  [todo] $t" -ForegroundColor Yellow }

Write-Host ""
Write-Host "Nazar always-on setup" -ForegroundColor Cyan
Write-Host ""

# 1. Never sleep or hibernate on the charger; screen off after 2 min; keep running with the lid shut.
powercfg /change standby-timeout-ac 0   | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
powercfg /change monitor-timeout-ac 2   | Out-Null
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0 | Out-Null
powercfg /setactive SCHEME_CURRENT | Out-Null
Ok "Plugged in: never sleeps, keeps running with the lid closed, screen turns off after 2 min"

# 2. Don't let Windows switch off the Wi-Fi card to save power.
$wifi = Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' }
$done = $false
foreach ($a in $wifi) {
  try { Set-NetAdapterPowerManagement -Name $a.Name -AllowComputerToTurnOffDevice Disabled -ErrorAction Stop; $done = $true } catch {}
}
if ($done) { Ok "Network card stays on" } else { Todo "Device Manager > Network adapters > your Wi-Fi > Power Management: untick 'Allow the computer to turn off this device'" }

# 3. Windows Update: restart only between midnight and 6 am (the longest window Windows allows),
#    and never restart on its own while someone is signed in.
$wu = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
New-Item -Path $wu -Force | Out-Null
Set-ItemProperty -Path $wu -Name ActiveHoursStart -Value 6 -Type DWord
Set-ItemProperty -Path $wu -Name ActiveHoursEnd -Value 0 -Type DWord
Set-ItemProperty -Path $wu -Name SmartActiveHoursState -Value 0 -Type DWord
$au = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU'
New-Item -Path $au -Force | Out-Null
Set-ItemProperty -Path $au -Name NoAutoRebootWithLoggedOnUsers -Value 1 -Type DWord
Ok "Windows Update won't restart on its own while you're signed in"

# 4. Start Chrome when Windows starts, so Nazar comes back after any restart.
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
            "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
            "$env:LocalAppData\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($chrome) {
  $startup = [Environment]::GetFolderPath('Startup')
  $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup 'Chrome (Nazar).lnk'))
  $lnk.TargetPath = $chrome
  $lnk.Arguments = '--restore-last-session'
  $lnk.Save()
  Ok "Chrome opens automatically when you sign in"
} else {
  Todo "Install Google Chrome, then run this again"
}

# 5. Automatic Nazar updates from your team relay (so you never have to come back to this laptop).
Write-Host ""
Write-Host "Automatic updates" -ForegroundColor Cyan
Write-Host "  New versions of Nazar can install themselves from your team relay. Press Enter to skip."
$relay = (Read-Host "  Relay address (https://nazar-relay....workers.dev)").Trim().TrimEnd('/')
if ($relay) {
  $code = (Read-Host "  Team code (nzr_...)").Trim()
  $default = Join-Path $PSScriptRoot 'extension - load this folder in Chrome'
  Write-Host "  Which folder does Chrome load Nazar from? (chrome://extensions > Nazar > Details > Source)"
  $dir = (Read-Host "  Folder [Enter for $default]").Trim().Trim('"')
  if (-not $dir) { $dir = $default }
  if (-not (Test-Path (Join-Path $dir 'manifest.json'))) {
    Todo "No manifest.json in $dir. Run setup.cmd again with the folder Chrome shows under Nazar > Details > Source."
  } else {
    $cfgPath = Join-Path $PSScriptRoot 'update-config.json'
    @{ relay = $relay; code = $code; extensionDir = $dir } | ConvertTo-Json | Set-Content $cfgPath
    # Only you (and admins) can read the team code.
    icacls $cfgPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" /grant:r "Administrators:F" | Out-Null
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'update.ps1')`""
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours 1)
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'Nazar update' -Action $action -Trigger $trigger -Settings $settings -User $env:USERNAME -Force | Out-Null
    Ok "Nazar updates itself every hour from your team relay (log: update.log)"
    # Update right away, so this laptop doesn't wait for the first hourly check.
    & (Join-Path $PSScriptRoot 'update.ps1')
    $now = (Get-Content (Join-Path $dir 'manifest.json') -Raw | ConvertFrom-Json).version
    Ok "Nazar in that folder is now version $now"
    Todo "Open chrome://extensions and click the reload arrow on Nazar once (later versions reload by themselves)"
  }
}

Write-Host ""
Write-Host "Still to do by hand (2 minutes):" -ForegroundColor Cyan
Todo "Chrome > Settings > System: turn ON 'Continue running background apps when Chrome is closed'"
Todo "Chrome > Settings > On start-up: choose 'Continue where you left off'"
Todo "Battery: set a charge limit (60-80%) in your laptop maker's app: Lenovo Vantage 'Conservation mode', ASUS 'Battery care', Dell 'Primarily AC use', HP 'Battery health manager'"
Todo "After a Windows restart, someone has to sign in once. If Telegram goes quiet, that's usually why."
Write-Host ""
Write-Host "Done. Plug in, close the lid, and leave it on home Wi-Fi." -ForegroundColor Green
Write-Host ""
Read-Host "Press Enter to close"
