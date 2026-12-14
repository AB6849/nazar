// Dark-store coverage: which Blinkit, Zepto and Instamart store each tracked location reads from, how
// much of a city's stores that covers, and the fewest spots that would cover the rest.
// Pure functions over the map the relay serves (GET /v1/darkstores, built by tools/darkstores).
//
// Map shape (tools/darkstores/site-data.mjs):
//   regions: [[district, state]], stores: { app: [[id, lat, lon, region, points, pincode]] },
//   spots: [[lat, lon, pincode, exact, region, storeIx per app (or -1)]], areas: { pincode: name }

export const COVER_APPS = ['blinkit', 'zepto', 'instamart'];
const SPOT_STORE = 5; // first store column in a spot

const km = (aLat, aLon, bLat, bLon) => {
  const dy = (aLat - bLat) * 111.2;
  const dx = (aLon - bLon) * 111.2 * Math.cos(((aLat + bLat) / 2) * Math.PI / 180);
  return Math.hypot(dx, dy);
};

/** The map's districts with their store counts per app, biggest first. */
export function regionList(map) {
  const counts = map.regions.map(() => Object.fromEntries(map.apps.map((a) => [a, 0])));
  for (const a of map.apps) for (const s of map.stores[a]) counts[s[3]][a]++;
  return map.regions
    .map(([district, state], i) => ({ i, district, state, label: [district, state].filter(Boolean).join(', '), counts: counts[i], total: Object.values(counts[i]).reduce((x, y) => x + y, 0) }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}

/** Districts whose name or state matches the text ("bang", "mumbai", "karnataka"). Common city names are matched too. */
const ALIASES = { bangalore: 'bengaluru', bombay: 'mumbai', gurgaon: 'gurugram', madras: 'chennai', calcutta: 'kolkata', delhi: 'delhi', noida: 'gautam buddha nagar', 'greater noida': 'gautam buddha nagar', ahmedabad: 'ahmadabad', mysore: 'mysuru', vizag: 'visakhapatnam', poona: 'pune' };
export function findRegions(regions, text) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return regions;
  const alias = Object.entries(ALIASES).filter(([k]) => k.startsWith(q) || q.startsWith(k)).map(([, v]) => v);
  return regions.filter((r) => {
    const l = r.label.toLowerCase();
    return l.includes(q) || alias.some((a) => l.includes(a));
  });
}

/** A store's display name: the area it sits in ("Blinkit · HSR Layout"). */
export function storeName(map, app, ix) {
  const s = map.stores[app][ix];
  return s ? map.areas[s[5]] || s[5] || s[0] : '';
}

/**
 * Which store (index into map.stores[app]) a location reads from on each app.
 * Best evidence first: the store the app itself named in this location's readings (Blinkit, Instamart
 * name it on every product; Zepto's pincode lookup names it, kept in runState.sameStore); then the
 * mapped spot at the same place (within 300 m); then nothing (unknown, not guessed from farther away).
 * `seen` = { app: storeId } for this location, from the readings.
 */
export function storesAt(map, location, seen = {}) {
  const out = {};
  for (const app of map.apps) {
    const id = seen[app] != null ? String(seen[app]).split('+')[0] : null;
    if (id) {
      const ix = indexOf(map, app, id);
      if (ix >= 0) { out[app] = ix; continue; }
    }
    let best = -1, bd = 0.3;
    for (const sp of map.spots) {
      const st = sp[SPOT_STORE + map.apps.indexOf(app)];
      if (st < 0) continue;
      const d = km(location.latitude, location.longitude, sp[0], sp[1]);
      if (d < bd) { bd = d; best = st; }
    }
    if (best >= 0) out[app] = best;
  }
  return out;
}

const ixCache = new WeakMap();
function indexOf(map, app, id) {
  let m = ixCache.get(map);
  if (!m) { m = Object.fromEntries(map.apps.map((a) => [a, new Map(map.stores[a].map((s, i) => [s[0], i]))])); ixCache.set(map, m); }
  return m[app]?.get(String(id)) ?? -1;
}

/** Stores the app named per location, from the latest readings and the last check's run state. */
export function seenStores(latest = {}, runState = {}) {
  const seen = {}; // locationId -> { app: storeId }
  for (const o of Object.values(latest)) {
    if (!o?.store || !o.locationId || !COVER_APPS.includes(o.platform)) continue;
    (seen[o.locationId] ||= {})[o.platform] ??= String(o.store);
  }
  for (const [app, info] of Object.entries(runState.sameStore || {})) {
    for (const [loc, st] of Object.entries(info?.stores || {})) (seen[loc] ||= {})[app] ??= String(st);
  }
  return seen;
}

/**
 * Spread pick: `k` stores out of `ixs`, each as far as possible from those already picked (so a city's
 * coverage isn't all in one corner). Starts from the store serving the most ground. Already covered
 * stores count as picked.
 */
export function spreadPick(map, app, ixs, k, alreadyIxs = []) {
  if (k >= ixs.length) return [...ixs];
  const st = map.stores[app];
  const picked = [];
  const dist = new Map(ixs.map((i) => [i, Infinity]));
  const near = (i, j) => km(st[i][1], st[i][2], st[j][1], st[j][2]);
  for (const a of alreadyIxs) for (const i of ixs) dist.set(i, Math.min(dist.get(i), near(i, a)));
  while (picked.length < k) {
    let best = null;
    for (const i of ixs) {
      if (picked.includes(i)) continue;
      const score = dist.get(i) === Infinity ? st[i][4] * 1e6 : dist.get(i);
      if (best == null || score > best.score || (score === best.score && st[i][4] > st[best.i][4])) best = { i, score };
    }
    picked.push(best.i);
    for (const i of ixs) dist.set(i, Math.min(dist.get(i), near(i, best.i)));
  }
  return picked;
}

/**
 * The fewest spots that cover the wanted stores (greedy set cover: each step takes the spot reaching the
 * most wanted stores not yet covered; ties go to a real pincode centre, then to the busier stores).
 * want = { app: [storeIx] }. Returns [{ spot, apps: [app], stores: { app: storeIx } }]; a spot is
 * checked only on the apps it was picked for. Stores no spot reaches are listed in `missing`.
 */
export function coverSpots(map, want) {
  const left = Object.fromEntries(Object.entries(want).map(([a, l]) => [a, new Set(l)]));
  const apps = Object.keys(left);
  const col = Object.fromEntries(map.apps.map((a, i) => [a, SPOT_STORE + i]));
  const cand = map.spots.filter((sp) => apps.some((a) => left[a].has(sp[col[a]])));
  const gain = (sp) => apps.filter((a) => left[a].has(sp[col[a]]));
  const picked = [];
  for (;;) {
    let best = null, bg = 0, bw = 0;
    for (const sp of cand) {
      const g = gain(sp);
      if (!g.length) continue;
      const w = g.length * 10 + (sp[3] ? 1 : 0);
      if (w > bw) { best = sp; bg = g; bw = w; }
    }
    if (!best) break;
    const stores = Object.fromEntries(bg.map((a) => [a, best[col[a]]]));
    for (const a of bg) left[a].delete(best[col[a]]);
    picked.push({ spot: best, apps: bg, stores });
  }
  const missing = Object.fromEntries(apps.map((a) => [a, [...left[a]]]).filter(([, l]) => l.length));
  return { spots: picked, missing };
}

/**
 * About how many requests each app can make in one check (it should finish within the interval).
 * Requests to one app go one at a time: the usual gap (requestDelayMs plus half the jitter) plus a typical
 * answer time, or the app's fixed safe rate (Zepto). Kept on the low side on purpose.
 */
export const ANSWER_MS = 900;
export function requestMs(platform, settings = {}) {
  const base = (settings.requestDelayMs ?? 1500) + (settings.jitterMs ?? 1000) / 2 + ANSWER_MS;
  return Math.max(base, platform?.minSpacingMs || 0);
}
export function capacity(platform, settings = {}) {
  const intervalMs = Number(settings.intervalMinutes || 30) * 60000;
  return Math.floor((intervalMs * 0.8) / requestMs(platform, settings));
}

// Requests a move to another place costs, on top of its products: Zepto asks which store serves it.
export const MOVE_COST = { zepto: 1 };

/**
 * Requests per check for each cover app now: products listed on the app × places checked on it, each
 * store counted once (a second place with the same store gets copies), plus each place's move. A place
 * sharing a store still costs one request: its first reading (or Zepto's lookup) is how the checker
 * learns the store. storesOf(location) gives { app: storeIx } where known.
 */
export function load(products, locations, storesOf, platforms = {}) {
  const out = {};
  for (const app of COVER_APPS) {
    const n = products.filter((p) => !p.paused && p.listings?.[app]?.pid).length;
    const seen = new Set();
    let places = 0;
    let shared = 0;
    for (const l of locations) {
      if (Array.isArray(l.apps) && !l.apps.includes(app)) continue;
      const st = storesOf(l)?.[app];
      if (st != null) { if (seen.has(st)) { shared++; continue; } seen.add(st); }
      places++;
    }
    const move = n ? MOVE_COST[app] || 0 : 0;
    out[app] = { products: n, places, shared, requests: (n + move) * places + (n ? shared : 0), perPlace: n + move, perRequestMs: requestMs(platforms[app]) };
  }
  return out;
}

/**
 * Plan a district: the stores still uncovered on each chosen app, optionally only as many as fit in
 * the check interval (spread across the city), and the spots to add for them.
 *   opts = { region, apps, fit: true|false, products, locations, storesOf, platforms, settings }
 */
export function planRegion(map, opts) {
  const { region, apps, fit, products = [], locations = [], storesOf, platforms = {}, settings = {} } = opts;
  const now = load(products, locations, storesOf, platforms);
  const covered = Object.fromEntries(apps.map((a) => [a, new Set()]));
  for (const l of locations) {
    const st = storesOf(l) || {};
    for (const a of apps) if (st[a] != null && (!Array.isArray(l.apps) || l.apps.includes(a))) covered[a].add(st[a]);
  }
  const want = {};
  const perApp = {};
  for (const a of apps) {
    const all = map.stores[a].map((s, i) => (s[3] === region ? i : -1)).filter((i) => i >= 0);
    const open = all.filter((i) => !covered[a].has(i));
    const n = now[a].products;
    const per = now[a].perPlace; // requests each added store costs
    const room = n ? Math.max(0, Math.floor((capacity(platforms[a], settings) - now[a].requests) / per)) : open.length;
    const take = fit ? Math.min(open.length, room) : open.length;
    const already = all.filter((i) => covered[a].has(i));
    want[a] = spreadPick(map, a, open, take, already);
    perApp[a] = { total: all.length, covered: already.length, adding: want[a].length, room, products: n, perPlace: per };
  }
  const { spots, missing } = coverSpots(map, want);
  // Time per check once these are added, per app.
  for (const a of apps) {
    const requests = now[a].requests + perApp[a].adding * perApp[a].perPlace;
    perApp[a].requests = requests;
    perApp[a].minutes = Math.ceil((requests * requestMs(platforms[a], settings)) / 60000);
  }
  return { spots, missing, perApp };
}

/** The locations to add for a plan: one per spot, named after its area, checked only on its apps. */
export function spotLocations(map, plan, existing = [], newId) {
  const names = new Set(existing.map((l) => l.name));
  return plan.spots.map(({ spot, apps, stores }) => {
    const [lat, lon, pin] = spot;
    const area = map.areas[pin] || pin;
    let name = `${area} · ${pin}`;
    for (let n = 2; names.has(name); n++) name = `${area} · ${pin} (${n})`;
    names.add(name);
    return {
      id: newId('l'), name, pincode: pin, latitude: lat, longitude: lon, storeIds: {},
      apps,
      // The store each app is expected to answer from here (shown on the Pincodes page; the check itself
      // always reads the store the app names).
      darkStores: Object.fromEntries(Object.entries(stores).map(([a, ix]) => [a, map.stores[a][ix][0]])),
    };
  });
}
