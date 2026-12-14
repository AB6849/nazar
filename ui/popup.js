import { $, h, send, rupees, ago, inMins, productUrl, platformTag, thumb, productImage, changeBadge, variesNote, liveProgress, ERROR_HINTS, sourceNote, matchesQuery, highlight, searchBox, wireSearch } from './shared.js';
import { recentChange } from '../src/latest.js';
import { perLocation, checkedHere } from '../src/locations.js';
import { sizeFromProduct, sizeMismatch } from '../src/size.js';

// Opened as a tab (from a notification), not the toolbar popup.
const inTab = new URLSearchParams(location.search).has('tab');
document.documentElement.classList.toggle('in-tab', inTab);
if (inTab) document.title = 'Nazar · Prices';

let platforms = {};
let changesOnly = false;
let compact = false; // 4+ app columns: shorter labels so everything fits without scrolling
let lastRunAt = 0;
let askedServerAt = 0;
let running = false;
let waiting = new Set();
let nowWaiting = new Set();

async function load() {
  platforms = await send('getPlatforms');
  const { products = [], locations = [], latest = {}, settings = {}, runState = {} } = await chrome.storage.local.get([
    'products',
    'locations',
    'latest',
    'settings',
    'runState',
  ]);
  lastRunAt = runState.lastRunAt || 0;
  running = !!liveProgress((await chrome.storage.session.get('runProgress')).runProgress);
  nowWaiting = new Set();

  const sel = $('#location');
  const current = sel.value || settings.sessionLocationId || locations[0]?.id;
  // Coverage spots (one per dark store, added on the website) come after the pincodes added by hand.
  const opt = (l) => h('option', { value: l.id, selected: l.id === current }, l.name);
  const spotLocs = locations.filter((l) => Array.isArray(l.apps));
  sel.replaceChildren(...(spotLocs.length
    ? [h('optgroup', { label: 'Your pincodes' }, locations.filter((l) => !Array.isArray(l.apps)).map(opt)), h('optgroup', { label: 'Coverage spots' }, spotLocs.map(opt))]
    : locations.map(opt)));

  const grid = $('#grid');
  if (!products.length) {
    grid.replaceChildren(
      h('div', { class: 'table-card' }, h('div', { class: 'empty' },
        h('b', {}, 'No products yet'),
        'Add your products and pincodes in ', h('a', { href: '#', onclick: openSettings }, 'Settings'), ' to start tracking.'))
    );
    return renderStatus();
  }

  const locId = sel.value;
  // A coverage spot is checked only on its own apps: show just those.
  const here = locations.find((l) => l.id === locId);
  const used = Object.keys(platforms).filter((k) => products.some((p) => p.listings?.[k]?.pid) && checkedHere(here, k));
  const sessionLocId = settings.sessionLocationId || locations[0]?.id || 'browser';

  compact = used.length >= (inTab ? 7 : 4);
  document.body.classList.toggle('compact', compact);
  document.body.classList.toggle('tight', !inTab && used.length >= 6);

  const keyFor = (p, k) => `${p.id}|${k}|${perLocation(platforms[k]) ? locId : sessionLocId}`;
  const changedIn = (p) => used.filter((k) => p.listings?.[k]?.pid && !latest[keyFor(p, k)]?.varies && recentChange(latest[keyFor(p, k)]));
  const changedProducts = products.filter((p) => changedIn(p).length);
  const changeCount = products.reduce((n, p) => n + changedIn(p).length, 0);
  if (changesOnly && !changedProducts.length) changesOnly = false;
  // Products with recent changes float to the top.
  const ordered = (changesOnly ? changedProducts : [...changedProducts, ...products.filter((p) => !changedProducts.includes(p))]);
  const q = $('#q').value.trim();
  const shown = ordered.filter((p) => matchesQuery(p, q));
  $('#q-count').replaceChildren(...(q ? [h('b', {}, String(shown.length)), ` of ${ordered.length}`] : []));

  const rows = shown.map((p) =>
    h('tr', {},
      h('td', { class: 'product' }, h('div', { class: 'with-thumb' },
        thumb(productImage(p.id, latest), p.name, compact ? 34 : 48),
        h('div', {},
          h('div', { class: 'name', title: p.name }, highlight(p.name, q)),
          p.sku ? h('div', { class: 'sub' }, highlight(p.sku, q)) : null,
          p.map ? h('div', { class: 'bench', title: 'Your benchmark (minimum) price. Apps selling below it are flagged.' }, compact ? 'Bench ' : 'Benchmark ', h('b', {}, rupees(p.map))) : null))),
      ...used.map((k) => cell(p, k, locId, sessionLocId, latest))
    )
  );

  const bar = changeCount
    ? h('div', { class: 'changes-bar' },
        h('span', {}, h('b', {}, `${changeCount} change${changeCount > 1 ? 's' : ''}`), ` across ${changedProducts.length} product${changedProducts.length > 1 ? 's' : ''} in the last 24 hours, highlighted below.`),
        h('span', { class: 'spacer' }),
        h('button', { class: 'sm ghost', onclick: () => { changesOnly = !changesOnly; load(); } }, changesOnly ? 'Show all' : 'Show only changes'))
    : null;

  grid.replaceChildren(
    ...(bar ? [bar] : []),
    h('div', { class: 'table-card' },
      h('table', {},
        h('colgroup', {}, h('col', { class: 'c-product' }), ...used.map(() => h('col', {}))),
        h('thead', {}, h('tr', {}, h('th', {}, 'Product'), ...used.map((k) => h('th', { title: platforms[k].label }, platformTag(k, (compact && SHORT_NAMES[k]) || platforms[k].label))))),
        h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: used.length + 1 },
          h('div', { class: 'empty' }, h('b', {}, `No products match "${q}"`), 'Try part of the name or the SKU. ',
            h('a', { href: '#', onclick: (e) => { e.preventDefault(); $('#q').value = ''; load(); $('#q').focus(); } }, 'Clear search')))))))
  );
  waiting = nowWaiting;
  renderStatus();
}

// Why a cell is showing an older price: the latest check failed.
function staleNote(o) {
  const why = ERROR_LABELS[o.lastError] || o.lastError;
  return `The latest check failed (${why}), so this is the last price we got, ${ago(o.ts)}. ${ERROR_HINTS[o.lastError] || 'It will try again on the next run.'}`;
}

const SHORT_NAMES = { shopify: 'Website', flipkartMinutes: 'FK Minutes', amazonNow: 'Amzn Now', bigbasket: 'BigBasket', dmart: 'DMart' };
const ERROR_SHORT = { skipped_after_failures: 'Skipped', instamart_unresolved: 'Not found', blocked_or_logged_out: 'Blocked', needs_site_access: 'Allow access', root_not_found: 'Not listed', no_location: 'Need pincode', not_serviceable: 'No delivery', wrong_location: 'Wrong pin', location_failed: 'Pin not set', delivery_check_failed: 'Not checked' };

const ERROR_LABELS = {
  no_location: 'Needs a pincode',
  blocked_or_logged_out: 'Blocked or logged out',
  root_not_found: 'Not available here',
  price_missing: 'Price not found',
  extract_no_match: 'Page changed',
  http_429: 'Rate limited',
  instamart_unresolved: 'Not found on Instamart',
  needs_site_access: 'Allow access in Settings',
  skipped_after_failures: 'Skipped this run',
};

function cell(product, platformKey, locId, sessionLocId, latest) {
  const listing = product.listings?.[platformKey];
  if (!listing?.pid) return h('td', { class: 'cell' }, h('span', { class: 'state' }, '—'));
  const platform = platforms[platformKey];
  const effectiveLoc = perLocation(platform) ? locId : sessionLocId;
  const o = latest[`${product.id}|${platformKey}|${effectiveLoc}`];
  const link = productUrl(platform, listing);

  if (!effectiveLoc) {
    return h('td', { class: 'cell', title: ERROR_HINTS.no_location }, h('span', { class: 'state err' }, 'Needs a pincode'));
  }
  const key = `${product.id}|${platformKey}|${effectiveLoc}`;
  if (!o && running) {
    nowWaiting.add(key);
    return h('td', { class: 'cell' }, h('div', {}, h('span', { class: 'skeleton', style: 'width:70px;height:18px' })),
      h('div', { class: 'meta' }, h('span', { class: 'skeleton', style: 'width:44px' }), h('span', {}, 'checking…')));
  }
  if (!o) return h('td', { class: 'cell' }, h('span', { class: 'state' }, 'Waiting for first check'));
  const justIn = waiting.has(key) ? ' just-in' : '';
  if (!o.ok) {
    return h('td', { class: 'cell', title: ERROR_HINTS[o.error] || o.error },
      h('span', { class: 'state err' }, (compact && ERROR_SHORT[o.error]) || ERROR_LABELS[o.error] || 'Check failed', compact ? null : h('small', {}, 'hover for details')));
  }
  if (o.discontinued) return h('td', { class: 'cell' }, h('span', { class: 'pill neutral' }, 'Discontinued'));

  const off = o.mrp > o.price ? Math.round((1 - o.price / o.mrp) * 100) : 0;
  const belowMap = product.map && o.price < Number(product.map);
  const change = o.varies ? null : recentChange(o);
  const fresh = change && change.at >= lastRunAt;
  const cls = ['cell', o.varies ? 'varies' : o.inStock ? '' : 'oos', change ? 'changed' : '', fresh ? 'fresh' : ''].filter(Boolean).join(' ');
  return h('td', { class: cls + justIn, title: o.lastError ? `${staleNote(o)}\n\n${sourceNote(o)}` : sourceNote(o) },
    h('div', {},
      h('a', { class: 'price', href: link, target: '_blank' }, rupees(o.price)),
      o.mrp > o.price ? h('span', { class: 'mrp' }, rupees(o.mrp)) : null),
    change ? h('div', { class: 'meta' }, changeBadge(change, { short: compact }),
      change.fromPrice != null && !compact ? h('span', { class: 'was' }, 'was ', h('s', {}, rupees(change.fromPrice)), '') : null) : null,
    h('div', { class: 'meta' },
      o.varies ? (compact ? h('span', { class: 'pill varies', title: variesNote(o.varies, platform.label).title }, 'Varies') : variesNote(o.varies, platform.label)) : null,
      o.varies || o.inStock || change?.stock === 'out' ? null : h('span', { class: 'pill oos' }, o.serviceability === 'not_deliverable' ? (compact ? 'No del.' : 'No delivery') : compact ? 'OOS' : 'Out of stock'),
      off && o.inStock ? h('span', { class: 'pill off', title: `${off}% below MRP ${rupees(o.mrp)}` }, compact ? `−${off}%` : `${off}% off`) : null,
      belowMap ? h('span', { class: 'pill map', title: `${rupees(Number(product.map) - o.price)} below your benchmark ${rupees(product.map)}` }, compact ? `${rupees(Number(product.map) - o.price)} below` : `${rupees(Number(product.map) - o.price)} below ${rupees(product.map)}`) : null,
      o.inStock && o.inventory != null && o.inventory <= 10 ? h('span', { class: 'pill map', title: 'Units left, as reported by the app' }, compact ? `${o.inventory} left` : `Only ${o.inventory} left`) : null,
      o.size ? h('span', { class: `size-tag ${sizeMismatch(product, o.size) ? 'mismatch' : ''}`, title: sizeMismatch(product, o.size) ? `This ID is size ${o.size} on the app, but your SKU/name says ${sizeFromProduct(product)}. Check the link for this row.` : `Tracking size ${o.size}` }, o.size) : null,
      o.lastError ? h('span', { class: 'pill stale', title: staleNote(o) }, compact ? `Old · ${ago(o.ts).replace(' ago', '')}` : `Not refreshed · ${ago(o.ts)}`) : null)
  );
}

async function renderStatus() {
  const { runState, runProgress, nextRunAt } = await send('status');
  const t = runState.lastTotals;
  const pct = runProgress?.total ? Math.round((runProgress.done / runProgress.total) * 100) : 0;
  $('#progress').hidden = !runProgress;
  $('#progress .fill').style.width = `${Math.max(pct, 3)}%`;
  $('#status').replaceChildren(
    h('span', { class: `dot-live ${runProgress ? 'running' : ''}` }),
    runProgress
      ? h('span', {}, h('b', {}, 'Checking prices… '), `${runProgress.done} of ${runProgress.total} · `, h('span', { class: 'pct' }, `${pct}%`))
      : runState.fromServer && runState.serverSeenAt && Date.now() - runState.serverSeenAt > 30 * 60000
        ? h('span', { class: 'offline', title: 'The device that checks prices for your team has not been in touch. Check it is on, plugged in and online.' },
            h('b', {}, 'Team server offline'), ` since ${ago(runState.serverSeenAt)}`)
        : h('span', {}, runState.fromServer ? 'Team server checked ' : 'Last run ', h('b', {}, ago(runState.lastRunAt)),
            t ? ` · ${t.ok} ok${t.failed ? ` · ${t.failed} failed` : ''}${t.events ? ` · ${t.events} changes` : ''}` : ''),
    h('span', { class: 'spacer' }),
    h('span', {}, 'Next check ', h('b', {}, inMins(nextRunAt)))
  );
  const asked = Date.now() - askedServerAt < 4000;
  $('#run').disabled = !!runProgress || asked;
  $('#run').textContent = runProgress ? 'Running…' : asked ? 'Asked the server' : 'Run now';
}

function openSettings(e) {
  e?.preventDefault();
  chrome.runtime.openOptionsPage();
}

$('#find').replaceChildren(searchBox('q', 'Search products or SKU'));
wireSearch($('#q'), load);
$('#settings').addEventListener('click', openSettings);
$('#location').addEventListener('change', load);
$('#run').addEventListener('click', async () => {
  $('#run').disabled = true;
  send('runNow').then((res) => {
    // Viewer: the team server runs it (within a minute).
    if (res?.remote) { askedServerAt = Date.now(); renderStatus(); setTimeout(renderStatus, 4100); return; }
    load();
  });
  setTimeout(renderStatus, 300);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.latest) load();
  if (area === 'session' && changes.runProgress) {
    renderStatus();
    if (!changes.runProgress.oldValue !== !changes.runProgress.newValue) load(); // run started/ended
  }
});

load();
send('markSeen'); // opening the popup clears the toolbar badge
