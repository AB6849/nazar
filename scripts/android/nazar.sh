#!/data/data/com.termux/files/usr/bin/bash
# Nazar on an Android phone: the "nazar" command in Termux (installed by android.sh).
#   nazar start    start the price checker (Chromium with Nazar), and keep it running
#   nazar stop     stop it
#   nazar restart  stop, then start
#   nazar status   is it running, which version, latest log lines
#   nazar update   fetch a newer Nazar from the relay now (also happens every hour by itself)
#   nazar log      follow the log
# Chromium runs in a small Debian (proot-distro) and shows on the Termux:X11 app's screen.

N="$HOME/.nazar"
CONF="$N/config"          # RELAY=…  CODE=…   (readable only by Termux)
LOG="$N/nazar.log"
ROOTFS="$PREFIX/var/lib/proot-distro/installed-rootfs/debian"
EXT="$ROOTFS/opt/nazar/extension"
PIDFILE="$N/keeper.pid"
mkdir -p "$N"

say() { echo "$(date '+%Y-%m-%d %H:%M')  $*" >> "$LOG"; }
ver() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -1; }
running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
chromium_up() { pgrep chromium >/dev/null 2>&1; }

update() {
  # shellcheck disable=SC1090
  . "$CONF" || return 1
  latest=$(curl -fsS --max-time 30 -H "Authorization: Bearer $CODE" "$RELAY/v1/update/latest") || { say "update: relay not reachable or team code refused"; return 1; }
  new=$(printf '%s' "$latest" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
  cur=$(ver "$EXT/manifest.json")
  [ -n "$new" ] || return 1
  if [ -n "$cur" ]; then
    [ "$new" != "$cur" ] || return 0
    [ "$(printf '%s\n%s\n' "$cur" "$new" | sort -V | tail -1)" = "$new" ] || return 0
  fi
  TMP=$(mktemp -d)
  if curl -fsS --max-time 120 -H "Authorization: Bearer $CODE" "$RELAY/v1/update/zip" -o "$TMP/nazar.zip" \
    && unzip -q "$TMP/nazar.zip" -d "$TMP/x" && [ -f "$TMP/x/manifest.json" ]; then
    # Everything else first, manifest last: Nazar reloads itself when it sees the new version.
    mkdir -p "$EXT"
    mv "$TMP/x/manifest.json" "$TMP/manifest.json"
    cp -r "$TMP/x/." "$EXT/" && cp "$TMP/manifest.json" "$EXT/manifest.json"
    if [ "$(ver "$EXT/manifest.json")" = "$new" ]; then say "updated ${cur:-nothing} -> $new"; else say "update: could not write to $EXT"; fi
  else
    say "update: download failed"
  fi
  rm -rf "$TMP"
}

# Runs in the background: keeps the screen server and Chromium up, and checks for updates hourly.
keeper() {
  termux-wake-lock 2>/dev/null
  last_update=0
  cpid=
  # Stopping the keeper stops Chromium too (cleanly, so it saves its tabs).
  trap 'pkill -TERM chromium 2>/dev/null; [ -n "$cpid" ] && kill "$cpid" 2>/dev/null; exit 0' TERM INT
  while true; do
    if ! pgrep -f 'termux-x11 :0' >/dev/null 2>&1 && ! pgrep -f 'com.termux.x11' >/dev/null 2>&1; then
      termux-x11 :0 -ac >/dev/null 2>&1 &
      sleep 4
    fi
    now=$(date +%s)
    if [ $((now - last_update)) -ge 3600 ]; then update; last_update=$now; fi
    if [ -z "$cpid" ] || ! kill -0 "$cpid" 2>/dev/null; then
      [ -n "$cpid" ] && say "Chromium stopped; starting it again"
      [ -n "$cpid" ] || say "starting Chromium"
      proot-distro login debian --shared-tmp -- /opt/nazar/run.sh >> "$N/chromium.log" 2>&1 &
      cpid=$!
      sleep 30
    fi
    sleep 60
  done
}

case "${1:-status}" in
  start)
    if running; then echo "Nazar is already running."; exit 0; fi
    [ -f "$CONF" ] || { echo "Run the setup first:  bash android.sh"; exit 1; }
    nohup "$0" keeper >/dev/null 2>&1 &
    echo $! > "$PIDFILE"
    say "started"
    echo "Nazar started. Open the Termux:X11 app to see Chromium."
    ;;
  keeper) keeper ;;
  stop)
    if running; then kill "$(cat "$PIDFILE")" 2>/dev/null; fi
    rm -f "$PIDFILE"
    sleep 2
    pkill -TERM chromium 2>/dev/null
    termux-wake-unlock 2>/dev/null
    say "stopped"
    echo "Nazar stopped."
    ;;
  restart) "$0" stop; sleep 5; "$0" start ;;
  update) update && echo "Nazar is on $(ver "$EXT/manifest.json")." ;;
  log) tail -n 40 -f "$LOG" ;;
  status)
    if running; then echo "Keeper:    running"; else echo "Keeper:    stopped  (nazar start)"; fi
    if chromium_up; then echo "Chromium:  running"; else echo "Chromium:  not running"; fi
    echo "Nazar:     $(ver "$EXT/manifest.json")"
    echo "Battery:   $(cat /sys/class/power_supply/battery/capacity 2>/dev/null || echo '?')%"
    echo; tail -n 8 "$LOG" 2>/dev/null
    ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
