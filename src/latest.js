// Merge a new observation into the `latest` map entry, remembering what changed.
// `change` sticks to the entry until something changes again, so the UI can highlight
// recent moves (price up/down, went out of stock, back in stock) for a while.

export const CHANGE_HIGHLIGHT_MS = 24 * 60 * 60 * 1000;
export const FLAP_WINDOW_MS = 3 * 60 * 60 * 1000;
const MAX_RECENT = 30;

// "Varies" = within the window, readings went back to an earlier state at least twice
// (A→B→A→B…). One-off moves and real changes don't trigger it.
export function detectVaries(recent) {
  const key = (r) => `${r.p}|${r.s}`;
  const seen = new Set();
  let reversals = 0;
  for (let i = 0; i < recent.length; i++) {
    const k = key(recent[i]);
    if (i > 0 && k !== key(recent[i - 1]) && seen.has(k)) reversals++;
    seen.add(k);
  }
  if (reversals < 2) return null;
  const prices = recent.map((r) => r.p).filter((p) => p != null);
  const inStock = recent.filter((r) => r.s).length;
  return {
    minPrice: Math.min(...prices),
    maxPrice: Math.max(...prices),
    inStockChecks: inStock,
    checks: recent.length,
    since: recent[0].t,
  };
}

export function mergeLatest(prev, obs) {
  const o = { ...obs };
  if (!o.image && prev?.image) o.image = prev.image; // keep the last known image

  // A failed check keeps the last good price (and its change) visible.
  if (!o.ok && prev?.ok) return { ...prev, lastError: o.error, lastErrorAt: o.ts };
  if (!o.ok) return o;

  // Out-of-stock pages may hide the price: keep showing the last known one.
  if (o.price == null && prev?.ok && prev.price != null) Object.assign(o, { price: prev.price, mrp: prev.mrp, priceFromEarlier: true });

  // Remember recent readings to catch back-and-forth (two stores answering in turn).
  o.recent = [...(prev?.recent || []), { p: o.price, s: o.inStock, t: o.ts }].filter((r) => o.ts - r.t < FLAP_WINDOW_MS).slice(-MAX_RECENT);
  const varies = detectVaries(o.recent);
  if (varies) {
    // Don't report each flip as a change: show one "varies" state instead.
    o.varies = varies;
    o.suppressed = true;
    if (prev?.change) o.change = prev.change;
    return o;
  }

  const base = prev?.ok && !prev.discontinued ? prev : null;

  // A wild jump (more than a 70% drop, or more than triple) must read the same twice in a row
  // before we believe it. Apps sometimes show a stray number where the price goes.
  if (base && base.price != null && o.price != null && isWildJump(base.price, o.price, o.mrp ?? base.mrp)) {
    // Out of stock: the page's "price" isn't a selling price, so never take a wild one from it.
    if (base.pendingPrice !== o.price || o.inStock === false) {
      o.pendingPrice = o.price;
      Object.assign(o, { price: base.price, mrp: base.mrp, priceHeld: true });
    }
  }
  const priceMoved = base && base.price != null && o.price != null && base.price !== o.price;

  // Stock must read the same on two checks in a row before we believe a flip.
  // Apps sometimes answer from a different nearby store for one check, which would
  // otherwise show a false "went out of stock" that undoes itself 10 minutes later.
  let stockMoved = false;
  if (base && base.inStock !== o.inStock) {
    if (base.pendingStock === o.inStock) stockMoved = true;
    else {
      o.pendingStock = o.inStock;
      o.inStock = base.inStock;
    }
  }
  if (priceMoved || stockMoved) {
    o.change = {
      at: o.ts,
      fromPrice: priceMoved ? base.price : null,
      toPrice: priceMoved ? o.price : null,
      stock: stockMoved ? (o.inStock ? 'back' : 'out') : null,
    };
  } else if (prev?.change) {
    o.change = prev.change;
  }
  return o;
}

/** A price move too big to trust on one reading. */
export function isWildJump(from, to, mrp) {
  if (!(from > 0) || !(to >= 0)) return false;
  if (to < from * 0.3 || to > from * 3) return true;
  return mrp > 0 && to < mrp * 0.1;
}

// The change on an entry if it is recent enough to highlight.
export function recentChange(o, now = Date.now()) {
  return o?.change && now - o.change.at < CHANGE_HIGHLIGHT_MS ? o.change : null;
}
