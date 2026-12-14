// Turns raw checks (one every ~10 min) into what a team asks about later:
// "what were we selling at on this day, and were we out of stock?"

export const DAY_MS = 86400000;
// Checks further apart than this mean Nazar wasn't running in between: show a gap, not a guess.
// Above the hourly reading a team server uploads when nothing changed.
export const GAP_MS = 75 * 60000;
// Coverage spots (one per dark store, limited to some apps) upload an unchanged reading every 6 hours
// instead of every hour: a city's spots are over a thousand series, and the relay's free database
// takes about 100k row writes a day. Changes still go up at once. Their charts allow the longer gap.
export const SPOT_HEARTBEAT_MS = 6 * 60 * 60000;
export const SPOT_GAP_MS = SPOT_HEARTBEAT_MS + 15 * 60000;
export const isSpot = (location) => Array.isArray(location?.apps);
export const gapFor = (location) => (isSpot(location) ? SPOT_GAP_MS : GAP_MS);
// How long one isolated check is assumed to hold (about one interval).
const ONE_CHECK_MS = 10 * 60000;

export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Collapse checks into periods where price and stock stayed the same.
 * Failed checks are ignored. A missing price (common when out of stock) keeps the last known one.
 * @returns {{from:number,to:number,price:number|null,inStock:boolean}[]} sorted, non-overlapping
 */
export function toSegments(rows, { gapMs = GAP_MS } = {}) {
  const good = rows.filter((r) => r && r.ok && r.ts).sort((a, b) => a.ts - b.ts);
  const out = [];
  let lastPrice = null;
  for (let i = 0; i < good.length; i++) {
    const r = good[i];
    const next = good[i + 1];
    if (r.price != null && r.price > 0) lastPrice = r.price;
    const price = lastPrice;
    const inStock = r.inStock !== false;
    const to = next && next.ts - r.ts <= gapMs ? next.ts : r.ts + ONE_CHECK_MS;
    const prev = out[out.length - 1];
    if (prev && prev.to === r.ts && prev.price === price && prev.inStock === inStock) prev.to = to;
    else out.push({ from: r.ts, to, price, inStock });
  }
  return out;
}

/** The segment covering a moment, or null if Nazar has no reading for it. */
export function segmentAt(segments, ts) {
  for (const s of segments) if (s.from <= ts && ts < s.to) return s;
  return null;
}

/**
 * One product on one app for one day.
 * close: last price that day (or now, for today) · low/high: the day's range · changes: price moves
 * oosMs: time out of stock · coveredMs: time Nazar had readings for.
 */
export function daySummary(segments, dayStart, dayEnd = dayStart + DAY_MS) {
  const clipped = segments
    .filter((s) => s.to > dayStart && s.from < dayEnd)
    .map((s) => ({ ...s, from: Math.max(s.from, dayStart), to: Math.min(s.to, dayEnd) }));
  if (!clipped.length) return null;
  const priced = clipped.filter((s) => s.price != null);
  const prices = priced.map((s) => s.price);
  let changes = 0;
  for (let i = 1; i < priced.length; i++) if (priced[i].price !== priced[i - 1].price) changes++;
  const dur = (s) => s.to - s.from;
  const oosMs = clipped.filter((s) => !s.inStock).reduce((n, s) => n + dur(s), 0);
  const coveredMs = clipped.reduce((n, s) => n + dur(s), 0);
  const last = clipped[clipped.length - 1];
  return {
    open: priced[0]?.price ?? null,
    close: priced[priced.length - 1]?.price ?? null,
    low: prices.length ? Math.min(...prices) : null,
    high: prices.length ? Math.max(...prices) : null,
    changes,
    oosMs,
    coveredMs,
    allDayOos: coveredMs > 0 && oosMs >= coveredMs * 0.98,
    inStockAtClose: last.inStock,
  };
}

/** "2h 10m", "45m" */
export function formatDuration(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}
