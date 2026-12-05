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
