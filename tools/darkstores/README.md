# Dark-store map

Every Blinkit, Zepto and Instamart dark store in India: which store serves each pincode, and each store's
rough location. The website's coverage planner (Pincodes → Cover a city) and the Availability page's city
grouping use it. It was first built 12–13 Dec 2026 over about a day and a half, from the laptop.

## How it is built

The mapper asks each app which store serves a spot, using the same calls Nazar's checks make, from
the app's own page in a separate Chrome. That Chrome has its own empty profile, no extension and no
sign-ins, and the mapper drives it over the DevTools protocol on port 9333.

1. **Pincode centres.** Every pincode in India Post's directory, 19,258 with coordinates (`pins.json`):
   - Blinkit `/location/info` says whether Blinkit serves the pincode. For each served pincode, a
     product page names its store (`merchant_id`).
   - Zepto's serviceability lookup names its stores (primary first). It is asked for pincodes within
     20 km of a Blinkit one.
   - Instamart's product page names its store (`podId`). It is asked where Blinkit or Zepto serves.
2. **A 1.5 km grid** within 4 km of every served pincode, for each app. Stores sit closer together than
   pincode centres: in Bengaluru, pincode centres alone found about 40% of the stores.
3. **A finer pass** at the centre of each grid square whose corners touch 3 or more stores, where
   small stores hide.

Pacing: Blinkit one request every 1.5 s, Instamart 2.2 s, Zepto 3.3 s. Each pauses after an error, and
the Zepto tab reloads when Zepto blocks it. The answers go to `results/<task>.jsonl`, kept in git so the
map can be rebuilt without asking the apps again, and a stopped run resumes where it left off.

If Zepto keeps answering "Failed to fetch" for a long time (it did once, after about 4 hours), change
the delivery pincode by hand once in the mapper's own Chrome window, then restart the mapper; it
carries on. The Chrome profile it uses (`profile/`) holds that window's cookies and is never committed.

Finished 14 Dec 2026, 2:18 am: Blinkit 2,594 stores, Zepto 1,382, Instamart 1,236 (5,212 in all), in
29 states and union territories.

## Commands (from this folder)

```
node mapper.mjs all                       # or "blr" for Bengaluru only; resumable
node build.mjs ../../data/darkstores      # stores.csv, pincodes.csv, summary.json (for people)
node site-data.mjs results pins.json areas.json ../../data/darkstores/darkstores.json   # for the website
```

`npm run pack` copies `data/darkstores/darkstores.json` into the relay build. The relay serves it at
`GET /v1/darkstores`, only to a signed-in team. It is never a public file.

`pins.json` comes from `prep.py`. `areas.json` (pincode → post office name, such as "HSR Layout")
comes from `areas.mjs`. Both read India Post's directory (`raw/pincode.csv`, from the
dropdevrahul/pincodes-india repository).

## Limits

- Stores move and new ones open. Re-run every month or two. The mapper only asks about spots it
  hasn't asked before, so for a fresh map, move `results/` aside first.
- A store's location is the middle of the spots it was seen serving, not its real address.
- Zepto stores are counted by their primary store. A Zepto spot can also have a secondary store.
