// Design preview only: fakes the chrome.* APIs with sample data so the UI renders in a normal tab.
// Serve the extension folder (e.g. `python3 -m http.server 5173`) and open /dev/popup.html or /dev/options.html.
// No top-level await: the page's own module must find chrome.* already defined.
const platformsP = fetch('../src/platforms.json').then((r) => r.json()).then((c) => c.platforms);
const now = Date.now();
const obs = (productId, platform, locationId, price, mrp, inStock = true, extra = {}) => ({
  key: `${productId}|${platform}|${locationId}`, productId, platform, locationId, ok: true,
  price, mrp, inStock, ts: now - 4 * 60000, title: 'Sample', locationName: 'Agara, Bengaluru · 560102',
  source: { price: { rule: 'text 2', value: String(price), around: `Deal of the day ₹ [${price}] Sold by Other Seller` }, mrp: mrp === price ? { rule: 'not found on the page, so shown as the price' } : { rule: 'text 1', value: String(mrp), around: `M.R.P.: [₹${mrp}] Inclusive of all taxes` } },
  pageLocation: 'Bengaluru 560102', ...extra,
});

const local = {
  runState: { lastRunAt: now - 4 * 60000 },
  settings: { sessionLocationId: 'l1' },
  locations: [
    { id: 'l1', name: 'Agara, Bengaluru · 560102', pincode: '560102', latitude: '12.915145', longitude: '77.650513' },
    { id: 'l2', name: 'Connaught Place, New Delhi · 110001', pincode: '110001', latitude: '28.629310', longitude: '77.219195' },
  ],
  products: [
    { id: 'p1', name: 'Alphabet Mug A', sku: 'MUG-A-300', map: 549, listings: { blinkit: { pid: '1' }, zepto: { pid: 'z' }, instamart: { pid: 'P1X4GRCLHL' } } },
    { id: 'p2', name: 'Peanut Butter Crunchy 1kg', sku: 'PB-CR-1K', listings: { blinkit: { pid: '2' }, zepto: { pid: 'z2' }, instamart: { pid: 'I2' } } },
    { id: 'p3', name: 'Cold Brew Coffee 200ml', listings: { blinkit: { pid: '3' }, zepto: { pid: 'z3' } } },
    { id: 'p4', name: 'Men Solid Cotton Lounge Pants', listings: { shopify: { domain: 'pepeinner.com', pid: 'men-solid-cotton-lounge-pants-3' } } },
    { id: 'p5', name: 'The Hyderabad Hand Bag', listings: { shopify: { domain: 'www.chumbak.com', pid: 'the-hyderabad-hand-bag-haveli-socials' } } },
  ],
  latest: Object.fromEntries([
    obs('p1', 'blinkit', 'l1', 589, 695),
    obs('p1', 'zepto', 'l1', 599, 695, true, { lastError: 'blocked_or_logged_out', lastErrorAt: now }),
    obs('p1', 'instamart', 'l1', 529, 695, true, { change: { at: now - 4 * 60000, fromPrice: 609, toPrice: 529, stock: null }, image: 'https://instamart-media-assets.swiggy.com/swiggy/image/upload/fl_lossy,f_auto,q_auto,w_200/NI_CATALOG/IMAGES/CIW/2026/7/14/6d8a9505-850a-479d-925a-cadd4abd89c3_728229.jpg' }),
    obs('p2', 'blinkit', 'l1', 1289, 1595, true, { varies: { minPrice: 1289, maxPrice: 1291, inStockChecks: 9, checks: 17, since: now - 3 * 3600000 } }),
    obs('p2', 'zepto', 'l1', 365, 399, false, { change: { at: now - 34 * 60000, fromPrice: null, toPrice: null, stock: 'out' } }),
    { key: 'p2|instamart|l1', productId: 'p2', platform: 'instamart', locationId: 'l1', ok: false, error: 'instamart_unresolved', ts: now - 9 * 60000 },
    obs('p5', 'shopify', 'l1', 3999, 3999),
    { key: 'p4|shopify|l1', productId: 'p4', platform: 'shopify', locationId: 'l1', ok: false, error: 'needs_site_access', ts: now - 60000 },
    obs('p3', 'blinkit', 'l1', 135, 135, true, { change: { at: now - 3 * 3600000, fromPrice: 120, toPrice: 135, stock: null } }),
  ].map((o) => [o.key, o])),
  recentEvents: [
    { type: 'price_change', productId: 'p1', productName: 'Alphabet Mug A', platform: 'instamart', locationName: 'Agara, Bengaluru · 560102', from: 609, to: 529, pct: -13.1, ts: now - 4 * 60000 },
    { type: 'below_map', productId: 'p1', productName: 'Alphabet Mug A', platform: 'instamart', locationName: 'Agara, Bengaluru · 560102', price: 529, map: 549, ts: now - 4 * 60000 },
    { type: 'out_of_stock', productId: 'p2', productName: 'Peanut Butter Crunchy 1kg', platform: 'zepto', locationName: 'Agara, Bengaluru · 560102', ts: now - 34 * 60000 },
  ],
};

// ?running: pretend a fresh import is half-way through its first run.
if (new URLSearchParams(location.search).has('running')) {
  const freshImport = ['p1|instamart|l1', 'p2|blinkit|l1', 'p2|zepto|l1', 'p3|blinkit|l1', 'p5|shopify|l1'];
  freshImport.forEach((k) => delete local.latest[k]);
}
const listeners = [];
const sessionStore = new URLSearchParams(location.search).has('running') ? { runProgress: { runId: 'r', done: 34, total: 52, at: Date.now() } } : {};
// ?running&fill: drip the missing prices back in, then end the run, to preview the whole flow.
if (new URLSearchParams(location.search).has('fill')) {
  const saved = { 'p1|instamart|l1': 529, 'p2|blinkit|l1': 1289, 'p2|zepto|l1': 365, 'p3|blinkit|l1': 135, 'p5|shopify|l1': 3999 };
  let i = 0;
  const fire = (changes, area) => listeners.forEach((fn) => fn(changes, area));
  const tick = setInterval(() => {
    const keys = Object.keys(saved);
    if (i < keys.length) {
      const k = keys[i++];
      const [productId, platform, locationId] = k.split('|');
      local.latest = { ...local.latest, [k]: { key: k, productId, platform, locationId, ok: true, price: saved[k], mrp: saved[k] * 1.3, inStock: true, ts: Date.now() } };
      fire({ latest: { newValue: local.latest } }, 'local');
    } else {
      clearInterval(tick);
      sessionStore.runProgress = undefined; delete sessionStore.runProgress;
      fire({ runProgress: { oldValue: {}, newValue: undefined } }, 'session');
    }
  }, 400);
}
// ?many: a product tracked on 7 apps, to check the popup fits without scrolling.
if (new URLSearchParams(location.search).has('many')) {
  const apps = ['blinkit', 'zepto', 'instamart', 'amazon', 'flipkart', 'myntra', 'shopify'];
  const manyApps = { id: 'pm', name: 'TealByChumbak Rainforest Long Wallet', sku: 'TBC-RLW', map: 1097, listings: Object.fromEntries(apps.map((a) => [a, { pid: 'x', domain: 'www.chumbak.com' }])) };
  local.products = [manyApps, ...local.products];
  [[998, 1995, false], [1049, 1995, true], [null], [1097, 1995, true], [1099, 1995, true], [1077, 1995, true], [1197, 1995, true]].forEach(([p, m, s], i) => {
    const k = `pm|${apps[i]}|l1`;
    local.latest[k] = p == null ? { key: k, ok: false, error: 'instamart_unresolved', ts: now } : { key: k, ok: true, price: p, mrp: m, inStock: s, ts: now, size: apps[i] === 'myntra' ? 'M' : undefined };
  });
}
const pick = (store, keys) => {
  const list = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : [keys];
  return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));
};
const area = (store) => ({
  get: async (keys) => pick(store, keys),
  set: async (obj) => Object.assign(store, obj),
  remove: async (keys) => [].concat(keys).forEach((k) => delete store[k]),
});

const handlers = {
  getPlatforms: () => platformsP,
  status: () => ({ ...(new URLSearchParams(location.search).has('running') ? { runProgress: { done: 34, total: 52, at: Date.now() } } : {}), runState: { lastRunAt: now - 4 * 60000, lastTotals: { ok: 6, failed: 1, events: 2 } }, nextRunAt: now + 6 * 60000 }),
  testListing: ({ productId, platform }) => ({ ...local.latest[`${productId}|${platform}|l1`], locationName: 'Agara, Bengaluru · 560102', title: 'CHUMBAK A Alphabet Ceramic Mug (300ml)', raw: '<html>…</html>' }),
  settingsChanged: () => ({ ok: true }),
  runNow: () => ({ ok: true }),
  // ?team=server | ?team=viewer | ?team=viewer-quiet : Team sync card states.
  syncStatus: () => {
    const t = new URLSearchParams(location.search).get('team');
    if (!t) return { mode: 'off' };
    return { mode: t.split('-')[0], team: 'Mamaearth', lastSyncAt: now - 40000, serverSeenAt: t.endsWith('quiet') ? now - 3 * 3600000 : now - 50000, codeHint: 'nzr_Ab3x…9QkZ', hasCode: true };
  },
  syncConnect: () => ({ ok: false, error: 'wrong_team_code' }),
  syncCreateTeam: () => ({ ok: true, code: 'nzr_Ab3xK9pQ2mZtR7vW1yLc9QkZ' }),
  syncNow: () => ({}),
  syncDisconnect: () => ({ ok: true }),
};

globalThis.chrome = {
  runtime: {
    onMessage: { addListener() {} }, sendMessage: async (msg) => handlers[msg.type]?.(msg), openOptionsPage: () => (location.href = 'options.html'), id: 'preview' },
  storage: { local: area(local), session: area(sessionStore), onChanged: { addListener(fn) { listeners.push(fn); } } },
  permissions: { request: async () => true, contains: async ({ origins }) => !origins.some((o) => o.includes('pepeinner')) },
};

// ?history: seed 30 days of checks into IndexedDB (prices that move, an out-of-stock spell, laptop-off nights).
if (new URLSearchParams(location.search).has('history')) {
  import('../src/store.js').then(async ({ clearAll, addObservations }) => {
    await clearAll();
    const DAY = 86400000;
    const start = new Date(now - 29 * DAY); start.setHours(0, 0, 0, 0);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const plan = {
      p1: { blinkit: 599, zepto: 579, instamart: 589 },
      p2: { blinkit: 449, zepto: 459, instamart: 439 },
      p3: { blinkit: 120, zepto: 115 },
    };
    const rows = [];
    for (const [pid, apps] of Object.entries(plan)) {
      for (const [app, base] of Object.entries(apps)) {
        let price = base;
        for (let t = start.getTime(); t < now; t += 10 * 60000) {
          const d = new Date(t);
          const hr = d.getHours();
          if (d.getDate() % 2 === 0 && hr >= 1 && hr < 8) continue; // laptop closed overnight
          if (rnd() < 0.004) price = Math.round(base * (0.82 + rnd() * 0.22));
          const dayIdx = Math.floor((t - start.getTime()) / DAY);
          const oos = (pid === 'p1' && app === 'zepto' && dayIdx === 26 && hr >= 11 && hr < 15) || (pid === 'p3' && app === 'zepto' && dayIdx === 20);
          rows.push({ ts: t, key: `${pid}|${app}|l1`, productId: pid, platform: app, locationId: 'l1', ok: true, price: oos ? null : price, inStock: !oos });
        }
      }
    }
    await addObservations(rows);
    console.log('[mock] seeded', rows.length, 'history rows');
  });
}
