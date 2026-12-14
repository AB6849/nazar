// Availability: for each product on each app, at how many places (pincodes and coverage spots) it is in
// stock, the price range, and where it sells below the benchmark, per city. Plus the CSV export.
// Pure functions over the team's state; web/app.js draws them.
import { perLocation, checkedHere } from './ext/src/locations.js';

/**
 * cells: Map `${region}|${productId}|${app}` -> { places, inStock, out: [loc], below: [loc], failed: [loc],
 *   waiting: [loc], min, max }. A place counts once it has a reading; `waiting` have none yet.
 * regionOf(location) -> { key, label }. Apps read only at the browser's address (not per pincode) count at
 * that one place.
 */
export function summarize({ products = [], locations = [], latest = {}, platforms = {}, sessionLocationId, regionOf }) {
  const sessionLoc = locations.find((l) => l.id === sessionLocationId) || locations[0];
  const regions = new Map();
  const cells = new Map();
  const totals = { readings: 0, inStock: 0, out: 0, below: 0, failed: 0 };
  const apps = Object.keys(platforms).filter((k) => products.some((p) => p.listings?.[k]?.pid));
  for (const l of locations) {
    const r = regionOf(l);
    if (!regions.has(r.key)) regions.set(r.key, { ...r, places: 0 });
    regions.get(r.key).places++;
  }
  for (const p of products) {
    if (p.paused) continue;
    for (const app of apps) {
      if (!p.listings?.[app]?.pid) continue;
      const per = perLocation(platforms[app]);
      for (const l of locations) {
        if (!checkedHere(l, app)) continue;
        if (!per && l.id !== sessionLoc?.id) continue;
        const r = regionOf(l).key;
        const k = `${r}|${p.id}|${app}`;
        const c = cells.get(k) || cells.set(k, { places: 0, inStock: 0, out: [], below: [], failed: [], waiting: [], min: null, max: null }).get(k);
        const o = latest[`${p.id}|${app}|${l.id}`];
        if (!o) { c.waiting.push(l); continue; }
        if (!o.ok && o.price == null) { c.failed.push(l); totals.failed++; continue; }
        c.places++;
        totals.readings++;
        if (o.inStock) {
          c.inStock++;
          totals.inStock++;
          if (o.price != null) { c.min = c.min == null ? o.price : Math.min(c.min, o.price); c.max = c.max == null ? o.price : Math.max(c.max, o.price); }
          if (p.map && o.price != null && o.price < Number(p.map)) { c.below.push(l); totals.below++; }
        } else { c.out.push(l); totals.out++; }
      }
    }
  }
  return { regions: [...regions.values()], apps, cells, totals };
}

/** One row per product × app × place, for a spreadsheet. */
export function csvRows({ products = [], locations = [], latest = {}, platforms = {}, sessionLocationId, regionOf, storeOf }) {
  const sessionLoc = locations.find((l) => l.id === sessionLocationId) || locations[0];
  const rows = [['Product', 'SKU', 'App', 'Place', 'Pincode', 'City', 'Dark store', 'Price', 'MRP', 'Discount %', 'In stock', 'Benchmark', 'Below benchmark', 'Checked at', 'Note']];
  for (const p of products) {
    for (const [app, listing] of Object.entries(p.listings || {})) {
      if (!listing?.pid || !platforms[app]) continue;
      const per = perLocation(platforms[app]);
      for (const l of locations) {
        if (!checkedHere(l, app) || (!per && l.id !== sessionLoc?.id)) continue;
        const o = latest[`${p.id}|${app}|${l.id}`];
        const off = o?.mrp > o?.price ? Math.round((1 - o.price / o.mrp) * 100) : '';
        const below = p.map && o?.inStock && o.price != null && o.price < Number(p.map);
        rows.push([
          p.name, p.sku || '', platforms[app].label, l.name, l.pincode || '', regionOf(l).label, storeOf?.(l, app, o) || '',
          o?.price ?? '', o?.mrp ?? '', off, o ? (o.ok || o.price != null ? (o.inStock ? 'yes' : 'no') : '') : '', p.map || '', below ? 'yes' : '',
          o?.ts ? new Date(o.ts).toISOString() : '',
          !o ? 'Not checked yet' : !o.ok ? (o.lastError ? `Last check failed (${o.lastError}), showing the reading before` : `Check failed (${o.error})`) : o.sameStoreAs ? 'Same store as another place' : '',
        ]);
      }
    }
  }
  return rows;
}

const cell = (v) => {
  const s = String(v ?? '');
  // Leading =, +, - or @ would run as a formula in a spreadsheet: keep it text.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCsv = (rows) => `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

/** Changes (events) as a spreadsheet. */
export function eventRows(events, platforms = {}) {
  const rows = [['Time', 'Product', 'App', 'Place', 'Change', 'From', 'To', 'Price', 'Benchmark']];
  const what = { price_change: 'Price change', out_of_stock: 'Out of stock', back_in_stock: 'Back in stock', below_map: 'Below benchmark' };
  for (const e of events) rows.push([new Date(e.ts).toISOString(), e.productName, platforms[e.platform]?.label || e.platform, e.locationName || '', what[e.type] || e.type, e.from ?? '', e.to ?? '', e.price ?? '', e.map ?? '']);
  return rows;
}

/**
 * The same change at many places in one check (one price move across a city's stores) as one row.
 * Events newest first; a group is the same product, app, kind and amounts, within 45 minutes of the
 * group's newest event. Returns [{ ...newest event, places: [{ locationId, locationName }], events }].
 */
export const GROUP_MS = 45 * 60000;
export function groupEvents(events) {
  const sig = (e) => [e.type, e.productId, e.platform, e.from, e.to, e.type === 'price_change' ? '' : e.price, e.map].join('|');
  const open = new Map(); // signature -> its groups, newest first
  const out = [];
  for (const e of [...events].sort((a, b) => b.ts - a.ts)) {
    const k = sig(e);
    const list = open.get(k) || open.set(k, []).get(k);
    // The newest group it fits: close enough in time, and not at a place already in it (the same
    // change twice at one place is two checks).
    const g = list.find((x) => x.ts - e.ts <= GROUP_MS && !x.places.some((p) => p.locationId === e.locationId));
    if (g) {
      g.places.push({ locationId: e.locationId, locationName: e.locationName });
      g.events.push(e);
      continue;
    }
    const n = { ...e, places: [{ locationId: e.locationId, locationName: e.locationName }], events: [e] };
    list.push(n);
    out.push(n);
  }
  return out;
}

/** Changes matching the filters: { app, type, place ('' | 'own' | locationId), q }. */
export function filterEvents(events, { app = '', type = '', place = '', q = '' } = {}, locations = []) {
  const own = new Set(locations.filter((l) => !Array.isArray(l.apps)).map((l) => l.id));
  const text = q.trim().toLowerCase();
  return events.filter((e) => (!app || e.platform === app) && (!type || e.type === type)
    && (!place || (place === 'own' ? own.has(e.locationId) : e.locationId === place))
    && (!text || String(e.productName || '').toLowerCase().includes(text)));
}
