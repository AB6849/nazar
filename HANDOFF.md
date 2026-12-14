# Nazar handoff

For a fresh Claude session continuing Nazar on the Windows laptop (`C:\Nazar`, cloned from `AB6849/nazar`). Written 2026-12-05, at version **1.6.8**, commit `e6ed92c`. You have none of the earlier conversation. This file, `docs/`, and the code are the record.

> **Read section 0 first.** This laptop is also the team's live price checker. A careless reload or a second copy of Nazar here breaks what customers see.

---

## 0. Before you touch anything on this laptop

- **This laptop is production.** Its Chrome runs Nazar in "This device checks prices" (server) mode, 24/7, lid closed on the charger. Every price customers see comes from here.
- **The running extension is not the git clone.** Chrome loads Nazar from:
  `C:\Nazar\nazar-windows-kit-1.5.0\Nazar\extension - load this folder in Chrome`
  The folder name says 1.5.0 but the contents are kept current by the auto-updater. Check: `chrome://extensions` → Nazar → Details → Source. **Do not edit files there by hand.** The updater overwrites them, and Nazar reloads itself when the manifest version changes.
- **If the git clone was put in `C:\Nazar` too**, it sits next to that folder. That's fine as long as the clone is never loaded in Chrome. Confirm where the clone actually is (`git rev-parse --show-toplevel`) before assuming paths.
- **Never "Load unpacked" the git clone in this Chrome profile.** Each folder gets its own extension ID, storage and alarms. A second copy connected as a server would double-check every shop and double-alert. To try changes, use another Chrome profile (or the Mac), connected as a **viewer** or not connected at all.
- **The shop logins and delivery addresses** (Amazon, Flipkart, Myntra and others) in this Chrome are what make prices right. Don't clear cookies or sign out.

---

## 1. What Nazar is, who uses it, current state

**Nazar** tracks price, MRP and stock of a brand's products every 30 minutes, per pincode, on:
- **Quick-commerce apps:** Blinkit, Zepto, Instamart, Flipkart Minutes, Amazon Now, BigBasket, JioMart, DMart.
- **Marketplaces:** Amazon, Flipkart, Myntra.
- **Shopify stores.**

It alerts on price changes, stock-outs and restocks, and sales below a "benchmark" (MAP) price. The internal package name is still `qcom-price-tracker`.

**Who uses it:** the owner (GitHub `AB6849`), testing with one brand: a Mamaearth catalogue of about 20 products and one pincode, 560102 (Agara, Bengaluru). The relay team is named **"Test"**. The plan is to sell to brands, one team per brand.

**Architecture** (decided, see section 4):

```
 Windows laptop (this one)          Cloudflare relay + website              Viewers
 Chrome extension, SERVER mode ──▶  Worker "nazar-relay" + D1 "nazar"  ◀── Mac Chrome extension (VIEWER mode)
 checks shops every 10 min          stores history, changes, config   ◀── Customers in any browser (website)
```

| Part | State |
|---|---|
| **Extension** (`manifest.json`, `src/`, `ui/`) | MV3, v1.6.8, working. Server mode on this laptop; viewer mode on the owner's Mac. Popup price table, Settings, Price history, Recent changes, search, desktop notifications, chime. |
| **Relay** (`relay/`) | Cloudflare Worker + D1, live. Team sync (push/pull/config/run requests), self-update channel, app-fix channel (`/v1/platforms`), Shopify fetch proxy, website accounts. |
| **Website** (`web/`, served by the relay) | **Live** at `https://nazarapp.online`. Sign in, Prices, Changes, Price history, Products, Pincodes, Team, Account. **No one has signed up on the live site yet**: the owner still has to become admin with the team code. |
| **Windows kit** (`scripts/windows/`) | `setup.cmd`/`setup.ps1`: power settings for lid-closed running while plugged in, Chrome at startup, hourly updater task. `undo.cmd` reverts it. Installed on this laptop. |
| **Mac kit** (`scripts/mac/`) | `update.sh` + `Install auto-updates.command` (launchd). Built, but **not used** on the owner's Mac (see section 4). |
| **Auto-update** | **Extension code:** the relay serves the newest build. This laptop's scheduled task copies it into the extension folder hourly, and the extension's `selfcheck` alarm reloads it within about 5 minutes. **App fixes** (`src/platforms.json`): every team device pulls `/v1/platforms` every 15 minutes, with no reload needed. |

**Version history this session:**
- 1.6.5: price-source tracing.
- 1.6.6: fixed the "Rule with id 1000 does not have a unique ID" race.
- 1.6.7: change-only uploads.
- 1.6.8: Amazon MRP rule fix.

This laptop was on 1.6.6 and was due to auto-update to 1.6.8 within the hour. **Verify** on `chrome://extensions`.

---

## 2. Everything deployed

**Cloudflare:** the owner's `amalbobby9295@gmail.com` account (free plan), which also holds the `nazarapp.online` domain. The relay was moved there from the `amalbobby306` account on 2026-12-05, with its data. Wrangler on the Windows laptop and on the owner's Mac is logged in to it (on the Mac, that replaced the `amalbobby306` login the owner also uses for Traben, so Traben deploys from the Mac need `npx wrangler login` as amalbobby306 again). `relay/wrangler.toml` pins Nazar's `account_id`, so a Nazar deploy fails instead of landing in another account; on any other machine run `cd relay && npx wrangler login` as that email before a deploy, or the deploy fails (or lands in the wrong account).

| Thing | Name / value |
|---|---|
| Worker | `nazar-relay` → `https://nazarapp.online` (and `www.`). The workers.dev address is switched off in `relay/wrangler.toml`. |
| D1 database | `nazar`, id `05f7830d-3f75-4674-8ca5-189bf19d8839`, binding `DB` (in `relay/wrangler.toml`) |
| Static assets | `relay/build` (binding `ASSETS`, `run_worker_first = true`). `build/web` is the public website. `nazar.zip`, `windows-kit.zip`, `latest.json` and `platforms.json` are only reachable through authenticated `/v1/update/*` and `/v1/platforms`. |
| Worker secret | `SETUP_KEY` (lets someone create teams via `POST /v1/teams`). The value is in the owner's password manager, not in git. |
| DB schema | `relay/schema.sql` for fresh installs. The live DB **has** had `relay/migrations/001-website.sql` applied (users, sessions, invites, `observations.series`, two new indexes). Don't run it again: the `ALTER TABLE` fails a second time. |
| Domain | **`nazarapp.online` is connected** (registered at BigRock, nameservers on Cloudflare). `routes` in `relay/wrangler.toml` must stay above the `[[d1_databases]]` and `[assets]` sections, or wrangler reads it as part of them and ignores it. |
| Teams in D1 | One live team, "Test". The team code (`nzr_…`) is a secret. It was pasted into a chat once, so consider rotating it (no rotate feature exists yet). |

**Live:** relay, sync, updates, app-fix channel and the website, all at `https://nazarapp.online`.
**Pending:** the first admin signup, web push alerts, and password reset (needs an email provider).

### Commands

Tests (Node 20+; installs `fake-indexeddb`):
```
npm install
npm test
```

End-to-end tests against a local relay (the relay and website tests skip without `RELAY_URL`):
```
cd relay
npm install
npx wrangler d1 execute nazar --local --file=schema.sql
npm run dev
```
Then, in a second terminal at the repo root (PowerShell syntax):
```
$env:RELAY_URL="http://localhost:8787"; npm test
```
The local dev relay needs `relay/.dev.vars` containing `SETUP_KEY=local-dev-setup-key`, which is the value the tests expect.

**Release a new version:**
1. Bump `"version"` in `manifest.json`. Devices only reload when it changes.
2. Run `npm test`.
3. Run `npm run pack`. This builds `dist/*.zip`, `relay/build/` (extension zip, Windows kit, `platforms.json`, `latest.json`, the website) and syncs `.local-installs`.
4. Run `cd relay && npx wrangler deploy`. This publishes the website and makes the new build available. Team devices pick it up within the hour.
5. Commit and push.

An app-fix-only change (just `src/platforms.json`) still needs pack + deploy, but no version bump: devices pull it within 15 minutes.

**Connect the domain** (once the owner adds `nazarapp.online` in Cloudflare and switches nameservers at their registrar, and the zone shows **Active**):
1. Uncomment `routes` in `relay/wrangler.toml`.
2. Run `npx wrangler deploy`.
3. Test `https://nazarapp.online/`.
The cookie is host-only and the Content-Security-Policy is `'self'`, so the site works on any host.

**Read-only look at live data:**
```
cd relay
npx wrangler d1 execute nazar --remote --json --command "SELECT name, server_seen_at, config_version FROM teams"
```
Ask before any write or delete on the live database.

---

## 3. Local-only and git-ignored files that matter (names and keys only)

| File | Where | Purpose | Keys |
|---|---|---|---|
| `relay/.dev.vars` | repo, git-ignored | Secrets for `wrangler dev` (local relay only) | `SETUP_KEY` (tests expect `local-dev-setup-key`) |
| `update-config.json` | `C:\Nazar-kit\` on this laptop, ACL'd to the owner | Read by the hourly "Nazar update" scheduled task (`C:\Nazar-kit\update.ps1`) | `relay` (relay URL), `code` (team code, **secret**), `extensionDir` (the folder Chrome loads, see section 0) |
| `update.log` | `C:\Nazar-kit\` | Updater log: "updated X -> Y" or "update check failed: …" | — |
| `update.conf` | next to `update.sh` in a Mac kit install (`~/Nazar`) | Mac launchd updater config (unused right now) | `RELAY`, `CODE` (secret), `EXT` |
| `.local-installs` | repo root, git-ignored | One absolute path per line. `npm run pack` copies the fresh build into each listed folder, manifest last. On the Mac it lists the folder the Mac's Chrome loads Nazar from. On this laptop, **leave it absent** unless you deliberately want pack to overwrite a loaded copy. | — |
| `dist/`, `relay/build/` | git-ignored | Generated by `npm run pack` | — |
| `relay/.wrangler/` | git-ignored | Local D1 state for `wrangler dev` | — |

The Windows kit also leaves these on this laptop:
- the **"Nazar update"** scheduled task (hourly, runs `update.ps1` hidden);
- a Chrome startup shortcut;
- power, Wi-Fi and Windows Update tweaks, which `undo.cmd` reverts.

Inside Chrome, `chrome.storage.local` holds the `sync` object (`mode`, `url`, `code`, cursors), plus `settings`, `products`, `locations`, `latest`, `recentEvents`, `runState` and `pushSent`. Price history lives in IndexedDB `qcomTracker`.

---

## 4. Decisions and why (including what we tried and dropped)

**Architecture**
- **The Windows laptop is the checker; Macs and the website are viewers.** Home Wi-Fi and a real signed-in Chrome get blocked far less than a data-centre server. Shop logins and delivery addresses live in one place. The laptop is free hardware. **Never suggest removing Nazar from the Mac.** The owner treats it as the customer device that must show notifications.
- **The crawler stays a Chrome extension.** It needs the browser's own sessions, cookies and addresses, the declarativeNetRequest header rewrites for Blinkit, Zepto and Myntra, and a residential IP.
- **Customers use a website, not the extension.** An unpacked developer-mode extension isn't viable for customers. A website needs no install, updates instantly and works on phones.
- **Own Cloudflare relay (Worker + D1), free plan.** Chosen over a VPS (a VPS script was discussed, then dropped) and over third-party sync.

**Security**
- **The team code is a device key.** The relay stores only its SHA-256, never the code.
- **Website accounts use email and password:**
  - PBKDF2-SHA256 with 100k iterations (the Workers maximum);
  - an HttpOnly, SameSite=Lax cookie holding a random token, stored as a SHA-256 hash;
  - after 6 failed sign-ins, the account locks for 15 minutes;
  - every cookie-authenticated write must carry an `X-Nazar: 1` header (CSRF protection), and sign-in and sign-up require it too.
- **Website signup:**
  - the first admin signs up with the team code;
  - everyone else joins by single-use invite links valid for 7 days;
  - `POST /v1/push` is device-only.

**Updates**
- **Updates arrive through the relay.** Chrome won't let an extension replace its own code, so an OS helper copies files: a Windows scheduled task, or on Mac launchd. The extension's `selfcheck` alarm (every 5 minutes) reloads it when the on-disk manifest version changes and no run is in progress.
- **Dropped: the Mac launchd updater on the owner's Mac.** macOS privacy protection (TCC) blocks background jobs from writing to `~/Documents`, `Desktop`, `Downloads` and iCloud folders, and it falsely logged success. It was replaced by `pack.sh` syncing `.local-installs` on the dev Mac. The Mac kit still exists for customer Macs, but must be installed in `~/Nazar`.
- **App fixes (`platforms.json`) are served by the relay** and pulled every 15 minutes, so a broken selector is fixed without a release.

**Data**
- **Change-only uploads.** The server uploads a check only if price, MRP, stock, error or discontinued status changed, plus one reading per series per hour (`changesOnly` in `src/sync.js`, record kept in `pushSent`). That cuts D1 writes by roughly 6–10×. Chart gaps are drawn only after 75 minutes (`GAP_MS` in `src/history.js`), so hourly readings draw continuous lines.

**Locations and prices**
- **Per-pincode checks:**
  - Blinkit and JioMart pass latitude/longitude in headers;
  - Zepto and Instamart get their location cookies written per pincode, then restored (`src/locations.js`). Zepto's dark store comes from its serviceability API.
  - Amazon and Flipkart (1.6.18, `locationMode: "switch"`) keep the pincode on their own servers per browser session. Before each pincode's checks Nazar tells the site to deliver there, then sets it back (`SWITCHERS` in `src/locations.js`).
    - Flipkart: a request's `locationContext.pincode` is saved, but **the answer is for the pincode saved before it**. So one small request (pageUri `/`) saves the pincode, and the product and search pages after it are for there. Its search pages follow the saved pincode, so brand pages are read per pincode, and audited per brand per pincode.
    - Flipkart sessions belong to one numbered API server (`1.rome…`, `2.rome…`). The wrong one answers 406 "DC Change" with the right number; the fetcher switches (`romeServers`). This was likely behind earlier `http_406` skips.
    - Amazon: the same calls its "Deliver to" box makes. The home page gives the box's token, the box gives the form's `CSRF_TOKEN`, then `address-change` gets the pincode. Afterwards it's set back to the pincode the home page showed. `checkPincode` rejects any product page whose "Deliver to" line names another pincode (`wrong_location`). **Not yet checked against live Amazon** (the Chrome extension tools can't open amazon.in, and plain HTTP gets a captcha): watch the first checks on this laptop.
  - Myntra (1.6.18, `delivery` in `platforms.json`): price, MRP and stock are the same at every pincode (checked live), so each product is read once. Then one delivery check per pincode (`/gateway/v3/serviceability/check`, the site's own pincode box) covers all products. A product Myntra won't ship to reads as out of stock there, with `serviceability: "not_deliverable"` ("No delivery here" on the site). The check needs each size's SKU, seller and warehouses, kept from product-page reads in `deliveryItems` (`src/delivery.js`).
  - Flipkart Minutes, Amazon Now, BigBasket and DMart still price at the delivery address saved in this laptop's Chrome.
- **Strict price parsing and alert guards:**
  - numbers must be bare or carry a currency mark;
  - a wild jump (a drop to under 30%, a rise past 3×, or below 10% of MRP) must repeat before it's accepted, and is never accepted while out of stock;
  - no price alerts while out of stock.
  These were added after a ₹5 out-of-stock price fired false alerts.
- **Price-source tracing.** Every parsed price records `source.price`/`source.mrp` as `{rule, value, around}`, plus `pageLocation` on Amazon. Hovering a price shows it. This is how mismatches get diagnosed (see section 6).
- **Shopify stores the server lacks permission for** are fetched through the relay (`/v1/fetch`, restricted to `/products/<handle>.js`).

**Scan speed (1.6.16)**
- **Brand pages** (`src/batch.js`, a `batch` block per app in `platforms.json`):
  - Flipkart (40 a page) and Myntra (50 a page, its `gateway/v4/search` API) are read from the brand's search results, paging until every tracked product has been seen. The brand is `product.brand`, else the first word of the name.
  - Products on no page are remembered (`batchHints`) and checked on their own page. A full re-read happens every 6 hours.
  - Every check also reads 2 brand-page products from their own product page. If any disagrees (more than ₹1, or stock), that app's brand-page readings are dropped for that check, and every product gets its own page.
  - The result is in `runState.brandPages`: wanted, found, pages, audited, used, mismatch.
  - Measured on 2026-12-06: 11 of 12 Flipkart prices matched the product page exactly, 1 was off by ₹1.
  - Kill switch: drop the app's `batch` block from the relay's `platforms.json` (devices pull it within 15 minutes, no release).
- **Zepto's request limit (1.6.17):** the first Growth-size check (22:48 on 2026-12-06) had Zepto block the phone after about 100 requests in 317 seconds, and it stayed blocked on the retry a minute later. A bot-check pass renewed at 258 s didn't help, so it's a rate limit (AWS WAF rate rules count per address over 5 minutes), not an expired pass. Zepto now has `minSpacingMs: 4000` (no more than 75 requests per 5 minutes) and `coolDownMs: 300000`: when the circuit breaker would give up, it pauses 5 minutes once, re-checks, carries on, and raises Zepto's pacing for the next check. Both are in `platforms.json`, so they can be tuned from the relay without a release.
- **1.6.19 fixes (2026-12-07):**
  - Amazon's pincode switch failed at every pincode (`location_failed`, even at the home pincode, since 1.6.18). Amazon's home page answers a plain request with an AWS WAF bot-check challenge (202, `x-amzn-waf-action: challenge`), which the switch read as the home page. The switch's page reads (`sitePage` in `src/locations.js`) now pass the challenge like product checks do: load the site once in a tab (at most once a minute), then ask again. Still challenged gives `blocked_or_logged_out`, which counts as temporary and gets retried.
  - Myntra's brand pages stopped after page 1. Its own site asks page 2 with `o=49` and page 3 with `o=99`, with `plaEnabled=true` (seen in its network calls), and the batch block now does the same (`offsetShift: -1`). A page with nothing new is now an error (`batch_pages_repeat`), not "end of results", so it no longer marks products as on no page. The memory of missing products (`batchHints`) carries a signature of the request and is forgotten when the request changes.
- **1.6.20:** a shop with `minSpacingMs` (Zepto) gets no extra pacing on top of it. The 21:52 check on 2026-12-07 took 37 minutes (Zepto 7–9 s a product) because each recovered block also doubled Zepto's pacing for the next check, so the 22:22 check was skipped. The 4-second floor already keeps Zepto under its limit, and the 5-minute pause still handles a block. The next step for Zepto is brand pages (about 249 requests a check now).
- **1.6.21: no check can hang the phone.** From 8 Dec 08:32 to 12 Dec 2026 the phone finished no check while still syncing every minute: a check was stuck on a request that never answered, and its heartbeat kept `runLock` fresh, so every alarm and "Run now" was turned away as already running. Which request it was is unknown (no remote console on the phone); Zepto's serviceability lookup had no timeout and is the likeliest. Now:
  - every request has a time limit (Zepto lookup, platform config, relay calls, webhook);
  - a check is limited to 1.5× the interval (45 min at 30): a shop still busy then is cut off, its unchecked products read `timed_out`, the rest is reported, and `runState.timedOut` names the shop;
  - the heartbeat stops renewing the lock 5 minutes past the limit, whatever is stuck.
- **1.6.22: live progress.** While a check runs, the phone adds its progress to the minute poll (`progressParam` in `src/sync.js`: started, done of total, when the count last moved, per app). The relay keeps it as `run_state.progress` and clears it when the phone stops sending it. The phone's own `runState` push at the end of a check replaces it too. The website (`web/status.js`) shows "Checking now · 312 of 858", or in red "Check stuck at N of M" once the count hasn't moved for 10 minutes. With no progress and nothing finished for 1.5 intervals, it shows "No check has finished since …".
- **Checker alerts by mail (relay, Dec 2026).** A cron every 5 minutes (`relay/src/watchdog.js`, using the same `web/status.js` logic as the website) mails when a team's checker is offline (30 min), stuck (no progress for 10 min) or has stopped finishing checks. It mails again every 6 h while it stays broken, and once when it's back. The state lives in the `alert_state` table (`migrations/003-alert-state.sql`). Mail goes through Cloudflare Email Routing, which is free: the recipient is the secret `ALERT_TO` and must be a verified destination address; the sender is `ALERT_FROM` = alerts@nazarapp.online. Without the secret it does nothing. The `[[send_email]]` binding in `relay/wrangler.toml` is commented out until Email Routing is on (a deploy may refuse it before that), so website releases don't wait for the mail setup. To turn alerts on: enable Email Routing on nazarapp.online, verify the recipient, `npx wrangler secret put ALERT_TO`, run `migrations/003-alert-state.sql` on the live database, open Workers in the Cloudflare dashboard once (that creates the workers.dev subdomain Cloudflare needs before it accepts a cron; `workers_dev = false` keeps it unused), uncomment the cron and the binding in `relay/wrangler.toml`, deploy.
- **1.6.23: one read per dark store (Zepto, Blinkit, Instamart).** Zepto's pincode lookup already names the store(s) serving a spot (primary + secondary). `useLocation` returns it as `restore.store`. The runner reads each product once per store and copies the reading, with no request, to every other pincode served by the same store(s) (`sameStoreAs: <locationId>` on the copy). Only good readings are copied, so a failed one is checked at each pincode. `runState.sameStore.zepto = { copied, stores: {locationId: store} }`. This is safe because a Zepto product page answers only from the store cookies we set. Pincodes in different cities share nothing, so it only pays once several pincodes sit in one city. Blinkit and Instamart join too. Each product response names the store that answered: Blinkit `cart_item.merchant_id`, Instamart `podId` (parse field `storeId`, kept on the reading as `store`). Both were checked live on 12 Dec 2026: Agara, Koramangala and Bandra each get a different store. Each pincode's first reading names its store, and the rest of that pincode's products are copied from an earlier pincode with the same store. So those apps are checked pincode by pincode (the list is sorted by location).
- **Coverage spots (1.6.23, built 13 Dec 2026, not released yet).** A location can carry `apps: [...]`: it is checked only on those apps (`checkedHere` in `src/locations.js`, used by `buildJobs` and Myntra's per-pincode delivery check). The website's coverage planner adds one per dark store, named after its area, with `darkStores: {app: storeId}` for display. `runState.version` now says which Nazar the checker runs. The website offers "Add spots" only from 1.6.23, so an older checker never gets spots it would check on every app. Moving to a pincode on Zepto (its store lookup) and on Amazon and Flipkart (their pincode box) now counts as a request and is paced like one: dozens of spots would otherwise fire dozens of unpaced Zepto lookups (Zepto blocks at ~100 requests in 5 minutes). Spots upload an unchanged reading every 6 hours instead of every hour (`SPOT_HEARTBEAT_MS` in `src/history.js`), and their charts allow a 6¼-hour gap (`gapFor`). The live relay stored 13.5k readings a day for 1,032 series on 13 Dec, and each insert costs about 4 row writes because of the 3 indexes: roughly 54k of D1's free 100k a day. A city's spots at hourly uploads would pass that limit.
- **Dark-store map (13 Dec 2026).** Every Blinkit, Zepto and Instamart store in India, mapped from the laptop by `tools/darkstores/` (see its README). People-readable CSVs are in `data/darkstores/`. The website's copy is `data/darkstores/darkstores.json`, about 500 KB (170 KB compressed); `npm run pack` puts it in the relay build, and the relay serves it at `GET /v1/darkstores` to a signed-in team only, never as a public file.
- **Website: coverage, availability, changes (13 Dec 2026, not deployed yet).**
  - **Pincodes → Cover a city.** The planner (`web/coverage.js`) shows how many of a city's stores your places read from, and adds the fewest spots that cover the rest (greedy set cover; ties go to real pincode centres). "Fit in each check" adds only as many stores as one check can do in the interval. Its estimate is about 2.9 s a request (Zepto 4 s), plus Zepto's lookup per place, using 80% of the interval. Those stores are spread across the city, each as far as possible from those already covered. "Every store" is blocked when a check would outrun the interval. Each place shows the store it reads from on each app: the store the app itself named in readings first, then the map's spot within 300 m.
  - **Availability page** (`web/overview.js`). Per city (the district of a place's pincode), for each product on each app: in stock at how many places, the price range, and how many sell below the benchmark. Click a cell for the places. Summary tiles at the top. **Download CSV** gives a row per product, app and place, with its dark store. The file starts with a BOM and keeps formula-looking cells as text.
  - **Changes page.** Filters by app, kind of change, place ("Your pincodes only" hides spots) and product. The same change at many places in one check (within 45 minutes) is one row, "at N places", which opens the list. Download CSV.
  - The Prices page and the extension popup list spots after your pincodes, and show only a spot's own apps.
- **Spread checks:** a scheduled check spaces each app's requests over half the interval (15 of 30 minutes, `SPREAD_SHARE` in `src/runner.js`), timed from the start of the last request, instead of firing them back to back. Shops see a steady trickle, not a burst. "Run now" isn't spread.

**Dropped or deferred**
- **Telegram alerts:** the code exists (`src/telegram.js`), but the owner said "idc about that". Don't extend it.
- **Not built yet:** licence/trial system, VPS script, Chrome Web Store listing.

**Brand and domain**
- "Nazar" (the evil-eye amulet: keeping watch). The `.com` and `.online` were taken, so the owner bought **nazarapp.online**. Product name stays "Nazar" everywhere; the domain is only the address.

---

## 5. How the owner likes to work

**Tone and communication**
- Casual, direct and fast ("bro"). Answer in plain language with short, concrete steps. No jargon walls.
- When they report a problem, find the cause from data (the relay, logs, live pages) before theorising. They get frustrated by vague answers and by wrong prices. Verify against the live site.
- Give exact commands to paste, with the right folder paths. They often paste output back. Notice mistakes in it, like a URL pasted where a code was asked for.

**Just do vs ask**
- **Just do:** build what they ask end to end — implement, test, deploy the relay, update docs — without asking permission at each step.
- **Ask first:** product or pricing decisions, anything destructive on live data, deleting things, spending money.

**Secrets**
- Tell them to paste secrets into the terminal or form, never into chat.
- Never store their cookies or credentials anywhere.

**Avoid hassle**
- They hate manual steps ("such a hassle to keep unloading new versions"). Prefer solutions that update themselves.
- Don't re-raise things they rejected: Telegram, removing Nazar from the Mac.

**UI and copy**
- Brand: "chalk paper" background (`#f6f4ef`), Nazar Cobalt `#1f3db8` accent, cobalt gradient masthead, the logo is the drawn word **nazar** with an eye (ring + pupil) in each a: `icons/wordmark.svg`, shown through the `.wordmark` CSS class in the current text colour. No separate eye symbol next to it. The square icon (`icons/mark.svg`, `icon*.png`) is the eye-a on cobalt. Sheet: `docs/brand/wordmark.html`. Bricolage Grotesque for headings, Inter for body. Green, amber and red only carry meaning (in stock, below benchmark, out of stock). See `ui/style.css` and `docs/brand/`.
- Clickable product links everywhere. Search boxes ("/" focuses, Esc clears). Changes highlighted, not buried. Hover tooltips for detail.
- Copy is short, human and specific: "Out of stock", "₹47 below ₹240", "Checking laptop offline since 2h ago". Prices as `₹1,234` (en-IN).
- **Phone layout matters** for the website (the product column stays pinned while you swipe through apps).

---

## 6. Known bugs, half-finished work, next steps (priority order)

1. ~~Connect `nazarapp.online`~~ Done 2026-12-05 (relay moved to the `amalbobby9295` Cloudflare account; see section 2). The owner's Mac is repointed to `https://nazarapp.online` (viewer mode) and on 1.6.9, and its wrangler is logged in to the `amalbobby9295` account (1.6.9 was deployed from it on 2026-12-05). Still to do there: set the `SETUP_KEY` secret in the new account (checked 2026-12-05: none set, so `POST /v1/teams` can't create teams yet), and (only when the owner says so) delete the old Nazar copies in the `amalbobby306` account.

   > **The `amalbobby306` Cloudflare account also holds the owner's other projects (Traben).** The only Nazar things there are the worker **`nazar-relay`** and the D1 database **`nazar`**. Never delete, deploy over, or change anything else in that account, and ask the owner before touching even those two. Check which account wrangler is logged in to (`npx wrangler whoami`) before any deploy, delete or database command.
2. **The owner becomes the website admin:** open the site → "set up your team with its team code" → paste the code. Then invite people.
3. **Confirm this laptop is on 1.6.8.** Check `chrome://extensions` and `C:\Nazar-kit\update.log`. Then check that Amazon MRPs are no longer equal to the price: hover a price and look for `class="…basisPrice"` as the MRP rule.
4. **Price mismatches vs what people see.** Amazon, Flipkart, Myntra, Flipkart Minutes, Amazon Now, BigBasket and DMart price at **this Chrome's** saved address and login. The owner's Mac was set to Gurgaon 122503, while the tracked pincode is 560102. That explained ₹263 vs ₹297 on Amazon.
   - Make sure this Chrome is signed in and set to 560102 on each.
   - ~~Per-pincode support for Amazon, Flipkart and Myntra~~ Done in 1.6.18 (see section 5). Amazon's switch isn't verified live yet: after the first check on 1.6.18, look for `location_failed` or `wrong_location` on Amazon at 400050 / 122002. Still at the browser's address: Flipkart Minutes, Amazon Now, BigBasket, DMart.
5. **No password reset on the website.** There's no email provider. Options: an admin-driven reset (an admin generates a one-time reset link, like invites), or adding an email service.
6. **No alerts on the website.** Next: Web Push (VAPID keys as Worker secrets, a service worker in `web/`, subscriptions in D1, sent from the relay when `/v1/push` brings new events). Email or WhatsApp are alternatives.
7. **Team code rotation.** Add a relay endpoint (admin-only) that issues a new code and updates the hash. Devices then need the new code: this laptop's extension, `C:\Nazar-kit\update-config.json`, and the Mac.
8. **CSV product import on the website.** The extension has it (`ui/csv.js`).
9. **Windows desktop notifications don't appear here, though the chime plays.** Nazar does create them; Windows hides them. Check Focus Assist / Do Not Disturb, Settings → System → Notifications → Google Chrome (banners on). Low priority: this laptop is a server.
10. **Stale `latest` entries** for a deleted location (`l_mx5rp7ayykjd`) linger in the relay. Prune `latest` keys whose location or product is no longer in the config.
11. **Scale.** About 3.3 s per check per app; apps run in parallel. The 10-minute window holds about 170 checks per app (~170 products at 1 pincode). Ideas:
    - per-app check intervals (marketplaces every 30 minutes);
    - a second checker device with the work split between them;
    - watch for Amazon, Flipkart or Myntra blocking (the circuit breaker is in `src/runner.js`).
12. Wrangler 4.86 is pinned in `relay/package.json` (`^4`). An update is available but untested.

**Half-finished or rough edges:**
- `scripts/pack.sh` is a POSIX shell script (see section 7).
- The website has no "Show changes only" filter on the Changes page, and no CSV export.
- The extension's Settings history export reads local IndexedDB only.

---

## 7. Mac-specific things and their Windows equivalents

| Mac thing | What it does | On Windows |
|---|---|---|
| `scripts/pack.sh` (`sh`, `zip`, `unzip`, `rsync`, `cp -R`, `mktemp`) | Builds every zip, `relay/build/` and the website, and syncs `.local-installs` | **Done:** `scripts/pack.ps1` builds the same files with no extra tools, and `npm run pack` picks the right script for the OS. Keep the two scripts in step. `.gitattributes` keeps LF line endings in the working tree so a Windows build matches a Mac one. Leave `.local-installs` empty or absent here. |
| `relay/setup.sh` | One-time relay creation (already done; don't rerun for the live relay) | Git Bash, if ever needed for a new relay |
| `scripts/mac/update.sh` + `Install auto-updates.command` (launchd `com.nazar.update`, reads `update.conf`) | Hourly self-update on customer Macs | Already covered by `scripts/windows/update.ps1` + the "Nazar update" scheduled task (reads `update-config.json`) |
| macOS privacy protection (TCC) blocking `~/Documents`, `~/Desktop`, `~/Downloads`, iCloud | Why Mac installs must live in `~/Nazar` | No equivalent, but **avoid OneDrive-synced folders** (`Documents` is often redirected to OneDrive). Loading from there caused "Manifest file is missing" before. Use plain `C:\` paths. |
| `pmset` (`sudo pmset -c disablesleep 1`), dark wakes | Mac staying awake with the lid closed | `scripts/windows/setup.ps1` handles it with `powercfg`: lid action "do nothing" and no sleep on AC, Wi-Fi power saving off, Windows Update active hours and no auto-reboot while signed in |
| `.local-installs` on the Mac lists `~/Documents/nazar-1.5.0` | Dev Mac's viewer copy, updated by pack | This laptop's live copy updates through the scheduled task. Don't add it to `.local-installs` unless you mean to push untested builds into production. |
| Line endings | — | `.ps1` and `.cmd` files must stay **ASCII with CRLF** (PowerShell 5 misreads UTF-8 without BOM; `.cmd` needs CRLF). Keep `core.autocrlf` sensible and don't add non-ASCII characters to them. |
| Shell examples in docs use `VAR=x cmd` | — | PowerShell: `$env:VAR="x"; cmd` |

---

## Map of the code

| Area | Files |
|---|---|
| Background worker, alarms, messages | `src/background.js` |
| One check cycle | `src/runner.js` |
| Fetching and parsing | `src/engine/` |
| Per-app config | `src/platforms.json` |
| Team sync (server push, viewer pull, config, change-only uploads) | `src/sync.js` |
| Relay routes | `relay/src/index.js` |
| Website accounts | `relay/src/auth.js` |
| Website | `web/app.js` (single page, hash routes; reuses `ui/shared.js`, `ui/history-view.js`, `src/latest.js`, `src/history.js` and others via `relay/build/web/ext/`) |
| Docs | `docs/TEAM-SYNC.md`, `docs/WINDOWS-SETUP.md`, `docs/WEBSITE.md` |
| Earlier assistant's project memory | `docs/handoff-memory/` |
