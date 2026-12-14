// Dark-store coverage planner (web/coverage.js): which store each location reads from, and the fewest
// spots that cover a district's stores, within what the checker can do per check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { regionList, findRegions, storeName, storesAt, seenStores, spreadPick, coverSpots, requestMs, capacity, load, planRegion, spotLocations } from '../web/coverage.js';

// A small city: Blinkit stores B0-B3, Zepto Z0-Z1, Instamart I0, plus one store in another district.
// Spots: [lat, lon, pincode, exact, region, blinkit, zepto, instamart]
const MAP = {
  v: 1, apps: ['blinkit', 'zepto', 'instamart'],
  regions: [['Bengaluru Urban', 'Karnataka'], ['Pune', 'Maharashtra']],
  stores: {
    blinkit: [['B0', 12.90, 77.60, 0, 9, '560001'], ['B1', 12.95, 77.60, 0, 5, '560002'], ['B2', 13.00, 77.60, 0, 3, '560003'], ['B3', 12.91, 77.61, 0, 1, '560004'], ['B9', 18.5, 73.8, 1, 4, '411001']],
    zepto: [['Z0', 12.90, 77.60, 0, 6, '560001'], ['Z1', 13.00, 77.60, 0, 6, '560003']],
    instamart: [['I0', 12.95, 77.60, 0, 8, '560002']],
  },
  spots: [
    [12.90, 77.60, '560001', 1, 0, 0, 0, -1],
    [12.95, 77.60, '560002', 1, 0, 1, -1, 0],
    [13.00, 77.60, '560003', 1, 0, 2, 1, 0],
    [12.912, 77.612, '560004', 0, 0, 3, 0, -1],
    [18.50, 73.80, '411001', 1, 1, 4, -1, -1],
  ],
  areas: { 560001: 'MG Road', 560002: 'Indiranagar', 560003: 'Hebbal', 560004: 'Koramangala', 411001: 'Pune City' },
};
const PLATFORMS = { blinkit: {}, zepto: { minSpacingMs: 4000 }, instamart: {} };
const product = (id, apps) => ({ id, name: id, listings: Object.fromEntries(apps.map((a) => [a, { pid: `${a}-${id}` }])) });

test('districts are listed with their store counts, and found by city names people use', () => {
  const list = regionList(MAP);
  assert.equal(list[0].label, 'Bengaluru Urban, Karnataka');
  assert.deepEqual(list[0].counts, { blinkit: 4, zepto: 2, instamart: 1 });
  assert.equal(list[0].total, 7);
  assert.deepEqual(findRegions(list, 'bangalore').map((r) => r.district), ['Bengaluru Urban']);
  assert.deepEqual(findRegions(list, 'maha').map((r) => r.district), ['Pune']);
  assert.equal(findRegions(list, '').length, 2);
  assert.equal(storeName(MAP, 'blinkit', 3), 'Koramangala');
});

test('a location reads from the store the app named, else the mapped spot right there, else unknown', () => {
  const at = (lat, lon) => ({ latitude: lat, longitude: lon });
  assert.deepEqual(storesAt(MAP, at(12.9001, 77.6001)), { blinkit: 0, zepto: 0 });
  // The app said otherwise: that wins (Zepto names primary+secondary; the primary is the store).
  assert.deepEqual(storesAt(MAP, at(12.9001, 77.6001), { blinkit: 'B3', zepto: 'Z1+Z0' }), { blinkit: 3, zepto: 1 });
  // An unknown store id falls back to the map.
  assert.deepEqual(storesAt(MAP, at(12.9001, 77.6001), { blinkit: 'NEW' }), { blinkit: 0, zepto: 0 });
  // Nothing mapped within 300 m: not guessed.
  assert.deepEqual(storesAt(MAP, at(12.93, 77.60)), {});
});

test('stores seen in readings and in the last check are gathered per location', () => {
  const latest = {
    'p|blinkit|l1': { platform: 'blinkit', locationId: 'l1', store: 'B1' },
    'p|amazon|l1': { platform: 'amazon', locationId: 'l1', store: 'X' },
    'p|instamart|l2': { platform: 'instamart', locationId: 'l2', store: 1234 },
  };
  const rs = { sameStore: { zepto: { copied: 3, stores: { l1: 'Z0+Z1' } } } };
  assert.deepEqual(seenStores(latest, rs), { l1: { blinkit: 'B1', zepto: 'Z0+Z1' }, l2: { instamart: '1234' } });
});

test('a spread pick starts with the biggest store and then goes as far away as it can', () => {
  assert.deepEqual(spreadPick(MAP, 'blinkit', [0, 1, 2, 3], 2), [0, 2]);
  assert.deepEqual(spreadPick(MAP, 'blinkit', [1, 2, 3], 1, [0]), [2]); // farthest from the covered B0
  assert.deepEqual(spreadPick(MAP, 'blinkit', [1, 2], 5), [1, 2]);
});

test('the fewest spots cover every wanted store, each checked only on the apps it was picked for', () => {
  const { spots, missing } = coverSpots(MAP, { blinkit: [0, 1, 2, 3], zepto: [0, 1], instamart: [0] });
  // Hebbal covers B2+Z1+I0, then MG Road B0+Z0, then Indiranagar B1, then Koramangala B3.
  assert.deepEqual(spots.map((s) => s.spot[2]), ['560003', '560001', '560002', '560004']);
  assert.deepEqual(spots.map((s) => s.apps), [['blinkit', 'zepto', 'instamart'], ['blinkit', 'zepto'], ['blinkit'], ['blinkit']]);
  assert.deepEqual(missing, {});
  const every = { blinkit: new Set(), zepto: new Set(), instamart: new Set() };
  for (const s of spots) for (const [a, ix] of Object.entries(s.stores)) every[a].add(ix);
  assert.deepEqual([every.blinkit.size, every.zepto.size, every.instamart.size], [4, 2, 1]);
  // A store no spot reaches is reported, not dropped silently.
  assert.deepEqual(coverSpots(MAP, { zepto: [5] }).missing, { zepto: [5] });
});

test('capacity follows the gap between requests, with Zepto at its fixed safe rate', () => {
  assert.equal(requestMs({}, {}), 1500 + 500 + 900);
  assert.equal(requestMs({ minSpacingMs: 4000 }, {}), 4000);
  assert.equal(capacity({}, { intervalMinutes: 30 }), Math.floor((30 * 60000 * 0.8) / 2900));
  assert.equal(capacity({ minSpacingMs: 4000 }, { intervalMinutes: 30 }), 360);
});

test('requests per check count each store once, and skip spots meant for other apps', () => {
  const products = [product('a', ['blinkit', 'zepto']), product('b', ['blinkit']), { ...product('c', ['blinkit']), paused: true }];
  const locs = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3', apps: ['zepto'] }];
  const st = { l1: { blinkit: 0 }, l2: { blinkit: 0 }, l3: { zepto: 1 } };
  const n = load(products, locs, (l) => st[l.id], PLATFORMS);
  // l2 shares l1's Blinkit store: one request to learn that, then copies.
  assert.deepEqual([n.blinkit.products, n.blinkit.places, n.blinkit.shared, n.blinkit.requests], [2, 1, 1, 3]);
  // Zepto also asks once per place which store serves it.
  assert.deepEqual([n.zepto.places, n.zepto.requests, n.zepto.perPlace], [3, 6, 2]);
  assert.equal(n.instamart.requests, 0);
});

test('planning a district adds only uncovered stores, and "fit" stops at what one check can do', () => {
  const products = [product('a', ['blinkit', 'zepto', 'instamart'])];
  const home = { id: 'home', latitude: 12.9001, longitude: 77.6001 }; // already reads B0 and Z0
  const storesOf = (l) => storesAt(MAP, l);
  const all = planRegion(MAP, { region: 0, apps: ['blinkit', 'zepto', 'instamart'], fit: false, products, locations: [home], storesOf, platforms: PLATFORMS });
  assert.deepEqual(all.perApp.blinkit, { ...all.perApp.blinkit, total: 4, covered: 1, adding: 3 });
  assert.deepEqual([all.perApp.zepto.covered, all.perApp.zepto.adding], [1, 1]);
  const added = new Set(all.spots.flatMap((s) => Object.entries(s.stores).map(([a, i]) => `${a}${i}`)));
  assert.deepEqual([...added].sort(), ['blinkit1', 'blinkit2', 'blinkit3', 'instamart0', 'zepto1']);
  assert.equal(all.perApp.blinkit.requests, 4);
  // A tiny interval leaves room for nothing more.
  const tight = planRegion(MAP, { region: 0, apps: ['blinkit'], fit: true, products, locations: [home], storesOf, platforms: PLATFORMS, settings: { intervalMinutes: 0.1 } });
  assert.equal(tight.perApp.blinkit.adding, 0);
  assert.equal(tight.spots.length, 0);
  // Room for one: the store farthest from the covered one (Hebbal, B2).
  const one = planRegion(MAP, { region: 0, apps: ['blinkit'], fit: true, products, locations: [home], storesOf, platforms: PLATFORMS, settings: { intervalMinutes: (2 * 2900) / 60000 / 0.8 } });
  assert.equal(one.perApp.blinkit.adding, 1);
  assert.deepEqual(one.spots.map((s) => s.stores), [{ blinkit: 2 }]);
  // No products on the app yet: no limit to fit, everything is planned.
  assert.equal(planRegion(MAP, { region: 0, apps: ['blinkit'], fit: true, products: [], locations: [], storesOf, platforms: PLATFORMS }).perApp.blinkit.adding, 4);
});

test('planned spots become locations named after their area, limited to their apps', () => {
  const plan = coverSpots(MAP, { blinkit: [0, 3] });
  let n = 0;
  const locs = spotLocations(MAP, plan, [{ name: 'MG Road · 560001' }], () => `l${++n}`);
  assert.deepEqual(locs.map((l) => l.name), ['MG Road · 560001 (2)', 'Koramangala · 560004']);
  assert.deepEqual(locs[1], { id: 'l2', name: 'Koramangala · 560004', pincode: '560004', latitude: 12.912, longitude: 77.612, storeIds: {}, apps: ['blinkit'], darkStores: { blinkit: 'B3' } });
});
