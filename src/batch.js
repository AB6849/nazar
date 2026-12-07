// Brand pages: read many products' prices from one search-results page instead of one page per product.
//
// A shop's search page for a brand (Flipkart: 40 products a page, Myntra: 50) already shows each
// product's price, MRP and stock. A platform with a `batch` block in platforms.json is read that way:
// page through "<brand>" until every tracked product has been seen, and check only the rest one by one.
// A few products are also checked on their own page every time; if a brand page disagrees with a
// product page, that shop's brand-page readings are thrown away for that check (see runner.js).

import { fill } from './engine/template.js';

// The brand a product is searched under: its `brand`, else the first word of its name.
export const brandOf = (product) => String(product.brand || String(product.name || '').trim().split(/\s+/)[0] || '').trim();

const num = (v) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

// Every object in a JSON tree for which `pick` returns something.
function collect(node, pick, out = []) {
  if (!node || typeof node !== 'object') return out;
  const hit = pick(node);
  if (hit) { out.push(hit); return out; }
  for (const v of Array.isArray(node) ? node : Object.values(node)) collect(v, pick, out);
  return out;
}

function jsonFrom(text, re) {
  const t = String(text).trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return JSON.parse(t);
  const m = t.match(re);
  return m ? JSON.parse(m[1]) : null;
}

const OUT = /OUT_OF_STOCK|OUT OF STOCK|NOT_AVAILABLE|NOT AVAILABLE|COMING_SOON|DISCONTINUED|NOT_SERVICEABLE/i;

/** Page text -> [{ pid, price, mrp, inStock, title, image }]. */
export const EXTRACTORS = {
  // Flipkart's search page (window.__INITIAL_STATE__) or its page API: product cards are `productInfo.value`.
  flipkartSearch(text) {
    const state = jsonFrom(text, /window\.__INITIAL_STATE__\s*=\s*(\{.*?\});\s*<\/script>/s);
    if (!state) return null;
    return collect(state, (o) => {
      const v = o.productInfo?.value;
      if (!v?.id || !v.pricing) return null;
      const prices = v.pricing.prices || [];
      const price = num(prices.find((p) => !p.strikeOff)?.value);
      const mrp = num(prices.find((p) => p.strikeOff)?.value) ?? price;
      const state = [v.availability?.displayState, v.availability?.message].filter(Boolean).join(' ');
      const img = v.media?.images?.[0]?.url;
      return {
        pid: v.id,
        price,
        mrp,
        inStock: !OUT.test(state) && v.buyability?.intent !== 'negative',
        title: v.titles?.title || null,
        image: img ? img.replace(/^http:/, 'https:').replace('{@width}', '416').replace('{@height}', '416').replace('{@quality}', '70') : null,
      };
    });
  },
  // Myntra's search API (or the page's embedded copy of it): `products[]`.
  myntraSearch(text) {
    const j = jsonFrom(text, /window\.__myx = (\{.*?\})<\/script>/s);
    if (!j) return null;
    const list = j.products || j.searchData?.results?.products || j.data?.products || [];
    return list.filter((v) => v?.productId != null).map((v) => {
      const price = num(v.price);
      const inv = Array.isArray(v.inventoryInfo) ? v.inventoryInfo : [];
      return {
        pid: String(v.productId),
        price,
        mrp: num(v.mrp) ?? price,
        inStock: inv.length ? inv.some((i) => i.available) : price != null,
        title: v.productName || v.product || null,
        image: v.searchImage ? String(v.searchImage).replace(/^http:/, 'https:') : null,
      };
    });
  },
};

// How the brand appears in the page address: Flipkart takes the words, Myntra a slug.
const QUERY = {
  slug: (b) => b.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
  words: (b) => encodeURIComponent(b.toLowerCase()),
};

/** Which jobs a brand page can answer (one location, no per-size listings), grouped by brand. */
export function batchGroups(jobs, platform) {
  const groups = new Map();
  if (!platform?.batch) return groups;
  jobs.forEach((job, i) => {
    if (job.listing.size) return; // a specific size or a store of its own: product page only
    const brand = brandOf(job.product);
    if (!brand) return;
    const key = `${brand.toLowerCase()}|${job.location.id}`;
    if (!groups.has(key)) groups.set(key, { brand, location: job.location, idx: [] });
    groups.get(key).idx.push(i);
  });
  return groups;
}

export const FULL_SCAN_EVERY_MS = 6 * 60 * 60 * 1000;

/**
 * Read one brand's search pages until every wanted product has been seen.
 * `fetchPage(vars)` returns { ok, text, error }. `pace()` waits between pages.
 * `hint` = { missing: [pids], scannedAt } from earlier checks: products that weren't on any page
 * aren't waited for (they're checked on their own page) except in a full scan every few hours.
 * Returns { found: Map pid -> reading, pages, error, hint }.
 */
export async function readBrand({ platform, brand, location, pids, hint, fetchPage, pace, now = Date.now() }) {
  const b = platform.batch;
  const extract = EXTRACTORS[b.format];
  const perPage = b.perPage || 40;
  const maxPages = b.maxPages || 15;
  // What was learned only holds for the request it was learned with (Myntra's paging was wrong in 1.6.16-18).
  const sig = `${b.request?.url || ''}|${b.offsetShift || 0}`;
  const fresh = hint && hint.sig === sig && now - (hint.scannedAt || 0) < FULL_SCAN_EVERY_MS;
  const skip = new Set(fresh ? hint.missing || [] : []);
  const want = new Set(pids.filter((p) => !skip.has(p)));
  const all = new Set(pids);
  const found = new Map();
  const seenAll = new Set();
  let pages = 0;
  let error = null;
  let complete = false; // reached the end of the results

  for (let page = 1; page <= maxPages; page++) {
    if (![...want].some((p) => !found.has(p))) break;
    if (page > 1) await pace();
    const vars = {
      query: (QUERY[b.query] || QUERY.words)(brand),
      page,
      offset: Math.max(0, (page - 1) * perPage + (b.offsetShift || 0)), // Myntra's own site asks o=49 for page 2
      latitude: location.latitude,
      longitude: location.longitude,
      pincode: location.pincode,
    };
    const res = await fetchPage(vars);
    pages++;
    if (!res.ok) { error = res.error || 'batch_failed'; break; }
    let items;
    try { items = extract(res.text); } catch { items = null; }
    if (!items) { error = 'batch_unreadable'; break; }
    let fresh = 0; // products not seen on an earlier page (a shop that ignores the page number repeats page 1)
    for (const it of items) {
      if (seenAll.has(it.pid)) continue; // sponsored cards repeat products too
      seenAll.add(it.pid);
      fresh++;
      if (!all.has(it.pid)) continue;
      if (it.price == null && it.inStock) continue; // a card without a price: let the product page say
      found.set(it.pid, it);
    }
    // A full page of nothing new means the shop ignored the page number: that's not the end of the
    // results, so nothing is learned about missing products (they'd be skipped for hours otherwise).
    if (items.length && !fresh) { error = 'batch_pages_repeat'; break; }
    if (!items.length || items.length < Math.min(perPage, 20) / 2) { complete = true; break; }
    if (page === maxPages) complete = true;
  }

  // After reading to the end, remember what wasn't there; otherwise keep the old list.
  const missing = pids.filter((p) => !found.has(p));
  const nextHint = complete && !error ? { missing, scannedAt: now, sig } : hint || null;
  return { found, pages, error, hint: nextHint };
}

/** A product-page reading and a brand-page reading agree (₹1 of rounding allowed). */
export function agrees(page, list) {
  if (!page?.ok) return true; // nothing to compare
  const close = (a, b) => a == null || b == null || Math.abs(a - b) <= 1;
  return close(page.price, list.price) && close(page.mrp, list.mrp) && !!page.inStock === !!list.inStock;
}

/** Fill a platform's batch request for a page. */
export const batchRequest = (platform, vars) => fill(platform.batch.request, vars);
