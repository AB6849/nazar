#!/bin/sh
# Nazar self-update for a Mac (runs every hour, installed by "Install auto-updates.command").
# If the team relay has a newer build, copy it into the folder Chrome loads Nazar from;
# Nazar notices the new version and reloads itself.
DIR_APP="$HOME/Library/Application Support/Nazar"
. "$DIR_APP/update.conf"   # RELAY, CODE, EXT
LOG="$DIR_APP/update.log"

latest=$(curl -fsS --max-time 30 -H "Authorization: Bearer $CODE" "$RELAY/v1/update/latest") || exit 0
new=$(printf '%s' "$latest" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
cur=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$EXT/manifest.json" | head -1)
if [ -z "$cur" ]; then echo "$(date '+%Y-%m-%d %H:%M')  can't read $EXT/manifest.json (macOS may be blocking this folder; keep Nazar in ~/Nazar)" >> "$LOG"; exit 0; fi
[ -n "$new" ] && [ "$new" != "$cur" ] || exit 0
[ "$(printf '%s\n%s\n' "$cur" "$new" | sort -V | tail -1)" = "$new" ] || exit 0

TMP=$(mktemp -d)
if curl -fsS --max-time 120 -H "Authorization: Bearer $CODE" "$RELAY/v1/update/zip" -o "$TMP/nazar.zip" \
  && unzip -q "$TMP/nazar.zip" -d "$TMP/x" && [ -f "$TMP/x/manifest.json" ]; then
  # Everything else first, manifest last: Nazar reloads when it sees the new version.
  rsync -a --exclude manifest.json "$TMP/x/" "$EXT/" 2>>"$LOG" && cp "$TMP/x/manifest.json" "$EXT/manifest.json" 2>>"$LOG"
  now=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$EXT/manifest.json" 2>/dev/null | head -1)
  if [ "$now" = "$new" ]; then
    echo "$(date '+%Y-%m-%d %H:%M')  updated $cur -> $new" >> "$LOG"
  else
    echo "$(date '+%Y-%m-%d %H:%M')  could not write to $EXT (macOS may be blocking this folder; keep Nazar in ~/Nazar)" >> "$LOG"
  fi
else
  echo "$(date '+%Y-%m-%d %H:%M')  update failed" >> "$LOG"
fi
rm -rf "$TMP"
