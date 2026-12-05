import test from 'node:test';
import assert from 'node:assert/strict';
import { toSegments, daySummary, segmentAt, formatDuration } from '../src/history.js';

const M = 60000;
const t0 = new Date(2026, 11, 1, 0, 0).getTime(); // local midnight
const check = (min, price, inStock = true, ok = true) => ({ ts: t0 + min * M, price, inStock, ok });

test('segments merge unchanged checks and split on price or stock changes', () => {
  const segs = toSegments([check(0, 299), check(10, 299), check(20, 279), check(30, null, false), check(40, 279)]);
  assert.deepEqual(segs.map((s) => [s.price, s.inStock, (s.to - s.from) / M]), [
    [299, true, 20], [279, true, 10], [279, false, 10], [279, true, 10],
  ]);
});

test('failed checks are skipped and long gaps are not filled in', () => {
  const segs = toSegments([check(0, 100), check(10, 100, true, false), check(200, 120)]);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].to, t0 + 10 * M); // one check's worth, not until minute 200
  assert.equal(segmentAt(segs, t0 + 100 * M), null);
  assert.equal(segmentAt(segs, t0 + 205 * M).price, 120);
});

test('day summary: close, range, changes and time out of stock', () => {
  const segs = toSegments([check(-30, 310), check(-5, 299), check(600, 279), ...Array.from({ length: 12 }, (_, i) => check(610 + i * 10, 279, false)), check(730, 279), check(1430, 289)]);
  const d = daySummary(segs, t0);
  assert.equal(d.close, 289);
  assert.equal(d.open, 299); // carried in from the check just before midnight
  assert.equal(d.low, 279);
  assert.equal(d.high, 299);
  assert.equal(d.changes, 2);
  assert.equal(formatDuration(d.oosMs), '2h');
  assert.equal(d.allDayOos, false);
});

test('a day with no readings has no summary; out all day is flagged', () => {
  const segs = toSegments([check(0, null, false), check(10, null, false)]);
  assert.equal(daySummary(segs, t0 + 86400000), null);
  const d = daySummary(segs, t0);
  assert.equal(d.allDayOos, true);
  assert.equal(d.close, null);
});
