# Nazar self-update: runs every hour (set up by setup.cmd). If your team relay has a newer
# build, it copies it into the folder Chrome loads Nazar from; Nazar then reloads itself.
$ErrorActionPreference = 'Stop'
$cfg = Get-Content (Join-Path $PSScriptRoot 'update-config.json') -Raw | ConvertFrom-Json
$ext = $cfg.extensionDir
$log = Join-Path $PSScriptRoot 'update.log'
function Log($t) { "$(Get-Date -Format s)  $t" | Add-Content $log }

try {
  $h = @{ Authorization = "Bearer $($cfg.code)" }
  $latest = Invoke-RestMethod -Uri "$($cfg.relay)/v1/update/latest" -Headers $h -UseBasicParsing
  $current = (Get-Content (Join-Path $ext 'manifest.json') -Raw | ConvertFrom-Json).version
  if ([version]$latest.version -le [version]$current) { exit 0 }

  $tmp = Join-Path $env:TEMP 'nazar-update'
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  New-Item $tmp -ItemType Directory | Out-Null
  Invoke-WebRequest -Uri "$($cfg.relay)/v1/update/zip" -Headers $h -OutFile (Join-Path $tmp 'nazar.zip') -UseBasicParsing
  Expand-Archive (Join-Path $tmp 'nazar.zip') (Join-Path $tmp 'x') -Force
  if (-not (Test-Path (Join-Path $tmp 'x\manifest.json'))) { throw 'download was not a Nazar build' }

  # Everything else first, manifest last: Nazar reloads when it sees the new version in the manifest.
  robocopy (Join-Path $tmp 'x') $ext /E /XF manifest.json /NJH /NJS /NP /NFL /NDL | Out-Null
  Copy-Item (Join-Path $tmp 'x\manifest.json') (Join-Path $ext 'manifest.json') -Force
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Log "updated $current -> $($latest.version)"
} catch {
  Log "update check failed: $($_.Exception.Message)"
}
