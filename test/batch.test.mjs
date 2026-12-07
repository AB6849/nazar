import test from 'node:test';
import assert from 'node:assert/strict';
import { EXTRACTORS, readBrand, agrees, batchGroups, brandOf, FULL_SCAN_EVERY_MS } from '../src/batch.js';
import { listObservation } from '../src/runner.js';

const card = (id, price, mrp, state = 'IN_STOCK') => ({ productInfo: { value: { id, pricing: { prices: [{ strikeOff: true, value: mrp }, { strikeOff: false, value: price }] }, availability: { displayState: state }, titles: { title: `Mamaearth ${id}` }, media: { images: [{ url: 'http://x/{@width}/{@height}/a.jpg?q={@quality}' }] } } } });
const fkPage = (cards) => `<html><script>window.__INITIAL_STATE__ = ${JSON.stringify({ pageDataV4: { page: { data: { 1: [{ widget: { data: { products: cards } } }] } } } })};</script></html>`;

test('Flipkart search page: price, MRP, stock and image from each card', () => {
  const items = EXTRACTORS.flipkartSearch(fkPage([card('A', 200, 299), card('B', 150, 150, 'OUT_OF_STOCK')]));
  assert.deepEqual(items.map((i) => [i.pid, i.price, i.mrp, i.inStock]), [['A', 200, 299, true], ['B', 150, 150, false]]);
  assert.equal(items[0].image, 'https://x/416/416/a.jpg?q=70');
});

test('Myntra search API and the page copy of it read the same', () => {
  const p = { productId: 123, price: 359, mrp: 429, productName: 'Toner', inventoryInfo: [{ available: false }, { available: true }] };
  const api = EXTRACTORS.myntraSearch(JSON.stringify({ products: [p] }));
  const page = EXTRACTORS.myntraSearch(`<script>window.__myx = ${JSON.stringify({ searchData: { results: { products: [p] } } })}</script>`);
  assert.deepEqual(api, page);
  assert.deepEqual([api[0].pid, api[0].price, api[0].mrp, api[0].inStock], ['123', 359, 429, true]);
});

const platform = { batch: { format: 'flipkartSearch', perPage: 2, maxPages: 10 } };
const shop = (pages) => {
  const asked = [];
  return { asked, fetchPage: async (vars) => { asked.push(vars.page); return { ok: true, text: fkPage(pages[vars.page - 1] || []) }; } };
};
const loc = { id: 'l1' };

test('stops as soon as every product has been seen', async () => {
  const s = shop([[card('A', 1, 2), card('B', 3, 4)], [card('C', 5, 6), card('D', 7, 8)], [card('E', 9, 9), card('F', 9, 9)]]);
  const r = await readBrand({ platform, brand: 'Mamaearth', location: loc, pids: ['A', 'C'], fetchPage: s.fetchPage, pace: async () => {} });
  assert.deepEqual(s.asked, [1, 2]);
  assert.deepEqual([...r.found.keys()], ['A', 'C']);
  assert.equal(r.hint, null); // didn't read to the end: nothing learned about missing products
});

test('a product on no page is remembered, and not waited for until the next full read', async () => {
  const pages = [[card('A', 1, 2), card('B', 3, 4)], [card('C', 5, 6), card('D', 7, 8)]];
  let s = shop(pages);
  const now = 1_000_000_000;
  const r = await readBrand({ platform, brand: 'Mamaearth', location: loc, pids: ['A', 'Z'], fetchPage: s.fetchPage, pace: async () => {}, now });
  assert.deepEqual(s.asked, [1, 2, 3]); // read to the end (page 3 was empty)
  assert.deepEqual(r.hint, { missing: ['Z'], scannedAt: now, sig: '|0' });
  s = shop(pages);
  await readBrand({ platform, brand: 'Mamaearth', location: loc, pids: ['A', 'Z'], hint: r.hint, fetchPage: s.fetchPage, pace: async () => {}, now: now + 1000 });
  assert.deepEqual(s.asked, [1]);
  s = shop(pages);
  await readBrand({ platform, brand: 'Mamaearth', location: loc, pids: ['A', 'Z'], hint: r.hint, fetchPage: s.fetchPage, pace: async () => {}, now: now + FULL_SCAN_EVERY_MS + 1 });
  assert.deepEqual(s.asked, [1, 2, 3]);
});

test('a shop that ignores the page number (repeats page 1) is read once more, not forever, and teaches nothing', async () => {
  const s = shop(Array(10).fill([card('A', 1, 2), card('B', 3, 4)]));
  const r = await readBrand({ platform, brand: 'Mamaearth', location: loc, pids: ['A', 'Z'], fetchPage: s.fetchPage, pace: async () => {} });
  assert.deepEqual(s.asked, [1, 2]);
  assert.ok(r.found.has('A'));
  assert.equal(r.error, 'batch_pages_repeat');
  assert.equal(r.hint, null); // Z isn't marked "on no page": it was never really looked for
});

test("Myntra's paging: page 2 asks from o=49, like its own site", async () => {
  const myntra = { batch: { format: 'flipkartSearch', perPage: 2, maxPages: 3, offsetShift: -1, request: { url: 'x?o={{offset}}' } } };
  const offsets = [];
  await readBrand({ platform: myntra, brand: 'M', location: loc, pids: ['Z'], pace: async () => {},
    fetchPage: async (vars) => { offsets.push(vars.offset); return { ok: true, text: fkPage([card(`a${vars.page}`, 1, 2), card(`b${vars.page}`, 1, 2)]) }; } });
  assert.deepEqual(offsets, [0, 1, 3]);
});

test('what was learned about missing products is forgotten when the shop request changes', async () => {
  const pages = [[card('A', 1, 2), card('B', 3, 4)]];
  const now = 1_000_000_000;
  let s = shop(pages);
  const r = await readBrand({ platform, brand: 'M', location: loc, pids: ['A', 'Z'], fetchPage: s.fetchPage, pace: async () => {}, now });
  const changed = { batch: { ...platform.batch, request: { url: 'new' } } };
  s = shop(pages);
  await readBrand({ platform: changed, brand: 'M', location: loc, pids: ['A', 'Z'], hint: r.hint, fetchPage: s.fetchPage, pace: async () => {}, now: now + 1000 });
  assert.deepEqual(s.asked, [1, 2]); // looked for Z again
});

test('a failed page stops reading and keeps what was found', async () => {
  let n = 0;
  const r = await readBrand({ platform, brand: 'M', location: loc, pids: ['A', 'C'], pace: async () => {},
    fetchPage: async () => (n++ ? { ok: false, error: 'http_429' } : { ok: true, text: fkPage([card('A', 1, 2), card('B', 3, 4)]) }) });
  assert.equal(r.error, 'http_429');
  assert.deepEqual([...r.found.keys()], ['A']);
});

test('brand-page and product-page readings agree within a rupee, and on stock', () => {
  assert.ok(agrees({ ok: true, price: 244, mrp: 285, inStock: true }, { price: 245, mrp: 285, inStock: true }));
  assert.ok(!agrees({ ok: true, price: 249, mrp: 499, inStock: true }, { price: 347, mrp: 499, inStock: true }));
  assert.ok(!agrees({ ok: true, price: 249, mrp: 499, inStock: false }, { price: 249, mrp: 499, inStock: true }));
  assert.ok(agrees({ ok: false, error: 'http_429' }, { price: 1, mrp: 1, inStock: true }));
});

test('grouped by brand and pincode; per-size listings stay on product pages', () => {
  const job = (name, listing, location = loc) => ({ product: { name }, listing, location });
  const g = batchGroups([job('Mamaearth Toner', { pid: 'A' }), job('Mamaearth Wash', { pid: 'B', size: '100 ml' }), job('Derma Co Serum', { pid: 'C' }), job('Mamaearth Gel', { pid: 'D' })], platform);
  assert.deepEqual([...g.values()].map((x) => [x.brand, x.idx]), [['Mamaearth', [0, 3]], ['Derma', [2]]]);
  assert.equal(brandOf({ name: 'x', brand: 'The Derma Co' }), 'The Derma Co');
});

test('a brand-page reading looks like a product-page reading', () => {
  const o = listObservation({ product: { id: 'p1', name: 'Toner', sku: 'S' }, platformKey: 'flipkart', listing: { pid: 'A' }, location: { id: 'l1', name: 'Agara' } }, { price: 200, mrp: 299, inStock: true, title: 't' });
  assert.equal(o.key, 'p1|flipkart|l1');
  assert.deepEqual([o.ok, o.price, o.mrp, o.inStock, o.error, o.via], [true, 200, 299, true, null, 'brand_page']);
});
