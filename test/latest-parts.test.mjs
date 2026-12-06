import test from 'node:test';
import assert from 'node:assert/strict';
import { latestParts } from '../relay/src/index.js';

const entry = (i) => ({ key: `p${i}|blinkit|l1`, price: 249, productName: 'Vitamin C face wash, 100 ml ₹', source: { price: { around: 'x'.repeat(1200) } } });

test('latest prices split into rows under the size limit and join back unchanged', () => {
  const latest = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`p${i}|blinkit|l1`, entry(i)]));
  const parts = latestParts(latest);
  assert.ok(parts.length >= 4, `split into ${parts.length}`);
  for (const p of parts) assert.ok(new TextEncoder().encode(p).length <= 900_000);
  assert.deepEqual(Object.assign({}, ...parts.map((p) => JSON.parse(p))), latest);
});

test('a small or empty team is one row', () => {
  assert.deepEqual(latestParts({}), ['{}']);
  assert.equal(latestParts({ a: entry(1) }).length, 1);
});
