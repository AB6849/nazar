// "Price history" tab: a trend chart per product, and what every product sold at on a chosen day.
import { $, h, rupees, platformTag, PLATFORM_COLORS } from './shared.js';
import { getSeries as localSeries } from '../src/store.js';
import { toSegments, daySummary, startOfDay, formatDuration, DAY_MS, gapFor } from '../src/history.js';

// Brand yellows are too faint as thin lines on white.
const LINE_COLORS = { ...PLATFORM_COLORS, blinkit: '#d9a406', flipkartMinutes: '#8a6d00' };
const RANGES = [7, 30, 90];
const SVG_NS = 'http://www.w3.org/2000/svg';

const view = { productId: null, locationId: null, rangeDays: 30, day: startOfDay(Date.now()), hidden: new Set() };
let ctx = { platforms: {}, products: [], locations: [] };
let chartData = null; // { since, until, series: [{ key, segs }] }

const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
};
const dayLabel = (ts, opts = { day: 'numeric', month: 'short' }) => new Date(ts).toLocaleDateString('en-IN', opts);
const timeLabel = (ts) => new Date(ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const isoDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const appsOf = (p) => Object.keys(p?.listings || {}).filter((k) => ctx.platforms[k]);

// Where readings come from: this browser's own history, or (on the website) the team relay.
let getSeries = localSeries;

/** data (website): { products, locations, getSeries }; the extension reads its own storage. */
export async function renderHistory(platforms, data = null) {
  ctx.platforms = platforms;
  if (data?.getSeries) getSeries = data.getSeries;
  const store = data || await chrome.storage.local.get(['products', 'locations']);
  ctx.products = store.products || [];
  ctx.locations = store.locations || [];
  const root = $('#history-root');
  if (!ctx.products.length) {
    root.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' }, h('b', {}, 'No products yet'), 'Add products and Nazar starts saving every price it sees.')));
    return;
  }
  if (!ctx.products.some((p) => p.id === view.productId)) view.productId = ctx.products[0].id;
  if (!ctx.locations.some((l) => l.id === view.locationId)) view.locationId = ctx.locations[0]?.id ?? null;

  if (!$('#hx-chart')) buildShell(root);
  syncControls();
  await Promise.all([renderChart(), renderDay()]);
}

function buildShell(root) {
  root.replaceChildren(
    h('div', { class: 'hx-top' },
      h('p', { class: 'hint' }, 'Every check is saved, so you can see what you sold at on any day and when you ran out.'),
      h('label', { class: 'hx-loc', id: 'hx-loc-wrap' }, 'Location', h('select', { id: 'hx-loc', onchange: (e) => { view.locationId = e.target.value; refresh(); } }))),
    h('div', { class: 'card stack' },
      h('div', { class: 'card-head hx-head' },
        h('h2', {}, 'Price trend'),
        h('select', { id: 'hx-product', onchange: (e) => { view.productId = e.target.value; view.hidden.clear(); renderChart(); } }),
        h('span', { class: 'spacer' }),
        h('div', { class: 'seg', id: 'hx-range' }, RANGES.map((d) => h('button', { dataset: { days: d }, onclick: () => { view.rangeDays = d; syncControls(); renderChart(); } }, `${d} days`)))),
      h('div', { id: 'hx-legend', class: 'hx-legend' }),
      h('div', { id: 'hx-chart', class: 'hx-chart' }),
      h('p', { class: 'hint hx-foot', id: 'hx-foot' })),
    h('div', { class: 'card stack', id: 'hx-day-card' },
      h('div', { class: 'card-head hx-head' },
        h('h2', {}, 'Prices on a day'),
        h('div', { class: 'hx-date' },
          h('button', { class: 'icon-btn', title: 'Previous day', onclick: () => shiftDay(-1) }, '‹'),
          h('input', { type: 'date', id: 'hx-day', onchange: (e) => { if (e.target.value) { view.day = startOfDay(new Date(`${e.target.value}T00:00`).getTime()); renderDay(); } } }),
          h('button', { class: 'icon-btn', id: 'hx-next', title: 'Next day', onclick: () => shiftDay(1) }, '›'),
          h('button', { class: 'sm', id: 'hx-today', onclick: () => { view.day = startOfDay(Date.now()); renderDay(); } }, 'Today')),
        h('span', { id: 'hx-day-note', class: 'hint' })),
      h('div', { id: 'hx-day-table' })),
  );
  let t;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => chartData && drawChart(), 150); });
}

function syncControls() {
  const loc = $('#hx-loc');
  loc.replaceChildren(...ctx.locations.map((l) => h('option', { value: l.id, selected: l.id === view.locationId }, l.name)));
  $('#hx-loc-wrap').hidden = ctx.locations.length < 2;
  $('#hx-product').replaceChildren(...ctx.products.map((p) => h('option', { value: p.id, selected: p.id === view.productId }, p.name)));
  for (const b of $('#hx-range').children) b.classList.toggle('active', Number(b.dataset.days) === view.rangeDays);
}

function refresh() { renderChart(); renderDay(); }

function shiftDay(n) {
  const next = startOfDay(view.day + n * DAY_MS + DAY_MS / 2); // half a day of slack survives DST shifts
  if (next > startOfDay(Date.now())) return;
  view.day = next;
  renderDay();
}

// ---------- chart ----------
async function renderChart() {
  const p = ctx.products.find((x) => x.id === view.productId);
  const until = Date.now();
  const since = startOfDay(until - (view.rangeDays - 1) * DAY_MS);
  const gapMs = gapFor(ctx.locations.find((l) => l.id === view.locationId));
  const series = await Promise.all(appsOf(p).map(async (key) => ({
    key,
    segs: toSegments(await getSeries(p.id, key, view.locationId, since - gapMs, until).catch(() => []), { gapMs }),
  })));
  chartData = { since, until, series, map: p?.map ? Number(p.map) : null };
  drawLegend();
  drawChart({ animate: true });
}

function drawLegend() {
  $('#hx-legend').replaceChildren(...chartData.series.map(({ key, segs }) => {
    const last = segs[segs.length - 1];
    const off = view.hidden.has(key);
    return h('button', { class: `hx-key ${off ? 'off' : ''}`, title: off ? 'Show' : 'Hide', onclick: () => { off ? view.hidden.delete(key) : view.hidden.add(key); drawLegend(); drawChart({ animate: true }); } },
      h('i', { style: `background:${LINE_COLORS[key] || '#9aa0a6'}` }),
      ctx.platforms[key].label,
      last ? h('b', { class: last.inStock ? '' : 'oos' }, last.inStock ? rupees(last.price) : 'OOS') : h('b', { class: 'none' }, 'no data'));
  }));
}

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
}

const HOUR_MS = 3600 * 1000;
// A reading holds until the next one; readings reach the website only when a price changes (plus
// an hourly check-in), so a price is carried forward this long before the line shows a gap.
const CARRY_MS = 3 * HOUR_MS;

// The reading in force at time t (the latest one that started by then), or null in a gap.
function valueAt(segs, t) {
  let best = null;
  for (const s of segs) { if (s.from <= t) best = s; else break; }
  if (!best || best.price == null) return null;
  return t < best.to || t - best.to <= CARRY_MS ? best : null;
}

// Smooth line through points that never overshoots them (Steffen's monotone cubic), one curve
// piece per pair so each piece can be solid or dashed (out of stock).
function curvePieces(pts) {
  const n = pts.length;
  const m = [];
  for (let i = 0; i < n - 1; i++) m.push((pts[i + 1].y - pts[i].y) / (pts[i + 1].x - pts[i].x || 1));
  const tan = pts.map((_, i) => {
    if (i === 0) return m[0] ?? 0;
    if (i === n - 1) return m[n - 2];
    const d0 = pts[i].x - pts[i - 1].x;
    const d1 = pts[i + 1].x - pts[i].x;
    const p = (m[i - 1] * d1 + m[i] * d0) / (d0 + d1);
    return (Math.sign(m[i - 1]) + Math.sign(m[i])) * Math.min(Math.abs(m[i - 1]), Math.abs(m[i]), 0.5 * Math.abs(p));
  });
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const d = (b.x - a.x) / 3;
    out.push({ d: `M${a.x},${a.y}C${a.x + d},${a.y + tan[i] * d} ${b.x - d},${b.y - tan[i + 1] * d} ${b.x},${b.y}`, oos: !a.inStock || !b.inStock });
  }
  return out;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function drawChart({ animate = false } = {}) {
  const box = $('#hx-chart');
  const { since, until, series, map } = chartData;
  const visible = series.filter((s) => !view.hidden.has(s.key));
  const inRange = (s) => s.segs.filter((g) => g.to > since && g.price != null);
  const prices = visible.flatMap((s) => inRange(s).map((g) => g.price));
  const foot = $('#hx-foot');
  if (!prices.length) {
    box.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'No prices saved for this range yet'), series.length ? 'Nazar saves a reading every check. Come back after a few runs.' : 'This product isn\'t on any app yet.'));
    return;
  }
  if (map) prices.push(map);

  // The axis starts at the first saved price, so a few days of history fill the chart instead of
  // sitting in a corner of a 30-day axis.
  const firstSeen = Math.min(...series.flatMap((s) => inRange(s).map((g) => g.from)));
  const end = until;
  const start = Math.min(Math.max(since, firstSeen), end - 2 * HOUR_MS);
  const span = end - start;
  foot.textContent = `${start > since + DAY_MS ? `Prices saved since ${dayLabel(start)}. ` : ''}Dashed line: out of stock. Gaps: Nazar wasn't running. Click the chart to see every product's prices on that day.`;

  // Evenly spaced points (up to ~72), each the price in force at that moment; the last one is now.
  const stepMs = [HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS, DAY_MS].find((s) => span / s <= 72) || DAY_MS;
  const times = [];
  for (let t = end; t > start; t -= stepMs) times.unshift(t);
  times.unshift(start);

  const W = Math.max(box.clientWidth, 320);
  const H = 300;
  const pad = { l: 62, r: 22, t: 14, b: 30 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (hi === lo) { lo *= 0.95; hi *= 1.05; }
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor((lo - (hi - lo) * 0.08) / step) * step;
  hi = Math.ceil((hi + (hi - lo) * 0.08) / step) * step;
  lo = Math.max(lo, 0);
  const x = (t) => pad.l + ((t - start) / span) * pw;
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ph;

  const grid = [];
  for (let v = lo; v <= hi + 1e-9; v += step) {
    grid.push(svg('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'hx-grid' }));
    grid.push(svg('text', { x: pad.l - 10, y: y(v) + 4, class: 'hx-axis', 'text-anchor': 'end' }, rupees(Math.round(v * 100) / 100)));
  }
  // Day ticks for two days or more, hour ticks for less; thinned to fit.
  const ticks = [];
  if (span >= 2 * DAY_MS) {
    for (let d = startOfDay(start) + DAY_MS; d <= end; d = startOfDay(d + DAY_MS * 1.5)) ticks.push([d, dayLabel(d)]);
  } else {
    const every = span <= 12 * HOUR_MS ? 2 * HOUR_MS : 6 * HOUR_MS;
    for (let t = startOfDay(start); t <= end; t += every) if (t >= start) ticks.push([t, timeLabel(t)]);
  }
  const thin = Math.max(1, Math.ceil(ticks.length / Math.max(2, Math.floor(pw / 80))));
  ticks.filter((_, i) => i % thin === 0).forEach(([t, label]) => {
    grid.push(svg('line', { x1: x(t), x2: x(t), y1: pad.t, y2: H - pad.b, class: 'hx-grid v' }));
    grid.push(svg('text', { x: Math.min(Math.max(x(t), pad.l + 18), W - pad.r - 18), y: H - 10, class: 'hx-axis', 'text-anchor': 'middle' }, label));
  });

  // Each app's points along the shared times.
  const tracks = visible.map(({ key, segs }) => ({ key, color: LINE_COLORS[key] || '#9aa0a6', at: times.map((t) => valueAt(segs, t)) }));
  const lines = tracks.map(({ color, at }) => {
    const pieces = [];
    let run = [];
    const flush = () => {
      if (run.length > 1) pieces.push(...curvePieces(run));
      else if (run.length === 1) pieces.push({ dot: run[0] });
      run = [];
    };
    at.forEach((g, i) => (g ? run.push({ x: x(times[i]), y: y(g.price), inStock: g.inStock }) : flush()));
    flush();
    const solid = pieces.filter((p) => p.d && !p.oos).map((p) => p.d).join('');
    const dashed = pieces.filter((p) => p.d && p.oos).map((p) => p.d).join('');
    return svg('g', {},
      solid && svg('path', { d: solid, stroke: color, class: 'hx-line' }),
      dashed && svg('path', { d: dashed, stroke: color, class: 'hx-line oos' }),
      pieces.filter((p) => p.dot).map((p) => svg('circle', { cx: p.dot.x, cy: p.dot.y, r: 3, fill: color })));
  });
  // A dot where each line ends (the latest price), so "now" is easy to find.
  const ends = tracks.map(({ color, at }) => {
    const i = at.length - 1;
    return at[i] && svg('circle', { cx: x(times[i]), cy: y(at[i].price), r: 4, fill: color, class: 'hx-end' });
  });

  const bench = map != null && svg('g', { class: 'hx-bench' },
    svg('line', { x1: pad.l, x2: W - pad.r, y1: y(map), y2: y(map) }),
    svg('text', { x: W - pad.r - 4, y: y(map) - 6, 'text-anchor': 'end' }, `Benchmark ${rupees(map)}`));

  // Lines draw in from left to right (a clip that widens), then the end dots appear.
  const clipId = `hx-clip-${Math.random().toString(36).slice(2, 8)}`;
  const clipRect = svg('rect', { x: 0, y: 0, width: animate && !reducedMotion() ? 0 : W, height: H });
  const plot = svg('g', { 'clip-path': `url(#${clipId})` }, lines);
  const endDots = svg('g', { class: `hx-ends${animate && !reducedMotion() ? ' later' : ''}` }, ends);
  if (animate && !reducedMotion()) {
    const t0 = performance.now();
    const ms = 1100;
    const frame = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      clipRect.setAttribute('width', W * (1 - (1 - k) ** 3));
      if (k < 1) requestAnimationFrame(frame);
      else endDots.classList.remove('later');
    };
    requestAnimationFrame(frame);
  }

  const cross = svg('line', { y1: pad.t, y2: H - pad.b, class: 'hx-cross', visibility: 'hidden' });
  const dots = svg('g', {});
  const hit = svg('rect', { x: pad.l - 10, y: pad.t, width: pw + 20, height: ph, fill: 'transparent', class: 'hx-hit' });
  const tip = h('div', { class: 'hx-tip', hidden: true });

  // The hover snaps to the nearest point, so the dots sit on the lines and the tooltip shows their prices.
  const nearest = (ev) => {
    const r = hit.getBoundingClientRect();
    const t = start + ((ev.clientX - r.left - (10 * r.width) / (pw + 20)) / ((pw * r.width) / (pw + 20))) * span;
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - t) < Math.abs(times[best] - t)) best = i;
    return best;
  };
  hit.addEventListener('mousemove', (ev) => {
    const i = nearest(ev);
    const t = times[i];
    cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('visibility', 'visible');
    dots.replaceChildren(...tracks.filter((r) => r.at[i]).map((r) => svg('circle', { cx: x(t), cy: y(r.at[i].price), r: 5, fill: r.color, class: 'hx-dot' })));
    tip.replaceChildren(
      h('div', { class: 'hx-tip-head' }, i === times.length - 1 ? 'Now' : `${dayLabel(t, { weekday: 'short', day: 'numeric', month: 'short' })} · ${timeLabel(t)}`),
      ...tracks.map(({ key, color, at }) => h('div', { class: 'hx-tip-row' },
        h('i', { style: `background:${color}` }),
        h('span', {}, ctx.platforms[key].label),
        at[i] ? h('b', { class: at[i].inStock ? '' : 'oos' }, at[i].inStock ? rupees(at[i].price) : `Out of stock · ${rupees(at[i].price)}`) : h('b', { class: 'none' }, 'no reading'))),
      h('div', { class: 'hx-tip-foot' }, 'Click to see this day'));
    tip.hidden = false;
    const left = x(t) + 14;
    tip.style.left = `${left + tip.offsetWidth > W ? x(t) - tip.offsetWidth - 14 : left}px`;
    tip.style.top = `${pad.t + 6}px`;
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); tip.hidden = true; });
  hit.addEventListener('click', (ev) => {
    view.day = startOfDay(Math.min(times[nearest(ev)], Date.now()));
    renderDay();
    $('#hx-day-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  box.replaceChildren(svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` },
    svg('defs', {}, svg('clipPath', { id: clipId }, clipRect)), grid, bench, plot, endDots, cross, dots, hit), tip);
}

// ---------- one day, every product ----------
async function renderDay() {
  const today = startOfDay(Date.now());
  const isToday = view.day >= today;
  const dayStart = view.day;
  const dayEnd = isToday ? Date.now() : dayStart + DAY_MS;
  $('#hx-day').value = isoDay(dayStart);
  $('#hx-day').max = isoDay(today);
  $('#hx-next').disabled = isToday;
  $('#hx-today').hidden = isToday;
  $('#hx-day-note').textContent = isToday ? 'Prices right now, with today\'s changes so far.' : 'Price at the end of the day, with that day\'s changes.';

  const apps = Object.keys(ctx.platforms).filter((k) => ctx.products.some((p) => p.listings?.[k]));
  const gapMs = gapFor(ctx.locations.find((l) => l.id === view.locationId));
  const summaries = await Promise.all(ctx.products.map(async (p) => Object.fromEntries(await Promise.all(appsOf(p).map(async (key) => {
    const rows = await getSeries(p.id, key, view.locationId, dayStart - gapMs, dayEnd).catch(() => []);
    return [key, daySummary(toSegments(rows, { gapMs }), dayStart, dayEnd)];
  })))));
  const span = dayEnd - dayStart;
  const anyData = summaries.some((s) => Object.values(s).some(Boolean));

  const cell = (p, key, s) => {
    if (!p.listings?.[key]) return h('td', { class: 'hx-cell na' }, '');
    if (!s) return h('td', { class: 'hx-cell none', title: 'No checks on this day' }, '—');
    const map = p.map ? Number(p.map) : null;
    const below = map && s.close != null && s.close < map;
    const sub = [];
    if (s.changes) sub.push(h('span', { title: `${s.changes} price change${s.changes > 1 ? 's' : ''}` }, `${rupees(s.low)}–${rupees(s.high)} · ${s.changes} change${s.changes > 1 ? 's' : ''}`));
    if (s.oosMs && !s.allDayOos) sub.push(h('span', { class: 'oos' }, `Out ${formatDuration(s.oosMs)}`));
    if (s.coveredMs < span * 0.5) sub.push(h('span', { title: `Nazar only had readings for ${formatDuration(s.coveredMs)} of this day` }, 'Partial day'));
    return h('td', { class: `hx-cell ${below ? 'below' : ''}` },
      s.allDayOos
        ? h('span', { class: 'pill oos' }, isToday ? 'Out of stock' : 'Out all day')
        : h('div', { class: 'hx-price' }, rupees(s.close), !s.inStockAtClose && h('span', { class: 'pill oos sm' }, 'OOS')),
      below && h('div', { class: 'hx-sub map' }, `${rupees(map - s.close)} below benchmark`),
      sub.length ? h('div', { class: 'hx-sub' }, sub) : null);
  };

  $('#hx-day-table').replaceChildren(anyData
    ? h('div', { class: 'hx-table-wrap' }, h('table', { class: 'hx-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Benchmark'), apps.map((k) => h('th', {}, platformTag(k, ctx.platforms[k].label))))),
        h('tbody', {}, ctx.products.map((p, i) => h('tr', {
          class: p.id === view.productId ? 'sel' : '',
          title: 'Show this product\'s trend',
          onclick: () => { view.productId = p.id; view.hidden.clear(); syncControls(); renderChart(); renderDay(); $('#hx-chart').closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' }); },
        },
          h('td', {}, h('div', { class: 'prod-name' }, p.name), p.sku ? h('div', { class: 'prod-sub' }, p.sku) : null),
          h('td', { class: 'muted' }, p.map ? rupees(Number(p.map)) : '—'),
          apps.map((k) => cell(p, k, summaries[i][k])))))))
    : h('div', { class: 'empty' }, h('b', {}, `No prices saved for ${dayLabel(dayStart, { weekday: 'long', day: 'numeric', month: 'long' })}`), 'Nazar wasn\'t running that day, or history from then has been cleared.'));
}
