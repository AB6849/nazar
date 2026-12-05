# Put the laptop back to normal Windows power settings.
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  exit
}
powercfg /change standby-timeout-ac 30   | Out-Null
powercfg /change hibernate-timeout-ac 0  | Out-Null
powercfg /change monitor-timeout-ac 10   | Out-Null
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1 | Out-Null
powercfg /setactive SCHEME_CURRENT | Out-Null
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' -Name NoAutoRebootWithLoggedOnUsers -ErrorAction SilentlyContinue
Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' -Name SmartActiveHoursState -Value 1 -Type DWord -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'Chrome (Nazar).lnk') -ErrorAction SilentlyContinue
Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object { try { Set-NetAdapterPowerManagement -Name $_.Name -AllowComputerToTurnOffDevice Enabled -ErrorAction Stop } catch {} }
Unregister-ScheduledTask -TaskName 'Nazar update' -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Back to normal: sleeps after 30 min on the charger, closing the lid sleeps." -ForegroundColor Green
Read-Host "Press Enter to close"
