// Dark stores: pincodes Zepto serves from the same store(s) see the same prices, so a product is read
// once per store and the reading is copied to the other pincodes, with no request.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const store = {};
const session = {};
const jar = [];
const tabListeners = new Set();
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test/${p}`, getManifest: () => ({ version: '1.6.23' }) },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in store).map((k) => [k, structuredClone(store[k])])),
      set: async (o) => Object.assign(store, structuredClone(o)),
      remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
    },
    session: {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in session).map((k) => [k, session[k]])),
      set: async (o) => Object.assign(session, o),
      remove: async (k) => { for (const x of [].concat(k)) delete session[x]; },
    },
  },
  cookies: {
    getAll: async ({ name }) => jar.filter((c) => c.name === name),
    set: async (d) => { const i = jar.findIndex((c) => c.name === d.name); const c = { ...d, domain: 'www.zepto.com', hostOnly: true }; if (i >= 0) jar[i] = c; else jar.push(c); },
    remove: async ({ name }) => { const i = jar.findIndex((c) => c.name === name); if (i >= 0) jar.splice(i, 1); },
  },
  alarms: { get: async () => null },
  declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {} },
  tabs: {
    onUpdated: { addListener: (f) => tabListeners.add(f), removeListener: (f) => tabListeners.delete(f) },
    create: async () => { setTimeout(() => tabListeners.forEach((f) => f(1, { status: 'complete' })), 0); return { id: 1 }; },
    remove: async () => {},
  },
};
globalThis.indexedDB = {
  open: () => {
    const req = {};
    const db = { objectStoreNames: { contains: () => true }, transaction: () => { const tx = { objectStore: () => ({ add: () => {} }) }; setTimeout(() => tx.oncomplete?.(), 0); return tx; } };
    setTimeout(() => { req.result = db; req.onsuccess?.(); }, 0);
    return req;
  },
};

// Fake Zepto: Agara and HSR are served by store S1, Bandra by S2; prices follow the store cookie.
const storeAt = (lat) => (lat < 15 ? 'S1' : 'S2');
const price = { S1: 179, S2: 185 };
const reads = [];
const zeptoAsks = []; // when each request to Zepto went out (store lookups and product pages)
const bundled = fs.readFileSync(new URL('../src/platforms.json', import.meta.url), 'utf8');
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.endsWith('src/platforms.json')) return new Response(bundled);
  const u = new URL(url);
  if (u.pathname.includes('/serviceability')) {
    zeptoAsks.push(Date.now());
    return new Response(JSON.stringify({ data: { stores: [{ serviceable: true, storeId: storeAt(Number(u.searchParams.get('lat'))), storeConstruct: 'X' }] } }));
  }
  if (u.hostname === 'blinkit.com') {
    const h = new Headers(init?.headers);
    const m = storeAt(Number(h.get('lat'))) === 'S1' ? 36475 : 42526;
    const pid = Number(u.pathname.split('/').pop());
    reads.push(`blinkit ${pid}@${m}`);
    const cart_item = { product_id: pid, price: m === 36475 ? 199 : 205, mrp: 225, product_name: `Soap ${pid}`, inventory: 5, merchant_id: m };
    return new Response(JSON.stringify({ response: { page_level_components: { sticky: { footer_snippets: [{ data: { is_sold_out: false, atc_actions_v2: { default: [{ add_to_cart: { cart_item } }] } } }] } } } }));
  }
  if (u.hostname === 'instamart.in' && u.pathname.startsWith('/p/')) {
    const loc = JSON.parse(decodeURIComponent(jar.find((c) => c.name === 'userLocation')?.value || '%7B%7D'));
    const pod = storeAt(loc.lat) === 'S1' ? '1403139' : '969383';
    const pid = u.pathname.split('-').pop();
    reads.push(`instamart ${pid}@${pod}`);
    const v = { spinId: pid, quantityDescription: '1 Piece', displayName: `Soap ${pid}`, podId: pod, imageIds: [], price: { mrp: { units: '225' }, offerPrice: { units: pod === '1403139' ? '189' : '195' } }, inventory: { inStock: true }, cartAllowedQuantity: { allowedQuantity: 1 } };
    const state = { userLocation: { address: 'x' }, storeDetailsV2: { primaryStore: { orderabilityDetails: { serviceabilityStatus: 'SERVICEABILITY_STATUS_SERVICEABLE' } } }, productV2: { inError: false, itemData: { variations: [v] } } };
    return new Response(`<script> window.___INITIAL_STATE___ = ${JSON.stringify(state)};  var App = {};</script>`);
  }
  if (u.pathname.includes('/pvid/')) {
    zeptoAsks.push(Date.now());
    const s = jar.find((c) => c.name === 'prev_store_id')?.value;
    const pid = u.pathname.split('/pvid/')[1];
    reads.push(`${pid}@${s}`);
    return new Response(`<html><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Soap ${pid}","productID":"${pid}","offers":{"price":"${price[s]}","availability":"https://schema.org/InStock"}}</script></html>`);
  }
  return new Response('?', { status: 404 });
};

const { runCycle } = await import('../src/runner.js');
const AGARA = { id: 'a', name: 'Agara', pincode: '560102', latitude: 12.92, longitude: 77.65 };
const HSR = { id: 'b', name: 'HSR', pincode: '560068', latitude: 12.91, longitude: 77.64 };
const BANDRA = { id: 'c', name: 'Bandra', pincode: '400050', latitude: 19.06, longitude: 72.83 };

test('Zepto: a product is read once per dark store and copied to the other pincodes that store serves', { timeout: 90000 }, async () => {
  store.products = [
    { id: 'p1', name: 'Soap One', listings: { zepto: { pid: 'z1' } } },
    { id: 'p2', name: 'Soap Two', listings: { zepto: { pid: 'z2' } } },
  ];
  store.locations = [AGARA, HSR, BANDRA];
  store.settings = { sessionLocationId: 'a', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['zepto'] };
  const res = await runCycle('test');
  const at = (pid, loc) => store.latest[`${pid}|zepto|${loc}`];

  assert.deepEqual(reads.sort(), ['z1@S1', 'z1@S2', 'z2@S1', 'z2@S2'], 'four product reads for six readings');
  assert.deepEqual([at('p1', 'a').price, at('p1', 'b').price, at('p1', 'c').price], [179, 179, 185]);
  assert.equal(at('p1', 'b').sameStoreAs, 'a');
  assert.equal(at('p1', 'b').locationName, 'HSR');
  assert.equal(at('p1', 'c').sameStoreAs, undefined, 'another store is read itself');
  assert.equal(res.totals.ok, 6);
  assert.deepEqual(store.runState.sameStore.zepto, { copied: 2, stores: { a: 'S1', b: 'S1', c: 'S2' } });
  // Moving to a pincode asks Zepto for its store: that is spaced like any request (Zepto's safe rate).
  assert.equal(zeptoAsks.length, 7, 'three store lookups and four product pages');
  const gaps = zeptoAsks.slice(1).map((t, i) => t - zeptoAsks[i]);
  assert.ok(gaps.every((g) => g >= 3900), `Zepto requests ${gaps.join(', ')} ms apart`);
  assert.equal(store.runState.version, '1.6.23', 'the check reports its version');
});

test('Blinkit and Instamart: a pincode’s first reading names its store; the rest are copied from a pincode with the same store', { timeout: 90000 }, async () => {
  reads.length = 0;
  for (const k of Object.keys(store)) delete store[k];
  store.products = [1, 2, 3].map((n) => ({ id: `p${n}`, name: `Soap ${n}`, listings: { blinkit: { pid: String(500 + n) }, instamart: { pid: `AAAAAAAAA${n}` } } }));
  store.locations = [AGARA, HSR, BANDRA];
  store.settings = { sessionLocationId: 'a', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['blinkit', 'instamart'] };
  const res = await runCycle('test');
  const at = (app, pid, loc) => store.latest[`${pid}|${app}|${loc}`];
  for (const app of ['blinkit', 'instamart']) {
    const mine = reads.filter((r) => r.startsWith(app));
    // Agara: 3 reads; HSR: 1 read (names the store, same as Agara's), 2 copied; Bandra: its own store, 3 reads.
    assert.equal(mine.length, 7, `${app}: ${mine.join(', ')}`);
    assert.equal(at(app, 'p2', 'b').sameStoreAs, 'a');
    assert.equal(at(app, 'p1', 'b').sameStoreAs, undefined, 'the first reading at a pincode is its own');
    assert.equal(at(app, 'p2', 'c').sameStoreAs, undefined);
    assert.equal(store.runState.sameStore[app].copied, 2);
  }
  assert.deepEqual([at('blinkit', 'p2', 'a').price, at('blinkit', 'p2', 'b').price, at('blinkit', 'p2', 'c').price], [199, 199, 205]);
  assert.deepEqual([at('instamart', 'p3', 'a').price, at('instamart', 'p3', 'b').price, at('instamart', 'p3', 'c').price], [189, 189, 195]);
  assert.equal(at('instamart', 'p1', 'c').store, '969383');
  assert.equal(res.totals.ok, 18);
});

test('A coverage spot for Blinkit is checked on Blinkit only; the other apps skip it', { timeout: 90000 }, async () => {
  reads.length = 0;
  for (const k of Object.keys(store)) delete store[k];
  const SPOT = { ...BANDRA, id: 'spot', name: 'Bandra spot', apps: ['blinkit'] };
  store.products = [1, 2].map((n) => ({ id: `p${n}`, name: `Soap ${n}`, listings: { blinkit: { pid: String(500 + n) }, instamart: { pid: `AAAAAAAAA${n}` } } }));
  store.locations = [AGARA, SPOT];
  store.settings = { sessionLocationId: 'a', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['blinkit', 'instamart'] };
  const res = await runCycle('test');
  assert.deepEqual(reads.filter((r) => r.startsWith('blinkit')).sort(), ['blinkit 501@36475', 'blinkit 501@42526', 'blinkit 502@36475', 'blinkit 502@42526']);
  assert.deepEqual(reads.filter((r) => r.startsWith('instamart')).sort(), ['instamart AAAAAAAAA1@1403139', 'instamart AAAAAAAAA2@1403139']);
  assert.equal(store.latest['p1|instamart|spot'], undefined, 'no Instamart reading at the Blinkit spot');
  assert.equal(store.latest['p1|blinkit|spot'].store, '42526');
  assert.equal(res.totals.jobs, 6);
});
