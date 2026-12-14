// Availability page (web/overview.js): in stock at how many places, price range, below benchmark, per
// city; and the CSV exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The website imports the extension's code from ./ext/ (copied there by `npm run pack`); here it is ../src/.
register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('./ext/src/') && ctx.parentURL?.includes('/web/')) return next(new URL('../src/' + spec.slice(10), ctx.parentURL).href, ctx);
  return next(spec, ctx);
}`)}`, import.meta.url);
const { summarize, csvRows, toCsv, eventRows } = await import('../web/overview.js');

const platforms = { blinkit: { label: 'Blinkit', locationMode: 'headers' }, zepto: { label: 'Zepto', locationMode: 'cookies' }, bigbasket: { label: 'BigBasket', locationMode: 'session' } };
const products = [
  { id: 'p1', name: 'Face Wash', sku: 'FW1', map: 200, listings: { blinkit: { pid: 'b1' }, zepto: { pid: 'z1' }, bigbasket: { pid: 'bb1' } } },
  { id: 'p2', name: '=Danger, "quoted"', listings: { blinkit: { pid: 'b2' } } },
];
const locations = [
  { id: 'a', name: 'HSR · 560102', pincode: '560102' },
  { id: 'b', name: 'Agara · 560034', pincode: '560034' },
  { id: 's', name: 'Spot · 560001', pincode: '560001', apps: ['blinkit'] },
  { id: 'm', name: 'Bandra · 400050', pincode: '400050' },
];
const regionOf = (l) => (l.pincode.startsWith('4') ? { key: 'mum', label: 'Mumbai' } : { key: 'blr', label: 'Bengaluru' });
const r = (price, inStock, extra = {}) => ({ ok: true, price, mrp: 250, inStock, ts: Date.UTC(2026, 11, 13, 10), ...extra });
const latest = {
  'p1|blinkit|a': r(199, true), 'p1|blinkit|b': r(210, true), 'p1|blinkit|s': r(190, false), 'p1|blinkit|m': r(205, true),
  'p1|zepto|a': r(195, true), 'p1|zepto|b': { ok: false, error: 'http_429' },
  'p1|bigbasket|a': r(220, true), 'p1|bigbasket|m': r(1, true), // a stray reading at a place BigBasket isn't read at
  'p2|blinkit|a': r(99, true, { sameStoreAs: 'b' }),
};

test('per city: in stock at how many places, the price range, and where it is below the benchmark', () => {
  const s = summarize({ products, locations, latest, platforms, sessionLocationId: 'a', regionOf });
  assert.deepEqual(s.regions, [{ key: 'blr', label: 'Bengaluru', places: 3 }, { key: 'mum', label: 'Mumbai', places: 1 }]);
  assert.deepEqual(s.apps, ['blinkit', 'zepto', 'bigbasket']);
  const c = s.cells.get('blr|p1|blinkit');
  assert.deepEqual([c.places, c.inStock, c.min, c.max], [3, 2, 199, 210]);
  assert.deepEqual(c.out.map((l) => l.id), ['s']);
  assert.deepEqual(c.below.map((l) => l.id), ['a'], 'out of stock at ₹190 is not "selling below"');
  assert.deepEqual(s.cells.get('blr|p1|zepto').below.map((l) => l.id), ['a']);
  // Zepto skips the Blinkit-only spot; a failed check with no price is counted as failed.
  const z = s.cells.get('blr|p1|zepto');
  assert.deepEqual([z.places, z.inStock, z.failed.map((l) => l.id)], [1, 1, ['b']]);
  // BigBasket is read once, at the browser's address (HSR): Mumbai has no BigBasket cell.
  assert.equal(s.cells.get('blr|p1|bigbasket').places, 1);
  assert.equal(s.cells.get('mum|p1|bigbasket'), undefined);
  // A place with no reading yet is waiting, not out of stock.
  assert.deepEqual(s.cells.get('blr|p2|blinkit').waiting.map((l) => l.id), ['b', 's']);
  assert.deepEqual(s.totals, { readings: 7, inStock: 6, out: 1, below: 2, failed: 1 });
});

test('the CSV has a row per product, app and place, safe to open in a spreadsheet', () => {
  const rows = csvRows({ products, locations, latest, platforms, sessionLocationId: 'a', regionOf, storeOf: (l, app) => (app === 'blinkit' && l.id === 'a' ? '36475' : '') });
  assert.equal(rows[0][0], 'Product');
  assert.equal(rows.length, 1 + 4 + 3 + 1 + 4); // blinkit 4 places, zepto 3, bigbasket 1, p2 blinkit 4
  const hsr = rows.find((x) => x[2] === 'Blinkit' && x[3] === 'HSR · 560102' && x[0] === 'Face Wash');
  assert.deepEqual(hsr, ['Face Wash', 'FW1', 'Blinkit', 'HSR · 560102', '560102', 'Bengaluru', '36475', 199, 250, 20, 'yes', 200, 'yes', '2026-12-13T10:00:00.000Z', '']);
  assert.equal(rows.find((x) => x[2] === 'Zepto' && x[4] === '560034')[14], 'Check failed (http_429)');
  assert.equal(rows.find((x) => x[0].startsWith('=') && x[4] === '560102')[14], 'Same store as another place');
  const csv = toCsv(rows);
  assert.ok(csv.startsWith('\ufeffProduct,SKU,'), 'starts with a BOM so Excel reads ₹ and names right');
  assert.ok(csv.includes(`"'=Danger, ""quoted"""`), 'a formula-looking cell is kept as text and quoted');
  assert.equal(toCsv([['-5', '-abc', '+1']]), "\ufeff-5,'-abc,'+1\r\n", 'negative numbers stay numbers');
});

test('changes export as rows too', () => {
  const rows = eventRows([{ ts: Date.UTC(2026, 11, 13), type: 'price_change', productName: 'Face Wash', platform: 'blinkit', locationName: 'HSR', from: 240, to: 199 }], platforms);
  assert.deepEqual(rows[1], ['2026-12-13T00:00:00.000Z', 'Face Wash', 'Blinkit', 'HSR', 'Price change', 240, 199, '', '']);
});

test('the same change at many places in one check is one row; filters pick app, kind and place', async () => {
  const { groupEvents, filterEvents, GROUP_MS } = await import('../web/overview.js');
  const t = Date.UTC(2026, 11, 13, 10);
  const e = (min, loc, extra) => ({ ts: t - min * 60000, type: 'price_change', productId: 'p1', productName: 'Face Wash', platform: 'blinkit', locationId: loc, locationName: `Place ${loc}`, from: 240, to: 199, pct: -17, ...extra });
  const events = [
    e(0, 'a'), e(3, 'b'), e(20, 's1'),
    e(5, 'c', { to: 189 }), // another amount: its own row
    e(10, 'd', { platform: 'zepto' }), // another app
    e(30, 'a', { type: 'out_of_stock', from: undefined, to: undefined }),
    e(GROUP_MS / 60000 + 5, 'z'), // same change, but an earlier check
    e(1, 'a', { ts: t - 60000 }), // the same place twice: a second event, not a second place
  ];
  const g = groupEvents(events);
  const first = g.find((x) => x.places.length === 3);
  assert.deepEqual(first.places.map((p) => p.locationId), ['a', 'b', 's1']);
  assert.equal(first.ts, t);
  assert.equal(g.length, 6);
  assert.equal(g.filter((x) => x.type === 'price_change' && x.to === 199 && x.platform === 'blinkit').length, 3);
  const locs = [{ id: 'a' }, { id: 'b' }, { id: 's1', apps: ['blinkit'] }];
  assert.equal(filterEvents(events, { app: 'zepto' }).length, 1);
  assert.equal(filterEvents(events, { type: 'out_of_stock' }).length, 1);
  assert.deepEqual(filterEvents(events, { place: 'own' }, locs).map((x) => x.locationId).sort(), ['a', 'a', 'a', 'b']);
  assert.equal(filterEvents(events, { place: 's1' }, locs).length, 1);
  assert.equal(filterEvents(events, { q: 'face' }).length, 8);
  assert.equal(filterEvents(events, { q: 'soap' }).length, 0);
});
