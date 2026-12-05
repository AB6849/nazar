# Nazar

Keep a nazar on every shelf. A Chrome extension for D2C brands that checks price, MRP and stock on quick-commerce apps and marketplaces every 10 minutes, per pincode.

A Chrome extension (Manifest V3) that checks your products' **price, MRP and stock** on quick-commerce apps every 10 minutes, per location. It alerts on price changes, stock-outs and MAP violations, and can push every run to your own backend.

Supported: Blinkit, Zepto, Swiggy Instamart, Flipkart Minutes, Amazon Now, BigBasket / BB Now, JioMart, DMart Ready.

## Install (developer mode)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick this folder (`qcom-price-tracker`).
3. The settings page opens. Add your **pincodes** under Locations (coordinates are looked up automatically), then add **products**.
4. In the same Chrome profile, open each platform you track once. Set the delivery address and log in where the site asks. The tracker uses those sessions.

## How it works

```
chrome.alarms (every N min)
  └─ runner.runCycle()
       ├─ refresh remote config (optional, every 6h)
       ├─ install header rules (declarativeNetRequest: Origin/Referer per platform)
       ├─ build jobs: products × platforms × locations
       ├─ per platform, one request at a time (delay + jitter, circuit breaker); platforms in parallel
       │    └─ engine/fetcher → platform API with the browser's cookies → engine/parse
       ├─ IndexedDB history + "latest" snapshot
       ├─ diff vs previous → events (price_change, out_of_stock, back_in_stock, below_map)
       └─ desktop notification + optional webhook POST
```

- **`src/platforms.json`** holds each platform's endpoint, headers, body and response paths. The code doesn't hard-code any of them.
- **Locations come in two kinds:**
  - *headers* (Blinkit, JioMart): lat/long or pincode is sent with each request, so one browser checks every location.
  - *session* (Zepto, Instamart, Flipkart Minutes, Amazon Now, BigBasket, DMart): price is decided by the address saved on the site. These run once per cycle and are tagged with the location you mark as **Browser address**.
- **Instamart** is read from the product page on instamart.in (`/p/<slug>-<ID>`), which embeds price and stock for the address set in the browser.

## Price history

Every check is saved in the browser (IndexedDB) for the number of days set in Settings (90 by default). The **Price history** tab shows:

- **Price trend:** one line per app for a product over 7, 30 or 90 days, with the benchmark price. A dashed line means out of stock, and a gap means Nazar wasn't running.
- **Prices on a day:** every product's end-of-day price on each app (or the current price for today), the day's range and number of changes, and how long it was out of stock.

Click a day on the chart to open it in the table, or a product in the table to chart it. **Changes & export → Download CSV** exports the raw checks.

## When a platform breaks

APIs change. When a platform starts failing:

1. Settings → Products → click **test** on one of its listings. You see the parsed result and the first 4 KB of the raw response.
2. Fix the `request` or `parse` block for that platform in `src/platforms.json`, then reload the extension.
3. Better for a team: host a JSON file `{"platforms": {"blinkit": {...}}}` and set **Remote config URL**. Each listed platform replaces the bundled one on every install within 6 hours, with no new build.

### Parse spec reference

| key | meaning |
|---|---|
| `extract` | Regex to pull JSON out of an HTML page (`group`, `flags`, `unescape`). |
| `discontinued` | List of condition groups. If any group fully matches, the product is marked discontinued. |
| `root` | Path or list of candidate paths to the product node. The first one that also passes `match` wins. |
| `match` | Conditions `{path, eq:[…]}` / `{path, ne:[…]}` checked on the root node. |
| `list` + `listMatchFields` | Pick the item whose field equals the listing's `variant` or `pid`. Falls back to the first item. |
| `fields` | `name → path` or `name → [candidate paths]`. |
| `textFields` | `name → {regex, group, divisor}`, run on the raw body when the field is still empty. |
| `numbers` | Fields to coerce to numbers (`"₹1,049"` becomes `1049`). |
| `stock` | Rules: `{path, outOfStock:[…]}`, `{path, inStock:[…]}`, `{path, gt:n}`, `{path}` (truthy). The first rule whose path exists decides. |
| `stockDefault` | `"in"` or `"out"` when no rule's path exists. |

Path syntax: `a.b[0].c`, `a.0.c`, `slots[widget.widgetName=X&widget.id=Y].widget`, `$.from.root`, `@.str.#json.parsedKey`.

## Webhook payload

```json
{
  "source": "nazar",
  "runId": "run_1733130000000",
  "startedAt": 1733130000000,
  "finishedAt": 1733130042000,
  "totals": { "jobs": 120, "ok": 117, "failed": 3, "events": 4 },
  "events": [{ "type": "price_change", "productName": "…", "platform": "blinkit", "locationName": "…", "from": 220, "to": 189, "pct": -14.1 }],
  "observations": [{ "ts": 0, "productId": "…", "sku": "…", "platform": "zepto", "pid": "…", "locationId": "…", "ok": true, "price": 179, "mrp": 225, "inStock": true, "error": null }]
}
```

## Limits

- **The browser has to be running.** For true 24/7 checks every 10 minutes, run Chrome on an always-on machine (a mini PC or VM) with this extension, one profile per city if you need many session-mode locations.
- **Volume.** The settings header shows requests per run. Keep each platform to a few hundred requests per 10 minutes, and raise the delay if you see `http_429` or `blocked_or_logged_out`.
- **Terms of service.** Automated access to these platforms may break their terms. Track your own catalogue and competitors' prices at a modest rate. Don't resell the raw data.

## Development

```bash
npm test     # parser + URL-pattern tests (Node 20+)
```

The request specs are based on how existing price-comparison extensions call these platforms' public web endpoints. The code is written from scratch.

## Always-on on a spare Android phone

See [docs/PHONE-SETUP.md](docs/PHONE-SETUP.md). Build the install file with `npm run pack`.

## Website for customers

Customers don't need the extension: they sign in at the Nazar website, which shows the team's prices, changes and history and lets them edit products and pincodes. See [docs/WEBSITE.md](docs/WEBSITE.md).

## Team sync

One device (e.g. a Windows laptop left on at home) checks prices; every Mac shows them, with full history and desktop alerts, through a small relay on your own Cloudflare account. Setup: [docs/TEAM-SYNC.md](docs/TEAM-SYNC.md). Relay code: `relay/`.
