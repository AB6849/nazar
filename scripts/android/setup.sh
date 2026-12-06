#!/data/data/com.termux/files/usr/bin/bash
# Nazar: turn an Android phone into the team's always-on price checker.
# Run it in Termux:   curl -fsSLo android.sh https://nazarapp.online/android.sh && bash android.sh
# Safe to run again: it only fills in what's missing. Guide: docs/ANDROID-SETUP.md
set -e
RELAY="https://nazarapp.online"
N="$HOME/.nazar"
OPT="$N/opt"   # Nazar's files; Debian sees them as /opt/nazar
ok()   { printf '  \033[32m[ok]\033[0m   %s\n' "$*"; }
todo() { printf '  \033[33m[todo]\033[0m %s\n' "$*"; }

[ -n "$PREFIX" ] && [ -d "$PREFIX" ] || { echo "Run this inside the Termux app."; exit 1; }
echo; printf '\033[36mNazar phone setup\033[0m  (takes 10-20 minutes, mostly downloading)\n\n'

# 1. Termux packages: the screen server, the small Debian Chromium runs in, and tools.
# Termux picks a package mirror at random, and some (seen: one in China) stall from India for good.
# Pin Termux's own Cloudflare mirror, which is fast everywhere.
if [ -f "$PREFIX/etc/termux/mirrors/default" ]; then
  ln -sf "$PREFIX/etc/termux/mirrors/default" "$PREFIX/etc/termux/chosen_mirrors"
fi
echo "deb https://packages-cf.termux.dev/apt/termux-main stable main" > "$PREFIX/etc/apt/sources.list"
export DEBIAN_FRONTEND=noninteractive
APT_OPTS='-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold'
apt-get update
# shellcheck disable=SC2086
apt-get -y $APT_OPTS upgrade
# shellcheck disable=SC2086
apt-get -y $APT_OPTS install x11-repo
apt-get update
# shellcheck disable=SC2086
apt-get -y $APT_OPTS install termux-x11-nightly proot-distro curl unzip procps coreutils
ok "Termux packages installed"

# 2. Debian with Chromium, fonts (₹ and Indian scripts) and a tiny window manager that keeps Chromium full screen.
proot-distro login debian -- true >/dev/null 2>&1 || proot-distro install debian
proot-distro login debian -- bash -c '
  export DEBIAN_FRONTEND=noninteractive
  command -v chromium >/dev/null && command -v matchbox-window-manager >/dev/null && exit 0
  apt-get update && apt-get install -y chromium matchbox-window-manager fonts-noto-core fonts-noto-color-emoji dbus-x11
'
ok "Chromium installed (in Debian)"

# 3. How Chromium starts: full screen, Nazar loaded, nothing throttled in the background.
# Kept in Termux ($OPT) and mounted into Debian as /opt/nazar when Chromium starts.
mkdir -p "$OPT/extension"
cat > "$OPT/run.sh" <<'RUN'
#!/bin/sh
export DISPLAY=:0
pgrep -x matchbox-window >/dev/null || matchbox-window-manager -use_titlebar no >/dev/null 2>&1 &
rm -f /root/.config/chromium/Singleton*   # left behind if the phone restarted with Chromium open
exec chromium --no-sandbox --test-type --no-first-run --no-default-browser-check \
  --user-data-dir=/root/.config/chromium --password-store=basic \
  --load-extension=/opt/nazar/extension --restore-last-session \
  --disable-dev-shm-usage --disable-gpu \
  --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows
RUN
chmod +x "$OPT/run.sh"
ok "Chromium launcher ready"

# 4. The "nazar" command (start, stop, status, update, log).
curl -fsSL "$RELAY/android-nazar.sh" -o "$PREFIX/bin/nazar"
chmod +x "$PREFIX/bin/nazar"
ok "The 'nazar' command is installed"

# 5. Team code, for updates (kept in a file only Termux can read).
mkdir -p "$N"; chmod 700 "$N"
if [ -f "$N/config" ]; then
  ok "Team code already saved"
else
  while :; do
    printf '  Team code (nzr_..., it will not show as you type): '
    read -rs CODE < /dev/tty; echo
    CODE=$(printf '%s' "$CODE" | tr -d '[:space:]')
    # The code goes to curl on stdin, not its command line (which any process listing shows).
    if printf 'Authorization: Bearer %s\n' "$CODE" | curl -H @- -fsS --max-time 30 "$RELAY/v1/update/latest" >/dev/null 2>&1; then break; fi
    echo "  The relay didn't accept that code. Try again (Ctrl+C to stop)."
  done
  umask 077
  printf 'RELAY=%s\nCODE=%s\n' "$RELAY" "$CODE" > "$N/config"
  chmod 600 "$N/config"
  ok "Team code saved"
fi

# 6. Nazar itself, from the relay.
nazar update >/dev/null || true
v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$OPT/extension/manifest.json" 2>/dev/null | head -1)
[ -n "$v" ] && ok "Nazar $v downloaded" || todo "Couldn't download Nazar. Check the Wi-Fi, then run: nazar update"

# 7. Start by itself when the phone turns on (needs the Termux:Boot app, opened once).
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/nazar" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
sleep 20
nazar start
BOOT
chmod +x "$HOME/.termux/boot/nazar"
ok "Starts by itself after the phone restarts (once Termux:Boot has been opened)"

nazar start >/dev/null
ok "Nazar is running"

echo; printf '\033[36mNow, on the phone:\033[0m\n'
todo "Open the Termux:X11 app: Chromium is there, with Nazar"
todo "In Chromium, sign in to each shop and set the delivery address (same as the laptop)"
todo "Nazar > Settings > Team: 'This device checks prices', with $RELAY and the team code"
todo "Then set the laptop's Nazar to 'This device only shows prices' (two checkers on one team double up)"
echo; echo "  Handy: nazar status | nazar log | nazar restart"; echo
