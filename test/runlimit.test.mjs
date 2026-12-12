import test from 'node:test';
import assert from 'node:assert/strict';
import { maxRunMs } from '../src/runner.js';

test('a check may run 1.5x the interval (never under 20 minutes) before a stuck shop is cut off', () => {
  assert.equal(maxRunMs({ intervalMinutes: 30 }), 45 * 60000);
  assert.equal(maxRunMs({ intervalMinutes: 10 }), 20 * 60000);
  assert.equal(maxRunMs({}), 20 * 60000);
});
