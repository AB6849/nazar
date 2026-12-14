// Turns the mapper's raw answers into the dark-store map:
//   stores.csv    app, store_id, approx_lat, approx_lon, district, state, points, pincodes
//   pincodes.csv  pincode, district, state, lat, lon, blinkit, zepto, instamart
//   summary.json  store counts per app, per state and per district
//   node build.mjs <outdir>
import fs from 'node:fs';

const DIR = new URL('.', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const pins = JSON.parse(fs.readFileSync(`${DIR}pins.json`, 'utf8'));
const byPin = new Map(pins.map((p) => [p.pin, p]));
const read = (t) => { const f = `${DIR}results/${t}.jsonl`; if (!fs.existsSync(f)) return []; const m = new Map(); for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (!l) continue; try { const r = JSON.parse(l); if (r.ok !== false) m.set(r.pin, r); } catch {} } return [...m.values()]; };

// Nearest pincode for any point (grid points get the district of the closest pincode centre).
const cell = new Map();
for (const p of pins) { const k = `${Math.floor(p.lat * 4)},${Math.floor(p.lon * 4)}`; (cell.get(k) || cell.set(k, []).get(k)).push(p); }
function nearest(lat, lon) {
  let best = null, bd = Infinity;
  const ci = Math.floor(lat * 4), cj = Math.floor(lon * 4);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const p of cell.get(`${ci + di},${cj + dj}`) || []) {
    const d = (p.lat - lat) ** 2 + ((p.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

const APPS = {
  blinkit: ['blinkit_store', 'grid_blinkit', 'fine_blinkit'],
  zepto: ['zepto', 'grid_zepto', 'fine_zepto'],
  instamart: ['instamart', 'grid_instamart', 'fine_instamart'],
};
const storeOf = (r) => (r.stores ? r.stores[0] : r.store) || null;
const stores = [];
const pinStore = {};
const summary = { generatedAt: new Date().toISOString(), apps: {} };
for (const [app, tasks] of Object.entries(APPS)) {
  const s = new Map();
  pinStore[app] = new Map();
  let points = 0;
  for (const t of tasks) for (const r of read(t)) {
    points++;
    const id = storeOf(r);
    if (!r.serviceable || !id) continue;
    const lat = r.lat ?? byPin.get(r.pin)?.lat, lon = r.lon ?? byPin.get(r.pin)?.lon;
    if (lat == null) continue;
    const e = s.get(id) || s.set(id, { id, lat: 0, lon: 0, n: 0, pins: new Set() }).get(id);
    e.lat += lat; e.lon += lon; e.n++;
    if (!/^[gf]/.test(r.pin)) { e.pins.add(r.pin); pinStore[app].set(r.pin, id); }
  }
  const byState = {}, byDistrict = {};
  for (const e of s.values()) {
    const lat = e.lat / e.n, lon = e.lon / e.n;
    const near = nearest(lat, lon);
    const district = near?.district || '', state = near?.state || '';
    byState[state] = (byState[state] || 0) + 1;
    const dk = `${district}, ${state}`;
    byDistrict[dk] = (byDistrict[dk] || 0) + 1;
    stores.push([app, e.id, lat.toFixed(4), lon.toFixed(4), district, state, e.n, [...e.pins].join(' ')]);
  }
  const sort = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
  summary.apps[app] = { stores: s.size, pointsAsked: points, pincodesServed: pinStore[app].size, byState: sort(byState), byDistrict: sort(byDistrict) };
}

const csv = (rows) => rows.map((r) => r.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n';
fs.writeFileSync(`${OUT}/stores.csv`, csv([['app', 'store_id', 'approx_lat', 'approx_lon', 'district', 'state', 'points_served', 'pincodes'], ...stores]));
const pinRows = pins.filter((p) => Object.values(pinStore).some((m) => m.has(p.pin)))
  .map((p) => [p.pin, p.district, p.state, p.lat, p.lon, pinStore.blinkit.get(p.pin) || '', pinStore.zepto.get(p.pin) || '', pinStore.instamart.get(p.pin) || '']);
fs.writeFileSync(`${OUT}/pincodes.csv`, csv([['pincode', 'district', 'state', 'lat', 'lon', 'blinkit_store', 'zepto_store', 'instamart_store'], ...pinRows]));
fs.writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 1));
console.log(Object.entries(summary.apps).map(([a, v]) => `${a}: ${v.stores} stores, ${v.pincodesServed} pincodes served, ${v.pointsAsked} points asked`).join('\n'));
