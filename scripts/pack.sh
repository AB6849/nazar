#!/bin/sh
# Builds dist/nazar-<version>.zip: just the files the extension needs (no tests, dev previews or docs).
set -e
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./manifest.json').version")
OUT="dist/nazar-$VERSION.zip"
mkdir -p dist
rm -f "$OUT"
zip -qr "$OUT" manifest.json icons src ui -x '*.DS_Store'
echo "$OUT ($(du -h "$OUT" | cut -f1))"

# Windows always-on kit: the unpacked extension + one-click power setup + guide.
KIT="dist/nazar-windows-kit-$VERSION.zip"
TMP=$(mktemp -d)
mkdir -p "$TMP/Nazar/extension - load this folder in Chrome"
cp -R manifest.json icons src ui "$TMP/Nazar/extension - load this folder in Chrome/"
cp scripts/windows/setup.cmd scripts/windows/setup.ps1 scripts/windows/undo.cmd scripts/windows/undo.ps1 scripts/windows/update.ps1 "$TMP/Nazar/"
cp docs/WINDOWS-SETUP.md "$TMP/Nazar/READ ME FIRST.md"
cp docs/TEAM-SYNC.md "$TMP/Nazar/TEAM-SYNC.md"
rm -f "$KIT"
(cd "$TMP/Nazar" && zip -qr - . -x "*.DS_Store") > "$KIT"
rm -rf "$TMP"
echo "$KIT ($(du -h "$KIT" | cut -f1))"

# The relay serves the newest build to team devices that update themselves (deploy the relay to publish it).
mkdir -p relay/build
cp "$OUT" relay/build/nazar.zip
cp "$KIT" relay/build/windows-kit.zip
cp src/platforms.json relay/build/platforms.json
# The dark-store map for the website's coverage planner (tools/darkstores), served to signed-in teams only.
if [ -f data/darkstores/darkstores.json ]; then cp data/darkstores/darkstores.json relay/build/darkstores.json; fi
printf '{"version":"%s","builtAt":"%s"}\n' "$VERSION" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > relay/build/latest.json
# The website (nazarapp.online): its own pages plus the extension's display code it reuses.
rm -rf relay/build/web
mkdir -p relay/build/web/ext/ui relay/build/web/ext/icons
cp web/* relay/build/web/
cp -R src relay/build/web/ext/src
cp ui/shared.js ui/history-view.js ui/geo.js ui/style.css relay/build/web/ext/ui/
cp icons/mark.svg icons/wordmark.svg relay/build/web/ext/icons/
# The Android phone kit: one setup line in Termux fetches these (no secrets in them).
cp scripts/android/setup.sh relay/build/web/android.sh
cp scripts/android/nazar.sh relay/build/web/android-nazar.sh
echo "relay/build/nazar.zip ($VERSION) and the website ready: cd relay && npx wrangler deploy  to publish them"

# Mac kit for customer Macs: the extension + a one-time "auto-updates" installer.
MKIT="dist/nazar-mac-kit-$VERSION.zip"
TMP=$(mktemp -d)
mkdir -p "$TMP/Nazar/extension - load this folder in Chrome"
cp -R manifest.json icons src ui "$TMP/Nazar/extension - load this folder in Chrome/"
cp scripts/mac/update.sh "scripts/mac/Install auto-updates.command" "$TMP/Nazar/"
cp docs/TEAM-SYNC.md "$TMP/Nazar/TEAM-SYNC.md"
rm -f "$MKIT"
(cd "$TMP/Nazar" && zip -qr - . -x "*.DS_Store") > "$MKIT"
rm -rf "$TMP"
echo "$MKIT ($(du -h "$MKIT" | cut -f1))"

# Copies of Nazar installed on this Mac (one folder per line in .local-installs): put the new
# build in place; Nazar sees the new version and reloads itself within a few minutes.
if [ -f .local-installs ]; then
  TMP=$(mktemp -d)
  unzip -q "$OUT" -d "$TMP"
  while IFS= read -r DIR; do
    [ -n "$DIR" ] && [ -f "$DIR/manifest.json" ] || continue
    rsync -a --exclude manifest.json "$TMP/" "$DIR/" && cp "$TMP/manifest.json" "$DIR/manifest.json" && echo "updated installed copy: $DIR"
  done < .local-installs
  rm -rf "$TMP"
fi
