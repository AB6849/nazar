import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } }, runtime: { getURL: (p) => p } };
const { changesOnly, HEARTBEAT_MS } = await import('../src/sync.js');
const { toSegments } = await import('../src/history.js');

const MIN = 60000;
const t0 = Date.now() - 5 * 60 * MIN;
const check = (min, price, inStock = true, extra = {}) => ({ key: 'p1|amazon|loc', ts: t0 + min * MIN, ok: true, price, mrp: 300, inStock, ...extra });

test('a team server uploads changes, plus one reading an hour when nothing changes', () => {
  // Every 10 minutes for 3 hours: price changes at 30 and 40 minutes, goes out of stock at 150.
  const rows = [];
  for (let m = 0; m <= 180; m += 10) rows.push(check(m, m >= 30 && m < 40 ? 250 : 270, m < 150));
  const { keep, sent } = changesOnly(rows, {});
  assert.deepEqual(keep.map((o) => (o.ts - t0) / MIN), [0, 30, 40, 100, 150]); // start, 2 price moves, hourly, out of stock
  assert.ok(keep.length < rows.length / 3, `${keep.length} of ${rows.length} uploaded`);
  // The record carries over to the next run: an unchanged check right after isn't uploaded again.
  assert.equal(changesOnly([check(190, 270, false)], sent).keep.length, 0);
  assert.equal(changesOnly([check(190, 280, false)], sent).keep.length, 1);
});

test('errors and recoveries are uploaded as changes; each product, app and pincode is tracked apart', () => {
  const rows = [check(0, 270), { ...check(10, null), ok: false, error: 'http_503' }, check(20, 270), check(20, 270, true, { key: 'p1|amazon|other' })];
  assert.equal(changesOnly(rows, {}).keep.length, 4);
});

test("the Mac's chart still draws a continuous line from hourly readings", () => {
  const hourly = [0, 60, 120, 180].map((m) => check(m, 270));
  const segs = toSegments(hourly).filter((g) => g.price != null);
  assert.equal(segs.length, 1, 'no gaps between hourly readings');
  assert.ok(HEARTBEAT_MS <= 60 * MIN);
});

test('coverage spots upload an unchanged reading every 6 hours, and their charts still join up', async () => {
  const { SPOT_HEARTBEAT_MS, SPOT_GAP_MS, gapFor, GAP_MS } = await import('../src/history.js');
  const spot = (min, price) => ({ ...check(min, price), key: 'p1|blinkit|spot', locationId: 'spot' });
  const rows = [];
  for (let m = 0; m <= 13 * 60; m += 30) rows.push(spot(m, m === 390 ? 250 : 270)); // one price blip at 6h30
  rows.push(check(0, 270), check(60, 270)); // an ordinary pincode keeps its hourly reading
  const beatFor = (o) => (o.locationId === 'spot' ? SPOT_HEARTBEAT_MS : null);
  const { keep } = changesOnly(rows, {}, HEARTBEAT_MS, beatFor);
  const spotMins = keep.filter((o) => o.locationId === 'spot').map((o) => (o.ts - t0) / MIN);
  assert.deepEqual(spotMins, [0, 360, 390, 420, 780], 'start, 6h, the blip and back, 6h after');
  assert.equal(keep.filter((o) => o.key === 'p1|amazon|loc').length, 2);
  // Chart: 6-hourly readings join up with the spot's gap, and would not with the usual one.
  const sixHourly = [0, 360, 720].map((m) => spot(m, 270));
  assert.equal(toSegments(sixHourly, { gapMs: SPOT_GAP_MS }).filter((g) => g.price != null).length, 1);
  assert.ok(toSegments(sixHourly).filter((g) => g.price != null).length > 1);
  assert.equal(gapFor({ id: 'x', apps: ['blinkit'] }), SPOT_GAP_MS);
  assert.equal(gapFor({ id: 'y' }), GAP_MS);
  assert.equal(gapFor(undefined), GAP_MS);
});
