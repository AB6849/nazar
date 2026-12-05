# Run Nazar 24/7 on a Windows laptop at home

A Windows laptop on a charger at home makes a free always-on server. Your home Wi-Fi looks like a normal shopper, so shops are less likely to block it than a cloud server. Changes reach your phone through Telegram.

You need the kit, `nazar-windows-kit-<version>.zip`. Get it onto the laptop by USB, Google Drive, or WhatsApp to yourself.

## 1. Unzip the kit

Right-click the zip, choose **Extract All**, and extract it to **`C:\Nazar`**. Chrome loads the extension from there, so don't delete it.

Avoid Documents or Desktop if OneDrive syncs them. OneDrive can turn files into online-only placeholders, and then Chrome can't read the extension.

## 2. Run the setup (one double-click)

Double-click **`setup.cmd`** and click **Yes** when Windows asks for permission. It does the following, and only while the laptop is plugged in:

- the laptop never sleeps or hibernates;
- it keeps running with the lid closed;
- the screen turns off after 2 minutes;
- the Wi-Fi card stays on;
- Windows Update restarts only between midnight and 6 am, and not while you're signed in;
- Chrome opens on its own when you sign in;
- **Nazar updates itself every hour from your team relay**, if you give it the relay address and team code when it asks. Then you never need to come back to this laptop for an update.

On battery, the laptop behaves as before. **`undo.cmd`** puts everything back.

The setup window ends with a few things it can't do for you, marked `[todo]`. Do those next (step 3).

## 3. Chrome settings (2 minutes)

- **Settings → System:** turn on **Continue running background apps when Chrome is closed**.
- **Settings → On start-up:** choose **Continue where you left off**.

## 4. Install Nazar

1. Open `chrome://extensions` and turn on **Developer mode**, top right.
2. Click **Load unpacked**, open `C:\Nazar`, and select the folder **`extension - load this folder in Chrome`**. Pick that folder itself, not `C:\Nazar`. The right folder has `manifest.json` directly inside it.
3. Pin Nazar to the toolbar.

## 5. Connect it to your team

The Windows laptop is your team's **server**: it checks prices, and your Macs show them. If the relay isn't online yet, first follow **TEAM-SYNC.md** (in this kit, and in the repo under docs/), steps 1 and 2. That takes about 5 minutes, done once on your Mac.

1. **Nazar Settings → Team sync:** paste the relay address and your team code.
2. Pick **This device checks prices** and click **Connect**. It takes your team's product list and pincodes.
3. In this Chrome:
   - log in to **amazon.in**, **flipkart.com** and **myntra.com**;
   - open **flipkart.com** (Minutes), **amazon.in/now**, **bigbasket.com** and **dmart.in** once each and set the delivery address to the area you track. Blinkit, Zepto, Instamart and JioMart need nothing here; Nazar checks them at every pincode in your list.
4. **Settings → Alerts:** set up Telegram here, and click **Send a test**.
5. On your Mac: **Settings → Team sync → This device only shows prices → Connect**. Clear the Telegram fields on the Mac, so each alert reaches your phone once.

No team yet? You can still copy your setup with **Settings → Run it on another device → Download backup / Restore from backup**. Then each device works on its own.

## 6. Battery

Being on charge 24/7 wears the battery out. Set a charge limit of 60–80% in your laptop maker's app:

| Laptop | Where |
|---|---|
| Lenovo | Lenovo Vantage → Power → **Conservation mode** |
| ASUS | MyASUS → **Battery health charging** |
| Dell | Dell Power Manager → **Primarily AC use** |
| HP | HP Support Assistant / BIOS → **Battery health manager** |

Keep the laptop somewhere with air around it, not in a bag or a drawer.

## 7. Leave it

Plug it in, close the lid, and leave it on home Wi-Fi.

## Checking it's working

- Telegram messages keep arriving when prices change.
- On your phone, **Chrome Remote Desktop** (free) lets you look at the laptop's screen if you need to log back in to a site.
- In Nazar, **Price history** should show an unbroken line overnight.

## If something goes wrong

| What you see | Fix |
|---|---|
| Telegram goes quiet for hours | Windows probably restarted and is waiting at the sign-in screen. Sign in once and Chrome reopens. |
| Myntra or Amazon shows "blocked" | Log in to that site again in this Chrome. |
| Blinkit or Zepto prices are for the wrong area | Open the site and set the delivery address again. |
| Gaps in Price history | Power cut or Wi-Fi drop. Nazar picks up again on its own when both are back. |
