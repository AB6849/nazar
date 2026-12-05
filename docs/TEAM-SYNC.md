# Team sync: one server, every Mac sees everything

One device, the **server**, checks prices all day. For example, a Windows laptop left on at home. Every other device is a **viewer**: your Mac, or your team's Macs. Viewers show the same prices, full history (overnight included) and desktop alerts, without visiting the shops themselves.

```
 Server (Windows laptop)          Relay (your Cloudflare)          Viewers (Macs)
 checks every 10 min    ──────▶   prices, history, changes  ◀────  popup, Price history, alerts
 Telegram alerts        ◀──────   product list              ◀────  add or edit products
```

- **Shop logins** (Amazon, Flipkart, Myntra) live only on the server. Viewers never need them.
- **Settings are shared too:** how often to check, which apps, alert rules, Telegram and the webhook. A customer's Mac can change everything without touching the server. Desktop notifications and the chime stay per device. The Telegram token is stored in your relay, on your own Cloudflare account.
- **The product list and pincodes** are shared. An edit on any device reaches the server and every other Mac within about a minute.
- **Run now on a viewer** asks the server to check. The server starts within a minute.

## 1. Put the relay online (once, about 5 minutes)

You need a free Cloudflare account (sign up at dash.cloudflare.com). Then, on your Mac:

```bash
sh relay/setup.sh
```

It logs you in to Cloudflare in the browser, creates the database, and deploys. At the end it prints two things:

- **Relay address**, for example `https://nazar-relay.your-name.workers.dev`
- **Setup key**: save it in a password manager. You only need it to create teams.

## 2. Create your team (once)

On the device that will be the **server**:

1. **Nazar → Settings → Team sync → First device? Create your team.**
2. Fill in the relay address, a brand name and the setup key, then click **Create team**.
3. You get a **team code** (`nzr_…`). Save it, and share it only with your team. Anyone with it can see and edit your products.

## 3. Connect the server

On the server, in the same card:

1. Pick **This device checks prices**.
2. Click **Connect**.

Its product list becomes the team's list, and it uploads the last day of history.

Keep the Telegram settings filled in **on the server only**, so each alert reaches your phone once.

**Pincodes:** Blinkit, JioMart, Zepto and Instamart are checked at every pincode in your list, wherever the server sits. Add a pincode on any Mac and the server checks it from the next run.

Flipkart Minutes, Amazon Now, BigBasket and DMart still price by the delivery address saved in the server's Chrome. Set that address once on the server (or over Chrome Remote Desktop).

**Shopify stores** added from any Mac are read through your relay, so nobody needs to click Allow access on the server.

**Updates come through the relay.**
- *App fixes* (when Blinkit, Zepto and the rest change their pages): every team device pulls them from the relay every 15 minutes. No new version, no reload.
- *New versions of Nazar*: install once per device, then they arrive by themselves. On Windows, give `setup.cmd` the relay address and team code. On a customer Mac, unzip the Mac kit (`dist/nazar-mac-kit-<version>.zip`) into **`~/Nazar`**, load the extension from there, then double-click **Install auto-updates.command**; if macOS blocks it, right-click it and choose Open. Not in Documents, Desktop or Downloads: macOS stops background updates from touching those folders. Each device checks the relay every hour, copies in the new build, and Nazar reloads itself.
- *To publish:* run `npm run pack`, then `cd relay && npx wrangler deploy`.
- Chrome doesn't let an extension download and run new code by itself, so this small helper (or a Chrome Web Store listing) is what makes updates automatic.

## 4. Connect each Mac

On each Mac:

1. **Settings → Team sync:** paste the relay address and the team code.
2. Pick **This device only shows prices**, then click **Connect**.

The Mac takes the team's product list and pulls the history, then updates every minute. It stops checking the shops itself.

To go back to checking on its own, click **Disconnect**.

## What it costs

Free on Cloudflare's free plan. The server uploads a check only when its price, MRP or stock changed, plus one reading an hour, so even ~1,000 checks per run fit in the free daily limits. If you add many brands, Cloudflare's $5/month plan removes the limits.

## If something goes wrong

| What you see | Fix |
|---|---|
| Popup says **Team server offline** | The server hasn't been in touch for 30+ minutes. Check it's on, plugged in, online, and signed in to Windows. |
| Settings says **Last sync failed: That team code isn't right** | Disconnect, then connect again with the code from the device that created the team. |
| Settings says **Couldn't reach the relay** | Check the internet, and that the relay address starts with `https://` and ends in `.workers.dev`. |
| A product edit didn't reach the other Mac | Wait a minute, or click **Sync now** on both devices. |

## For developers

Run the relay locally and test the whole flow:

```bash
cd relay && npm install && npm run db:local && echo SETUP_KEY=local-dev-setup-key > .dev.vars && npm run dev
```
```bash
RELAY_URL=http://localhost:8787 npm test
```
