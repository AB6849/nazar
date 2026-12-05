// "Price history" tab: a trend chart per product, and what every product sold at on a chosen day.
import { $, h, rupees, platformTag, PLATFORM_COLORS } from './shared.js';
import { getSeries as localSeries } from '../src/store.js';
import { toSegments, daySummary, segmentAt, startOfDay, formatDuration, DAY_MS, GAP_MS } from '../src/history.js';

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
      h('p', { class: 'hint hx-foot' }, 'Dashed line: out of stock at that price. Gaps: Nazar wasn\'t running. Click any day to see every product\'s prices on it.')),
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
  const series = await Promise.all(appsOf(p).map(async (key) => ({
    key,
    segs: toSegments(await getSeries(p.id, key, view.locationId, since - GAP_MS, until).catch(() => [])),
  })));
  chartData = { since, until, series, map: p?.map ? Number(p.map) : null };
  drawLegend();
  drawChart();
}

function drawLegend() {
  $('#hx-legend').replaceChildren(...chartData.series.map(({ key, segs }) => {
    const last = segs[segs.length - 1];
    const off = view.hidden.has(key);
    return h('button', { class: `hx-key ${off ? 'off' : ''}`, title: off ? 'Show' : 'Hide', onclick: () => { off ? view.hidden.delete(key) : view.hidden.add(key); drawLegend(); drawChart(); } },
      h('i', { style: `background:${LINE_COLORS[key] || '#9aa0a6'}` }),
      ctx.platforms[key].label,
      last ? h('b', { class: last.inStock ? '' : 'oos' }, last.inStock ? rupees(last.price) : 'OOS') : h('b', { class: 'none' }, 'no data'));
  }));
}

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
}

function drawChart() {
  const box = $('#hx-chart');
  const { since, until, series, map } = chartData;
  const visible = series.filter((s) => !view.hidden.has(s.key));
  const prices = visible.flatMap((s) => s.segs.filter((g) => g.to > since && g.price != null).map((g) => g.price));
  if (!prices.length) {
    box.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'No prices saved for this range yet'), series.length ? 'Nazar saves a reading every check. Come back after a few runs.' : 'This product isn\'t on any app yet.'));
    return;
  }
  if (map) prices.push(map);

  const W = Math.max(box.clientWidth, 320);
  const H = 300;
  const pad = { l: 62, r: 18, t: 14, b: 30 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (hi === lo) { lo *= 0.95; hi *= 1.05; }
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor((lo - (hi - lo) * 0.08) / step) * step;
  hi = Math.ceil((hi + (hi - lo) * 0.08) / step) * step;
  lo = Math.max(lo, 0);
  const x = (t) => pad.l + ((t - since) / (until - since)) * pw;
  const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * ph;

  const grid = [];
  for (let v = lo; v <= hi + 1e-9; v += step) {
    grid.push(svg('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), class: 'hx-grid' }));
    grid.push(svg('text', { x: pad.l - 10, y: y(v) + 4, class: 'hx-axis', 'text-anchor': 'end' }, rupees(Math.round(v * 100) / 100)));
  }
  const days = view.rangeDays;
  const every = Math.max(1, Math.ceil(days / Math.floor(pw / 74)));
  for (let i = 0; i < days; i += every) {
    const t = startOfDay(since + i * DAY_MS + DAY_MS / 2);
    grid.push(svg('line', { x1: x(t), x2: x(t), y1: pad.t, y2: H - pad.b, class: 'hx-grid v' }));
    grid.push(svg('text', { x: x(t) + 4, y: H - 10, class: 'hx-axis' }, dayLabel(t)));
  }

  const lines = visible.map(({ key, segs }) => {
    let solid = '';
    let dashed = '';
    let prev = null;
    for (const g of segs) {
      if (g.price == null || g.to <= since) { prev = null; continue; }
      const from = Math.max(g.from, since);
      const join = prev && prev.to === g.from && prev.price != null ? `M${x(from)},${y(prev.price)}V${y(g.price)}` : `M${x(from)},${y(g.price)}`;
      const seg = `${join}H${x(g.to)}`;
      if (g.inStock) solid += seg; else dashed += seg;
      prev = g;
    }
    const color = LINE_COLORS[key] || '#9aa0a6';
    return svg('g', {},
      solid && svg('path', { d: solid, stroke: color, class: 'hx-line' }),
      dashed && svg('path', { d: dashed, stroke: color, class: 'hx-line oos' }));
  });

  const bench = map != null && svg('g', { class: 'hx-bench' },
    svg('line', { x1: pad.l, x2: W - pad.r, y1: y(map), y2: y(map) }),
    svg('text', { x: W - pad.r - 4, y: y(map) - 6, 'text-anchor': 'end' }, `Benchmark ${rupees(map)}`));

  const cross = svg('line', { y1: pad.t, y2: H - pad.b, class: 'hx-cross', visibility: 'hidden' });
  const dots = svg('g', {});
  const hit = svg('rect', { x: pad.l, y: pad.t, width: pw, height: ph, fill: 'transparent', class: 'hx-hit' });
  const tip = h('div', { class: 'hx-tip', hidden: true });

  const tAt = (ev) => {
    const r = hit.getBoundingClientRect();
    return since + ((ev.clientX - r.left) / r.width) * (until - since);
  };
  hit.addEventListener('mousemove', (ev) => {
    const t = tAt(ev);
    cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('visibility', 'visible');
    const rows = visible.map(({ key, segs }) => ({ key, g: segmentAt(segs, t) }));
    dots.replaceChildren(...rows.filter((r) => r.g?.price != null).map((r) => svg('circle', { cx: x(t), cy: y(r.g.price), r: 4, fill: LINE_COLORS[r.key], class: 'hx-dot' })));
    tip.replaceChildren(
      h('div', { class: 'hx-tip-head' }, dayLabel(t, { weekday: 'short', day: 'numeric', month: 'short' }), ' · ', timeLabel(t)),
      ...rows.map(({ key, g }) => h('div', { class: 'hx-tip-row' },
        h('i', { style: `background:${LINE_COLORS[key]}` }),
        h('span', {}, ctx.platforms[key].label),
        g ? h('b', { class: g.inStock ? '' : 'oos' }, g.inStock ? rupees(g.price) : `Out of stock${g.price ? ` · ${rupees(g.price)}` : ''}`) : h('b', { class: 'none' }, 'no reading'))),
      h('div', { class: 'hx-tip-foot' }, 'Click to see this day'));
    tip.hidden = false;
    const left = x(t) + 14;
    tip.style.left = `${left + tip.offsetWidth > W ? x(t) - tip.offsetWidth - 14 : left}px`;
    tip.style.top = `${pad.t + 6}px`;
  });
  hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); tip.hidden = true; });
  hit.addEventListener('click', (ev) => {
    view.day = startOfDay(Math.min(tAt(ev), Date.now()));
    renderDay();
    $('#hx-day-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  box.replaceChildren(svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}` }, grid, bench, lines, cross, dots, hit), tip);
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
  const summaries = await Promise.all(ctx.products.map(async (p) => Object.fromEntries(await Promise.all(appsOf(p).map(async (key) => {
    const rows = await getSeries(p.id, key, view.locationId, dayStart - GAP_MS, dayEnd).catch(() => []);
    return [key, daySummary(toSegments(rows), dayStart, dayEnd)];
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
