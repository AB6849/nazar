import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLatest, recentChange, CHANGE_HIGHLIGHT_MS } from '../src/latest.js';

const ok = (price, inStock, ts) => ({ ok: true, price, mrp: 1000, inStock, ts });

test('records price moves and stock flips, keeps them until the next change', () => {
  let l = mergeLatest(undefined, ok(700, true, 1));
  assert.equal(l.change, undefined, 'first check is not a change');
  l = mergeLatest(l, ok(650, true, 2));
  assert.deepEqual(l.change, { at: 2, fromPrice: 700, toPrice: 650, stock: null });
  l = mergeLatest(l, ok(650, true, 3));
  assert.equal(l.change.at, 2, 'unchanged check keeps the earlier change');
  l = mergeLatest(l, { ok: false, error: 'http_429', ts: 4 });
  assert.equal(l.price, 650);
  assert.equal(l.change.at, 2, 'failed check keeps last good price and change');
  l = mergeLatest(l, ok(650, false, 5));
  assert.equal(l.inStock, true, 'one out-of-stock reading is not trusted yet');
  assert.equal(l.change.at, 2);
  l = mergeLatest(l, ok(650, false, 6));
  assert.equal(l.inStock, false);
  assert.deepEqual(l.change, { at: 6, fromPrice: null, toPrice: null, stock: 'out' });
  l = mergeLatest(l, ok(699, true, 7));
  assert.equal(l.inStock, false);
  assert.deepEqual(l.change, { at: 7, fromPrice: 650, toPrice: 699, stock: null }, 'price moves show at once');
  l = mergeLatest(l, ok(699, true, 8));
  assert.deepEqual(l.change, { at: 8, fromPrice: null, toPrice: null, stock: 'back' });
});

test('a one-check stock flicker never shows as a change', () => {
  let l = mergeLatest(undefined, ok(1289, true, 1));
  l = mergeLatest(l, ok(1291, false, 2)); // other store answered
  l = mergeLatest(l, ok(1289, true, 3));
  assert.equal(l.inStock, true);
  assert.equal(l.change.stock, null);
  assert.equal(l.pendingStock, undefined);
});

test('recentChange expires after the highlight window', () => {
  const o = { change: { at: 1000 } };
  assert.ok(recentChange(o, 1000 + CHANGE_HIGHLIGHT_MS - 1));
  assert.equal(recentChange(o, 1000 + CHANGE_HIGHLIGHT_MS), null);
});

test('a listing that keeps switching between two stores shows "varies" and stops alerting', async () => {
  const { computeEvents } = await import('../src/alerts.js');
  // Kulhad on Blinkit: (₹1289, in stock) and (₹1291, out) take turns.
  const seq = [[1289, true], [1291, false], [1291, false], [1289, true], [1289, true], [1291, false], [1291, false], [1289, true]];
  let l;
  const eventsPerCheck = [];
  seq.forEach(([p, s], i) => {
    const obs = { ok: true, key: 'k', price: p, mrp: 1595, inStock: s, ts: i * 600000 };
    const prev = l;
    l = mergeLatest(prev, obs);
    const confirmed = { ...obs, inStock: l.inStock, suppressed: l.suppressed };
    eventsPerCheck.push(computeEvents([confirmed], prev ? { k: prev } : {}, {}, { notifyStock: true }).length);
  });
  assert.ok(l.varies, 'flagged as varies');
  assert.deepEqual([l.varies.minPrice, l.varies.maxPrice], [1289, 1291]);
  assert.ok(l.varies.inStockChecks > 0 && l.varies.inStockChecks < l.varies.checks);
  // The 2nd return to an earlier reading (6th check) flips it to "varies"; nothing alerts after that.
  assert.deepEqual(eventsPerCheck.slice(5), [0, 0, 0], `events per check: ${eventsPerCheck}`);

  // Settles: 3h of the same reading clears it.
  for (let i = 0; i < 20; i++) l = mergeLatest(l, { ok: true, price: 1289, mrp: 1595, inStock: true, ts: (8 + i) * 600000 });
  assert.equal(l.varies, undefined);
});

test('₹0 on an out-of-stock reading keeps the last real price', async () => {
  const { parseResponse } = await import('../src/engine/parse.js');
  const spec = { fields: { price: 'p', mrp: 'm' }, numbers: ['price', 'mrp'], stock: [{ path: 's', inStock: [true] }] };
  const r = parseResponse(JSON.stringify({ p: 0, m: 0, s: false }), spec, {});
  assert.deepEqual([r.ok, r.price, r.inStock], [true, null, false]);
  const l = mergeLatest({ ok: true, price: 499, mrp: 999, inStock: true, ts: 1 }, { ...r, ts: 2 });
  assert.equal(l.price, 499);
  assert.equal(l.priceFromEarlier, true);
});

test('notification text says what changed, where, and by how much', async () => {
  const { notificationText } = await import('../src/alerts.js');
  const base = { productName: 'Mamaearth Rice Face Wash 100 ml' };
  assert.deepEqual(notificationText({ ...base, type: 'out_of_stock', price: 256 }, 'Zepto'),
    { title: 'Zepto · Mamaearth Rice Face Wash 100 ml', message: 'Went out of stock (last price ₹256)' });
  assert.equal(notificationText({ ...base, type: 'price_change', from: 285, to: 249, pct: -12.6 }, 'Instamart').message, 'Price dropped: ₹285 → ₹249 (-12.6%)');
  assert.equal(notificationText({ ...base, type: 'below_map', price: 228, map: 240 }, 'Amazon').message, 'Selling at ₹228, ₹12 below your benchmark of ₹240');
  assert.equal(notificationText({ ...base, type: 'back_in_stock', price: 256 }, 'Zepto').message, 'Back in stock at ₹256');
});

test('telegram message: urgent first, product links, HTML-safe', async () => {
  const { formatChanges } = await import('../src/telegram.js');
  const { platforms } = JSON.parse((await import('node:fs')).readFileSync(new URL('../src/platforms.json', import.meta.url)));
  const products = { p1: { listings: { zepto: { pid: 'abc' }, amazon: { pid: 'B000TEST01' } } } };
  const text = formatChanges([
    { type: 'price_change', productId: 'p1', productName: 'Rice <Face> Wash', platform: 'amazon', from: 285, to: 249, pct: -12.6, locationName: 'Agara · 560102' },
    { type: 'out_of_stock', productId: 'p1', productName: 'Rice <Face> Wash', platform: 'zepto', price: 256, locationName: 'Agara · 560102' },
  ], platforms, products);
  assert.match(text, /^<b>nazar<\/b> · 2 changes · Agara · 560102/);
  assert.ok(text.indexOf('🔴') < text.indexOf('🔵'), 'out of stock listed before price change');
  assert.match(text, /href="https:\/\/www\.zepto\.com\/pn\/x\/pvid\/abc"/);
  assert.match(text, /Rice &lt;Face&gt; Wash/);
  assert.doesNotMatch(text, /<Face>/);
});

test('a stray price on an out-of-stock page never becomes the price (Flipkart showed ₹5)', async () => {
  const { computeEvents } = await import('../src/alerts.js');
  const product = { p1: { id: 'p1', map: 250 } };
  const settings = { notifyStock: true, priceAlertPct: 0 };
  const obs = (price, inStock, ts) => ({ ok: true, key: 'k', productId: 'p1', price, mrp: 849, inStock, ts });
  // What the runner does: merge into `latest`, then alert on the confirmed values.
  let latest = { k: mergeLatest(undefined, obs(532, true, 1)) };
  const step = (o) => {
    const prev = { ...latest };
    latest = { k: mergeLatest(latest.k, o) };
    return computeEvents([{ ...o, inStock: latest.k.inStock, price: latest.k.price, mrp: latest.k.mrp }], prev, product, settings).map((e) => e.type);
  };
  assert.deepEqual(step(obs(5, false, 2)), [], 'first odd reading: nothing yet');
  assert.equal(latest.k.price, 532);
  assert.deepEqual(step(obs(5, false, 3)), ['out_of_stock'], 'confirmed out of stock; no price or benchmark alert');
  assert.equal(latest.k.price, 532, 'still the last real price');
  assert.deepEqual(step(obs(532, true, 4)), [], 'one in-stock reading is not trusted yet');
  assert.deepEqual(step(obs(532, true, 5)), ['back_in_stock'], 'back in stock, and no fake ₹5 → ₹532 jump');
});

test('a real big price cut is believed on the second identical reading', () => {
  let l = mergeLatest(undefined, ok(1000, true, 1));
  l = mergeLatest(l, ok(199, true, 2));
  assert.equal(l.price, 1000, 'one reading of an 80% cut is held');
  l = mergeLatest(l, ok(199, true, 3));
  assert.equal(l.price, 199);
  assert.deepEqual(l.change, { at: 3, fromPrice: 1000, toPrice: 199, stock: null });
});

test('the same alert twice is shown once', async () => {
  const { uniqueEvents } = await import('../src/alerts.js');
  const e = { type: 'back_in_stock', productId: 'p', platform: 'instamart', locationId: 'l1', ts: 5 };
  assert.equal(uniqueEvents([e, { ...e }, { ...e, ts: 6 }]).length, 2);
});
