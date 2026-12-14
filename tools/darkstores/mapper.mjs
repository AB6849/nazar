// Dark-store map of India: which Blinkit, Zepto and Instamart store serves each pincode.
// Drives a separate Chrome (own empty profile, no extension) over the DevTools protocol: each app's
// own tab makes the same calls Nazar makes, and the answers are written here, resumably.
//   node mapper.mjs [all|blr]
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const FILTER = process.argv[2] || 'all';
const DIR = new URL('.', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
const PORT = 9333;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
fs.mkdirSync(`${DIR}results`, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { const s = `${new Date().toISOString()} ${a.join(' ')}`; console.log(s); fs.appendFileSync(`${DIR}results/log.txt`, s + '\n'); };

let pins = JSON.parse(fs.readFileSync(`${DIR}pins.json`, 'utf8'));
if (FILTER === 'blr') pins = pins.filter((p) => p.pin.startsWith('560'));
const byPin = new Map(pins.map((p) => [p.pin, p]));

const TASKS = ['blinkit_info', 'blinkit_store', 'zepto', 'instamart', 'grid_blinkit', 'grid_zepto', 'grid_instamart', 'fine_blinkit', 'fine_zepto', 'fine_instamart'];
const done = {};
for (const t of TASKS) {
  done[t] = new Map();
  const f = `${DIR}results/${t}.jsonl`;
  if (fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (!line) continue; try { const r = JSON.parse(line); if (r.ok !== false) done[t].set(r.pin, r); } catch {} }
}
const fails = {}; for (const t of TASKS) fails[t] = new Map(); // pin -> failures this run
const errors = {}; for (const t of TASKS) errors[t] = 0;
const save = (r) => { r.at = Date.now(); fs.appendFileSync(`${DIR}results/${r.task}.jsonl`, JSON.stringify(r) + '\n'); if (r.ok === false) { errors[r.task]++; fails[r.task].set(r.pin, (fails[r.task].get(r.pin) || 0) + 1); } else done[r.task].set(r.pin, r); };

const km = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lon - b.lon) * 111 * Math.cos((a.lat * Math.PI) / 180));
let served = { n: -1, list: [] };
const blinkitServed = () => {
  if (served.n !== done.blinkit_info.size) served = { n: done.blinkit_info.size, list: [...done.blinkit_info.values()].filter((r) => r.serviceable).map((r) => byPin.get(r.pin)).filter(Boolean) };
  return served.list;
};
const near = (p, d) => blinkitServed().some((s) => Math.abs(s.lat - p.lat) < 0.3 && km(s, p) < d);
const eligible = {
  blinkit_info: () => true,
  blinkit_store: (p) => done.blinkit_info.get(p.pin)?.serviceable === true,
  zepto: (p) => done.blinkit_info.has(p.pin) && near(p, 20),
  instamart: (p) => done.blinkit_info.get(p.pin)?.serviceable === true || done.zepto.get(p.pin)?.serviceable === true,
};
// Finer pass: a 1.5 km lattice over each app's served area (4 km around every pincode it serves), since
// stores sit closer together than pincodes (Bengaluru: 57 Blinkit stores for 61 pincodes).
const STEP_KM = 1.5, REACH_KM = 4;
const GRID_OF = { grid_blinkit: 'blinkit_store', grid_zepto: 'zepto', grid_instamart: 'instamart' };
for (const g of Object.keys(GRID_OF)) eligible[g] = () => true;
const grids = {};
function grid(t) {
  if (grids[t]) return grids[t];
  const base = GRID_OF[t];
  if (!finished(base)) return null;
  const dLat = STEP_KM / 111;
  const pts = new Map();
  for (const r of done[base].values()) {
    if (!r.serviceable) continue;
    const c = byPin.get(r.pin);
    if (!c) continue;
    const dLon = STEP_KM / (111 * Math.cos((c.lat * Math.PI) / 180));
    const n = Math.ceil(REACH_KM / STEP_KM);
    const i0 = Math.round(c.lat / dLat);
    for (let di = -n; di <= n; di++) {
      const lat = (i0 + di) * dLat;
      const step = STEP_KM / (111 * Math.cos((lat * Math.PI) / 180));
      const j0 = Math.round(c.lon / step);
      for (let dj = -n; dj <= n; dj++) {
        const lon = (j0 + dj) * step;
        if (km({ lat, lon }, c) > REACH_KM) continue;
        const id = `g${i0 + di},${j0 + dj}`;
        if (!pts.has(id)) pts.set(id, { pin: id, lat: +lat.toFixed(5), lon: +lon.toFixed(5) });
      }
    }
    void dLon;
  }
  grids[t] = [...pts.values()];
  log(t, 'grid of', grids[t].length, 'points');
  return grids[t];
}
// Finest pass: the centre of every grid square whose corners touch 3+ different stores (small stores hide there).
const FINE_OF = { fine_blinkit: 'grid_blinkit', fine_zepto: 'grid_zepto', fine_instamart: 'grid_instamart' };
for (const f of Object.keys(FINE_OF)) eligible[f] = () => true;
const fines = {};
function fine(t) {
  if (fines[t]) return fines[t];
  const g = FINE_OF[t];
  if (!finished(g)) return null;
  const at = new Map();
  for (const r of done[g].values()) at.set(r.pin, r.serviceable ? (r.stores ? r.stores[0] : r.store) : null);
  const dLat = STEP_KM / 111;
  const out = [];
  for (const k of at.keys()) {
    const [i, j] = k.slice(1).split(',').map(Number);
    const c = [k, `g${i + 1},${j}`, `g${i},${j + 1}`, `g${i + 1},${j + 1}`].map((x) => at.get(x));
    if (c.some((x) => x === undefined) || new Set(c.filter(Boolean)).size < 3) continue;
    const lat = (i + 0.5) * dLat;
    const step = STEP_KM / (111 * Math.cos((lat * Math.PI) / 180));
    out.push({ pin: `f${i},${j}`, lat: +lat.toFixed(5), lon: +((j + 0.5) * step).toFixed(5) });
  }
  fines[t] = out;
  log(t, 'fine points', out.length);
  return out;
}
const items = (t) => (GRID_OF[t] ? grid(t) : FINE_OF[t] ? fine(t) : pins);
const open = (t, p) => !done[t].has(p.pin) && (fails[t].get(p.pin) || 0) < 3 && eligible[t](p);
const finished = (t) => {
  if (GRID_OF[t]) { const g = grid(t); return !!g && !g.some((p) => open(t, p)); }
  if (FINE_OF[t]) { const g = fine(t); return !!g && !g.some((p) => open(t, p)); }
  if (t === 'blinkit_info') return !pins.some((p) => open(t, p));
  const up = t === 'instamart' ? finished('blinkit_info') && finished('zepto') : finished('blinkit_info');
  return up && !pins.some((p) => open(t, p));
};
const taken = new Set();
const next = (t) => { const list = items(t); if (!list) return null; const p = list.find((x) => !taken.has(`${t}|${x.pin}`) && open(t, x)); if (p) taken.add(`${t}|${p.pin}`); return p; };

// ---- Chrome over CDP ----
async function targets() { return (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); }
async function ensureChrome() {
  try { await targets(); return; } catch {}
  spawn(CHROME, [`--remote-debugging-port=${PORT}`, `--user-data-dir=${DIR}profile`, '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 30; i++) { await sleep(1000); try { await targets(); return; } catch {} }
  throw new Error('chrome did not start');
}
class Tab {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); }
  async open() {
    const list = await targets();
    let t = list.find((x) => x.type === 'page' && x.url.startsWith(this.url));
    if (!t) t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${this.url}`, { method: 'PUT' })).json();
    this.ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (m) => { const d = JSON.parse(m.data); const p = this.pending.get(d.id); if (p) { this.pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
    this.ws.onclose = () => { for (const p of this.pending.values()) p.rej(new Error('tab closed')); this.pending.clear(); this.ws = null; };
    await sleep(6000);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.delete(id)) rej(new Error('cdp timeout')); }, 60000); });
  }
  async eval(expr) {
    if (!this.ws) await this.open();
    const r = await this.send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.slice(0, 200) || 'eval failed');
    return r.result.value;
  }
  async reload() { if (!this.ws) return this.open(); await this.send('Page.reload', { ignoreCache: true }); await sleep(10000); }
}

// ---- the lookups (run inside each app's own page) ----
const LOOKUP = {
  blinkit_info: ({ lat, lon }) => `
    const r = await fetch('/location/info?lat=${lat}&lon=${lon}', { headers: { lat: '${lat}', lon: '${lon}' } });
    if (!r.ok) return { ok: false, status: r.status };
    const j = await r.json();
    return { serviceable: !!j.is_serviceable, available: !!j.is_available, city: j.city || j.location_info?.city || '', postal: j.location_info?.postal_code || '' };`,
  get grid_blinkit() { return this.blinkit_store; },
  get grid_zepto() { return this.zepto; },
  get grid_instamart() { return this.instamart; },
  get fine_blinkit() { return this.blinkit_store; },
  get fine_zepto() { return this.zepto; },
  get fine_instamart() { return this.instamart; },
  blinkit_store: ({ lat, lon }) => `
    const r = await fetch('/v1/layout/product/507262', { method: 'POST', headers: { accept: '*/*', 'content-type': 'application/json', lat: '${lat}', lon: '${lon}' } });
    if (!r.ok) return { ok: false, status: r.status };
    const t = await r.text();
    const m = t.match(/"merchant_id"\\s*:\\s*"?(\\d+)/);
    return m ? { serviceable: true, store: m[1], type: (t.match(/"merchant_type"\\s*:\\s*"([^"]+)/) || [])[1] || '' } : { serviceable: false, store: null };`,
  zepto: ({ lat, lon }) => `
    const r = await fetch('https://bff-gateway.zepto.com/serviceability-service/api/v1/serviceability?lat=${lat}&long=${lon}', { credentials: 'include', cache: 'no-store' });
    const t = await r.text();
    if (r.status === 202 || !t) return { ok: false, status: r.status, blocked: true };
    if (!r.ok) return { ok: false, status: r.status };
    const d = JSON.parse(t).data || {};
    const stores = (d.stores || []).filter((s) => s.serviceable && s.storeId);
    return { serviceable: stores.length > 0, stores: stores.map((s) => s.storeId), detail: stores.slice(0, 3).map((s) => ({ id: s.storeId, c: s.storeConstruct, n: s.storeName || s.name || s.city || null, lat: s.latitude ?? s.lat ?? null, lon: s.longitude ?? s.long ?? s.lng ?? null })) };`,
  instamart: ({ lat, lon }) => `
    const before = document.cookie.match(/(?:^|; )userLocation=([^;]*)/)?.[1];
    document.cookie = 'userLocation=' + encodeURIComponent(JSON.stringify({ address: '', lat: ${lat}, lng: ${lon}, id: '', annotation: '', name: '' })) + '; path=/';
    try {
      const r = await fetch('/p/x-D9O627T47T', { cache: 'no-store' });
      if (!r.ok) return { ok: false, status: r.status };
      const t = await r.text();
      const pods = [...new Set([...t.matchAll(/"podId":"?(\\d+)/g)].map((m) => m[1]))];
      const sv = (t.match(/"serviceabilityStatus":"([A-Z_]+)"/) || [])[1] || '';
      return { serviceable: pods.length > 0 && !/UNSERVICEABLE|NOT_SERVICEABLE/.test(sv), store: pods[0] || null, pods, status: sv };
    } finally {
      document.cookie = before ? 'userLocation=' + before + '; path=/' : 'userLocation=; path=/; max-age=0';
    }`,
};

// One worker per app tab; Blinkit's two tasks share its tab.
const WORKERS = [
  { url: 'https://blinkit.com/', tasks: ['blinkit_store', 'blinkit_info', 'grid_blinkit', 'fine_blinkit'], gapMs: 1500 },
  { url: 'https://www.zepto.com/', tasks: ['zepto', 'grid_zepto', 'fine_zepto'], gapMs: 3300 },
  { url: 'https://instamart.in/', tasks: ['instamart', 'grid_instamart', 'fine_instamart'], gapMs: 2200 },
];

async function worker(w) {
  const tab = new Tab(w.url);
  let backoff = 0;
  let blockedInRow = 0;
  for (;;) {
    let task = null, p = null;
    for (const t of w.tasks) { p = next(t); if (p) { task = t; break; } }
    if (!p) {
      if (w.tasks.every(finished)) { log(w.url, 'finished'); return; }
      await sleep(30000);
      continue;
    }
    await sleep(w.gapMs * (0.8 + Math.random() * 0.4) + backoff);
    let r;
    try { r = await tab.eval(LOOKUP[task](p)); } catch (e) { r = { ok: false, error: String(e.message || e).slice(0, 160) }; }
    taken.delete(`${task}|${p.pin}`);
    save({ task, pin: p.pin, lat: p.lat, lon: p.lon, ...r });
    if (r.ok === false) {
      if (r.blocked) { blockedInRow++; log(w.url, 'bot check; reloading'); await tab.reload(); if (blockedInRow > 3) backoff = Math.min(600000, (backoff || 30000) * 2); }
      else if ([403, 429, 503].includes(r.status) || r.error) { backoff = Math.min(600000, (backoff || 15000) * 2); log(w.url, task, p.pin, 'failed', r.status || r.error, 'backoff', backoff); if (r.error) { try { await tab.reload(); } catch {} } }
    } else { backoff = Math.max(0, Math.floor(backoff / 2)); blockedInRow = 0; }
  }
}

function status() {
  const s = { filter: FILTER, pins: pins.length, updated: new Date().toISOString() };
  for (const t of TASKS) {
    const vals = [...done[t].values()];
    const stores = new Set(vals.map((r) => (r.stores ? r.stores[0] : r.store)).filter(Boolean));
    s[t] = { ...(GRID_OF[t] ? { points: grids[t]?.length ?? null } : FINE_OF[t] ? { points: fines[t]?.length ?? null } : {}), done: done[t].size, serviceable: vals.filter((r) => r.serviceable).length, stores: stores.size, errors: errors[t], finished: finished(t) };
  }
  fs.writeFileSync(`${DIR}results/status.json`, JSON.stringify(s, null, 1));
  return s;
}

await ensureChrome();
log('start', FILTER, pins.length, 'pincodes');
const timer = setInterval(status, 30000);
await Promise.all(WORKERS.map((w) => worker(w).catch((e) => log(w.url, 'worker died', e.stack))));
clearInterval(timer);
log('all done', JSON.stringify(status()));
