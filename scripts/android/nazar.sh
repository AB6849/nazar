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
# Nazar's files live here in Termux and show up inside Debian as /opt/nazar (proot-distro --bind),
# so nothing depends on where proot-distro keeps Debian.
OPT="$N/opt"
EXT="$OPT/extension"
PIDFILE="$N/keeper.pid"
mkdir -p "$N"

# The team code goes to curl on stdin, never on its command line (which any process listing shows).
relay_get() { printf 'Authorization: Bearer %s\n' "$CODE" | curl -H @- "$@"; }
say() { echo "$(date '+%Y-%m-%d %H:%M')  $*" >> "$LOG"; }
ver() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" 2>/dev/null | head -1; }
running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }
chromium_up() { pgrep chromium >/dev/null 2>&1; }

update() {
  # shellcheck disable=SC1090
  . "$CONF" || return 1
  latest=$(relay_get -fsS --max-time 30 "$RELAY/v1/update/latest") || { say "update: relay not reachable or team code refused"; return 1; }
  new=$(printf '%s' "$latest" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
  cur=$(ver "$EXT/manifest.json")
  [ -n "$new" ] || return 1
  if [ -n "$cur" ]; then
    [ "$new" != "$cur" ] || return 0
    [ "$(printf '%s\n%s\n' "$cur" "$new" | sort -V | tail -1)" = "$new" ] || return 0
  fi
  TMP=$(mktemp -d)
  if relay_get -fsS --max-time 120 "$RELAY/v1/update/zip" -o "$TMP/nazar.zip" \
    && unzip -q "$TMP/nazar.zip" -d "$TMP/x" && [ -f "$TMP/x/manifest.json" ]; then
    # Everything else first, manifest last: Nazar reloads itself when it sees the new version.
    mkdir -p "$EXT"
    mv "$TMP/x/manifest.json" "$TMP/manifest.json"
    cp -r "$TMP/x/." "$EXT/" && cp "$TMP/manifest.json" "$EXT/manifest.json"
    if [ "$(ver "$EXT/manifest.json")" = "$new" ]; then
      # Nazar sees the new manifest within 5 minutes and reloads itself (between checks), which is
      # what loads the new code. Don't restart Chromium for it: a restart reads the new manifest
      # but keeps running the old cached background code, and Nazar can't tell. (The reload needs
      # developer mode on; dev_mode keeps it on.)
      say "updated ${cur:-nothing} -> $new"
    else
      say "update: could not write to $EXT"
    fi
  else
    say "update: download failed"
  fi
  rm -rf "$TMP"
}

# Keep this command itself current (written beside, then moved: a running copy is never touched).
self_update() {
  . "$CONF" 2>/dev/null || return 0
  me="$PREFIX/bin/nazar"
  curl -fsS --max-time 30 "$RELAY/android-nazar.sh" -o "$me.new" 2>/dev/null \
    && head -1 "$me.new" | grep -q '^#!' && ! cmp -s "$me.new" "$me" \
    && chmod 700 "$me.new" && mv "$me.new" "$me" && updated=1
  rm -f "$me.new"
  [ -n "$updated" ] || return 0
  say "nazar command updated"
  # The keeper becomes the new version in place (same process, so `nazar stop` still finds it). It
  # adopts the Chromium that's already running rather than starting another.
  if [ -n "$IN_KEEPER" ]; then say "keeper restarting on the new version"; exec "$me" keeper; fi
}

# Chromium only keeps an extension loaded from a folder switched on while developer mode is on
# (without it, Nazar's own reload after an update gets it disabled). Set it before each start.
dev_mode() {
  cat > "$OPT/devmode.py" <<'PY'
import json, os
p = '/root/.config/chromium/Default/Preferences'
if os.path.exists(p):
    d = json.load(open(p))
    ui = d.setdefault('extensions', {}).setdefault('ui', {})
    if ui.get('developer_mode') is not True:
        ui['developer_mode'] = True
        json.dump(d, open(p + '.tmp', 'w'), separators=(',', ':'))
        os.replace(p + '.tmp', p)
        print('developer mode switched on')
PY
  if ! out=$(proot-distro login debian --bind "$OPT:/opt/nazar" -- python3 /opt/nazar/devmode.py 2>&1); then
    say "dev mode: could not set ($out)"
  elif [ -n "$out" ]; then
    say "$out"
  fi
}

# Watchdog: Chromium can be running while Nazar inside it is stuck or switched off (it happened on
# 2026-12-06). Nazar checks in with the relay every minute, so if the relay hasn't heard from it for
# 20 minutes while Chromium has been up for 15, restart Chromium (at most once every 30 minutes).
# Offline phone or relay: nothing a restart would fix, so it does nothing.
watchdog() {
  . "$CONF" 2>/dev/null || return 0
  chromium_up || return 0
  now=$(date +%s)
  [ $((now - chromium_started)) -ge 900 ] || return 0
  [ $((now - last_heal)) -ge 1800 ] || return 0
  hello=$(relay_get -fsS --max-time 20 "$RELAY/v1/hello" 2>/dev/null) || return 0
  seen=$(printf '%s' "$hello" | sed -n 's/.*"serverSeenAt":\([0-9][0-9]*\).*/\1/p')
  [ -n "$seen" ] || return 0
  quiet=$(( (now - seen / 1000) / 60 ))
  [ "$quiet" -ge 20 ] || return 0
  say "watchdog: Nazar has been silent for $quiet min; restarting Chromium"
  last_heal=$now
  pkill -TERM chromium 2>/dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do chromium_up || break; sleep 1; done
  pkill -KILL chromium 2>/dev/null
}

# Runs in the background: keeps the screen server and Chromium up, checks for updates hourly, and
# restarts Chromium when Nazar inside it has gone quiet.
keeper() {
  IN_KEEPER=1
  termux-wake-lock 2>/dev/null
  last_update=0
  last_watch=0
  last_heal=0
  chromium_started=0
  cpid=
  # Stopping the keeper stops Chromium too (cleanly, so it saves its tabs). Sleeps run in the
  # background with `wait`, so a stop takes effect at once instead of after the current sleep
  # (a late stop used to kill the Chromium a fresh `nazar start` had just opened).
  trap 'pkill -TERM chromium 2>/dev/null; exit 0' TERM INT
  nap() { sleep "$1" & wait $!; }
  while true; do
    if ! pgrep -f 'termux-x11 :0' >/dev/null 2>&1 && ! pgrep -f 'com.termux.x11' >/dev/null 2>&1; then
      termux-x11 :0 -ac >/dev/null 2>&1 &
      nap 4
    fi
    now=$(date +%s)
    if [ $((now - last_update)) -ge 3600 ]; then update; self_update; last_update=$now; fi
    if [ $((now - last_watch)) -ge 300 ]; then watchdog; last_watch=$(date +%s); fi
    # A Chromium already running (e.g. after the keeper updated itself) is adopted, not started twice.
    if [ -z "$cpid" ] && chromium_up; then cpid=adopted; chromium_started=$now; fi
    if [ "$cpid" = adopted ] && chromium_up; then :
    elif [ -z "$cpid" ] || [ "$cpid" = adopted ] || ! kill -0 "$cpid" 2>/dev/null; then
      if [ -n "$cpid" ]; then say "Chromium stopped; starting it again"; else say "starting Chromium"; fi
      # Chromium logs a lot of harmless noise; keep only the latest start's.
      [ -f "$N/chromium.log" ] && [ "$(wc -c < "$N/chromium.log")" -gt 5000000 ] && : > "$N/chromium.log"
      dev_mode
      proot-distro login debian --shared-tmp --bind "$OPT:/opt/nazar" -- /opt/nazar/run.sh >> "$N/chromium.log" 2>&1 &
      cpid=$!
      chromium_started=$(date +%s)
      nap 30
    fi
    nap 60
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
    if running; then
      kp=$(cat "$PIDFILE")
      kill "$kp" 2>/dev/null
      for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$kp" 2>/dev/null || break; sleep 1; done
    fi
    rm -f "$PIDFILE"
    pkill -TERM chromium 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep chromium >/dev/null 2>&1 || break; sleep 1; done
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
    echo; tail -n 8 "$LOG" 2>/dev/null
    ;;
  *) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
