// Nazar website: the team's prices, changes and history from the relay, for anyone on the team,
// on any browser or phone. Uses the extension's own display code (ext/), so both look the same.
import { checkStatus } from './status.js';
import { $, h, rupees, ago, inMins, productUrl, platformTag, thumb, productImage, changeBadge, variesNote, ERROR_HINTS, sourceNote, matchesQuery, highlight, searchBox, wireSearch, detectListing } from './ext/ui/shared.js';
import { recentChange } from './ext/src/latest.js';
import { perLocation, checkedHere } from './ext/src/locations.js';
import { COVER_APPS, regionList, findRegions, storeName, storesAt, seenStores, planRegion, spotLocations } from './coverage.js';
import { summarize, csvRows, toCsv, eventRows, groupEvents, filterEvents } from './overview.js';
import { describeEvent, uniqueEvents } from './ext/src/alerts.js';
import { GAP_MS } from './ext/src/history.js';
import { renderHistory } from './ext/ui/history-view.js';
import { geocodePincode } from './ext/ui/geo.js';

const app = $('#app');
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ---------- talking to the relay ----------

class ApiError extends Error {}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'X-Nazar': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    if (res.status === 401 && data.error === 'sign_in_required' && !location.hash.startsWith('#/join') && !location.hash.startsWith('#/signup')) {
      me = null;
      go('#/login');
    }
    throw Object.assign(new ApiError(data.error || `http_${res.status}`), { code: data.error || `http_${res.status}` });
  }
  return data;
}

const MESSAGES = {
  wrong_login: "That email and password don't match.",
  locked: 'Too many wrong passwords. Try again in 15 minutes.',
  email_taken: 'There is already an account with that email. Sign in instead.',
  bad_email: "That doesn't look like an email address.",
  password_too_short: 'Use at least 10 characters for your password.',
  password_too_long: 'That password is too long.',
  wrong_team_code: "That team code isn't right. Copy it again from Nazar on your checking laptop.",
  invite_invalid: 'This invite link has expired or was already used. Ask for a new one.',
  wrong_password: "Your current password isn't right.",
  admins_only: 'Only team admins can do this.',
  cannot_remove_yourself: "You can't remove yourself.",
};
const say = (e) => MESSAGES[e?.code] || (e?.message === 'Failed to fetch' ? "Couldn't reach Nazar. Check your internet." : `Something went wrong (${e?.code || e?.message}).`);

// ---------- state ----------

let me = null;          // { user, team }
let platforms = {};
let state = null;       // { latest, runState, config, serverSeenAt, ... }
let askedAt = 0;
const view = { q: '', loc: null, changesOnly: false, pq: '' };

async function loadState() {
  state = await api('GET', '/v1/state');
  return state;
}

// ---------- routing ----------

const go = (hash) => { if (location.hash !== hash) location.hash = hash; else route(); };
window.addEventListener('hashchange', () => route());

const PAGES = {
  '': prices,
  availability,
  changes,
  history,
  products,
  pincodes,
  team,
  account,
};

let refreshTimer = null;

async function route() {
  clearInterval(refreshTimer);
  const [, name = '', arg] = location.hash.match(/^#\/?([^/]*)\/?(.*)$/) || [];
  if (name === 'login') return loginPage();
  if (name === 'signup') return signupPage();
  if (name === 'join') return signupPage(arg);
  if (!me) {
    try { me = await api('GET', '/v1/me'); } catch { return go('#/login'); }
  }
  if (!me.user) return go('#/login');
  if (!Object.keys(platforms).length) platforms = (await api('GET', '/v1/platforms')).platforms;
  const page = PAGES[name] || prices;
  shell(name in PAGES ? name : '');
  try {
    await page(arg);
  } catch (e) {
    if (!(e instanceof ApiError && e.code === 'sign_in_required')) $('#page').replaceChildren(h('div', { class: 'banner warn' }, say(e)));
  }
}

// The pages in the sidebar: address, name, one line on what the page is for, and its icon.
const NAV = [
  ['', 'Prices', 'What every app is selling your products for right now.', '<path d="M3 4h8.500l9.500 9.500-7.500 7.500L4 12V4z"/><circle cx="8" cy="8.500" r="1.300"/>'],
  ['availability', 'Availability', 'Where each product is in stock, and at what price, in every city you check.', '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'],
  ['changes', 'Changes', 'Price moves, stock-outs and restocks, newest first.', '<path d="M3 12h4l3-7 4 14 3-7h4"/>'],
  ['history', 'Price history', 'How each price has moved, and what everything sold at on any day.', '<path d="M4 4v16h16"/><path d="M8 15l4-5 3 3 5-6"/>'],
  ['products', 'Products', 'The products Nazar tracks and where it finds them.', '<path d="M3 8l9-5 9 5v8l-9 5-9-5V8z"/><path d="M3 8l9 5 9-5M12 13v8"/>'],
  ['pincodes', 'Pincodes', 'The areas where prices and stock are checked.', '<path d="M12 21s7-6.200 7-11a7 7 0 1 0-14 0c0 4.800 7 11 7 11z"/><circle cx="12" cy="10" r="2.500"/>'],
  ['team', 'Team', 'Who has access, and how often Nazar checks.', '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500a6.500 6.500 0 0 1 3.500 5.500"/>'],
];

function icon(paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths;
  return svg;
}

function shell(active) {
  const name = me.user.name || me.user.email;
  const [, title, sub] = NAV.find(([k]) => k === active) || ['', 'Your account', 'Your sign-in details.'];
  app.replaceChildren(h('div', { class: 'app-shell' },
    h('aside', { class: 'side' },
      h('a', { class: 'side-brand', href: '#/', 'aria-label': 'Nazar' }, h('span', { class: 'wordmark' }, 'nazar')),
      h('nav', { class: 'side-nav', 'aria-label': 'Pages' }, NAV.map(([k, label, , paths]) =>
        h('a', { href: `#/${k}`, class: k === active ? 'active' : '', 'aria-current': k === active ? 'page' : null }, icon(paths), h('span', {}, label)))),
      h('span', { class: 'spacer' }),
      h('a', { href: '#/account', class: `side-user${active === 'account' ? ' active' : ''}`, title: 'Your account' },
        h('span', { class: 'avatar' }, name.trim()[0].toUpperCase()),
        h('span', { class: 'who' }, h('b', {}, name), h('small', {}, me.team.name)))),
    h('div', { class: 'main' },
      h('header', { class: 'pagebar' }, h('h1', {}, title), h('p', {}, sub)),
      h('main', { id: 'page', 'data-page': active || 'prices' }, h('div', { class: 'empty' }, 'Loading…')))));
}

// ---------- sign in ----------

function authBox(title, sub, form, alt) {
  app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'box' },
    h('div', { class: 'masthead' }, h('div', { class: 'brand' },
      h('div', {}, h('h1', { class: 'wordmark', 'aria-label': 'Nazar' }, 'nazar'), h('div', { class: 'brand-sub' }, sub)))),
    h('div', { class: 'card stack' }, h('h2', {}, title), form),
    alt ? h('p', { class: 'alt' }, alt) : null)));
}

function field(label, attrs) { return h('label', {}, label, h('input', attrs)); }

function submitter(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const msg = form.querySelector('.err-msg');
    btn.disabled = true;
    msg.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); } catch (err) { msg.textContent = say(err); } finally { btn.disabled = false; }
  });
  return form;
}

function loginPage() {
  const form = submitter(h('form', {},
    field('Email', { name: 'email', type: 'email', autocomplete: 'email', required: true, autofocus: true }),
    field('Password', { name: 'password', type: 'password', autocomplete: 'current-password', required: true }),
    h('div', { class: 'err-msg' }),
    h('button', { type: 'submit', class: 'primary' }, 'Sign in')), async (d) => {
    await api('POST', '/v1/auth/login', { email: d.email, password: d.password });
    me = null;
    go('#/');
  });
  authBox('Sign in', 'Prices and stock on every app, every 30 minutes.', form,
    h('span', {}, 'First time? Ask your team admin for an invite link, or ', h('a', { href: '#/signup' }, 'set up your team with its team code'), '.'));
}

function signupPage(invite) {
  const form = submitter(h('form', {},
    invite ? null : h('p', { class: 'hint' }, "Use the team code (nzr_…) from Nazar on the laptop that checks prices. You'll be the team's admin and can invite others."),
    invite ? null : field('Team code', { name: 'teamCode', autocomplete: 'off', 'data-lpignore': 'true', required: true, placeholder: 'nzr_…' }),
    field('Your name', { name: 'name', autocomplete: 'name', required: true }),
    field('Email', { name: 'email', type: 'email', autocomplete: 'email', required: true }),
    field('Password (at least 10 characters)', { name: 'password', type: 'password', autocomplete: 'new-password', minlength: 10, required: true }),
    h('div', { class: 'err-msg' }),
    h('button', { type: 'submit', class: 'primary' }, 'Create account')), async (d) => {
    await api('POST', '/v1/auth/signup', { ...d, invite: invite || undefined, teamCode: invite ? undefined : d.teamCode });
    me = null;
    go('#/');
  });
  authBox(invite ? 'Join your team on Nazar' : 'Set up your team', 'Prices and stock on every app, every 30 minutes.', form,
    h('span', {}, 'Already have an account? ', h('a', { href: '#/login' }, 'Sign in')));
}

// ---------- prices ----------

const SHORT_NAMES = { shopify: 'Website', flipkartMinutes: 'FK Minutes', amazonNow: 'Amzn Now', bigbasket: 'BigBasket', dmart: 'DMart' };
const ERROR_LABELS = {
  no_location: 'Needs a pincode', blocked_or_logged_out: 'Blocked or logged out', root_not_found: 'Not available here',
  price_missing: 'Price not found', extract_no_match: 'Page changed', http_429: 'Rate limited', instamart_unresolved: 'Not found on Instamart',
  needs_site_access: 'Needs access on the server', skipped_after_failures: 'Skipped this run', not_serviceable: 'No delivery here',
  wrong_location: 'Wrong pincode', location_failed: "Couldn't set pincode", delivery_check_failed: 'Delivery not checked',
};

async function prices() {
  await loadState();
  const page = $('#page');
  page.replaceChildren(
    h('div', { id: 'status', class: 'statusbar' }),
    h('div', { class: 'toolbar' },
      h('div', { id: 'find' }),
      h('select', { id: 'loc', title: 'Pincode', onchange: (e) => { view.loc = e.target.value; drawPrices(); } }),
      h('button', { id: 'run', class: 'primary', onclick: runNow }, 'Run now')),
    h('div', { id: 'grid' }));
  $('#find').replaceChildren(searchBox('q', 'Search products or SKU'));
  $('#q').value = view.q;
  wireSearch($('#q'), () => { view.q = $('#q').value; drawPrices(); });
  drawPrices();
  // Fresh prices every minute while the page is open.
  refreshTimer = setInterval(async () => { if (document.hidden) return; await loadState().catch(() => {}); drawPrices(); }, 60000);
}

async function runNow() {
  $('#run').disabled = true;
  await api('POST', '/v1/run').catch(() => {});
  askedAt = Date.now();
  drawStatus();
  setTimeout(drawStatus, 30000);
}

function drawStatus() {
  const rs = state.runState || {};
  const t = rs.lastTotals;
  const asked = Date.now() - askedAt < 30000;
  const st = checkStatus(rs, { serverSeenAt: state.serverSeenAt, intervalMs: Number(state.config?.teamSettings?.intervalMinutes || 30) * 60000 });
  const age = (ts) => (!ts ? 'never' : Date.now() - ts >= 86400000 ? `${Math.round((Date.now() - ts) / 86400000)} days ago` : ago(ts));
  const took = rs.lastRunMs ? Math.round(rs.lastRunMs / 60000) : null;
  const totals = t ? ` · ${t.ok} ok${t.failed ? ` · ${t.failed} failed` : ''}${t.events ? ` · ${t.events} changes` : ''}` : '';
  const perApp = st.apps ? Object.entries(st.apps).map(([k, [d, n]]) => `${SHORT_NAMES[k] || platforms[k]?.label || k} ${d}/${n}`).join(' · ') : '';
  const left = {
    offline: () => h('span', { class: 'offline', title: 'The device that checks prices has not been in touch. Check it is on, charged and online.' }, h('b', {}, 'Checker offline'), st.since ? ` since ${age(st.since)}` : ''),
    stalled: () => h('span', { class: 'offline', title: 'The checker is online but no check has finished since. Restarting it usually fixes this (nazar restart on the phone).' }, h('b', {}, 'No check has finished'), ` since ${age(st.finishedAt)} · prices below are from then`),
    stuck: () => h('span', { class: 'offline', title: `${perApp}
The check has made no progress for a while. It is cut off at its time limit and the next one starts; restarting the checker (nazar restart) is quicker.` }, h('b', {}, `Check stuck at ${st.done} of ${st.total}`), ` · no progress for ${age(st.movedAt).replace(' ago', '')} · prices below are from ${age(st.finishedAt)}`),
    checking: () => h('span', { title: perApp }, h('b', {}, `Checking now · ${st.done} of ${st.total}`), `${st.startedAt ? ` · started ${age(st.startedAt)}` : ''} · prices below are from ${age(st.finishedAt)}`),
    idle: () => h('span', { title: rs.lastRunAt ? `Started ${new Date(rs.lastRunAt).toLocaleTimeString()}${took != null ? `, took ${took} min` : ''}` : '' }, 'Last checked ', h('b', {}, age(st.finishedAt)), totals),
  }[st.kind]();
  const right = asked ? h('span', {}, h('b', {}, 'Asked the checker to check now.'), ' Prices update within a few minutes.')
    : st.kind === 'checking' ? h('span', {}, 'Prices update when it finishes')
      : st.kind === 'stuck' || st.kind === 'stalled' ? h('span', {}, 'Restart the checker: nazar restart')
        : st.kind === 'offline' ? h('span', {})
          : h('span', {}, 'Next check ', h('b', {}, inMins(st.nextRunAt)));
  $('#status').replaceChildren(left, h('span', { class: 'spacer' }), right);
  $('#run').disabled = asked;
  $('#run').textContent = asked ? 'Asked' : 'Run now';
}

function drawPrices() {
  const { products = [], locations = [], sessionLocationId } = state.config || {};
  const latest = state.latest || {};
  const sel = $('#loc');
  if (!locations.some((l) => l.id === view.loc)) view.loc = sessionLocationId || locations[0]?.id || null;
  // Coverage spots (one per dark store, from the Pincodes page) are listed after the pincodes added by hand.
  const opt = (l) => h('option', { value: l.id, selected: l.id === view.loc }, l.name);
  const own = locations.filter((l) => !Array.isArray(l.apps));
  const spotLocs = locations.filter((l) => Array.isArray(l.apps));
  sel.replaceChildren(...(spotLocs.length
    ? [h('optgroup', { label: 'Your pincodes' }, own.map(opt)), h('optgroup', { label: 'Coverage spots' }, spotLocs.map(opt))]
    : locations.map(opt)));
  sel.hidden = locations.length < 2;
  drawStatus();

  const grid = $('#grid');
  if (!products.length) {
    grid.replaceChildren(h('div', { class: 'table-card' }, h('div', { class: 'empty' }, h('b', {}, 'No products yet'), 'Add your products in ', h('a', { href: '#/products' }, 'Products'), ' to start tracking.')));
    return;
  }
  // A coverage spot is checked only on its own apps: show just those.
  const here = locations.find((l) => l.id === view.loc);
  const used = Object.keys(platforms).filter((k) => products.some((p) => p.listings?.[k]?.pid) && checkedHere(here, k));
  const sessionLoc = sessionLocationId || locations[0]?.id;
  const keyFor = (p, k) => `${p.id}|${k}|${perLocation(platforms[k]) ? view.loc : sessionLoc}`;
  const changedIn = (p) => used.filter((k) => p.listings?.[k]?.pid && !latest[keyFor(p, k)]?.varies && recentChange(latest[keyFor(p, k)]));
  const changed = products.filter((p) => changedIn(p).length);
  const changeCount = products.reduce((n, p) => n + changedIn(p).length, 0);
  if (view.changesOnly && !changed.length) view.changesOnly = false;
  const ordered = view.changesOnly ? changed : [...changed, ...products.filter((p) => !changed.includes(p))];
  const shown = ordered.filter((p) => matchesQuery(p, view.q));
  $('#q-count').replaceChildren(...(view.q ? [h('b', {}, String(shown.length)), ` of ${ordered.length}`] : []));

  grid.replaceChildren(...[
    changeCount ? h('div', { class: 'changes-bar' },
      h('span', {}, h('b', {}, `${changeCount} change${changeCount > 1 ? 's' : ''}`), ` across ${changed.length} product${changed.length > 1 ? 's' : ''} in the last 24 hours, highlighted below.`),
      h('span', { class: 'spacer' }),
      h('button', { class: 'sm ghost', onclick: () => { view.changesOnly = !view.changesOnly; drawPrices(); } }, view.changesOnly ? 'Show all' : 'Show only changes')) : null,
    h('div', { class: 'table-card prices' }, h('div', { class: 'table-scroll' }, h('table', {},
      h('colgroup', {}, h('col', { class: 'c-product' }), used.map(() => h('col', {}))),
      h('thead', {}, h('tr', {}, h('th', {}, 'Product'), used.map((k) => h('th', { title: platforms[k].label }, platformTag(k, SHORT_NAMES[k] || platforms[k].label))))),
      h('tbody', {}, shown.length ? shown.map((p) => h('tr', {},
        h('td', { class: 'product' }, h('div', { class: 'with-thumb' },
          thumb(productImage(p.id, latest), p.name, 44),
          h('div', {},
            h('div', { class: 'name', title: p.name }, highlight(p.name, view.q)),
            p.sku ? h('div', { class: 'sub' }, highlight(p.sku, view.q)) : null,
            p.map ? h('div', { class: 'bench', title: 'Your benchmark (minimum) price. Apps selling below it are flagged.' }, 'Benchmark ', h('b', {}, rupees(p.map))) : null))),
        used.map((k) => priceCell(p, k, latest[keyFor(p, k)]))))
        : h('tr', {}, h('td', { colspan: used.length + 1 }, h('div', { class: 'empty' }, h('b', {}, `No products match "${view.q}"`), 'Try part of the name or the SKU.'))))))),
  ].filter(Boolean));
}

function priceCell(product, key, o) {
  const listing = product.listings?.[key];
  if (!listing?.pid) return h('td', { class: 'cell' }, h('span', { class: 'state' }, '—'));
  const platform = platforms[key];
  if (!o) return h('td', { class: 'cell' }, h('span', { class: 'state' }, 'Waiting for first check'));
  if (!o.ok) return h('td', { class: 'cell', title: ERROR_HINTS[o.error] || o.error || '' }, h('span', { class: 'state err' }, ERROR_LABELS[o.error] || 'Check failed'));
  if (o.discontinued) return h('td', { class: 'cell' }, h('span', { class: 'pill neutral' }, 'Discontinued'));
  const off = o.mrp > o.price ? Math.round((1 - o.price / o.mrp) * 100) : 0;
  const map = product.map ? Number(product.map) : null;
  const below = map && o.price < map;
  const change = o.varies ? null : recentChange(o);
  const cls = ['cell', o.varies ? 'varies' : o.inStock ? '' : 'oos', change ? 'changed' : ''].filter(Boolean).join(' ');
  return h('td', { class: cls, title: o.lastError ? `The latest check failed, so this is the last price we got, ${ago(o.ts)}.\n\n${sourceNote(o)}` : sourceNote(o) },
    h('div', {},
      h('a', { class: 'price', href: productUrl(platform, listing), target: '_blank', rel: 'noopener' }, rupees(o.price)),
      o.mrp > o.price ? h('span', { class: 'mrp' }, rupees(o.mrp)) : null),
    change ? h('div', { class: 'meta' }, changeBadge(change), change.fromPrice != null ? h('span', { class: 'was' }, 'was ', h('s', {}, rupees(change.fromPrice))) : null) : null,
    h('div', { class: 'meta' },
      o.varies ? variesNote(o.varies, platform.label) : null,
      o.varies || o.inStock || change?.stock === 'out' ? null : h('span', { class: 'pill oos' }, o.serviceability === 'not_deliverable' ? 'No delivery here' : 'Out of stock'),
      off && o.inStock ? h('span', { class: 'pill off', title: `${off}% below MRP ${rupees(o.mrp)}` }, `${off}% off`) : null,
      below ? h('span', { class: 'pill map', title: `${rupees(map - o.price)} below your benchmark ${rupees(map)}` }, `${rupees(map - o.price)} below ${rupees(map)}`) : null,
      o.inStock && o.inventory != null && o.inventory <= 10 ? h('span', { class: 'pill map' }, `Only ${o.inventory} left`) : null,
      o.lastError ? h('span', { class: 'pill stale' }, `Not refreshed · ${ago(o.ts)}`) : null));
}

// ---------- availability ----------

function download(name, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-');

// Each place's city: its pincode's district where the store map knows the pincode, else the district of
// the dark store it reads from (any app).
function placeRegions(map) {
  const at = locationStores(map);
  const byLoc = new Map();
  const pinRegion = new Map(map ? map.spots.map((sp) => [sp[2], sp[4]]) : []);
  for (const l of state.config.locations || []) {
    const st = at.get(l.id) || {};
    const app = COVER_APPS.find((a) => st[a] != null);
    const r = pinRegion.get(String(l.pincode)) ?? (map && app ? map.stores[app][st[app]][3] : null);
    if (r == null) { byLoc.set(l.id, map ? { key: 'other', label: 'Other places' } : { key: 'all', label: 'All places' }); continue; }
    const [district, stateName] = map.regions[r];
    byLoc.set(l.id, { key: `r${r}`, label: district || stateName || 'Other places' });
  }
  return { regionOf: (l) => byLoc.get(l.id) || { key: 'other', label: 'Other places' }, at };
}

const avail = { region: null, open: null };

async function availability() {
  await loadState();
  let map = null;
  try { map = await loadDarkMap(); } catch { /* no map: one group for every place */ }
  drawAvailability(map);
}

// Redrawn from the loaded state on every click (city, cell); the page itself reloads it.
function drawAvailability(map) {
  const { products = [], locations = [], sessionLocationId } = state.config || {};
  const { regionOf, at } = placeRegions(map);
  const args = { products, locations, latest: state.latest || {}, platforms, sessionLocationId, regionOf };
  const s = summarize(args);
  const page = $('#page');
  if (!products.length || !locations.length) {
    page.replaceChildren(h('div', { class: 'table-card' }, h('div', { class: 'empty' }, h('b', {}, 'Nothing to show yet'), 'Add products and pincodes, and this shows where each one is in stock.')));
    return;
  }
  if (!s.regions.some((r) => r.key === avail.region)) avail.region = s.regions.slice().sort((a, b) => b.places - a.places)[0]?.key;
  const csvBtn = h('button', { onclick: () => {
    const storeOf = (l, app, o) => {
      if (o?.store) return String(o.store).split('+')[0];
      const ix = at.get(l.id)?.[app];
      return map && ix != null ? map.stores[app][ix][0] : '';
    };
    download(`nazar-prices-${stamp()}.csv`, toCsv(csvRows({ ...args, storeOf })));
  } }, 'Download CSV');
  const tabs = s.regions.length > 1 ? h('div', { class: 'seg' }, s.regions.map((r) => h('button', { class: r.key === avail.region ? 'on' : '', onclick: () => { avail.region = r.key; avail.open = null; drawAvailability(map); } }, `${r.label} · ${r.places}`))) : null;

  const region = avail.region;
  const apps = s.apps.filter((a) => products.some((p) => s.cells.get(`${region}|${p.id}|${a}`)));
  let read = 0, inStock = 0, below = 0, places = s.regions.find((r) => r.key === region)?.places || 0;
  for (const [k, c] of s.cells) if (k.startsWith(`${region}|`)) { read += c.places; inStock += c.inStock; below += c.below.length; }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const tile = (label, value, sub, cls = '') => h('div', { class: `tile ${cls}` }, h('span', {}, label), h('b', {}, value), h('small', {}, sub));

  const rows = [];
  for (const p of products.filter((x) => !x.paused)) {
    const cells = apps.map((a) => {
      const c = s.cells.get(`${region}|${p.id}|${a}`);
      if (!c) return h('td', { class: 'cell' }, h('span', { class: 'state' }, '—'));
      const k = `${p.id}|${a}`;
      if (!c.places) return h('td', { class: 'cell' }, h('span', { class: 'state' }, c.failed.length ? 'Check failed' : 'Waiting for first check'));
      const share = pct(c.inStock, c.places);
      const range = c.min == null ? '' : c.min === c.max ? rupees(c.min) : `${rupees(c.min)} – ${rupees(c.max)}`;
      return h('td', { class: `cell avail ${avail.open === k ? 'open' : ''}`, onclick: () => { avail.open = avail.open === k ? null : k; drawAvailability(map); }, title: 'Click for the places' },
        h('div', { class: 'avail-top' }, h('b', {}, `${c.inStock}/${c.places}`), h('span', {}, 'in stock')),
        h('div', { class: 'bar', role: 'img', 'aria-label': `${share}% in stock` }, h('i', { style: `width:${share}%`, class: share < 50 ? 'low' : share < 90 ? 'mid' : '' })),
        range ? h('div', { class: 'meta' }, h('span', { class: 'range' }, range)) : null,
        c.below.length ? h('div', { class: 'meta' }, h('span', { class: 'pill map' }, `${c.below.length} below ${rupees(p.map)}`)) : null);
    });
    rows.push(h('tr', {}, h('td', { class: 'product' }, h('div', { class: 'with-thumb' }, thumb(productImage(p.id, state.latest || {}), p.name, 40),
      h('div', {}, h('div', { class: 'name', title: p.name }, p.name), p.sku ? h('div', { class: 'sub' }, p.sku) : null))), cells));
    const openApp = avail.open?.startsWith(`${p.id}|`) ? avail.open.slice(p.id.length + 1) : null;
    const c = openApp ? s.cells.get(`${region}|${p.id}|${openApp}`) : null;
    if (c) {
      const list = (title, locs, cls) => (locs.length ? h('div', { class: 'where' }, h('b', { class: cls }, `${title} (${locs.length})`), h('span', {}, locs.map((l) => l.name).join(' · '))) : null);
      rows.push(h('tr', { class: 'detail' }, h('td', { colspan: apps.length + 1 }, h('div', { class: 'stack' },
        h('div', {}, platformTag(openApp, platforms[openApp]?.label || openApp), ` ${p.name}`),
        list('Out of stock', c.out, 'red'), list(`Below ${rupees(p.map)}`, c.below, 'amber'), list("Couldn't check", c.failed, ''), list('Not checked yet', c.waiting, ''),
        !c.out.length && !c.below.length && !c.failed.length ? h('span', { class: 'hint' }, `In stock at every place it was checked${c.min != null ? `, ${c.min === c.max ? `at ${rupees(c.min)}` : `from ${rupees(c.min)} to ${rupees(c.max)}`}` : ''}.`) : null))));
    }
  }

  page.replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'toolbar' }, tabs || h('span', { class: 'hint' }, `${plural(places, 'place')}`), h('span', { class: 'spacer' }), csvBtn),
    h('div', { class: 'tiles' },
      tile('In stock', `${pct(inStock, read)}%`, `${inStock.toLocaleString('en-IN')} of ${read.toLocaleString('en-IN')} readings`, pct(inStock, read) < 80 ? 'warn' : ''),
      tile('Out of stock', (read - inStock).toLocaleString('en-IN'), 'product, app and place', read - inStock ? 'bad' : ''),
      tile('Below benchmark', below.toLocaleString('en-IN'), 'selling under your price', below ? 'warn' : ''),
      tile('Places', places.toLocaleString('en-IN'), map ? 'pincodes and store spots' : 'pincodes')),
    h('div', { class: 'table-card prices' }, h('div', { class: 'table-scroll' }, h('table', {},
      h('colgroup', {}, h('col', { class: 'c-product' }), apps.map(() => h('col', {}))),
      h('thead', {}, h('tr', {}, h('th', {}, 'Product'), apps.map((k) => h('th', { title: platforms[k]?.label }, platformTag(k, SHORT_NAMES[k] || platforms[k]?.label || k))))),
      h('tbody', {}, rows))))));
}

// ---------- changes ----------

const chg = { app: '', type: '', place: '', q: '', open: null };
const CHANGE_TYPES = [['', 'All changes'], ['price_change', 'Price changes'], ['out_of_stock', 'Out of stock'], ['back_in_stock', 'Back in stock'], ['below_map', 'Below benchmark']];

async function changes() {
  const [{ events }] = await Promise.all([api('GET', '/v1/events?limit=500'), state ? null : loadState()]);
  const all = uniqueEvents(events);
  const { products = [], locations = [] } = state.config || {};
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const appsSeen = [...new Set(all.map((e) => e.platform))].filter((k) => platforms[k]);
  const spotsExist = locations.some((l) => Array.isArray(l.apps));
  // A filter left on an app or place that's gone would hide everything with nothing selected.
  if (chg.place && !(chg.place === 'own' ? spotsExist : locations.some((l) => l.id === chg.place))) chg.place = '';
  if (chg.app && !appsSeen.includes(chg.app)) chg.app = '';
  const sel = (key, options) => h('select', { onchange: (e) => { chg[key] = e.target.value; chg.open = null; drawChanges(); } }, options.map(([v, label]) => h('option', { value: v, selected: chg[key] === v }, label)));
  const find = searchBox('cq', 'Search products');
  $('#page').replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'toolbar' },
      find,
      sel('app', [['', 'All apps'], ...appsSeen.map((k) => [k, platforms[k].label])]),
      sel('type', CHANGE_TYPES),
      locations.length > 1 ? sel('place', [['', 'All places'], ...(spotsExist ? [['own', 'Your pincodes only']] : []), ...locations.map((l) => [l.id, l.name])]) : null,
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => download(`nazar-changes-${stamp()}.csv`, toCsv(eventRows(filterEvents(all, chg, locations), platforms))) }, 'Download CSV')),
    h('div', { id: 'chg-list' })));
  $('#cq').value = chg.q;
  wireSearch($('#cq'), () => { chg.q = $('#cq').value; drawChanges(); });

  function drawChanges() {
    const list = groupEvents(filterEvents(all, chg, locations));
    $('#cq-count')?.replaceChildren(...(chg.q ? [h('b', {}, String(list.length)), ' changes'] : []));
    const dayOf = (ts) => new Date(ts).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
    const groups = [];
    for (const e of list) {
      const d = dayOf(e.ts);
      if (groups[groups.length - 1]?.day !== d) groups.push({ day: d, items: [] });
      groups[groups.length - 1].items.push(e);
    }
    $('#chg-list').replaceChildren(list.length
      ? h('div', {}, groups.flatMap((g) => [
        h('div', { class: 'day-head' }, g.day),
        h('div', { class: 'table-card' }, g.items.map((e) => {
          const platform = platforms[e.platform];
          const listing = byId[e.productId]?.listings?.[e.platform];
          const url = platform && listing ? productUrl(platform, listing) : null;
          const text = describeEvent(e, platform?.label || e.platform).replace(/^.*?: /, '');
          const many = e.places.length > 1;
          const k = `${e.ts}|${e.productId}|${e.platform}|${e.type}`;
          const isOpen = chg.open === k;
          return h('div', { class: 'ev' },
            h('span', { class: 'when' }, new Date(e.ts).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })),
            platformTag(e.platform, platform?.label || e.platform),
            h('div', { class: 'what' },
              url ? h('a', { href: url, target: '_blank', rel: 'noopener' }, e.productName, ' ↗') : h('b', {}, e.productName),
              h('div', { class: 'detail' }, text,
                many ? [' · ', h('button', { class: 'linkish', onclick: () => { chg.open = isOpen ? null : k; drawChanges(); } }, `at ${e.places.length} places`)] : e.locationName ? ` · ${e.locationName}` : ''),
              many && isOpen ? h('div', { class: 'detail places' }, e.places.map((p) => p.locationName).join(' · ')) : null));
        }))]))
      : h('div', { class: 'table-card' }, h('div', { class: 'empty' }, all.length ? [h('b', {}, 'No changes match'), 'Try another app, kind of change or place.'] : [h('b', {}, 'No changes yet'), 'Price changes, stock-outs and restocks show up here.'])));
  }
  drawChanges();
}

// ---------- price history ----------

// Readings come from the relay. One request per product (the trend chart) or per day (every
// product's prices on that day), shared by every app's line.
const histCache = new Map();
function relaySeries(productId, platform, locationId, since, until) {
  const day = until - since <= 2 * 86400000 + GAP_MS;
  const k = day ? `day|${locationId}|${since}|${Math.floor(until / 60000)}` : `p|${productId}|${locationId}|${since}`;
  if (!histCache.has(k)) {
    const q = new URLSearchParams({ since, until, location: locationId || '', ...(day ? {} : { product: productId }) });
    histCache.set(k, api('GET', `/v1/history?${q}`).then((r) => r.rows).catch((e) => { histCache.delete(k); throw e; }));
    if (histCache.size > 40) histCache.delete(histCache.keys().next().value);
  }
  return histCache.get(k).then((rows) => rows.filter((o) => o.productId === productId && o.platform === platform));
}

async function history() {
  if (!state) await loadState();
  $('#page').replaceChildren(h('div', { id: 'history-root', class: 'stack' }));
  const { products = [], locations = [] } = state.config || {};
  await renderHistory(platforms, { products, locations, getSeries: relaySeries });
}

// ---------- products ----------

async function saveConfig(change) {
  // Apply the change to the newest list, so an edit made elsewhere a moment ago isn't lost.
  const fresh = await loadState();
  const cfg = { products: [], locations: [], ...fresh.config };
  change(cfg);
  await api('PUT', '/v1/config', { products: cfg.products, locations: cfg.locations, sessionLocationId: cfg.sessionLocationId ?? null, teamSettings: cfg.teamSettings });
  await loadState();
}

async function products() {
  await loadState();
  const page = $('#page');
  page.replaceChildren(
    h('div', { class: 'toolbar' },
      h('div', { id: 'pfind' }),
      h('button', { class: 'primary', onclick: () => editProduct(null) }, '+ Add product')),
    h('div', { id: 'pform' }),
    h('div', { id: 'plist' }));
  $('#pfind').replaceChildren(searchBox('pq', 'Search products or SKU'));
  $('#pq').value = view.pq;
  wireSearch($('#pq'), () => { view.pq = $('#pq').value; drawProducts(); });
  drawProducts();
}

function drawProducts() {
  const list = state.config?.products || [];
  const latest = state.latest || {};
  const { locations = [], sessionLocationId } = state.config || {};
  const loc = sessionLocationId || locations[0]?.id;
  const shown = list.filter((p) => matchesQuery(p, view.pq));
  $('#pq-count').replaceChildren(...(view.pq ? [h('b', {}, String(shown.length)), ` of ${list.length}`] : [`${list.length} product${list.length === 1 ? '' : 's'}`]));
  $('#plist').replaceChildren(h('div', { class: 'table-card' }, shown.length ? shown.map((p) => h('div', { class: 'prod-row' },
    h('div', { class: 'with-thumb' }, thumb(productImage(p.id, latest), p.name, 40), h('div', {},
      h('div', { class: 'prod-name' }, highlight(p.name, view.pq)),
      h('div', { class: 'prod-sub' }, [p.sku && highlight(p.sku, view.pq), p.map && `Benchmark ${rupees(p.map)}`].filter(Boolean).flatMap((x, i) => (i ? [' · ', x] : [x]))))),
    h('div', { class: 'chips' }, Object.entries(p.listings || {}).filter(([k, l]) => platforms[k] && l?.pid).map(([k, l]) => {
      const o = latest[`${p.id}|${k}|${loc}`];
      return h('span', { class: 'chip', title: o ? sourceNote(o) : '' },
        platformTag(k, h('a', { href: productUrl(platforms[k], l), target: '_blank', rel: 'noopener' }, platforms[k].label)),
        !o ? h('span', { class: 'val none' }, '—') : o.ok ? h('span', { class: 'val' }, rupees(o.price), o.inStock === false ? h('span', { class: 'pill oos sm' }, 'OOS') : null) : h('span', { class: 'val err' }, 'Error'));
    })),
    h('div', { class: 'actions' },
      h('button', { class: 'sm', onclick: () => editProduct(p) }, 'Edit'),
      h('button', { class: 'sm ghost', onclick: () => deleteProduct(p) }, 'Delete'))))
    : h('div', { class: 'empty' }, list.length ? h('b', {}, `No products match "${view.pq}"`) : [h('b', {}, 'No products yet'), 'Click "Add product" and paste a link from any app.'])));
}

async function deleteProduct(p) {
  if (!confirm(`Stop tracking "${p.name}"? Its price history is kept.`)) return;
  await saveConfig((cfg) => { cfg.products = cfg.products.filter((x) => x.id !== p.id); });
  drawProducts();
}

function editProduct(p) {
  const listings = structuredClone(p?.listings || {});
  const apps = Object.entries(platforms).filter(([k]) => k !== 'shopify' || listings.shopify);
  const rows = h('div', { class: 'listing-rows' });
  const msg = h('div', { class: 'err-msg' });

  const drawRows = () => rows.replaceChildren(...apps.map(([k, pf]) => {
    const l = listings[k] || {};
    const extras = (pf.listingFields || []).map((f) => h('input', { placeholder: f, value: l[f] || '', oninput: (e) => { listings[k] = { ...listings[k], [f]: e.target.value.trim() }; } }));
    const url = l.pid ? productUrl(pf, l) : null;
    return h('div', { class: `listing-row ${l.pid ? 'filled' : ''}` },
      platformTag(k, pf.label),
      h('div', { class: 'extras' },
        h('input', { placeholder: `${pf.label} product ID`, value: l.pid || '', style: 'flex:1;width:auto', oninput: (e) => { const v = e.target.value.trim(); if (v) listings[k] = { ...listings[k], pid: v }; else delete listings[k]; } }),
        extras),
      url ? h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open ↗') : h('span'));
  }));

  const paste = h('input', { placeholder: 'Paste a product link from any app (Blinkit, Zepto, Amazon, …)', onpaste: (e) => setTimeout(() => usePaste(e.target)), onchange: (e) => usePaste(e.target) });
  function usePaste(input) {
    const links = input.value.split(/\s+/).filter(Boolean);
    const found = [];
    for (const link of links) {
      const hit = detectListing(link, platforms);
      if (hit) { listings[hit.platform] = hit.listing; found.push(platforms[hit.platform].label); }
    }
    msg.textContent = '';
    if (found.length) { input.value = ''; msg.className = 'ok-msg'; msg.textContent = `Added ${found.join(', ')}.`; drawRows(); }
    else if (links.length) { msg.className = 'err-msg'; msg.textContent = "That link isn't from an app Nazar knows. Paste the product page's address."; }
  }

  const name = h('input', { value: p?.name || '', placeholder: 'e.g. Rice Face Wash 100 ml', required: true });
  const sku = h('input', { value: p?.sku || '', placeholder: 'Optional' });
  const map = h('input', { type: 'number', min: 0, step: '0.01', value: p?.map ?? '', placeholder: 'Optional' });
  const save = h('button', { class: 'primary', onclick: async () => {
    if (!name.value.trim()) { msg.className = 'err-msg'; msg.textContent = 'Give the product a name.'; return; }
    for (const k of Object.keys(listings)) if (!listings[k]?.pid) delete listings[k];
    if (!Object.keys(listings).length) { msg.className = 'err-msg'; msg.textContent = 'Add at least one app: paste a link or type its product ID.'; return; }
    save.disabled = true;
    const product = { ...(p || {}), id: p?.id || newId('p'), name: name.value.trim(), sku: sku.value.trim(), map: Number(map.value) || null, listings };
    try {
      await saveConfig((cfg) => {
        const i = cfg.products.findIndex((x) => x.id === product.id);
        if (i >= 0) cfg.products[i] = product; else cfg.products.push(product);
      });
      $('#pform').replaceChildren();
      drawProducts();
    } catch (e) { msg.className = 'err-msg'; msg.textContent = say(e); save.disabled = false; }
  } }, p ? 'Save changes' : 'Add product');

  drawRows();
  $('#pform').replaceChildren(h('div', { class: 'card stack', style: 'margin-bottom:16px' },
    h('div', { class: 'card-head' }, h('h2', {}, p ? `Edit ${p.name}` : 'Add a product'), h('span', { class: 'hint' }, 'The checking laptop picks up changes within a minute.')),
    h('div', { class: 'form-grid' },
      h('label', {}, 'Name', name), h('label', {}, 'SKU', sku), h('label', {}, 'Benchmark price (₹)', map)),
    h('div', { class: 'paste' }, h('span', {}, 'Paste link'), paste),
    rows,
    msg,
    h('div', { class: 'actions' }, h('button', { class: 'ghost', onclick: () => $('#pform').replaceChildren() }, 'Cancel'), save)));
  name.focus();
  $('#pform').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- pincodes and dark-store coverage ----------

// The dark-store map (every Blinkit, Zepto and Instamart store in India), loaded once when needed.
let darkMap = null;
const loadDarkMap = () => (darkMap ||= api('GET', '/v1/darkstores').catch((e) => { darkMap = null; if (e.code === 'no_store_map' || e.code === 'not_found') return null; throw e; }));
const COVER_LABEL = { blinkit: 'Blinkit', zepto: 'Zepto', instamart: 'Instamart' };
// Coverage spots are checked only on their own app, which Nazar does from this version on.
const SPOTS_FROM = '1.6.23';
const newerOrSame = (v, min) => { const a = String(v || '0').split('.').map(Number), b = min.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; } return true; };
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

async function pincodes() {
  await loadState();
  const page = $('#page');
  page.replaceChildren(h('div', { class: 'stack' }, h('div', { id: 'pin-add' }), h('div', { id: 'pin-cover' }), h('div', { id: 'pin-list' })));
  drawPinAdd();
  let map = null;
  try { map = await loadDarkMap(); } catch { /* shown below as "map not available" */ }
  drawPinList(map);
  drawCover(map);
}

function drawPinAdd() {
  const { locations = [] } = state.config;
  const pin = h('input', { placeholder: '6-digit pincode', inputmode: 'numeric', maxlength: 6, style: 'max-width:200px' });
  const msg = h('div', { class: 'err-msg' });
  const add = h('button', { class: 'primary', onclick: async () => {
    msg.textContent = '';
    add.disabled = true;
    try {
      const g = await geocodePincode(pin.value.trim());
      if (locations.some((l) => l.pincode === g.pincode && !Array.isArray(l.apps))) throw new Error(`${g.pincode} is already in your list.`);
      await saveConfig((cfg) => { cfg.locations.push({ id: newId('l'), name: `${g.area} · ${g.pincode}`, pincode: g.pincode, latitude: g.latitude, longitude: g.longitude, storeIds: {} }); });
      pincodes();
    } catch (e) { msg.textContent = e instanceof ApiError ? say(e) : e.message; add.disabled = false; }
  } }, 'Add pincode');
  const perPin = Object.values(platforms).filter((p) => perLocation(p)).map((p) => p.label).join(', ');
  $('#pin-add').replaceChildren(h('div', { class: 'card stack' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Pincodes'), h('span', { class: 'hint' }, `${perPin} are checked at every pincode here. Other apps use the delivery address set on the checker.`)),
    h('div', { class: 'row' }, pin, add), msg));
}

// Which store each location reads from, per app (readings first, then the map).
function locationStores(map) {
  const seen = seenStores(state.latest, state.runState);
  const out = new Map();
  for (const l of state.config.locations || []) out.set(l.id, map ? storesAt(map, l, seen[l.id]) : {});
  return out;
}

function drawPinList(map) {
  const { locations = [] } = state.config;
  const at = locationStores(map);
  // Two locations reading from the same store on an app: the second one's readings are copies.
  const firstAt = {};
  const spots = locations.filter((l) => Array.isArray(l.apps));
  const rows = locations.map((l) => {
    const st = at.get(l.id) || {};
    const bits = COVER_APPS.filter((a) => checkedHere(l, a) && st[a] != null).map((a) => {
      const k = `${a}|${st[a]}`;
      const twin = firstAt[k];
      firstAt[k] ||= l;
      return h('span', { class: 'store-tag', title: twin ? `Same ${COVER_LABEL[a]} store as ${twin.name}: its prices here are copied from there, with no extra request.` : `${COVER_LABEL[a]} delivers here from its store in ${storeName(map, a, st[a])}.` },
        h('b', {}, COVER_LABEL[a]), ` ${storeName(map, a, st[a])}`, twin ? ' (same store)' : '');
    });
    return h('div', { class: 'member' },
      h('div', { class: 'who' },
        h('b', {}, l.name, Array.isArray(l.apps) ? h('span', { class: 'pill neutral sm', style: 'margin-left:8px', title: 'A coverage spot: checked only on these apps.' }, l.apps.map((a) => COVER_LABEL[a] || platforms[a]?.label || a).join(', ')) : null),
        bits.length ? h('span', { class: 'store-tags' }, bits) : h('span', {}, map ? 'Dark store not known yet: it shows after the next check.' : `${l.latitude}, ${l.longitude}`)),
      h('button', { class: 'sm ghost', onclick: async () => {
        if (!confirm(`Stop checking prices at ${l.name}?`)) return;
        await saveConfig((cfg) => { cfg.locations = cfg.locations.filter((x) => x.id !== l.id); });
        pincodes();
      } }, 'Remove'));
  });
  $('#pin-list').replaceChildren(h('div', { class: 'table-card' },
    spots.length ? h('div', { class: 'member' },
      h('div', { class: 'who' }, h('span', {}, `${plural(locations.length, 'place')}, ${plural(spots.length, 'coverage spot')}.`)),
      h('button', { class: 'sm ghost', onclick: async () => {
        if (!confirm(`Remove all ${spots.length} coverage spots? Pincodes you added yourself stay. Their price history is kept.`)) return;
        await saveConfig((cfg) => { cfg.locations = cfg.locations.filter((x) => !Array.isArray(x.apps)); });
        pincodes();
      } }, 'Remove all coverage spots')) : null,
    locations.length ? rows : h('div', { class: 'empty' }, h('b', {}, 'No pincodes yet'), 'Add the pincodes where you want prices checked, or cover a whole city below.')));
}

const cover = { region: null, apps: [...COVER_APPS], fit: true };

function drawCover(map) {
  const box = $('#pin-cover');
  if (!map) {
    box.replaceChildren(h('div', { class: 'card stack' }, h('div', { class: 'card-head' }, h('h2', {}, 'Cover a city'), h('span', { class: 'hint' }, "The dark-store map isn't on this server yet."))));
    return;
  }
  const regions = regionList(map);
  const { products = [], locations = [], teamSettings = {} } = state.config;
  const at = locationStores(map);
  const storesOf = (l) => at.get(l.id);
  const settings = { intervalMinutes: 30, ...teamSettings };
  const interval = Number(settings.intervalMinutes) || 30;

  // Your coverage now: per district your locations reach, how many of its stores they read from.
  const mine = {};
  for (const l of locations) {
    const st = at.get(l.id) || {};
    for (const a of COVER_APPS) {
      if (st[a] == null || !checkedHere(l, a)) continue;
      const r = map.stores[a][st[a]][3];
      ((mine[r] ||= Object.fromEntries(COVER_APPS.map((x) => [x, new Set()])))[a]).add(st[a]);
    }
  }
  const byIx = Object.fromEntries(regions.map((r) => [r.i, r]));
  const now = Object.entries(mine).filter(([r]) => byIx[r]).map(([r, sets]) => h('div', { class: 'cover-now' },
    h('b', {}, byIx[r].label),
    COVER_APPS.map((a) => h('span', {}, `${COVER_LABEL[a]} ${sets[a].size} of ${byIx[r].counts[a]}`)),
    h('button', { class: 'sm ghost', onclick: () => { cover.region = Number(r); drawCover(map); } }, 'Plan')));

  const list = h('datalist', { id: 'regions' }, regions.map((r) => h('option', { value: r.label })));
  const find = h('input', { list: 'regions', placeholder: 'City or district, e.g. Bengaluru, Mumbai, Gurugram', value: cover.region != null ? byIx[cover.region]?.label || '' : '', style: 'flex:1;min-width:220px' });
  const pick = () => {
    const hit = regions.find((r) => r.label.toLowerCase() === find.value.trim().toLowerCase()) || (find.value.trim() ? findRegions(regions, find.value)[0] : null);
    cover.region = hit ? hit.i : null;
    drawCover(map);
  };
  find.addEventListener('change', pick);
  find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pick(); } });
  const appBoxes = COVER_APPS.map((a) => h('label', {}, h('input', { type: 'checkbox', checked: cover.apps.includes(a), onchange: (e) => { cover.apps = e.target.checked ? [...cover.apps, a].filter((x, i, l) => l.indexOf(x) === i) : cover.apps.filter((x) => x !== a); drawCover(map); } }), COVER_LABEL[a]));
  const modes = [[true, `Fit in each check (every ${interval} min)`], [false, 'Every store']].map(([v, label]) => h('label', {}, h('input', { type: 'radio', name: 'fit', checked: cover.fit === v, onchange: () => { cover.fit = v; drawCover(map); } }), label));

  let result = null;
  const region = cover.region != null ? byIx[cover.region] : null;
  if (region && cover.apps.length) {
    const apps = cover.apps.filter((a) => region.counts[a] > 0);
    const plan = planRegion(map, { region: region.i, apps, fit: cover.fit, products, locations, storesOf, platforms, settings });
    const add = spotLocations(map, plan, locations, newId);
    const slow = apps.filter((a) => plan.perApp[a].minutes > interval);
    const version = state.runState?.version;
    const ready = newerOrSame(version, SPOTS_FROM);
    const noProducts = apps.filter((a) => !plan.perApp[a].products);
    const btn = h('button', { class: 'primary', disabled: !add.length || !ready || slow.length > 0, onclick: async () => {
      btn.disabled = true;
      try {
        await saveConfig((cfg) => { cfg.locations.push(...add); });
        pincodes();
      } catch (e) { btn.disabled = false; alert(say(e)); }
    } }, add.length ? `Add ${plural(add.length, 'spot')}` : 'Nothing to add');
    result = h('div', { class: 'stack' },
      h('div', { class: 'table-card' }, h('table', { class: 'cover-table' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Stores'), h('th', {}, 'You cover'), h('th', {}, 'Adding'), h('th', { title: 'About how long each check will take on this app, with your products.' }, 'Check time'))),
        h('tbody', {}, apps.map((a) => {
          const p = plan.perApp[a];
          return h('tr', {},
            h('td', {}, platformTag(a, COVER_LABEL[a])),
            h('td', {}, String(p.total)),
            h('td', {}, `${p.covered} (${Math.round((p.covered / p.total) * 100)}%)`),
            h('td', {}, String(p.adding)),
            h('td', { class: p.minutes > interval ? 'slow' : '' }, p.products ? `about ${p.minutes} min` : '—'));
        })))),
      slow.length ? h('div', { class: 'banner warn' }, `${slow.map((a) => COVER_LABEL[a]).join(' and ')} would take longer than your ${interval}-minute interval, so checks would be cut short. Choose "Fit in each check", check less often (Team page), or add fewer apps.`) : null,
      noProducts.length ? h('p', { class: 'hint' }, `None of your products are on ${noProducts.map((a) => COVER_LABEL[a]).join(' or ')} yet, so those spots cost nothing until you add some.`) : null,
      cover.fit && apps.some((a) => plan.perApp[a].adding < plan.perApp[a].total - plan.perApp[a].covered)
        ? h('p', { class: 'hint' }, 'Not every store fits in one check, so these are spread across the city: each one as far as possible from the stores already covered.') : null,
      Object.keys(plan.missing).length ? h('p', { class: 'hint' }, `${Object.values(plan.missing).flat().length} stores had no spot to check them from.`) : null,
      add.length ? h('details', { class: 'spot-list' }, h('summary', {}, `The ${plural(add.length, 'spot')} to add`),
        h('ul', {}, add.map((l) => h('li', {}, h('b', {}, l.name), ` · ${l.apps.map((a) => COVER_LABEL[a]).join(', ')}`)))) : null,
      !ready ? h('div', { class: 'banner warn' }, `The checker runs Nazar ${version || 'an older version'}. Coverage spots need ${SPOTS_FROM} or newer, which checks each spot only on its own app. It updates itself within the hour.`) : null,
      h('div', { class: 'actions' }, h('span', { class: 'hint' }, 'Each spot is checked only on the app(s) it covers. Remove them any time.'), btn));
  }

  box.replaceChildren(h('div', { class: 'card stack' },
    h('div', { class: 'card-head' }, h('h2', {}, 'Cover a city'), h('span', { class: 'hint' },
      `Nazar has mapped every dark store in India: ${map.apps.map((a) => `${map.stores[a].length.toLocaleString('en-IN')} ${COVER_LABEL[a]}`).join(', ')}. Pick a city to see how many of its stores you check, and add a spot for each one you don't.`)),
    now.length ? h('div', { class: 'stack cover-mine' }, h('div', { class: 'field-label' }, 'Your coverage now'), now) : null,
    h('div', { class: 'row' }, find, list),
    h('div', { class: 'check-row' }, appBoxes, h('span', { class: 'spacer' }), modes),
    region ? null : h('p', { class: 'hint' }, `Biggest: ${regions.slice(0, 6).map((r) => r.district).join(', ')}.`),
    result));
}

// ---------- team ----------

async function team() {
  const [{ members }] = await Promise.all([api('GET', '/v1/members'), loadState()]);
  const admin = me.user.role === 'admin';
  const linkBox = h('div');
  const s = { intervalMinutes: 10, priceAlertPct: 0, notifyStock: true, enabledPlatforms: null, ...(state.config.teamSettings || {}) };
  const enabled = new Set(s.enabledPlatforms || Object.keys(platforms));
  const interval = h('select', {}, [5, 10, 15, 20, 30, 60].map((m) => h('option', { value: m, selected: Number(s.intervalMinutes) === m }, `Every ${m} minutes`)));
  const pct = h('input', { type: 'number', min: 0, step: '0.5', value: s.priceAlertPct ?? 0 });
  const stock = h('input', { type: 'checkbox', checked: s.notifyStock !== false });
  const appBoxes = Object.entries(platforms).map(([k, p]) => h('label', {}, h('input', { type: 'checkbox', value: k, checked: enabled.has(k) }), p.label));
  const smsg = h('span', { class: 'ok-msg' });

  $('#page').replaceChildren(h('div', { class: 'stack' },
    h('div', { class: 'card stack' },
      h('div', { class: 'card-head' }, h('h2', {}, 'People'), h('span', { class: 'hint' }, 'Everyone here sees the same prices and can edit products and pincodes.')),
      h('div', { class: 'table-card' }, members.map((m) => h('div', { class: 'member' },
        h('div', { class: 'who' }, h('b', {}, m.name || m.email, m.id === me.user.id ? ' (you)' : ''), h('span', {}, `${m.email} · ${m.role === 'admin' ? 'Admin' : 'Member'}`)),
        admin && m.id !== me.user.id ? h('button', { class: 'sm ghost', onclick: async () => {
          if (!confirm(`Remove ${m.name || m.email} from the team? They'll be signed out.`)) return;
          await api('POST', '/v1/members/remove', { id: m.id });
          team();
        } }, 'Remove') : null))),
      admin ? h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
        const { invite } = await api('POST', '/v1/invites');
        const url = `${location.origin}/app#/join/${invite}`;
        const input = h('input', { value: url, readonly: true, onclick: (e) => e.target.select() });
        linkBox.replaceChildren(h('div', { class: 'stack' },
          h('div', { class: 'invite-link' }, input, h('button', { onclick: async (e) => { await navigator.clipboard.writeText(url); e.target.textContent = 'Copied'; } }, 'Copy')),
          h('p', { class: 'hint' }, 'Send this link to one person. It works once, for 7 days.')));
      } }, 'Invite someone')) : h('p', { class: 'hint' }, 'Ask a team admin to invite people.'),
      linkBox),
    h('div', { class: 'card stack' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Checking and alerts'), h('span', { class: 'hint' }, 'Shared by the whole team. The checking laptop applies changes within a minute.')),
      h('div', { class: 'settings-grid' },
        h('label', {}, 'How often to check', interval),
        h('label', {}, 'Alert when a price moves by at least (%)', pct),
        h('label', { class: 'check-row', style: 'align-self:end' }, h('label', {}, stock, 'Alert on out of stock and restock'))),
      h('div', { class: 'field-label' }, 'Apps to check', h('div', { class: 'check-row' }, appBoxes)),
      h('div', { class: 'actions' }, smsg, h('button', { class: 'primary', onclick: async (e) => {
        e.target.disabled = true;
        const picked = appBoxes.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
        const next = { intervalMinutes: Number(interval.value), priceAlertPct: Number(pct.value) || 0, notifyStock: stock.checked, enabledPlatforms: picked.length === Object.keys(platforms).length ? null : picked };
        try {
          await saveConfig((cfg) => { cfg.teamSettings = { ...(cfg.teamSettings || {}), ...next }; });
          smsg.textContent = 'Saved.';
        } catch (err) { smsg.className = 'err-msg'; smsg.textContent = say(err); }
        e.target.disabled = false;
      } }, 'Save')))));
}

// ---------- account ----------

function account() {
  const msg = h('div', { class: 'err-msg' });
  const form = submitter(h('form', { class: 'stack' },
    h('label', { class: 'field-label' }, 'Current password', h('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })),
    h('label', { class: 'field-label' }, 'New password (at least 10 characters)', h('input', { name: 'next', type: 'password', autocomplete: 'new-password', minlength: 10, required: true })),
    msg,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, 'Change password'))), async (d) => {
    await api('POST', '/v1/auth/password', d);
    form.reset();
    msg.className = 'ok-msg';
    msg.textContent = 'Password changed. Other devices have been signed out.';
  });
  $('#page').replaceChildren(h('div', { class: 'stack', style: 'max-width:520px' },
    h('div', { class: 'card stack' },
      h('h2', {}, me.user.name || 'Your account'),
      h('p', { class: 'muted' }, `${me.user.email} · ${me.user.role === 'admin' ? 'Admin' : 'Member'} of ${me.team.name}`),
      h('div', {}, h('button', { onclick: async () => { await api('POST', '/v1/auth/logout').catch(() => {}); me = null; state = null; go('#/login'); } }, 'Sign out'))),
    h('div', { class: 'card stack' }, h('h2', {}, 'Change password'), form)));
}

route();
