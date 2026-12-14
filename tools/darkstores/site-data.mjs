// The dark-store map, packed for the website's coverage planner (one JSON file, read on demand).
//   node site-data.mjs <results dir> <pins.json> <areas.json> <out darkstores.json>
//
// {
//   v: 1, generatedAt, apps: ['blinkit', 'zepto', 'instamart'],
//   regions: [[district, state], ...],
//   stores:  { blinkit: [[storeId, lat, lon, region, pointsServed, nearestPincode], ...], zepto: [...], instamart: [...] },
//   spots:   [[lat, lon, pincode, exact, region, blinkitStore, zeptoStore, instamartStore], ...],
//   areas:   { pincode: 'HSR Layout' },
// }
// A spot is a place the mapper asked each app about: every served pincode centre (exact = 1), plus, for a
// store no pincode centre lands in, the asked point closest to the middle of what it serves (exact = 0,
// pincode = the nearest one). Store fields are indexes into that app's store list, or -1.
// Zepto stores are its primary store (the lookup also names secondary ones).
import fs from 'node:fs';
import path from 'node:path';

const [RES, PINS, AREAS, OUT] = process.argv.slice(2);
if (!OUT) { console.error('usage: node site-data.mjs <results dir> <pins.json> <areas.json> <out.json>'); process.exit(1); }
const pins = JSON.parse(fs.readFileSync(PINS, 'utf8'));
const areas = JSON.parse(fs.readFileSync(AREAS, 'utf8'));
const byPin = new Map(pins.map((p) => [p.pin, p]));

// The newest good answer per point (a point asked again after an error keeps its later answer).
function read(task) {
  const f = path.join(RES, `${task}.jsonl`);
  if (!fs.existsSync(f)) return [];
  const m = new Map();
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l) continue;
    try { const r = JSON.parse(l); if (r.ok !== false) m.set(r.pin, r); } catch { /* a line cut short by a stop */ }
  }
  return [...m.values()];
}

const cell = new Map();
for (const p of pins) { const k = `${Math.floor(p.lat * 4)},${Math.floor(p.lon * 4)}`; (cell.get(k) || cell.set(k, []).get(k)).push(p); }
function nearest(lat, lon) {
  let best = null, bd = Infinity;
  const ci = Math.floor(lat * 4), cj = Math.floor(lon * 4);
  for (let r = 1; r <= 4 && !best; r++) {
    for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) for (const p of cell.get(`${ci + di},${cj + dj}`) || []) {
      const d = (p.lat - lat) ** 2 + ((p.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
  }
  return best;
}
const d2 = (a, b) => (a.lat - b.lat) ** 2 + ((a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) ** 2;

const APPS = {
  blinkit: ['blinkit_store', 'grid_blinkit', 'fine_blinkit'],
  zepto: ['zepto', 'grid_zepto', 'fine_zepto'],
  instamart: ['instamart', 'grid_instamart', 'fine_instamart'],
};
const storeOf = (r) => (r.stores ? r.stores[0] : r.store) || null;

// Every asked point, with what each app answered there.
const points = new Map(); // id -> { id, lat, lon, exact, at: { app: storeId } }
const stores = {}; // app -> Map(storeId -> { id, lat, lon, n, pts: [point ids] })
for (const [app, tasks] of Object.entries(APPS)) {
  stores[app] = new Map();
  for (const t of tasks) for (const r of read(t)) {
    const id = storeOf(r);
    if (!r.serviceable || !id) continue;
    const exact = /^\d{6}$/.test(r.pin);
    const c = exact ? byPin.get(r.pin) : r;
    if (!c || c.lat == null) continue;
    const pt = points.get(r.pin) || points.set(r.pin, { id: r.pin, lat: +c.lat, lon: +c.lon, exact, at: {} }).get(r.pin);
    pt.at[app] = String(id);
    const s = stores[app].get(String(id)) || stores[app].set(String(id), { id: String(id), lat: 0, lon: 0, n: 0, pts: [] }).get(String(id));
    s.lat += pt.lat; s.lon += pt.lon; s.n++; s.pts.push(r.pin);
  }
}

// Which points to ship: every pincode centre, plus one point for each store no pincode centre lands in.
const keep = new Set([...points.values()].filter((p) => p.exact).map((p) => p.id));
for (const [app, m] of Object.entries(stores)) for (const s of m.values()) {
  s.lat /= s.n; s.lon /= s.n;
  if (s.pts.some((id) => keep.has(id) && points.get(id).at[app] === s.id)) continue;
  let best = null;
  for (const id of s.pts) if (!best || d2(points.get(id), s) < d2(points.get(best), s)) best = id;
  keep.add(best);
}

const regions = [];
const regionIx = new Map();
const region = (p) => {
  const k = `${p?.district || ''}|${p?.state || ''}`;
  if (!regionIx.has(k)) { regionIx.set(k, regions.length); regions.push([p?.district || '', p?.state || '']); }
  return regionIx.get(k);
};
const out = { v: 1, generatedAt: new Date().toISOString(), apps: Object.keys(APPS), regions, stores: {}, spots: [], areas: {} };
const storeIx = {};
for (const [app, m] of Object.entries(stores)) {
  storeIx[app] = new Map();
  out.stores[app] = [...m.values()].sort((a, b) => a.id.localeCompare(b.id)).map((s, i) => {
    storeIx[app].set(s.id, i);
    const near = nearest(s.lat, s.lon);
    if (near && areas[near.pin]) out.areas[near.pin] = areas[near.pin];
    return [s.id, +s.lat.toFixed(4), +s.lon.toFixed(4), region(near), s.n, near?.pin || ''];
  });
}
for (const id of [...keep].sort()) {
  const p = points.get(id);
  const pin = p.exact ? byPin.get(id) : nearest(p.lat, p.lon);
  if (!pin) continue;
  out.spots.push([+p.lat.toFixed(5), +p.lon.toFixed(5), pin.pin, p.exact ? 1 : 0, region(pin), ...out.apps.map((a) => (p.at[a] != null ? storeIx[a].get(p.at[a]) : -1))]);
  if (areas[pin.pin]) out.areas[pin.pin] = areas[pin.pin];
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
const kb = Math.round(fs.statSync(OUT).size / 1024);
console.log(`${OUT}: ${kb} KB · ${out.spots.length} spots · ${regions.length} districts · ` + out.apps.map((a) => `${a} ${out.stores[a].length} stores`).join(' · '));
