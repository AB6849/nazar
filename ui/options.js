import { $, h, send, rupees, ago, detectListing, productUrl, platformTag, thumb, productImage, changeBadge, variesNote, liveProgress, ERROR_HINTS, sourceNote, matchesQuery, highlight, searchBox, wireSearch } from './shared.js';
import { DEFAULT_SETTINGS, newId } from '../src/state.js';
import { getObservations, countObservations, clearAll } from '../src/store.js';
import { describeEvent, uniqueEvents } from '../src/alerts.js';
import { recentChange } from '../src/latest.js';
import { sizeFromProduct, sizeMismatch } from '../src/size.js';
import { geocodePincode, reverseGeocode, currentPosition } from './geo.js';
import { importCsv, templateCsv } from './csv.js';
import { perLocation } from '../src/locations.js';
import { renderHistory } from './history-view.js';

let platforms = {};
let editingId = null;

const get = (keys) => chrome.storage.local.get(keys);
const set = (obj) => chrome.storage.local.set(obj);

// ---------- tabs ----------
function showTab(name) {
  const btn = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!btn) return;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('section').forEach((s) => s.classList.toggle('active', s.id === `tab-${name}`));
  if (name === 'data') renderData();
  if (name === 'history') renderHistory(platforms);
  history.replaceState(null, '', `#${name}`);
}
for (const btn of document.querySelectorAll('nav button')) btn.addEventListener('click', () => showTab(btn.dataset.tab));

// ---------- products ----------
function parseListingInput(platformKey, value, extra = {}) {
  value = value.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    const hit = detectListing(value, { [platformKey]: platforms[platformKey] });
    return hit ? hit.listing : { error: `Couldn't read a ${platforms[platformKey].label} product ID from that URL` };
  }
  return { pid: value, ...extra };
}

async function renderProductForm() {
  const { products = [] } = await get('products');
  const p = products.find((x) => x.id === editingId) || { listings: {} };
  const form = $('#product-form');

  const rows = Object.entries(platforms).map(([key, pl]) => {
    const l = p.listings?.[key] || {};
    const extras = (pl.listingFields || []).map((f) =>
      h('input', { 'data-extra': f, placeholder: f === 'selectedProd' ? 'Variant ID (selectedProd)' : f, value: l[f] || '' })
    );
    return h('div', { class: `listing-row ${l.pid ? 'filled' : ''}`, dataset: { platform: key } },
      platformTag(key, pl.label),
      h('div', { class: 'row', style: 'flex-wrap:nowrap' },
        h('input', { 'data-pid': '', placeholder: `${pl.label} product link`, value: l.pid || '' }),
        extras.length ? h('div', { class: 'extras' }, extras) : null),
      h('span', { class: 'note', 'data-note': '' }, l.pid ? '✓' : '')
    );
  });

  form.replaceChildren(
    h('div', { class: 'card-head' },
      h('h2', {}, editingId ? 'Edit product' : 'Add a product'),
      h('span', { class: 'hint' }, 'Paste its link from each app you sell on. Leave the rest blank.')),
    h('div', { class: 'grid' },
      h('label', { class: 'field' }, 'Product name', h('input', { id: 'p-name', value: p.name || '', placeholder: 'Peanut Butter Crunchy 1kg' })),
      h('label', { class: 'field' }, 'Your SKU (optional)', h('input', { id: 'p-sku', value: p.sku || '', placeholder: 'PB-CR-1K' })),
      h('label', { class: 'field' }, 'Benchmark price ₹ (optional)', h('input', { id: 'p-map', type: 'number', value: p.map || '', placeholder: 'Alert if sold below' }))
    ),
    h('div', { class: 'paste' },
      h('span', {}, 'Quick add'),
      h('input', { id: 'p-paste', placeholder: 'Paste any product link — we’ll detect the app' })),
    h('div', { class: 'listing-rows' }, rows),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: saveProduct }, editingId ? 'Save changes' : 'Add product'),
      editingId ? h('button', { class: 'ghost', onclick: () => { editingId = null; renderProductForm(); } }, 'Cancel') : null,
      h('span', { id: 'p-msg', class: 'msg' }))
  );

  $('#p-paste').addEventListener('input', (e) => {
    const value = e.target.value.trim();
    const hit = detectListing(value, platforms);
    if (!hit) {
      if (value) $('#p-msg').textContent = 'That link isn’t from a supported app.';
      return;
    }
    const row = form.querySelector(`[data-platform="${hit.platform}"]`);
    row.querySelector('[data-pid]').value = value;
    for (const [k, v] of Object.entries(hit.listing)) {
      const ex = row.querySelector(`[data-extra="${k}"]`);
      if (ex) ex.value = v;
    }
    row.classList.add('filled');
    row.querySelector('[data-note]').textContent = '✓';
    $('#p-msg').textContent = `Added ${platforms[hit.platform].label} link.`;
    e.target.value = '';
  });
}

async function saveProduct() {
  const name = $('#p-name').value.trim();
  if (!name) return ($('#p-msg').textContent = 'Name is required.');

  const listings = {};
  for (const row of document.querySelectorAll('#product-form [data-platform]')) {
    const key = row.dataset.platform;
    const extra = {};
    row.querySelectorAll('[data-extra]').forEach((i) => i.value.trim() && (extra[i.dataset.extra] = i.value.trim()));
    const parsed = parseListingInput(key, row.querySelector('[data-pid]').value, extra);
    if (!parsed) continue;
    if (parsed.error) return ($('#p-msg').textContent = parsed.error);
    const missing = (platforms[key].listingFields || []).filter((f) => !parsed[f]);
    if (missing.length) return ($('#p-msg').textContent = `${platforms[key].label} also needs: ${missing.join(', ')}`);
    listings[key] = parsed;
  }
  if (!Object.keys(listings).length) return ($('#p-msg').textContent = 'Add at least one platform listing.');

  const { products = [] } = await get('products');
  const product = { id: editingId || newId('p'), name, sku: $('#p-sku').value.trim(), map: Number($('#p-map').value) || null, listings };
  const idx = products.findIndex((p) => p.id === product.id);
  if (idx >= 0) products[idx] = { ...products[idx], ...product };
  else products.push(product);
  await set({ products });
  editingId = null;
  await renderProductForm();
  await renderProducts();
}

// Chips waiting for their first price while a run is going; when one fills in it pops.
let waitingKeys = new Set();
let running = null;
// First-load overlay: the set of chips that had no price when it opened.
let overlay = null; // { keys: Set, dismissed: bool }
let revealNext = false;
let lastDone = -1;
let lastMoveAt = Date.now();
const STALL_MS = 75000; // card steps aside if nothing has come in for this long

function stillWorking() {
  const apps = running?.apps || {};
  return Object.entries(apps).filter(([, a]) => a.done < a.total).map(([k, a]) => (a.note || platforms[k]?.label || k)).join(', ');
}

async function renderRunProgress() {
  const { runProgress } = await chrome.storage.session.get('runProgress');
  running = liveProgress(runProgress);
  if (running && running.done !== lastDone) { lastDone = running.done; lastMoveAt = Date.now(); }
  if (!running) { lastDone = -1; lastMoveAt = Date.now(); }
  const box = $('#run-progress');
  if (!running || (overlay && !overlay.dismissed)) return box.replaceChildren();
  const pct = running.total ? Math.round((running.done / running.total) * 100) : 0;
  const fresh = waitingKeys.size;
  box.replaceChildren(h('div', { class: 'run-progress' },
    h('span', { class: 'radar' }),
    h('div', { class: 'label' }, 'Checking prices…',
      h('small', {}, `${running.done} of ${running.total} checks${stillWorking() ? ` · still working: ${stillWorking()}` : fresh ? ` · ${fresh} new waiting for a first price` : ''}`)),
    h('div', { class: 'bar' }, h('div', { class: 'fill', style: `width:${Math.max(pct, 3)}%` })),
    h('span', { class: 'pct' }, `${pct}%`)));
}

async function renderProducts() {
  const { products = [], locations = [], latest = {}, settings = {} } = await get(['products', 'locations', 'latest', 'settings']);
  const list = $('#product-list');
  const sessionLoc = settings.sessionLocationId || locations[0]?.id || 'browser';
  const needsLoc = !locations.length && products.some((p) => Object.keys(p.listings || {}).some((k) => platforms[k]?.locationMode === 'headers'));

  // On a team, the relay reads Shopify stores this device has no permission for.
  const onTeam = (await send('syncStatus'))?.mode !== 'off';
  const missingSites = onTeam ? [] : await sitesNeedingAccess(products);
  $('#product-banner').replaceChildren(
    needsLoc
      ? h('div', { class: 'banner' }, 'Blinkit and JioMart need a pincode to check prices.',
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); document.querySelector('[data-tab=locations]').click(); } }, 'Add a pincode →'))
      : '',
    missingSites.length
      ? h('div', { class: 'banner', style: needsLoc ? 'margin-top:10px' : '' },
          h('span', {}, `Chrome needs your OK to read ${missingSites.length === 1 ? 'this store' : 'these stores'}: `, h('b', {}, missingSites.join(', '))),
          h('button', { class: 'sm primary', onclick: () => allowSites(missingSites) }, 'Allow access'))
      : ''
  );

  $('#product-find').hidden = products.length < 2;
  if (!products.length) {
    list.replaceChildren(h('div', { class: 'table-card' }, h('div', { class: 'empty' },
      h('b', {}, 'No products yet'), 'Add your first product below.')));
    return renderVolume();
  }

  const q = products.length < 2 ? '' : $('#pq').value.trim();
  const shown = products.filter((p) => matchesQuery(p, q));
  $('#pq-count').replaceChildren(...(q ? [h('b', {}, String(shown.length)), ` of ${products.length} products`] : []));

  const nowWaiting = new Set();
  const rows = shown.map((p) =>
    h('tr', {},
      h('td', { style: 'width:270px' }, h('div', { class: 'with-thumb' },
        thumb(productImage(p.id, latest), p.name, 52),
        h('div', {},
          h('div', { class: 'prod-name' }, highlight(p.name, q), p.paused ? h('span', { class: 'pill neutral', style: 'margin-left:8px' }, 'Paused') : null),
          p.sku || p.map ? h('div', { class: 'prod-sub' }, p.sku ? highlight(p.sku, q) : null, p.sku && p.map ? ' · ' : null, p.map ? `Benchmark ${rupees(p.map)}` : null) : null))),
      h('td', {}, h('div', { class: 'chips' },
        Object.entries(p.listings).map(([k, l]) => {
          const loc = perLocation(platforms[k]) && locations.length ? locations[0]?.id : sessionLoc;
          const key = `${p.id}|${k}|${loc}`;
          const o = latest[key];
          const loading = !o && running;
          const justIn = o && waitingKeys.has(key);
          if (loading) nowWaiting.add(key);
          const val = !o
            ? loading ? h('span', { class: 'skeleton', title: 'Checking now…' }) : h('span', { class: 'val none' }, 'not checked')
            : o.ok
              ? h('span', { class: 'val', title: sourceNote(o) }, rupees(o.price), o.varies ? variesNote(o.varies, platforms[k]?.label) : o.inStock || recentChange(o)?.stock === 'out' ? '' : h('span', { class: 'pill oos', style: 'margin-left:6px' }, 'OOS'))
              : h('span', { class: 'val err', title: ERROR_HINTS[o.error] || o.error }, { skipped_after_failures: 'skipped', needs_site_access: 'allow access', instamart_unresolved: 'not found', blocked_or_logged_out: 'blocked', no_location: 'needs pincode', not_serviceable: 'no delivery here' }[o.error] || 'error');
          const change = o?.ok && !o.varies ? recentChange(o) : null;
          return h('span', { class: `chip ${change ? 'changed' : ''} ${loading ? 'loading' : ''} ${justIn ? 'just-in' : ''}`, title: change ? `Changed ${ago(change.at)}${change.fromPrice != null ? ` · was ${rupees(change.fromPrice)}` : ''}` : undefined },
            platformTag(k, h('a', { href: productUrl(platforms[k], l), target: '_blank' },
              (platforms[k]?.hostVar && l[platforms[k].hostVar]?.replace(/^www\./, '')) || platforms[k]?.label || k),
              o?.ok && o.size ? h('span', { class: `size-tag ${sizeMismatch(p, o.size) ? 'mismatch' : ''}`, title: sizeMismatch(p, o.size) ? `This ID is size ${o.size} on the app, but your SKU/name says ${sizeFromProduct(p)}. Check the link for this row.` : `Tracking size ${o.size}` }, o.size) : null),
            val,
            changeBadge(change, { short: true }),
            o?.ok && o.lastError ? h('span', { class: 'pill stale', title: `The latest check failed (${o.lastError}), so this is the last price we got, ${ago(o.ts)}. ${ERROR_HINTS[o.lastError] || 'It will try again on the next run.'}` }, `old · ${ago(o.ts).replace(' ago', '')}`) : null,
            h('button', { class: 'icon-btn', title: `Check ${platforms[k]?.label || k} now`, 'aria-label': `Check ${platforms[k]?.label || k} now`, onclick: () => test(p.id, k) }, '↻'));
        }))),
      h('td', { class: 'actions' },
        h('button', { class: 'sm', onclick: () => { editingId = p.id; renderProductForm(); $('#product-form').scrollIntoView({ behavior: 'smooth' }); } }, 'Edit'),
        h('button', { class: 'sm', onclick: () => togglePause(p.id) }, p.paused ? 'Resume' : 'Pause'),
        h('button', { class: 'sm danger', onclick: () => removeProduct(p.id) }, 'Delete'))
    )
  );

  list.replaceChildren(
    h('div', { class: 'table-card' },
      h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, q ? `Product (${shown.length} of ${products.length})` : `Product (${products.length})`), h('th', {}, 'Apps · latest price  (↻ checks one now)'),
          // Hidden while searching so "Delete all" never looks like "delete these".
          h('th', { class: 'actions' }, q ? null : h('button', { class: 'sm danger', onclick: removeAllProducts }, 'Delete all')))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: 3 },
          h('div', { class: 'empty' }, h('b', {}, `No products match "${q}"`), 'Try part of the name or the SKU. ',
            h('a', { href: '#', onclick: (e) => { e.preventDefault(); $('#pq').value = ''; renderProducts(); $('#pq').focus(); } }, 'Clear search')))))))
  );
  waitingKeys = nowWaiting;
  if (revealNext) {
    revealNext = false;
    list.querySelectorAll('tbody tr').forEach((tr, i) => {
      tr.classList.add('reveal');
      tr.style.animationDelay = `${Math.min(i * 35, 700)}ms`;
    });
  }
  updateOverlay(nowWaiting);
  renderVolume();
}

// Flat-illustration shopper with a magnifying glass, scanning product cards that slide past.
const SKIN = '#f1c7a3', SKIN_D = '#e2ad86', HAIR = '#262832', SHIRT = '#1f3db8', SHIRT_D = '#182f93', PANTS = '#2a2d37', INK = '#262832';
const productCard = (x, i) => `<g transform="translate(${x} 0)">
    <rect x="0" y="22" width="24" height="34" rx="5" fill="#fff" stroke="#e4e1da" stroke-width="1.2"/>
    <rect x="4" y="26" width="16" height="13" rx="2.5" fill="${['#efece5', '#e9f1ed', '#f3ede4'][i % 3]}"/>
    <rect x="4" y="43" width="12" height="2.6" rx="1.3" fill="#d9d6ce"/>
    <rect x="4" y="48.5" width="8" height="2.6" rx="1.3" fill="${i % 3 === 1 ? '#8cc7b0' : '#e4e1da'}"/>
  </g>`;
const SEEKER_SVG = `<svg viewBox="34 4 186 120">
  <defs>
    <clipPath id="shelf"><rect x="112" y="14" width="106" height="50"/></clipPath>
    <linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset=".14" stop-color="#fff" stop-opacity="0"/><stop offset=".74" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff"/></linearGradient>
  </defs>
  <path d="M140 59 v7 l5 -7 M190 59 v7 l5 -7" stroke="#e2dfd8" stroke-width="1.6" fill="none" stroke-linejoin="round"/>
  <rect x="112" y="56" width="104" height="3.4" rx="1.7" fill="#e7e4dd"/>
  <g clip-path="url(#shelf)">
    <g class="cards">${[0, 1, 2, 3, 4, 5].map((i) => productCard(116 + i * 32, i)).join('')}</g>
    <rect x="112" y="14" width="106" height="50" fill="url(#fade)"/>
  </g>
  <ellipse cx="76" cy="119" rx="24" ry="2.6" fill="#14161c" opacity=".07"/>
  <g class="person">
    <path d="M68 92 L66 115" stroke="${PANTS}" stroke-width="8.5" stroke-linecap="round"/>
    <path d="M80 92 L84 115" stroke="${PANTS}" stroke-width="8.5" stroke-linecap="round"/>
    <path d="M60 117.5 q0 -4 6 -4 h3 q4 0 4 4 z" fill="#1b1d24"/>
    <path d="M79 117.5 q0 -4 6 -4 h3 q5 0 5 4 z" fill="#1b1d24"/>
    <path d="M65 64 Q60 76 61 86" stroke="${SHIRT_D}" stroke-width="7" stroke-linecap="round" fill="none"/>
    <circle cx="61.2" cy="88" r="3.3" fill="${SKIN}"/>
    <path d="M61 94 L62.5 63 Q64 53 74 52.5 Q84.5 53 86.5 62 L89.5 92 Q75 97.5 61 94 Z" fill="${SHIRT}"/>
    <path d="M70.5 53 Q75 57.5 80 53.2" stroke="${SHIRT_D}" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <rect x="71.5" y="46" width="7" height="8" rx="3" fill="${SKIN_D}"/>
    <g class="head">
      <circle cx="77" cy="37" r="13" fill="${SKIN}"/>
      <path d="M64.3 39.5 C62.5 26 70 22.5 78 22.5 C87.5 22.5 92 28.5 90.6 33.6 C85.5 31.2 81 31.8 78.4 34.8 C75.6 38.4 70.4 40.6 64.3 39.5 Z" fill="${HAIR}"/>
      <circle cx="74.2" cy="39.2" r="2.6" fill="${SKIN_D}"/>
      <path d="M83.6 32.6 q2.6 -1.6 5.2 -0.2" stroke="${HAIR}" stroke-width="1.5" fill="none" stroke-linecap="round"/>
      <ellipse class="eye" cx="86.4" cy="36.6" rx="1.5" ry="1.7" fill="${INK}"/>
      <path d="M89.8 37.6 q2.4 1.6 0.2 3.4" stroke="${SKIN_D}" stroke-width="1.5" fill="none" stroke-linecap="round"/>
      <path class="mouth" d="M85.2 44 q2 1 3.8 -0.2" stroke="${INK}" stroke-width="1.3" fill="none" stroke-linecap="round"/>
    </g>
    <g class="arm">
      <path d="M83 60 Q96 62 107.5 53.5" stroke="${SHIRT}" stroke-width="7" stroke-linecap="round" fill="none"/>
      <path d="M110.5 50.5 L117.8 43.2" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>
      <circle cx="109" cy="52.4" r="3.6" fill="${SKIN}"/>
      <circle cx="125" cy="35.8" r="10.5" fill="rgba(143,211,232,.35)" stroke="${INK}" stroke-width="3"/>
      <path d="M119.2 32.6 a7 7 0 0 1 5 -4.2" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>
    </g>
  </g>
  <g class="tick"><circle cx="139" cy="17" r="7" fill="#e6f3ed"/><path d="M136 17 l2.1 2.1 l4.2 -4.3" stroke="#0c7a56" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
</svg>`;

function updateOverlay(nowWaiting) {
  const el = $('#load-overlay');
  if (!overlay && running && nowWaiting.size) overlay = { keys: new Set(nowWaiting), dismissed: false };
  if (!overlay) return;
  const remaining = [...overlay.keys].filter((k) => nowWaiting.has(k));
  if (!running || !remaining.length) return closeOverlay();
  if (overlay.dismissed) return;
  if (Date.now() - lastMoveAt > STALL_MS) {
    // Nothing new for a while: show the page; slow chips keep shimmering and the small bar names them.
    overlay.dismissed = true;
    hideOverlay();
    revealNext = true;
    setTimeout(() => { renderProducts(); renderRunProgress(); }, 520);
    return;
  }

  const total = overlay.keys.size;
  const done = total - remaining.length;
  const pct = Math.round((done / total) * 100);
  const byPf = {};
  for (const k of overlay.keys) {
    const pf = k.split('|')[1];
    byPf[pf] ||= { total: 0, done: 0 };
    byPf[pf].total++;
    if (!nowWaiting.has(k)) byPf[pf].done++;
  }
  const pfs = Object.keys(byPf);
  const products = new Set([...overlay.keys].map((k) => k.split('|')[0])).size;
  // Build once, then only update numbers so the animation keeps running smoothly.
  if (el.hidden || !el.querySelector('.load-card')) {
    el.hidden = false;
    el.classList.remove('closing');
    $('#run-progress').replaceChildren(); // the card replaces the small bar
    const scene = h('div', { class: 'seeker-scene', 'aria-hidden': 'true' });
    scene.innerHTML = SEEKER_SVG;
    el.replaceChildren(h('div', { class: 'load-card' },
      scene,
      h('h3', {}, `Fetching prices for ${products} product${products > 1 ? 's' : ''}`),
      h('div', { class: 'sub', id: 'ov-sub' }),
      h('div', { class: 'ov-total' }, h('div', { class: 'mini' }, h('span', { id: 'ov-bar' })), h('b', { id: 'ov-pct' }, '0%')),
      h('div', { class: 'pf-progress', id: 'ov-pfs' })));
  }
  $('#ov-bar').style.width = `${pct}%`;
  $('#ov-pct').textContent = `${pct}%`;
  $('#ov-sub').textContent = `${done} of ${total} prices · usually a minute or two`;
  $('#ov-pfs').replaceChildren(...pfs.map((pf) => {
    const b = byPf[pf];
    const full = b.done === b.total;
    return h('div', { class: `pf-row ${full ? 'done' : ''}` },
      h('span', { class: 'name' }, platforms[pf]?.label || pf, running?.apps?.[pf]?.note ? h('small', { class: 'note' }, running.apps[pf].note) : null),
      h('div', { class: 'mini' }, h('span', { style: `width:${(b.done / b.total) * 100}%` })),
      h('span', { class: 'cnt' }, full ? 'Done' : `${b.done}/${b.total}`));
  }));
}

function hideOverlay() {
  const el = $('#load-overlay');
  if (el.hidden) return;
  el.classList.add('closing');
  setTimeout(() => { el.hidden = true; el.classList.remove('closing'); el.replaceChildren(); }, 500);
}

function closeOverlay() {
  const wasShowing = overlay && !overlay.dismissed;
  overlay = null;
  hideOverlay();
  if (wasShowing) { revealNext = true; renderProducts(); }
  renderRunProgress();
}

async function test(productId, platform) {
  const box = $('#test-result');
  const label = platforms[platform].label;
  box.classList.add('show');
  box.replaceChildren(h('div', { class: 'result-head' }, platformTag(platform, label), h('span', { class: 'hint' }, 'Checking…')));
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  // Viewer: checking from this device would mix in its own address and network. Ask the team server.
  if ((await send('syncStatus'))?.mode === 'viewer') {
    const r = await send('runNow');
    box.replaceChildren(
      h('div', { class: 'result-head' }, platformTag(platform, label), h('span', { class: 'spacer' }),
        h('button', { class: 'sm ghost', onclick: () => box.classList.remove('show') }, 'Close')),
      h('p', { class: 'hint', style: 'margin:0' }, r?.ok
        ? 'Asked the team server to check. New prices show here within about a minute.'
        : `Couldn't reach the team server (${r?.error || 'no answer'}). Try again in a minute.`));
    return;
  }

  const res = await send('testListing', { productId, platform });
  const { raw, ...rest } = res || {};
  const off = rest.ok && rest.mrp > rest.price ? Math.round((1 - rest.price / rest.mrp) * 100) : 0;

  box.replaceChildren(
    h('div', { class: 'result-head' },
      platformTag(platform, label),
      h('span', { class: 'hint' }, rest.locationName || ''),
      h('span', { class: 'spacer' }),
      h('button', { class: 'sm ghost', onclick: () => box.classList.remove('show') }, 'Close')),
    rest.ok && !rest.discontinued
      ? h('div', { class: 'row', style: 'gap:12px' },
          rest.image ? thumb(rest.image, rest.title, 56) : null,
          h('span', { class: 'result-price' }, rupees(rest.price)),
          rest.mrp > rest.price ? h('span', { class: 'mrp', style: 'font-size:15px' }, rupees(rest.mrp)) : null,
          off ? h('span', { class: 'pill off' }, `${off}% off`) : null,
          h('span', { class: `pill ${rest.inStock ? 'ok' : 'oos'}` }, rest.inStock ? 'In stock' : 'Out of stock'),
          rest.title ? h('span', { class: 'hint' }, rest.title) : null)
      : rest.discontinued
        ? h('div', { class: 'result-err' }, 'Discontinued on this app')
        : h('div', {}, h('div', { class: 'result-err' }, 'Check failed'),
            h('p', { class: 'hint', style: 'margin-top:4px' }, ERROR_HINTS[rest.error] || rest.error)),
    rest.ok ? h('p', { class: 'hint', style: 'margin:0;white-space:pre-line' }, sourceNote(rest)) : null,
    h('details', {}, h('summary', {}, 'Technical details'),
      h('pre', {}, `${JSON.stringify(rest, null, 2)}\n\n--- first 4KB of response ---\n${raw || '(none)'}`))
  );
}

async function togglePause(id) {
  const { products = [] } = await get('products');
  const p = products.find((x) => x.id === id);
  if (p) p.paused = !p.paused;
  await set({ products });
  renderProducts();
}

async function removeProduct(id) {
  const { products = [] } = await get('products');
  const p = products.find((x) => x.id === id);
  if (!confirm(`Stop tracking "${p?.name}"? Its past history stays in the export.`)) return;
  await set({ products: products.filter((x) => x.id !== id) });
  renderProducts();
}

// Store domains (Shopify etc.) that products use but Chrome hasn't granted yet.
async function sitesNeedingAccess(products) {
  const domains = new Set();
  for (const p of products) {
    for (const [k, l] of Object.entries(p.listings || {})) {
      const v = platforms[k]?.hostVar;
      if (v && l[v]) domains.add(l[v]);
    }
  }
  const missing = [];
  for (const d of domains) if (!(await chrome.permissions.contains({ origins: [`https://${d}/*`] }))) missing.push(d);
  return missing;
}

async function allowSites(domains) {
  // Must run straight from the click so Chrome shows its permission prompt.
  const ok = await chrome.permissions.request({ origins: domains.map((d) => `https://${d}/*`) });
  renderProducts();
  if (ok) send('runNow');
}

async function removeAllProducts() {
  const { products = [], latest = {} } = await get(['products', 'latest']);
  if (!products.length) return;
  if (!confirm(`Delete all ${products.length} products? They stop being tracked and their latest prices are cleared. Past price history stays in the export (delete it under Changes & export). Tip: "Export my current products" first if you may want them back.`)) return;
  const ids = new Set(products.map((p) => p.id));
  const keep = Object.fromEntries(Object.entries(latest).filter(([k]) => !ids.has(k.split('|')[0])));
  editingId = null;
  await set({ products: [], latest: keep });
  renderProducts();
}

// ---------- bulk CSV ----------
function downloadText(filename, text, type = 'text/csv') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function runImport(text, source) {
  const msg = $('#csv-msg');
  const { products = [] } = await get('products');
  const res = importCsv(text, platforms, products, parseListingInput, newId);
  if (res.error) {
    msg.replaceChildren(h('span', { class: 'pill oos' }, 'Not imported'), ' ', res.error);
    return;
  }
  await set({ products: res.products });
  const parts = [];
  if (res.added) parts.push(`${res.added} added`);
  if (res.updated) parts.push(`${res.updated} updated`);
  if (res.skipped) parts.push(`${res.skipped} skipped`);
  msg.replaceChildren(...[
    h('span', { class: `pill ${res.added || res.updated ? 'ok' : 'neutral'}` }, res.added || res.updated ? 'Imported' : 'Nothing imported'),
    ' ', `${source}: ${parts.join(' · ') || 'no rows'}.`,
    res.problems.length ? h('ul', { class: 'hint', style: 'margin:8px 0 0;padding-left:18px' }, res.problems.slice(0, 8).map((p) => h('li', {}, p))) : null,
    res.problems.length > 8 ? h('div', { class: 'hint' }, `+${res.problems.length - 8} more`) : null,
    res.added || res.updated ? h('div', { class: 'hint', style: 'margin-top:6px' }, 'Checking prices now — they’ll appear above as each app responds.') : null,
  ].filter(Boolean)); // replaceChildren would print null as "null"
  renderProducts();
  // Fill in prices right away instead of waiting for the next scheduled run.
  if (res.added || res.updated) send('runNow');
}

$('#csv-template').addEventListener('click', () => downloadText('nazar-products-template.csv', templateCsv(platforms)));

$('#csv-export').addEventListener('click', async (e) => {
  e.preventDefault();
  const { products = [] } = await get('products');
  if (!products.length) return ($('#csv-msg').textContent = 'No products yet. Download the template instead.');
  downloadText(`nazar-products-${new Date().toISOString().slice(0, 10)}.csv`, templateCsv(platforms, products));
});

async function importFile(file) {
  if (!file) return;
  if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
    $('#csv-msg').textContent = 'Please upload a .csv file. In Excel: File → Save As → CSV UTF-8.';
    return;
  }
  await runImport(await file.text(), file.name);
  $('#csv-file').value = '';
}

$('#csv-file').addEventListener('change', (e) => importFile(e.target.files[0]));
const drop = $('#csv-drop');
for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
drop.addEventListener('drop', (e) => importFile(e.dataTransfer.files[0]));

$('#csv-import').addEventListener('click', () => runImport($('#csv-in').value, 'Pasted text'));

// ---------- locations ----------
async function renderLocations() {
  const { locations = [], settings = {} } = await get(['locations', 'settings']);
  const sessionLoc = settings.sessionLocationId || locations[0]?.id;
  const list = $('#location-list');
  if (!locations.length) {
    list.replaceChildren(h('div', { class: 'table-card' }, h('div', { class: 'empty' },
      h('b', {}, 'No locations yet'), 'Add the pincodes you sell in above.')));
    return renderVolume();
  }

  list.replaceChildren(
    h('div', { class: 'table-card' },
      h('table', {},
        h('thead', {}, h('tr', {}, ['Location', 'Pincode', 'Browser address', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, locations.map((l) =>
          h('tr', {},
            h('td', {}, h('div', { class: 'loc-name' }, l.name),
              h('a', { class: 'loc-coords', target: '_blank', href: `https://www.google.com/maps?q=${l.latitude},${l.longitude}` }, 'View on map ↗')),
            h('td', {}, l.pincode || '—'),
            h('td', {}, h('label', { class: 'check' },
              h('input', { type: 'radio', name: 'sessionLoc', checked: l.id === sessionLoc, onchange: () => saveSettings({ sessionLocationId: l.id }) }),
              l.id === sessionLoc ? h('span', { class: 'pill ok' }, 'Browser address') : h('span', { class: 'hint' }, 'Set as browser address'))),
            h('td', { class: 'actions' }, h('button', { class: 'sm danger', onclick: () => removeLocation(l.id) }, 'Delete'))
          )))))
  );
  renderVolume();
}

async function addLocations(entries) {
  const { locations = [] } = await get('locations');
  const known = new Set(locations.map((l) => `${l.latitude},${l.longitude}`));
  const added = [];
  for (const e of entries) {
    if (known.has(`${e.latitude},${e.longitude}`)) continue;
    known.add(`${e.latitude},${e.longitude}`);
    const loc = { id: newId('l'), storeIds: {}, ...e };
    locations.push(loc);
    added.push(loc);
  }
  await set({ locations });
  renderLocations();
  return added;
}

function parseCoords(text) {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const [lat, lon] = [Number(m[1]), Number(m[2])];
  return lat >= 6 && lat <= 37 && lon >= 68 && lon <= 98 ? { latitude: lat.toFixed(6), longitude: lon.toFixed(6) } : null;
}

$('#loc-add').addEventListener('click', async () => {
  const msg = $('#loc-msg');
  const btn = $('#loc-add');
  const pins = [...new Set($('#loc-pin').value.split(/[\s,;]+/).filter(Boolean))];
  const coordsText = $('#loc-coords').value.trim();
  const name = $('#loc-name').value.trim();

  if (coordsText) {
    const c = parseCoords(coordsText);
    if (!c) return (msg.textContent = 'Paste coordinates like "12.9116, 77.6474" (somewhere in India).');
    if (pins.length > 1) return (msg.textContent = 'Use one pincode with exact coordinates.');
    await addLocations([{ ...c, pincode: pins[0] || '', name: name || pins[0] || 'Custom location' }]);
    msg.textContent = 'Added.';
    $('#loc-coords').value = $('#loc-pin').value = $('#loc-name').value = '';
    return;
  }

  if (!pins.length) return (msg.textContent = 'Enter at least one pincode.');
  btn.disabled = true;
  const found = [];
  const failed = [];
  for (const [i, pin] of pins.entries()) {
    msg.textContent = `Looking up ${pin} (${i + 1}/${pins.length})…`;
    try {
      const g = await geocodePincode(pin);
      found.push({ pincode: pin, latitude: g.latitude, longitude: g.longitude, name: pins.length === 1 && name ? name : `${g.area} · ${pin}` });
    } catch (e) {
      failed.push(e.message);
    }
  }
  const added = await addLocations(found);
  btn.disabled = false;
  msg.textContent = [
    added.length ? `Added ${added.map((l) => l.name).join('; ')}.` : '',
    found.length > added.length ? `${found.length - added.length} already existed.` : '',
    failed.join(' '),
  ].filter(Boolean).join(' ');
  if (!failed.length) $('#loc-pin').value = $('#loc-name').value = '';
});

$('#loc-here').addEventListener('click', async () => {
  const msg = $('#loc-msg');
  try {
    msg.textContent = 'Getting your location…';
    const pos = await currentPosition();
    const r = await reverseGeocode(pos.latitude, pos.longitude).catch(() => ({ pincode: '', area: 'Current location' }));
    const name = $('#loc-name').value.trim() || [r.area, r.pincode].filter(Boolean).join(' · ');
    await addLocations([{ ...pos, pincode: r.pincode, name }]);
    msg.textContent = `Added ${name}.`;
  } catch (e) {
    msg.textContent = e.message;
  }
});

async function removeLocation(id) {
  const { locations = [] } = await get('locations');
  if (!confirm('Delete this location?')) return;
  await set({ locations: locations.filter((l) => l.id !== id) });
  renderLocations();
}

// ---------- settings ----------
async function loadSettings() {
  const { settings: saved = {} } = await get('settings');
  const s = { ...DEFAULT_SETTINGS, ...saved };
  $('#s-interval').value = s.intervalMinutes;
  $('#s-delay').value = s.requestDelayMs;
  $('#s-jitter').value = s.jitterMs;
  $('#s-maxfail').value = s.maxConsecutiveFailures;
  $('#s-notify').checked = s.notify;
  $('#s-stock').checked = s.notifyStock;
  $('#s-chime').checked = s.chime !== false;
  $('#s-tg-token').value = s.telegramToken || '';
  $('#s-tg-chat').value = s.telegramChatId || '';
  $('#s-pct').value = s.priceAlertPct;
  $('#s-webhook').value = s.webhookUrl;
  $('#s-config').value = s.configUrl;
  $('#s-retention').value = s.retentionDays;
  $('#s-platforms').replaceChildren(
    ...Object.entries(platforms).map(([k, p]) =>
      h('label', { class: 'pf-toggle' },
        h('input', { type: 'checkbox', 'data-pkey': k, checked: !s.enabledPlatforms || s.enabledPlatforms.includes(k) }),
        h('div', {}, platformTag(k, p.label),
          h('div', { class: 'sub' }, perLocation(p) ? 'Every pincode' : 'Browser address'))))
  );
}

async function saveSettings(patch) {
  const { settings: saved = {} } = await get('settings');
  await set({ settings: { ...saved, ...patch } });
  await send('settingsChanged');
  renderVolume();
}

$('#s-save').addEventListener('click', async () => {
  const webhookUrl = $('#s-webhook').value.trim();
  const configUrl = $('#s-config').value.trim();
  const origins = [webhookUrl, configUrl].filter(Boolean).map((u) => {
    try { return new URL(u).origin + '/*'; } catch { return null; }
  });
  if (origins.includes(null)) return ($('#s-msg').textContent = 'Webhook/config URL is not a valid URL.');
  // Must be called directly from the click to count as a user gesture.
  const granted = origins.length ? await chrome.permissions.request({ origins }) : true;
  if (!granted) return ($('#s-msg').textContent = 'Permission for the webhook/config host was declined.');

  const checked = [...document.querySelectorAll('[data-pkey]')].filter((i) => i.checked).map((i) => i.dataset.pkey);
  await saveSettings({
    intervalMinutes: Math.max(1, Number($('#s-interval').value) || 10),
    requestDelayMs: Math.max(0, Number($('#s-delay').value) || 0),
    jitterMs: Math.max(0, Number($('#s-jitter').value) || 0),
    maxConsecutiveFailures: Math.max(1, Number($('#s-maxfail').value) || 4),
    notify: $('#s-notify').checked,
    notifyStock: $('#s-stock').checked,
    chime: $('#s-chime').checked,
    telegramToken: $('#s-tg-token').value.trim(),
    telegramChatId: $('#s-tg-chat').value.trim(),
    priceAlertPct: Math.max(0, Number($('#s-pct').value) || 0),
    webhookUrl,
    configUrl,
    retentionDays: Math.max(1, Number($('#s-retention').value) || 90),
    enabledPlatforms: checked.length === Object.keys(platforms).length ? null : checked,
  });
  $('#s-msg').textContent = 'Saved.';
  setTimeout(() => ($('#s-msg').textContent = ''), 2000);
});

// Rough request count so people see what a 10-minute schedule costs.
async function renderVolume() {
  const { products = [], locations = [], settings: saved = {} } = await get(['products', 'locations', 'settings']);
  const s = { ...DEFAULT_SETTINGS, ...saved };
  const perPlatform = {};
  for (const p of products) {
    if (p.paused) continue;
    for (const k of Object.keys(p.listings || {})) {
      if (!platforms[k] || (s.enabledPlatforms && !s.enabledPlatforms.includes(k))) continue;
      perPlatform[k] = (perPlatform[k] || 0) + (perLocation(platforms[k]) && locations.length ? locations.length : 1);
    }
  }
  const total = Object.values(perPlatform).reduce((a, b) => a + b, 0);
  const busiest = Math.max(0, ...Object.values(perPlatform));
  const secs = Math.round((busiest * (s.requestDelayMs + s.jitterMs / 2)) / 1000);
  const slow = secs > s.intervalMinutes * 60 * 0.8;
  const el = $('#volume');
  el.classList.toggle('warn', slow);
  el.textContent = slow
    ? `Runs take ~${Math.round(secs / 60)} min — longer than the ${s.intervalMinutes} min interval`
    : `${total} checks every ${s.intervalMinutes} min · ~${secs}s per run`;
}

// ---------- data ----------
async function renderData() {
  countObservations()
    .then((n) => ($('#d-count').textContent = `${n.toLocaleString()} price checks stored`))
    .catch(() => ($('#d-count').textContent = ''));
  const { recentEvents = [], products = [] } = await get(['recentEvents', 'products']);
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  // Each change links to the product on that app, so it's one click to check.
  const linkFor = (e) => {
    const listing = byId[e.productId]?.listings?.[e.platform];
    return listing ? productUrl(platforms[e.platform], listing) : null;
  };
  $('#events').replaceChildren(
    recentEvents.length
      ? h('div', {}, uniqueEvents(recentEvents).slice(0, 50).map((e) =>
          h('div', { class: 'event' },
            h('time', {}, ago(e.ts)),
            h('span', { class: `pill ${{ price_change: e.pct < 0 ? 'off' : 'oos', out_of_stock: 'oos', back_in_stock: 'ok', below_map: 'map' }[e.type] || 'neutral'}` },
              { price_change: e.pct < 0 ? 'Price drop' : 'Price rise', out_of_stock: 'Out of stock', back_in_stock: 'Restocked', below_map: 'Below benchmark' }[e.type] || e.type),
            linkFor(e)
              ? h('a', { class: 'ev-link', href: linkFor(e), target: '_blank', rel: 'noopener', title: `Open on ${platforms[e.platform]?.label || e.platform}` }, describeEvent(e, platforms[e.platform]?.label), h('span', { class: 'ev-go', 'aria-hidden': 'true' }, ' ↗'))
              : h('span', {}, describeEvent(e, platforms[e.platform]?.label)))))
      : h('div', { class: 'empty' }, h('b', {}, 'No changes yet'), 'Price and stock changes will appear here.')
  );
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

$('#d-export').addEventListener('click', async () => {
  const from = $('#d-from').value ? new Date($('#d-from').value).getTime() : 0;
  const to = $('#d-to').value ? new Date($('#d-to').value).getTime() + 86400000 : Date.now();
  const rows = await getObservations({ since: from, until: to });
  const cols = ['ts_iso', 'productName', 'sku', 'platform', 'pid', 'locationName', 'ok', 'price', 'mrp', 'inStock', 'discontinued', 'title', 'unit', 'serviceability', 'pageLocation', 'error', 'status'];
  const lines = [cols.join(',')];
  for (const r of rows) {
    lines.push(cols.map((c) => csvCell(c === 'ts_iso' ? new Date(r.ts).toISOString() : r[c])).join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `nazar-prices-${new Date().toISOString().slice(0, 10)}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

$('#d-clear-events').addEventListener('click', async () => {
  if (!confirm('Clear the recent changes list? Stored price history is kept.')) return;
  await set({ recentEvents: [] });
  renderData();
});

$('#d-clear').addEventListener('click', async () => {
  if (!confirm('Permanently delete all stored price history? This cannot be undone.')) return;
  await clearAll();
  await set({ latest: {}, recentEvents: [] });
  renderData();
});

// If the background run dies silently, no storage event arrives: re-check every 15s so the
// loading card and shimmer can't get stuck.
setInterval(async () => {
  if (!running) return;
  await renderRunProgress();
  renderProducts(); // re-checks the loading card (stall / dead run)
}, 15000);

$('#s-tg-find').addEventListener('click', async () => {
  const msg = $('#s-tg-msg');
  const token = $('#s-tg-token').value.trim();
  if (!token) return (msg.textContent = 'Paste the bot token from @BotFather first.');
  msg.textContent = 'Looking…';
  const res = await send('telegramFindChat', { token });
  if (res.ok) { $('#s-tg-chat').value = res.chat.id; msg.textContent = `Found ${res.chat.name}. Now click Send a test.`; }
  else msg.textContent = res.error;
});

$('#s-tg-test').addEventListener('click', async () => {
  const msg = $('#s-tg-msg');
  const res = await send('telegramTest', { token: $('#s-tg-token').value.trim(), chatId: $('#s-tg-chat').value.trim() });
  msg.textContent = res.ok ? 'Sent. Check Telegram, then click Save settings.' : `Telegram said: ${res.error}`;
});

$('#s-hear-alert').addEventListener('click', () => send('previewChime', { kind: 'alert' }));

$('#s-test-notify').addEventListener('click', async () => {
  const msg = $('#s-test-msg');
  const res = await send('testNotification');
  msg.textContent = res?.level === 'denied'
    ? 'Chrome has notifications blocked for Nazar. Allow them in chrome://settings/content/notifications.'
    : "Sent. If nothing appeared, macOS is blocking Chrome: System Settings → Notifications → Google Chrome → Allow notifications (and check Focus / Do Not Disturb is off).";
});

// ---------- team sync ----------
const SYNC_ERRORS = {
  wrong_team_code: "That team code isn't right. Copy it again from the device that created the team.",
  wrong_setup_key: "That setup key isn't right. It's the one you set with 'wrangler secret put SETUP_KEY'.",
  setup_key_not_set: 'The relay has no setup key yet. Run: npx wrangler secret put SETUP_KEY',
  not_found: "That address isn't a Nazar relay. Check the relay address.",
  'Failed to fetch': "Couldn't reach the relay. Check the address and your internet.",
};
const syncError = (e) => SYNC_ERRORS[e] || e;

async function renderTeam() {
  const st = await send('syncStatus');
  const on = st.mode === 'server' || st.mode === 'viewer';
  $('#t-form').hidden = on;
  $('#team-banner').replaceChildren(on
    ? h('div', { class: 'banner info' },
        h('span', {}, h('b', {}, st.mode === 'viewer' ? `Changes here run your team's server (${st.team}). ` : `Your team can change these settings from their devices. `),
          'Products, pincodes, how often to check, which apps, alert rules, Telegram and the webhook are shared with everyone on the team. ',
          'Desktop notifications and the chime are just for this device.'))
    : '');
  if (!on) { $('#t-status').replaceChildren(); return; }
  const serverQuiet = st.mode === 'viewer' && st.serverSeenAt && Date.now() - st.serverSeenAt > 30 * 60000;
  const bad = !!st.lastError || serverQuiet;
  $('#t-status').replaceChildren(
    h('div', { class: `t-conn ${bad ? 'bad' : ''}` },
      h('span', { class: 'ico' }, st.mode === 'server' ? 'S' : 'V'),
      h('div', { class: 'what' },
        h('b', {}, st.mode === 'server' ? `Checking prices for ${st.team}` : `Showing prices from ${st.team}`),
        h('small', {},
          st.mode === 'server'
            ? 'Every check and change goes to your team. Product edits from any device come here within a minute.'
            : 'This device never visits the shops. Run now asks the team server to check.'),
        h('small', {},
          st.lastSyncAt ? `Last sync ${ago(st.lastSyncAt)}` : 'Not synced yet',
          st.mode === 'viewer' && st.serverSeenAt ? ` · team server last seen ${ago(st.serverSeenAt)}` : '',
          ` · code ${st.codeHint}`),
        st.lastError ? h('small', { class: 'err' }, `Last sync failed: ${syncError(st.lastError)}`) : null,
        serverQuiet ? h('small', { class: 'err' }, 'The team server has gone quiet. Check it is on, plugged in and online.') : null),
      h('button', { class: 'sm', onclick: async (e) => { e.target.disabled = true; await send('syncNow'); renderTeam(); } }, 'Sync now'),
      h('button', { class: 'sm danger', onclick: disconnectTeam }, 'Disconnect')));
}

async function disconnectTeam() {
  const st = await send('syncStatus');
  const what = st.mode === 'server'
    ? 'This device will stop sending prices to your team, and go back to checking on its own.'
    : 'This device will stop getting prices from your team, and go back to checking prices itself.';
  if (!confirm(`Disconnect from ${st.team}?\n\n${what}`)) return;
  await send('syncDisconnect');
  renderTeam();
}

$('#t-connect').addEventListener('click', async () => {
  const mode = document.querySelector('input[name=t-mode]:checked').value;
  const url = $('#t-url').value.trim();
  const code = $('#t-code').value.trim();
  const msg = $('#t-msg');
  if (!/^https?:\/\//.test(url)) return (msg.textContent = 'Paste the relay address, starting with https://');
  if (!code) return (msg.textContent = 'Paste your team code.');
  if (mode === 'viewer' && !confirm("This device will show your team's products and prices, and stop checking the shops itself. Your product list here will be replaced by the team's list (if the team has one). Continue?")) return;
  $('#t-connect').disabled = true;
  msg.textContent = 'Connecting…';
  const res = await send('syncConnect', { mode, url, code });
  $('#t-connect').disabled = false;
  if (!res?.ok) return (msg.textContent = syncError(res?.error || 'failed'));
  msg.textContent = '';
  $('#t-code').value = '';
  await renderTeam();
  await renderLocations();
  await renderProducts();
});

$('#t-create').addEventListener('click', async () => {
  const url = $('#t-url').value.trim();
  const msg = $('#t-create-msg');
  if (!/^https?:\/\//.test(url)) return (msg.textContent = 'Fill in the relay address above first.');
  $('#t-create').disabled = true;
  const setupKey = $('#t-setup').value.trim();
  if (setupKey.length < 16) return (msg.textContent = `That doesn't look like your setup key (it's ${setupKey.length} characters; the key setup.sh printed is 24). If Chrome filled the box in, clear it and paste the key.`);
  const res = await send('syncCreateTeam', { url, setupKey, name: $('#t-name').value.trim() || 'My brand' });
  $('#t-create').disabled = false;
  if (!res?.ok) return (msg.textContent = syncError(res?.error || 'failed'));
  $('#t-code').value = res.code;
  $('#t-setup').value = '';
  msg.replaceChildren(
    h('div', { class: 'stack', style: 'gap:6px' },
      h('span', {}, h('b', {}, 'Team created.'), ' This is your team code. Save it somewhere safe (a password manager) and share it only with your team. Anyone with it can see and edit your products.'),
      h('div', { class: 't-code' }, res.code),
      h('span', {}, "It's filled in above. Pick what this device does, then click Connect.")));
});

// ---------- move to another device ----------
const BACKUP_KEYS = ['products', 'locations', 'settings', 'latest'];

$('#s-monitor').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('ui/monitor.html') }));

$('#s-backup').addEventListener('click', async () => {
  const data = await get(BACKUP_KEYS);
  const backup = { app: 'nazar', version: chrome.runtime.getManifest().version, savedAt: new Date().toISOString(), data };
  downloadText(`nazar-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2), 'application/json');
  $('#s-dev-msg').textContent = `Saved ${data.products?.length || 0} products and ${data.locations?.length || 0} pincodes. Copy the file to the other device and restore it there.`;
});

$('#s-restore').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const msg = $('#s-dev-msg');
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { return (msg.textContent = "That file isn't a Nazar backup (couldn't read it)."); }
  if (backup?.app !== 'nazar' || !backup.data) return (msg.textContent = "That file isn't a Nazar backup.");
  const d = backup.data;
  if (!confirm(`Replace this device's products, pincodes and settings with the backup from ${backup.savedAt?.slice(0, 10) || 'another device'}? (${d.products?.length || 0} products)`)) return;
  await set(Object.fromEntries(BACKUP_KEYS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])));
  await send('settingsChanged');
  msg.textContent = `Restored ${d.products?.length || 0} products. Checking prices now.`;
  await loadSettings();
  await renderLocations();
  await renderProducts();
  send('runNow');
});

// ---------- boot ----------
$('#product-find').replaceChildren(searchBox('pq', 'Search products by name or SKU'));
wireSearch($('#pq'), renderProducts);

(async () => {
  platforms = await send('getPlatforms');
  await renderProductForm();
  await renderRunProgress();
  await renderProducts();
  await renderLocations();
  await loadSettings();
  renderVolume();
  renderTeam();
  if (location.hash) showTab(location.hash.slice(1));
})();

// Keep the page in sync with runs, tests and edits made elsewhere (popup, background).
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'session' && changes.runProgress && Object.keys(platforms).length) {
    const wasRunning = !!running;
    await renderRunProgress();
    if (wasRunning !== !!running) renderProducts(); // start/stop the shimmer
    return;
  }
  if (area !== 'local' || !Object.keys(platforms).length) return;
  if (changes.latest || changes.products || changes.locations || changes.settings) renderProducts();
  if (changes.locations || changes.settings) renderLocations();
  if (changes.sync) renderTeam();
  if (changes.recentEvents && document.querySelector('#tab-data.active')) renderData();
  // New prices land in history at the end of each run (runState changes then).
  if ((changes.runState || changes.products || changes.locations) && document.querySelector('#tab-history.active')) renderHistory(platforms);
});
