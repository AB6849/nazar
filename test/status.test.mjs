import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStatus } from '../web/status.js';
import { progressParam } from '../src/sync.js';

const now = Date.parse('2026-12-12T10:00:00+05:30');
const min = 60000;
const seen = now - 30000;
const done = { lastRunAt: now - 40 * min, lastRunMs: 20 * min, nextRunAt: now - 10 * min };

test('a check in progress shows its count, start and per-app progress', () => {
  const rs = { ...done, progress: { s: now - 8 * min, d: 312, t: 858, m: now - 20000, a: { zepto: [40, 249] }, seen } };
  const st = checkStatus(rs, { serverSeenAt: seen, now });
  assert.equal(st.kind, 'checking');
  assert.deepEqual([st.done, st.total, st.startedAt, st.apps.zepto], [312, 858, now - 8 * min, [40, 249]]);
  assert.equal(st.finishedAt, now - 20 * min);
});

test('a check whose count has not moved for 10 minutes is stuck, though the checker is online', () => {
  const rs = { ...done, progress: { s: now - 30 * min, d: 500, t: 858, m: now - 11 * min, seen } };
  assert.equal(checkStatus(rs, { serverSeenAt: seen, now }).kind, 'stuck');
});

test('old progress the relay no longer hears about is ignored', () => {
  const rs = { ...done, progress: { s: now - 30 * min, d: 1, t: 858, m: now - 29 * min, seen: now - 10 * min } };
  assert.equal(checkStatus(rs, { serverSeenAt: seen, now }).kind, 'idle');
});

test('no progress and no finished check for 1.5 intervals: stalled (the 8-12 Dec case)', () => {
  const rs = { lastRunAt: now - 4 * 86400000, lastRunMs: 20 * min, nextRunAt: now - 4 * 86400000 + 30 * min };
  assert.equal(checkStatus(rs, { serverSeenAt: seen, now }).kind, 'stalled');
});

test('between checks: last checked counts from the end; offline wins over everything', () => {
  const st = checkStatus({ ...done, nextRunAt: now + 5 * min }, { serverSeenAt: seen, now });
  assert.deepEqual([st.kind, st.finishedAt, st.due], ['idle', now - 20 * min, false]);
  assert.equal(checkStatus({ ...done, progress: { d: 1, t: 2, seen } }, { serverSeenAt: now - 31 * min, now }).kind, 'offline');
});

test('the phone sends its progress compactly with the minute poll, and nothing between checks', () => {
  const p = { runId: 'run_100', startedAt: 100, done: 3, total: 9, at: 500, movedAt: 400, apps: { zepto: { done: 1, total: 4, note: 'x' } } };
  const q = progressParam(p);
  assert.deepEqual(JSON.parse(decodeURIComponent(q.replace('&progress=', ''))), { s: 100, d: 3, t: 9, m: 400, a: { zepto: [1, 4] } });
  assert.equal(progressParam(null), '');
});
