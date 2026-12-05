#!/bin/sh
# Double-click once. Nazar on this Mac will then update itself from your team relay, every hour.
cd "$(dirname "$0")"
APP="$HOME/Library/Application Support/Nazar"
PLIST="$HOME/Library/LaunchAgents/com.nazar.update.plist"
echo ""
echo "Nazar auto-updates"
echo ""
printf "Relay address (https://nazar-relay....workers.dev): "; read RELAY
RELAY=$(printf '%s' "$RELAY" | sed 's:/*$::' | tr -d ' ')
printf "Team code (nzr_...): "; read CODE
CODE=$(printf '%s' "$CODE" | tr -d ' ')
DEFAULT="$(pwd)/extension - load this folder in Chrome"
echo "Which folder does Chrome load Nazar from? (chrome://extensions > Nazar > Details > Source)"
printf "Folder [Enter for %s]: " "$DEFAULT"; read EXT
EXT=${EXT:-$DEFAULT}
EXT=$(printf '%s' "$EXT" | sed "s/^['\"]//; s/['\"]$//")
if [ ! -f "$EXT/manifest.json" ]; then echo "No manifest.json in $EXT. Run this again with the right folder."; exit 1; fi
case "$EXT" in
  "$HOME/Documents"*|"$HOME/Desktop"*|"$HOME/Downloads"*|"$HOME/Library/Mobile Documents"*)
    echo ""
    echo "macOS doesn't let background updates touch Documents, Desktop, Downloads or iCloud."
    echo "Move the Nazar folder to your home folder (e.g. ~/Nazar), load it in Chrome from there"
    echo "(chrome://extensions > Load unpacked), connect Team sync again, then run this again."
    exit 1;;
esac
if [ -d "$EXT/.git" ] || [ -d "$EXT/../.git" ]; then echo "That's a source-code folder. Auto-updates are for installed copies only."; exit 1; fi
if ! curl -fsS -H "Authorization: Bearer $CODE" "$RELAY/v1/update/latest" >/dev/null; then echo "Couldn't reach the relay with that code. Check both and run this again."; exit 1; fi

mkdir -p "$APP" "$HOME/Library/LaunchAgents"
cp update.sh "$APP/update.sh"
umask 077
printf 'RELAY=%s\nCODE=%s\nEXT=%s\n' "'$RELAY'" "'$CODE'" "'$EXT'" > "$APP/update.conf"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.nazar.update</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$APP/update.sh</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load "$PLIST"
echo ""
echo "Done. Nazar on this Mac now updates itself every hour. Log: $APP/update.log"
echo "To stop: launchctl bootout gui/\$(id -u) $PLIST"
