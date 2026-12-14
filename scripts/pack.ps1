# Windows version of scripts/pack.sh: builds the same files, with no need for zip, unzip or rsync.
# Keep the two in step. Run it with:  npm run pack
#
# Builds dist/nazar-<version>.zip (just the files the extension needs), the Windows and Mac kits,
# and relay/build (what the relay serves: the newest build, app fixes and the website).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$version = (Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json).version
$extension = 'manifest.json', 'icons', 'src', 'ui'
$loadDir = 'extension - load this folder in Chrome'

function New-TempDir {
  $d = Join-Path $env:TEMP ("nazar-pack-" + [guid]::NewGuid().ToString('N'))
  New-Item $d -ItemType Directory | Out-Null
  $d
}

# Copies files and folders (paths relative to the repo) into $Dest, keeping their names.
function Copy-Into([string[]]$Items, [string]$Dest) {
  New-Item $Dest -ItemType Directory -Force | Out-Null
  foreach ($i in $Items) { Copy-Item (Join-Path $root $i) $Dest -Recurse -Force }
}

# Zips the contents of $Dir. Written by hand rather than with Compress-Archive, which stores
# paths with backslashes (Macs and phones then unpack one flat pile of oddly named files) and
# drops the "can be run" mark the Mac kit's scripts need.
function New-Zip([string]$Dir, [string]$Zip) {
  $Dir = (Resolve-Path $Dir).Path.TrimEnd('\')
  if (Test-Path $Zip) { Remove-Item $Zip -Force }
  $fs = [IO.File]::Open($Zip, [IO.FileMode]::CreateNew)
  $za = New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create)
  try {
    Get-ChildItem $Dir -Recurse -File -Force | Where-Object { $_.Name -ne '.DS_Store' } | Sort-Object FullName | ForEach-Object {
      $name = $_.FullName.Substring($Dir.Length + 1).Replace('\', '/')
      $entry = $za.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
      # Unix file mode in the top 16 bits: rwxr-xr-x for scripts, rw-r--r-- for the rest.
      if ($name -match '\.(sh|command)$') { $entry.ExternalAttributes = 0x81ED0000 } else { $entry.ExternalAttributes = 0x81A40000 }
      $in = [IO.File]::OpenRead($_.FullName)
      $out = $entry.Open()
      try { $in.CopyTo($out) } finally { $out.Dispose(); $in.Dispose() }
    }
  } finally { $za.Dispose(); $fs.Dispose() }

  # Mark every entry as "made on Unix" (3), or unzip on a Mac ignores the file modes above.
  $b = [IO.File]::ReadAllBytes($Zip)
  $end = $b.Length - 22
  $count = [BitConverter]::ToUInt16($b, $end + 10)
  $p = [BitConverter]::ToInt32($b, $end + 16)
  for ($n = 0; $n -lt $count; $n++) {
    if ([BitConverter]::ToUInt32($b, $p) -ne 0x02014b50) { throw "could not read back $Zip" }
    $b[$p + 5] = 3
    $p += 46 + [BitConverter]::ToUInt16($b, $p + 28) + [BitConverter]::ToUInt16($b, $p + 30) + [BitConverter]::ToUInt16($b, $p + 32)
  }
  [IO.File]::WriteAllBytes($Zip, $b)
  $rel = $Zip.Substring($root.Length + 1).Replace('\', '/')
  Write-Host ("{0} ({1:N0} KB)" -f $rel, [math]::Ceiling((Get-Item $Zip).Length / 1KB))
}

$dist = Join-Path $root 'dist'
New-Item $dist -ItemType Directory -Force | Out-Null

# The extension on its own.
$out = Join-Path $dist "nazar-$version.zip"
$ext = New-TempDir
Copy-Into $extension $ext
New-Zip $ext $out

# Windows always-on kit: the unpacked extension + one-click power setup + guide.
$kit = Join-Path $dist "nazar-windows-kit-$version.zip"
$tmp = New-TempDir
Copy-Into $extension (Join-Path $tmp $loadDir)
Copy-Into 'scripts/windows/setup.cmd', 'scripts/windows/setup.ps1', 'scripts/windows/undo.cmd', 'scripts/windows/undo.ps1', 'scripts/windows/update.ps1' $tmp
Copy-Item (Join-Path $root 'docs/WINDOWS-SETUP.md') (Join-Path $tmp 'READ ME FIRST.md')
Copy-Item (Join-Path $root 'docs/TEAM-SYNC.md') (Join-Path $tmp 'TEAM-SYNC.md')
New-Zip $tmp $kit
Remove-Item $tmp -Recurse -Force

# The relay serves the newest build to team devices that update themselves (deploy the relay to publish it).
$build = Join-Path $root 'relay/build'
New-Item $build -ItemType Directory -Force | Out-Null
Copy-Item $out (Join-Path $build 'nazar.zip') -Force
Copy-Item $kit (Join-Path $build 'windows-kit.zip') -Force
Copy-Item (Join-Path $root 'src/platforms.json') (Join-Path $build 'platforms.json') -Force
# The dark-store map for the website's coverage planner (tools/darkstores), served to signed-in teams only.
$ds = Join-Path $root 'data/darkstores/darkstores.json'
if (Test-Path $ds) { Copy-Item $ds (Join-Path $build 'darkstores.json') -Force }
$latest = '{"version":"' + $version + '","builtAt":"' + [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') + '"}' + "`n"
[IO.File]::WriteAllText((Join-Path $build 'latest.json'), $latest)
# The website (nazarapp.online): its own pages plus the extension's display code it reuses.
$web = Join-Path $build 'web'
if (Test-Path $web) { Remove-Item $web -Recurse -Force }
New-Item (Join-Path $web 'ext/ui'), (Join-Path $web 'ext/icons') -ItemType Directory -Force | Out-Null
Get-ChildItem (Join-Path $root 'web') -File | Copy-Item -Destination $web
Copy-Item (Join-Path $root 'src') (Join-Path $web 'ext/src') -Recurse
Copy-Into 'ui/shared.js', 'ui/history-view.js', 'ui/geo.js', 'ui/style.css' (Join-Path $web 'ext/ui')
Copy-Into 'icons/mark.svg', 'icons/wordmark.svg' (Join-Path $web 'ext/icons')
# The Android phone kit: one setup line in Termux fetches these (no secrets in them).
Copy-Item (Join-Path $root 'scripts/android/setup.sh') (Join-Path $web 'android.sh')
Copy-Item (Join-Path $root 'scripts/android/nazar.sh') (Join-Path $web 'android-nazar.sh')
Write-Host "relay/build/nazar.zip ($version) and the website ready: cd relay; npx wrangler deploy  to publish them"

# Mac kit for customer Macs: the extension + a one-time "auto-updates" installer.
$mkit = Join-Path $dist "nazar-mac-kit-$version.zip"
$tmp = New-TempDir
Copy-Into $extension (Join-Path $tmp $loadDir)
Copy-Into 'scripts/mac/update.sh', 'scripts/mac/Install auto-updates.command' $tmp
Copy-Item (Join-Path $root 'docs/TEAM-SYNC.md') (Join-Path $tmp 'TEAM-SYNC.md')
New-Zip $tmp $mkit
Remove-Item $tmp -Recurse -Force

# Copies of Nazar installed on this computer (one folder per line in .local-installs): put the new
# build in place; Nazar sees the new version and reloads itself within a few minutes.
# Everything else first, manifest last. Don't list the folder a live price checker loads from.
$installs = Join-Path $root '.local-installs'
if (Test-Path $installs) {
  foreach ($dir in (Get-Content $installs)) {
    $dir = $dir.Trim()
    if (-not $dir -or -not (Test-Path (Join-Path $dir 'manifest.json'))) { continue }
    robocopy $ext $dir /E /XF manifest.json /NJH /NJS /NP /NFL /NDL | Out-Null
    if ($LASTEXITCODE -ge 8) { Write-Host "could not update installed copy: $dir"; continue }
    Copy-Item (Join-Path $ext 'manifest.json') (Join-Path $dir 'manifest.json') -Force
    Write-Host "updated installed copy: $dir"
  }
}
Remove-Item $ext -Recurse -Force
exit 0
