import { withDerived } from '../src/engine/template.js';
// Bulk product import/export as CSV. Pure functions (no DOM) so they can be unit-tested.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Parse CSV text into rows of strings. Handles quotes, commas/newlines inside quotes,
// a UTF-8 BOM, and Excel's semicolon or tab delimiters in some locales.
export function parseCsv(text) {
  text = String(text || '').replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];

  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.map((r) => r.map((s) => s.trim())).filter((r) => r.some(Boolean));
}

// Map a header cell to a field: name | sku | map | <platformKey> | null.
export function headerField(cell, platforms) {
  const n = norm(cell).replace(/(link|url|id)$/, '');
  if (['name', 'product', 'productname', 'title'].includes(n)) return 'name';
  if (['sku', 'yoursku', 'skucode'].includes(n)) return 'sku';
  if (['map', 'min', 'minprice', 'minimumprice', 'floorprice', 'benchmark', 'benchmarkprice'].includes(n)) return 'map';
  for (const [key, p] of Object.entries(platforms)) {
    if (n === norm(key) || n === norm(p.label) || n === norm(String(p.label).split('/')[0])) return key;
  }
  return null;
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const EXAMPLE_LINKS = {
  blinkit: 'https://blinkit.com/prn/peanut-butter-crunchy/prid/123456',
  zepto: 'https://www.zepto.com/pn/peanut-butter-crunchy/pvid/5e36e56b-2449-4262-b397-f8af3464f5e3',
  instamart: 'https://instamart.in/p/peanut-butter-crunchy-ABCD123456',
  flipkartMinutes: 'https://www.flipkart.com/peanut-butter/p/itm123?pid=NBTGXYZ123&marketplace=HYPERLOCAL',
  amazonNow: 'https://www.amazon.in/dp/B0ABCDE123',
  bigbasket: 'https://www.bigbasket.com/pd/40123456/peanut-butter-crunchy-1kg/',
  jiomart: 'https://www.jiomart.com/p/groceries/peanut-butter-crunchy-1-kg/590001234',
  dmart: 'https://www.dmart.in/product/peanut-butter-crunchy-1kg?selectedProd=555123',
  amazon: 'https://www.amazon.in/dp/B0ABCDE456',
  flipkart: 'https://www.flipkart.com/peanut-butter/p/itm456?pid=NBTGXYZ456',
  myntra: 'https://www.myntra.com/mugs/chumbak/chumbak-printed-mug/23569462/buy',
  shopify: 'https://yourbrand.com/products/peanut-butter-crunchy',
};

export const EXAMPLE_PREFIX = 'EXAMPLE';

// Template (or full export when products are given). Starts with a BOM so Excel reads ₹ etc. correctly.
export function templateCsv(platforms, products = []) {
  const keys = Object.keys(platforms);
  const header = ['Product name', 'SKU', 'Benchmark price', ...keys.map((k) => `${String(platforms[k].label).split('/')[0].trim()} link`)];
  const lines = [header];
  if (!products.length) {
    lines.push([`${EXAMPLE_PREFIX} - replace or delete this row`, 'PB-CR-1K', '399', ...keys.map((k) => EXAMPLE_LINKS[k] || '')]);
  }
  for (const p of products) {
    lines.push([p.name, p.sku || '', p.map || '', ...keys.map((k) => p.listings?.[k] ? listingToUrl(platforms[k], p.listings[k]) : '')]);
  }
  return '﻿' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function listingToUrl(platform, listing) {
  if (!platform?.productUrl) return listing.pid;
  const vars = withDerived(platform, listing);
  return platform.productUrl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}

/**
 * Turn CSV text into product upserts.
 * parseListing(platformKey, value) -> listing | {error} | null  (same as the single-product form).
 * Returns { products, added, updated, skipped, problems }.
 */
export function importCsv(text, platforms, existing, parseListing, newId) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { error: 'The file needs a header row and at least one product.' };

  const fields = rows[0].map((c) => headerField(c, platforms));
  if (!fields.includes('name')) return { error: 'Missing a "Product name" column. Start from the template.' };
  if (!fields.some((f) => f && platforms[f])) return { error: 'No app columns found (Blinkit link, Zepto link, …). Start from the template.' };

  const products = existing.map((p) => ({ ...p, listings: { ...p.listings } }));
  // Each existing product is matched at most once per file, so rows that share a SKU
  // (same size in different colours) stay separate products instead of overwriting each other.
  const used = new Set();
  const lc = (v) => String(v || '').trim().toLowerCase();
  const sameListings = (p, listings) =>
    Object.entries(listings).filter(([k, l]) => p.listings?.[k]?.pid && String(p.listings[k].pid) === String(l.pid)).length;
  const findMatch = (rec, listings) => {
    const pool = products.filter((p) => !used.has(p));
    const bySku = rec.sku ? pool.filter((p) => p.sku && lc(p.sku) === lc(rec.sku)) : [];
    const candidates = bySku.length ? bySku : pool.filter((p) => lc(p.name) === lc(rec.name));
    if (!candidates.length) return null;
    // Prefer the one already tracking the same app IDs (re-importing the same file is stable).
    const scored = candidates.map((p) => [p, sameListings(p, listings)]).sort((a, b) => b[1] - a[1]);
    // With several same-SKU products, only match one that shares an app ID; otherwise it's a new row.
    if (candidates.length > 1 && scored[0][1] === 0) return null;
    return scored[0][0];
  };
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const problems = [];
  const seenInFile = new Map();

  rows.slice(1).forEach((cells, i) => {
    const rec = {};
    fields.forEach((f, j) => f && cells[j] && (rec[f] = cells[j]));
    const line = i + 2;
    if (!rec.name || rec.name.toUpperCase().startsWith(EXAMPLE_PREFIX)) { skipped++; return; }

    const listings = {};
    for (const key of Object.keys(platforms)) {
      if (!rec[key]) continue;
      const parsed = parseListing(key, rec[key]);
      if (parsed?.error) problems.push(`Row ${line} (${rec.name}): ${parsed.error}`);
      else if (parsed) listings[key] = parsed;
    }
    if (!Object.keys(listings).length) {
      problems.push(`Row ${line} (${rec.name}): no app links`);
      skipped++;
      return;
    }
    const dupKey = lc(rec.sku || rec.name);
    if (seenInFile.has(dupKey)) seenInFile.get(dupKey).push(line);
    else seenInFile.set(dupKey, [line]);

    const map = Number(String(rec.map || '').replace(/[^\d.]/g, '')) || null;
    const match = findMatch(rec, listings);
    if (match) {
      used.add(match);
      match.listings = { ...match.listings, ...listings };
      if (rec.sku) match.sku = rec.sku;
      if (map) match.map = map;
      match.name = rec.name;
      updated++;
    } else {
      const p = { id: newId('p'), name: rec.name, sku: rec.sku || '', map, listings };
      products.push(p);
      used.add(p);
      added++;
    }
  });

  const dups = [...seenInFile.entries()].filter(([, lines]) => lines.length > 1);
  if (dups.length) {
    problems.push(`${dups.length} SKU${dups.length > 1 ? 's' : ''} appear on more than one row (e.g. "${dups[0][0].toUpperCase()}" on rows ${dups[0][1].join(', ')}). Each row was kept as its own product — add the colour to the name or SKU so you can tell them apart.`);
  }

  return { products, added, updated, skipped, problems };
}
