# Run Nazar 24/7 on a spare Android phone

Your home Wi‑Fi looks like a normal shopper to Blinkit, Zepto, Instamart, Amazon, Flipkart and Myntra, so a phone on a charger at home is the cheapest always‑on setup (₹0).

Changes reach **your own phone** through Telegram, so you never need to look at the spare one.

---

## 1. Set everything up on your laptop first

1. In Nazar on your laptop, finish your **Products** and **Locations** (pincodes).
2. **Settings → Alerts → Telegram alerts**: create the bot, click **Find my chat**, **Send a test**, then **Save settings**.
3. **Settings → Run it on another device → Download backup**. You get `nazar-backup-<date>.json`.
4. Turn off checking on the laptop so both devices don't send you the same alerts: either remove Nazar from the laptop, or keep it and untick **Desktop notifications** and clear the Telegram fields there.

## 2. Get the files onto the phone

Copy these two files to the phone's **Downloads** folder (Google Drive, WhatsApp to yourself, or USB):

- `dist/nazar-<version>.zip`: the extension
- `nazar-backup-<date>.json`: your setup

## 3. Install a browser that runs extensions

Chrome on Android can't run extensions. Install one of these from the Play Store:

- **Quetta Browser**, or
- **Helium Browser**, or
- **Vivaldi** (recently added extensions).

Then load Nazar. The exact menu differs by browser; look for **Extensions → Developer mode → Load / Install from file (.zip or .crx)** and pick `nazar-<version>.zip`. If a browser only installs from the Chrome Web Store, try the next one on the list.

## 4. Restore your setup and log in

1. Open Nazar's **Settings** (Extensions → Nazar → Options).
2. **Settings → Run it on another device → Restore from backup…**, and pick the backup file.
3. In the same browser, open **myntra.com**, **amazon.in** and **flipkart.com** and **log in**, and open **blinkit.com**, **zepto.com** and **swiggy.com/instamart** once to set your delivery address. Nazar uses these logins.
4. If you track Shopify stores, click **Allow access** on the Products tab.

## 5. Keep it running

1. In Settings, click **Open the always‑on page** and leave that tab open in front.
2. Tap the page once. It should say **"Screen kept awake"**.
3. Phone settings:
   - **Developer options → Stay awake while charging: ON**. To get Developer options, tap **Settings → About phone → Build number** seven times.
   - **Battery → this browser → Unrestricted / Don't optimise.**
   - **Turn off automatic system updates and restarts**, or check on it after updates.
   - Dim the brightness all the way down to save the screen.
4. Plug the phone into a charger and leave it on home Wi‑Fi.

The always‑on page shows the last and next check, a green dot while all is well, and the latest changes. If Android pauses the browser's timer, the page starts the overdue check itself.

## Checking it's working

- You get a Telegram message the next time something changes.
- **Settings → Alerts → Send a test** sends a Telegram message right away.
- On the always‑on page, **Last check** should never be more than about 10 minutes ago.

## If something goes wrong

| What you see | Fix |
|---|---|
| Myntra or Amazon shows "blocked" | Open that site in the phone's browser and log in again. |
| Blinkit or Zepto prices are for the wrong area | Open the site in the phone's browser and set the delivery address. |
| "Check overdue" keeps showing | Battery optimisation is pausing the browser. Set it to Unrestricted (step 5.3). |
| No Telegram messages | In Settings, click **Send a test**. If Telegram shows an error, re‑paste the bot token and click **Find my chat** again. |
