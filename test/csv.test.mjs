import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, headerField, templateCsv, importCsv } from '../ui/csv.js';

const { platforms } = JSON.parse(readFileSync(new URL('../src/platforms.json', import.meta.url)));

// Same rules as the settings page: URL -> listing via the platform's urlPatterns, else raw ID.
function parseListing(key, value) {
  if (!/^https?:/.test(value)) return { pid: value };
  for (const pat of platforms[key].urlPatterns) {
    const m = value.match(new RegExp(pat));
    if (m?.groups?.pid) return { ...m.groups };
  }
  return { error: `bad ${key} link` };
}
let n = 0;
const newId = (p) => `${p}_${++n}`;

test('parseCsv: quotes, embedded commas/newlines, BOM, CRLF, semicolons', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(parseCsv('a;b\n1;2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\n"multi\nline",2'), [['a', 'b'], ['multi\nline', '2']]);
  assert.deepEqual(parseCsv('a,b\n,\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('headerField maps template and loose headers', () => {
  const f = (s) => headerField(s, platforms);
  assert.equal(f('Product name'), 'name');
  assert.equal(f('SKU'), 'sku');
  assert.equal(f('Min price'), 'map');
  assert.equal(f('Blinkit link'), 'blinkit');
  assert.equal(f('Flipkart Minutes link'), 'flipkartMinutes');
  assert.equal(f('BigBasket link'), 'bigbasket');
  assert.equal(f('amazonNow'), 'amazonNow');
  assert.equal(f('Notes'), null);
});

test('template round-trips: example row is skipped, every header is recognised', () => {
  const csv = templateCsv(platforms);
  assert.ok(csv.startsWith('﻿'));
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].every((c) => headerField(c, platforms)));
  // Example links must all be readable by the importer.
  for (const [i, cell] of rows[1].entries()) {
    const key = headerField(rows[0][i], platforms);
    if (platforms[key]) assert.ok(parseListing(key, cell).pid, `${key} example link unreadable`);
  }
  const res = importCsv(csv, platforms, [], parseListing, newId);
  assert.deepEqual([res.added, res.updated, res.skipped], [0, 0, 1]);
});

test('import: adds, updates by SKU, reports bad rows', () => {
  const existing = [{ id: 'p_old', name: 'Alphabet Mug A', sku: 'MUG-A', map: null, listings: { zepto: { pid: 'z-old' } } }];
  const csv = [
    'Product name,SKU,Min price,Blinkit link,Zepto link,Instamart link',
    'Alphabet Mug A (300ml),MUG-A,₹549,https://blinkit.com/prn/mug/prid/111,,https://instamart.in/p/mug-P1X4GRCLHL',
    'Peanut Butter,PB-1,399,123456,,',
    'No links,X-1,,,,',
    'Bad link,X-2,,https://example.com/nope,,',
  ].join('\n');
  const res = importCsv(csv, platforms, existing, parseListing, newId);
  assert.deepEqual([res.added, res.updated, res.skipped], [1, 1, 2]);
  const mug = res.products.find((p) => p.id === 'p_old');
  assert.equal(mug.name, 'Alphabet Mug A (300ml)');
  assert.equal(mug.map, 549);
  assert.deepEqual(Object.keys(mug.listings).sort(), ['blinkit', 'instamart', 'zepto']);
  assert.equal(mug.listings.instamart.pid, 'P1X4GRCLHL');
  assert.ok(res.problems.some((p) => p.includes('Row 4') && p.includes('no app links')));
  assert.ok(res.problems.some((p) => p.includes('Row 5') && p.includes('bad blinkit link')));
  assert.equal(existing[0].listings.blinkit, undefined, 'input array must not be mutated');
});

test('export then re-import is stable (no duplicates)', () => {
  const products = [{ id: 'p1', name: 'Mug', sku: 'M1', map: 500, listings: { instamart: { pid: 'P1X4GRCLHL' }, dmart: { pid: 'mug-300', selectedProd: '555' } } }];
  const res = importCsv(templateCsv(platforms, products), platforms, products, parseListing, newId);
  assert.deepEqual([res.added, res.updated], [0, 1]);
  assert.deepEqual(res.products[0].listings.dmart, { pid: 'mug-300', selectedProd: '555' });
});

test('helpful errors for wrong files', () => {
  assert.match(importCsv('a,b\n1,2', platforms, [], parseListing, newId).error, /Product name/);
  assert.match(importCsv('Product name,Notes\nx,y', platforms, [], parseListing, newId).error, /app columns/);
  assert.match(importCsv('Product name', platforms, [], parseListing, newId).error, /header row/);
});

test('rows sharing a SKU (same size, different colour) stay separate, and re-import is stable', () => {
  // From pepetracktest.csv: CLLB01 L appears 3 times with different app IDs. Tab-separated like Excel copies.
  const csv = [
    'Product name\tSKU\tMin price\tBlinkit link\tInstamart link\tAmazon link\tFlipkart link\tMyntra link',
    'CLLB01 L\tCLLB01 L\t\t535342\tBD3KIBK1XU\tB0C1ZH27CD\tBXRGZJCWKX4TPTNV\t22622986',
    'CLLB01 L\tCLLB01 L\t\t698435\t77V3FBJ06B\tB0C1ZBTYY7\tBXRGZJCW7GMXFRBS\t22622992',
    'CLLB01 L\tCLLB01 L\t\t535336\tMSIIC7DROO\tB0C1ZH3K1Z\tBXRGZJCWUYJDVF9M\t22622984',
    'ATT04 M\tATT04 M\t\t1407351\tAF5C1CO2UN\tB0D6RM674M\tTKPH2TTMWMHWFXPE\t30228288',
  ].join('\n');
  const first = importCsv(csv, platforms, [], parseListing, newId);
  assert.deepEqual([first.added, first.updated], [4, 0]);
  assert.deepEqual(first.products.map((p) => p.listings.blinkit.pid), ['535342', '698435', '535336', '1407351']);
  assert.ok(first.problems.some((p) => p.includes('CLLB01 L') && p.includes('rows 2, 3, 4')));

  const again = importCsv(csv, platforms, first.products, parseListing, newId);
  assert.deepEqual([again.added, again.updated], [0, 4], 'same file twice -> no duplicates');
  assert.deepEqual(again.products.map((p) => p.listings.flipkart.pid), first.products.map((p) => p.listings.flipkart.pid));

  // Repairs the earlier bad import, where the three rows had collapsed into one product.
  const collapsed = [{ id: 'old', name: 'CLLB01 L', sku: 'CLLB01 L', listings: { blinkit: { pid: '535336' } } }];
  const fixed = importCsv(csv, platforms, collapsed, parseListing, newId);
  assert.equal(fixed.products.length, 4);
  assert.deepEqual(new Set(fixed.products.filter((p) => p.sku === 'CLLB01 L').map((p) => p.listings.blinkit.pid)), new Set(['535342', '698435', '535336']));
});
