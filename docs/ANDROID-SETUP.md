# Nazar on an Android phone (the team's price checker)

The phone takes over the laptop's job: it runs Chromium with Nazar in "This device checks prices" mode, 24/7, on the charger and home Wi-Fi. Chromium is desktop Linux Chromium, running in a small Debian inside Termux. That way the extension's code is exactly the same as on the laptop. Android's own browsers can't do this, because they pause in the background.

Written for a Samsung Galaxy F62 (Android 13, One UI 5). Other phones need about 4 GB of RAM or more and Android 10 or newer.

## 1. Install three apps (not from the Play Store)
The Play Store's Termux is outdated, and all Termux apps must come from the same source.
- **Termux**: F-Droid (f-droid.org → search "Termux")
- **Termux:Boot**: F-Droid. **Open it once** after installing, so it is allowed to start Nazar after a restart.
- **Termux:X11**: github.com/termux/termux-x11 → Releases → nightly → `termux-x11-universal-release.apk`

With the phone on USB debugging, the laptop can install them instead: `adb install <file>.apk`. Then mark them unrestricted: `adb shell dumpsys deviceidle whitelist +com.termux` (and `+com.termux.boot`, `+com.termux.x11`).

## 2. Phone settings (Samsung)
- **Settings → Apps → Termux → Battery → Unrestricted.** Do the same for Termux:X11 and Termux:Boot.
- **Settings → Battery and device care → Battery → Background usage limits → Never sleeping apps:** add Termux, Termux:X11 and Termux:Boot.
- **Settings → Battery and device care → Battery → More battery settings → Protect battery: on.** This stops charging at 85%, so the battery doesn't swell from sitting at 100% all day.
- **Battery and device care → Auto optimisation → Auto restart: off.** If you leave it on, it's harmless, because Nazar comes back by itself. Turning it off avoids a gap.
- **Stay on home Wi-Fi.** Mobile data works too, but Wi-Fi is what the shops already see from the laptop.

## 3. Turn off Android's "phantom process killer" (once, from the laptop)
Android 12 and 13 kill apps that start many background processes, and Chromium starts many. Without this step, Nazar dies every few hours.
1. On the phone, open **Settings → About phone → Software information** and tap **Build number** 7 times. Then go to **Developer options → USB debugging: on**.
2. On the laptop, install Android's tools once:
   ```powershell
   winget install Google.PlatformTools
   ```
3. Connect the phone by USB, accept the "Allow USB debugging" prompt on the phone, then run:
   ```powershell
   adb shell "settings put global settings_enable_monitor_phantom_procs false"
   ```
   This setting survives restarts. Re-run it after a big Android update.

## 4. Run the setup in Termux
Open Termux and paste:
```
curl -fsSLo android.sh https://nazarapp.online/android.sh && bash android.sh
```
It takes 10 to 20 minutes, mostly downloading. It asks for the team code once and checks it with the relay. It then installs Debian and Chromium, downloads Nazar, sets it to start after a restart, and starts it.

## 5. In Chromium (open the Termux:X11 app)
- Turn the phone sideways: Chromium fills the screen. The keyboard button in Termux:X11 opens the keyboard.
- **Sign in to each shop and set the delivery address**, the same as on the laptop: Amazon, Flipkart, Myntra, Flipkart Minutes, Amazon Now, BigBasket, DMart, Zepto, Instamart, Blinkit, JioMart.
- Open **Nazar → Settings → Team sync → This device checks prices**, then enter `https://nazarapp.online` and the team code. The phone takes the team's product list.
- If Nazar isn't in `chrome://extensions`: turn on **Developer mode**, click **Load unpacked** and pick `/opt/nazar/extension`.

## 6. Switch over
Once the phone shows prices, set the laptop's Nazar to **This device only shows prices**, or close Chrome there. Two checkers on one team double up the readings.

## After a restart
Nazar comes back by itself (Termux:Boot), but **only after the phone has been unlocked once**. Android keeps apps' files encrypted until the first unlock. So after a power cut or a system update restart, someone has to unlock the phone. Checks resume within about 2 minutes; this was tested on 2026-12-06.

To have it recover with nobody there, set **Settings → Lock screen → Screen lock type → None**. The team's F62 is set up this way. The trade-off is that anyone holding the phone gets in, including the signed-in shop accounts and the team code. So keep it at home as a dedicated server, sign out of personal apps on it, and don't keep payment cards saved on the shop accounts.

## Day to day (in Termux)
| Command | What it does |
|---|---|
| `nazar status` | Whether it's running, the Nazar version, battery level, latest log lines |
| `nazar restart` | Stops and starts Chromium |
| `nazar update` | Gets a newer Nazar now. This also happens every hour by itself, and Nazar reloads itself within 5 minutes. |
| `nazar log` | Follows the log (`~/.nazar/nazar.log`; Chromium's own output is in `~/.nazar/chromium.log`) |

How it hangs together:
- `nazar start` runs a keeper in the background. The keeper:
  - holds a wake lock;
  - keeps the Termux:X11 screen server and Chromium running, restarting Chromium if it exits;
  - switches on Chromium's developer mode before each start, which stops Chromium turning Nazar off when it reloads itself;
  - checks the relay for a newer Nazar, and a newer `nazar` command, every hour. It never restarts Chromium for an update, because a restart keeps running the old cached code. Nazar reloads itself instead.
- **Self-healing.** Nobody needs to watch it:
  - **Watchdog:** if Chromium is running but Nazar hasn't checked in with the relay for 20 minutes, the keeper restarts Chromium. It does this at most once every 30 minutes, and does nothing while the phone is offline.
  - **A shop that starts blocking:** wrong pages, logged out, bot checks. Before giving up on it, Nazar opens the shop's site in a background tab once, which renews its cookies, then checks those products again.
  - **End of every check:** anything that failed for a temporary reason (blocked, rate-limited, network) gets one more, slower try. A shop that rate-limits gets more spacing on the next checks (2 to 12 seconds), which eases off once it stops.
  - **What it can't fix:** a shop login that has really expired. Nazar never stores passwords. The app shows that shop as "Blocked"; sign in to it again in Chromium on the phone.
- Chromium's profile, which holds the shop logins, is at `/root/.config/chromium` inside Debian.
- The team code is in `~/.nazar/config`, which only Termux can read.
- The scripts live in the repo at `scripts/android/`. `npm run pack` publishes them as `nazarapp.online/android.sh` and `/android-nazar.sh`.
