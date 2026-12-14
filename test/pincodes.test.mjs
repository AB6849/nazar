// Amazon, Flipkart and Myntra by pincode, against fake shops that behave like the real ones:
// - Flipkart saves the pincode a request carries and answers for the one saved before it.
// - Amazon's "Deliver to" box: home page (token) -> the box (another token) -> send the pincode.
// - Myntra prices the same everywhere; a separate check says whether it delivers to a pincode.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const store = {};
const session = {};
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test/${p}` },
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
  alarms: { get: async () => null },
  declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {} },
  tabs: { onUpdated: { addListener: () => {}, removeListener: () => {} }, create: async () => ({ id: 1 }), remove: async () => {} },
};
globalThis.indexedDB = {
  open: () => {
    const req = {};
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => {
        const tx = { objectStore: () => ({ add: () => {} }) };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    };
    setTimeout(() => { req.result = db; req.onsuccess?.(); }, 0);
    return req;
  },
};

const bundled = JSON.parse(fs.readFileSync(new URL('../src/platforms.json', import.meta.url), 'utf8'));
const real = bundled.platforms;

// ---- fake Flipkart ----
const fk = { saved: '560102', server: '2', calls: [], searches: [] };
const fkPrice = (pin) => (pin === '744101' ? 263 : 265);
function flipkart(url, init) {
  const host = new URL(url).hostname;
  if (!host.startsWith(`${fk.server}.`)) {
    return new Response(JSON.stringify({ RESPONSE: { id: fk.server, dc: 'HYD' }, ERROR_MESSAGE: 'DC Change' }), { status: 406 });
  }
  const body = JSON.parse(init.body);
  const answeredFor = fk.saved; // the pincode saved before this request
  if (body.locationContext?.pincode) fk.saved = body.locationContext.pincode;
  fk.calls.push(body.pageUri);
  if (body.pageUri === '/') return new Response('{"RESPONSE":{}}');
  const serviceable = answeredFor !== '744101';
  return new Response(JSON.stringify({ RESPONSE: { pageData: { pageContext: { fdpEventTracking: { events: { psi: {
    ppd: { finalPrice: fkPrice(answeredFor), mrp: 285 },
    pls: { availabilityStatus: 'IN_STOCK', serviceable, ...(serviceable ? {} : { unserviceabilityReason: 'NoServiceableVendor' }) },
  } } } } } } }));
}

// ---- fake Amazon ----
const amz = { zip: '560102', calls: [], acceptZip: true, refuse: new Set(), challenged: false };
const amazonHome = () => `<html><span id="nav-global-location-data-modal-action" class="a-declarative" data-a-modal="{&quot;width&quot;:375,&quot;url&quot;:&quot;/portal-migration/hz/glow/get-rendered-address-selections?deviceType=desktop&amp;pageType=Gateway&amp;storeContext=NoStoreName&amp;actionSource=desktop-modal&quot;,&quot;ajaxHeaders&quot;:{&quot;anti-csrftoken-a2z&quot;:&quot;MODALTOKEN&quot;}}"></span>
<span id="glow-ingress-line2" class="nav-line-2">Bengaluru ${amz.zip}&zwnj;</span></html>`;
function amazon(url, init = {}) {
  const u = new URL(url);
  amz.calls.push(`${init.method || 'GET'} ${u.pathname}`);
  // The bot check (AWS WAF) answers every page with a challenge until the site has loaded in a tab.
  if (amz.challenged) return new Response('<script>window.awsWafCookieDomainList = [];</script>', { status: 202, headers: { 'x-amzn-waf-action': 'challenge' } });
  if (u.pathname === '/') return new Response(amazonHome());
  if (u.pathname.endsWith('get-rendered-address-selections')) {
    if (init.headers?.['anti-csrftoken-a2z'] !== 'MODALTOKEN') return new Response('no', { status: 400 });
    return new Response('<script>P.declare("GLUXWidget", { CSRF_TOKEN : "FORMTOKEN", IDs : {} });</script>');
  }
  if (u.pathname.endsWith('address-change')) {
    if (init.headers?.['anti-csrftoken-a2z'] !== 'FORMTOKEN') return new Response('no', { status: 400 });
    const { zipCode } = JSON.parse(init.body);
    if (!amz.acceptZip || amz.refuse.has(zipCode)) return new Response(JSON.stringify({ isValidAddress: 0 }));
    amz.zip = zipCode;
    return new Response(JSON.stringify({ isValidAddress: 1, address: { zipCode } }));
  }
  if (u.pathname.startsWith('/dp/')) {
    const price = amz.zip === '400050' ? 299 : 289;
    return new Response(`<span id="glow-ingress-line2">Somewhere ${amz.zip}</span><input id="twister-plus-price-data-price" value="${price}"><span id="productTitle">Soap</span><div id="availability"><span>In stock</span></div><input id="add-to-cart-button">`);
  }
  return new Response('?', { status: 404 });
}

// ---- fake Myntra ----
const myn = { productReads: 0, checks: [] };
const style = (pid) => ({ style: { id: Number(pid), name: `Item ${pid}`, mrp: 285, price: { discounted: 193, mrp: 285 }, flags: { outOfStock: false },
  sizes: [{ skuId: 9000 + Number(pid), label: 'Onesize', available: true, sizeSellerData: [{ sellerPartnerId: 11376, discountedPrice: 193, mrp: 285, availableCount: 10, warehouses: ['28', '81'] }] }] } });
function myntra(url, init = {}) {
  const u = new URL(url);
  if (u.pathname.startsWith('/gateway/v2/product/')) { myn.productReads++; return new Response(JSON.stringify(style(u.pathname.split('/').pop()))); }
  if (u.pathname === '/gateway/v3/serviceability/check') {
    const body = JSON.parse(init.body);
    myn.checks.push(body.pincode);
    return new Response(JSON.stringify({ itemServiceabilityEntries: body.items.map((it) => ({
      skuId: it.skuId, itemReferenceId: it.itemReferenceId, serviceable: body.pincode !== '744101',
      serviceabilityEntries: body.pincode !== '744101' ? [{ serviceType: 'DELIVERY', shippingMethod: 'NORMAL' }] : [],
    })) }));
  }
  return new Response('?', { status: 404 });
}

globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.endsWith('src/platforms.json')) return new Response(JSON.stringify(bundled));
  const host = new URL(url).hostname;
  if (host.endsWith('rome.api.flipkart.com')) return flipkart(url, init);
  if (host === 'www.amazon.in') return amazon(url, init);
  if (host === 'www.flipkart.com' && url.includes('/search')) {
    // Search pages follow the saved pincode; Port Blair's cards show the usual seller's price, though.
    fk.searches.push(fk.saved);
    const out = fk.saved === '744101';
    const card = (id) => ({ productInfo: { value: { id, titles: { title: id }, pricing: { prices: [{ value: 285, strikeOff: true }, { value: 265, strikeOff: false }] },
      availability: { displayState: out ? 'NOT_SERVICEABLE' : 'IN_STOCK' }, buyability: { intent: out ? 'negative' : 'positive' } } } });
    return new Response(`<script>window.__INITIAL_STATE__ = ${JSON.stringify({ slots: [card('F1'), card('F2'), card('F3')] })};</script>`);
  }
  if (host === 'www.myntra.com') return myntra(url, init);
  return new Response('?', { status: 404 });
};

const locs = await import('../src/locations.js');
const { useLocation, perLocation, checkedPerLocation, amazonGlow, amazonCsrf } = locs;
const { buildJobs, runCycle } = await import('../src/runner.js');
const { myntraItem, myntraDelivers } = await import('../src/delivery.js');
const { dcChange } = await import('../src/engine/fetcher.js');
const { parseResponse } = await import('../src/engine/parse.js');

const BLR = { id: 'blr', name: 'Bengaluru', pincode: '560102', latitude: 12.9, longitude: 77.6 };
const MUM = { id: 'mum', name: 'Mumbai', pincode: '400050', latitude: 19.06, longitude: 72.83 };
const PB = { id: 'pb', name: 'Port Blair', pincode: '744101', latitude: 11.6, longitude: 92.7 };

test('Amazon and Flipkart are asked per pincode; Myntra is read once and shown per pincode', () => {
  for (const k of ['amazon', 'flipkart']) { assert.equal(checkedPerLocation(real[k]), true, k); assert.equal(perLocation(real[k]), true, k); }
  assert.equal(checkedPerLocation(real.myntra), false);
  assert.equal(perLocation(real.myntra), true);
  const products = [{ id: 'p1', name: 'Soap', listings: { amazon: { pid: 'A1' }, flipkart: { pid: 'F1' }, myntra: { pid: '1' } } }];
  const jobs = buildJobs({ products, locations: [BLR, MUM], settings: { sessionLocationId: 'blr' } }, real);
  const count = (k) => jobs.filter((j) => j.platformKey === k).length;
  assert.deepEqual([count('amazon'), count('flipkart'), count('myntra')], [2, 2, 1]);
});

test('A location limited to some apps (a dark-store spot) is checked only on those apps', () => {
  const { checkedHere } = locs;
  const SPOT = { id: 'spot', name: 'Blinkit store 1', pincode: '560102', latitude: 12.91, longitude: 77.61, apps: ['blinkit', 'zepto'] };
  assert.equal(checkedHere(SPOT, 'blinkit'), true);
  assert.equal(checkedHere(SPOT, 'amazon'), false);
  assert.equal(checkedHere(BLR, 'amazon'), true);
  assert.equal(checkedHere({ ...BLR, apps: [] }, 'blinkit'), false);
  const products = [{ id: 'p1', name: 'Soap', listings: { blinkit: { pid: 'B1' }, zepto: { pid: 'Z1' }, instamart: { pid: 'I1' }, amazon: { pid: 'A1' }, myntra: { pid: '1' } } }];
  const jobs = buildJobs({ products, locations: [BLR, MUM, SPOT], settings: { sessionLocationId: 'blr' } }, real);
  const at = (k) => jobs.filter((j) => j.platformKey === k).map((j) => j.location.id).sort();
  assert.deepEqual(at('blinkit'), ['blr', 'mum', 'spot']);
  assert.deepEqual(at('zepto'), ['blr', 'mum', 'spot']);
  assert.deepEqual(at('instamart'), ['blr', 'mum']);
  assert.deepEqual(at('amazon'), ['blr', 'mum']);
  assert.deepEqual(at('myntra'), ['blr']);
  // Every location limited away from a cookie app: it falls back to the browser's address, as with no pincodes.
  const only = buildJobs({ products, locations: [SPOT], settings: {} }, real);
  assert.deepEqual(only.filter((j) => j.platformKey === 'instamart').map((j) => j.location.id), ['spot']);
});

test("Flipkart: the session's server number is learned from a 406 'DC Change'", () => {
  assert.equal(dcChange(406, '{"RESPONSE":{"id":"2","dc":"HYD"},"ERROR_MESSAGE":"DC Change"}'), '2');
  assert.equal(dcChange(406, 'Not acceptable'), null);
  assert.equal(dcChange(200, '{"ERROR_MESSAGE":"DC Change"}'), null);
});

test("Flipkart: a pincode it doesn't deliver to reads as out of stock", () => {
  const body = (pls) => JSON.stringify({ RESPONSE: { pageData: { pageContext: { fdpEventTracking: { events: { psi: { ppd: { finalPrice: 263, mrp: 285 }, pls } } } } } } });
  assert.equal(parseResponse(body({ availabilityStatus: 'IN_STOCK', serviceable: false, unserviceabilityReason: 'NoServiceableVendor' }), real.flipkart.parse, {}).inStock, false);
  assert.equal(parseResponse(body({ availabilityStatus: 'IN_STOCK', serviceable: true }), real.flipkart.parse, {}).inStock, true);
  assert.equal(parseResponse(body({ availabilityStatus: 'OUT_OF_STOCK', serviceable: true }), real.flipkart.parse, {}).inStock, false);
});

test('Flipkart: switching saves the pincode, and setting it back restores the home one', async () => {
  fk.saved = '560102';
  const restore = await useLocation('flipkart', MUM, { platform: real.flipkart, home: BLR });
  assert.equal(fk.saved, '400050');
  await restore();
  assert.equal(fk.saved, '560102');
});

test("Amazon: reads both tokens from its own pages, sends the pincode, then puts the browser's back", async () => {
  const glow = amazonGlow(amazonHome());
  assert.equal(glow.token, 'MODALTOKEN');
  assert.equal(glow.pincode, '560102');
  assert.match(glow.modalUrl, /^https:\/\/www\.amazon\.in\/portal-migration\/hz\/glow\/get-rendered-address-selections\?deviceType=desktop&pageType=Gateway/);
  assert.equal(amazonCsrf('{ CSRF_TOKEN : "abc+/=" }'), 'abc+/=');
  assert.throws(() => amazonGlow('<form action="/errors/validateCaptcha">'), { code: 'blocked_or_logged_out' });

  amz.zip = '560102';
  const restore = await useLocation('amazon', MUM, { platform: real.amazon, home: BLR });
  assert.equal(amz.zip, '400050');
  await restore();
  assert.equal(amz.zip, '560102');

  amz.acceptZip = false;
  await assert.rejects(useLocation('amazon', PB, { platform: real.amazon, home: BLR }), { code: 'not_serviceable' });
  amz.acceptZip = true;
});

test('Amazon: a bot-check challenge on the home page loads the site once, then switches (it failed every pincode in 1.6.18)', { timeout: 30000 }, async () => {
  const real = JSON.parse(fs.readFileSync(new URL('../src/platforms.json', import.meta.url), 'utf8')).platforms;
  const tabs = chrome.tabs;
  const listeners = new Set();
  const opened = [];
  chrome.tabs = {
    onUpdated: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) },
    create: async ({ url }) => { opened.push(url); amz.challenged = false; setTimeout(() => listeners.forEach((f) => f(7, { status: 'complete' })), 0); return { id: 7 }; },
    remove: async () => {},
  };
  try {
    amz.zip = '560102';
    amz.challenged = true;
    const restore = await useLocation('amazon', MUM, { platform: real.amazon, home: BLR });
    assert.deepEqual(opened, ['https://www.amazon.in/']);
    assert.equal(amz.zip, '400050');
    await restore();
    assert.equal(amz.zip, '560102');

    // Still challenged right after a warm-up: a temporary block, not "location failed".
    amz.challenged = true;
    chrome.tabs.create = async () => ({ id: 8 }); // the tab never passes the check
    await assert.rejects(useLocation('amazon', MUM, { platform: real.amazon, home: BLR }), { code: 'blocked_or_logged_out' });
  } finally {
    amz.challenged = false;
    chrome.tabs = tabs;
  }
});

test('Myntra: the delivery check needs the size, seller and warehouses; only a home delivery counts', () => {
  const item = myntraItem(style('5').style, 'onesize');
  assert.deepEqual([item.skuId, item.itemReferenceId, item.availableInWarehouses], ['9005', '11376', ['28', '81']]);
  assert.equal(myntraItem({ sizes: [{ skuId: 1, sizeSellerData: [{ sellerPartnerId: 2 }] }] }), null); // no warehouses: can't ask
  const answer = myntraDelivers({ itemServiceabilityEntries: [
    { skuId: '1', serviceable: true, serviceabilityEntries: [{ serviceType: 'DELIVERY' }] },
    { skuId: '2', serviceable: true, serviceabilityEntries: [{ serviceType: 'EXCHANGE' }] },
    { skuId: '3', serviceable: false, serviceabilityEntries: [] },
  ] });
  assert.deepEqual([...answer], [['1', true], ['2', false], ['3', false]]);
});

test('a whole check: each app gives a reading per pincode, and every app is left at its home pincode', { timeout: 60000 }, async () => {
  for (const k of Object.keys(store)) delete store[k];
  fk.saved = '560102'; fk.calls.length = 0; fk.server = '2';
  amz.zip = '560102'; amz.calls.length = 0; amz.refuse = new Set(['744101']);
  myn.productReads = 0; myn.checks.length = 0;
  store.products = [
    { id: 'p1', name: 'Soap One', listings: { amazon: { pid: 'A000000001' }, flipkart: { pid: 'F1' }, myntra: { pid: '1' } } },
    { id: 'p2', name: 'Soap Two', listings: { amazon: { pid: 'A000000002' }, flipkart: { pid: 'F2' }, myntra: { pid: '2' } } },
  ];
  store.locations = [BLR, MUM, PB];
  store.settings = { sessionLocationId: 'blr', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, brandPages: false, enabledPlatforms: ['amazon', 'flipkart', 'myntra'] };

  const res = await runCycle('test');
  const at = (platform, pid, loc) => store.latest[`${pid}|${platform}|${loc}`];

  // Flipkart: the right price at each pincode (Port Blair has another seller, and no delivery).
  assert.deepEqual([at('flipkart', 'p1', 'blr').price, at('flipkart', 'p1', 'mum').price, at('flipkart', 'p1', 'pb').price], [265, 265, 263]);
  assert.equal(at('flipkart', 'p1', 'pb').inStock, false);
  assert.equal(at('flipkart', 'p1', 'mum').inStock, true);
  assert.equal(fk.saved, '560102', 'Flipkart is set back to the home pincode');

  // Amazon: Mumbai's own price; Port Blair rejected by Amazon, so no reading there.
  assert.deepEqual([at('amazon', 'p1', 'blr').price, at('amazon', 'p1', 'mum').price], [289, 299]);
  assert.equal(at('amazon', 'p2', 'pb').error, 'not_serviceable');
  assert.equal(amz.zip, '560102', 'Amazon is set back to the browser\'s pincode');
  amz.refuse = new Set();

  // Myntra: each product read once, one delivery check per pincode, Port Blair not delivered.
  assert.equal(myn.productReads, 2);
  assert.deepEqual([...myn.checks].sort(), ['400050', '560102', '744101']);
  assert.deepEqual([at('myntra', 'p1', 'blr').price, at('myntra', 'p1', 'mum').price, at('myntra', 'p1', 'pb').price], [193, 193, 193]);
  assert.deepEqual([at('myntra', 'p2', 'mum').inStock, at('myntra', 'p2', 'pb').inStock], [true, false]);
  assert.equal(at('myntra', 'p2', 'pb').serviceability, 'not_deliverable');
  assert.ok(Object.keys(store.deliveryItems).some((k) => k.startsWith('1|')), 'delivery details kept for next time');

  assert.equal(res.totals.jobs, 2 * 3 + 2 * 3 + 2);
});

test('Amazon: a page that says it delivers somewhere else is not taken as this pincode', { timeout: 60000 }, async () => {
  for (const k of Object.keys(store)) delete store[k];
  amz.zip = '560102';
  // Amazon accepts the pincode but keeps showing the old one (e.g. it didn't stick).
  const realAmazonFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('address-change')) return new Response(JSON.stringify({ isValidAddress: 1 }));
    return realAmazonFetch(url, init);
  };
  store.products = [{ id: 'p1', name: 'Soap', listings: { amazon: { pid: 'A000000001' } } }];
  store.locations = [BLR, MUM];
  store.settings = { sessionLocationId: 'blr', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['amazon'] };
  await runCycle('test');
  globalThis.fetch = realAmazonFetch;
  assert.equal(store.latest['p1|amazon|blr'].price, 289);
  assert.equal(store.latest['p1|amazon|mum'].error, 'wrong_location');
});

test("Flipkart brand pages: read at each pincode; a pincode where they disagree with product pages is checked one by one", { timeout: 60000 }, async () => {
  for (const k of Object.keys(store)) delete store[k];
  fk.saved = '560102'; fk.calls.length = 0; fk.searches.length = 0;
  store.products = ['F1', 'F2', 'F3'].map((pid, i) => ({ id: `p${i}`, name: `Mamaearth Soap ${i}`, listings: { flipkart: { pid } } }));
  store.locations = [BLR, MUM, PB];
  store.settings = { sessionLocationId: 'blr', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['flipkart'] };
  const res = await runCycle('test');
  assert.deepEqual([...fk.searches].sort(), ['400050', '560102', '744101']);
  const info = store.runState.brandPages.flipkart;
  assert.equal(info.used, true);
  assert.ok(info.mismatch, 'Port Blair disagreed');
  for (const p of ['p0', 'p1', 'p2']) {
    assert.equal(store.latest[`${p}|flipkart|mum`].price, 265);
    assert.equal(store.latest[`${p}|flipkart|pb`].price, 263, 'Port Blair from product pages');
    assert.equal(store.latest[`${p}|flipkart|pb`].inStock, false);
  }
  assert.equal(res.totals.ok, 9);
  assert.equal(fk.saved, '560102');
});

test('a shop whose request never answers is cut off at the time limit; the check still finishes and reports the rest', { timeout: 30000 }, async () => {
  for (const k of Object.keys(store)) delete store[k];
  for (const k of Object.keys(session)) delete session[k];
  amz.zip = '560102'; fk.saved = '560102';
  const real = globalThis.fetch;
  // Amazon's pincode box stops answering (a stalled connection that ignores its own timeout).
  globalThis.fetch = (url, init) => (String(url).includes('address-change') ? new Promise(() => {}) : real(url, init));
  store.products = [{ id: 'p1', name: 'Soap', listings: { amazon: { pid: 'A000000001' }, flipkart: { pid: 'F1' } } }];
  store.locations = [BLR, MUM];
  store.settings = { sessionLocationId: 'blr', requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, brandPages: false, enabledPlatforms: ['amazon', 'flipkart'], runLimitMs: 1500 };
  try {
    const started = Date.now();
    const res = await runCycle('test');
    assert.ok(Date.now() - started < 10000, 'finished at the limit, not never');
    assert.equal(res.ok, true);
    assert.equal(store.latest['p1|amazon|mum'].error, 'timed_out');
    assert.equal(store.latest['p1|flipkart|mum'].price, 265, 'the other shop is reported');
    assert.deepEqual(store.runState.timedOut, { amazon: 1 });
    assert.equal(session.runLock, undefined, 'the next check is not turned away');
  } finally {
    globalThis.fetch = real;
  }
});
