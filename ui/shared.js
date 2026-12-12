import { withDerived } from '../src/engine/template.js';
export const send = (type, payload = {}) => chrome.runtime.sendMessage({ type, ...payload });

export const $ = (sel, root = document) => root.querySelector(sel);

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const PLATFORM_COLORS = {
  blinkit: '#f8cb46',
  zepto: '#6b2bd9',
  instamart: '#fc8019',
  flipkartMinutes: '#ffc200',
  amazonNow: '#ff9900',
  bigbasket: '#84c225',
  jiomart: '#0078ad',
  dmart: '#00a651',
  amazon: '#232f3e',
  flipkart: '#2874f0',
  myntra: '#ff3f6c',
  shopify: '#5e8e3e',
};

export function platformTag(key, label, ...extra) {
  return h('span', { class: 'pf' }, h('span', { class: 'pf-dot', style: `background:${PLATFORM_COLORS[key] || '#9aa0a6'}` }), label, ...extra);
}

// First product image any platform has returned for this product.
export function productImage(productId, latest) {
  for (const o of Object.values(latest)) if (o.productId === productId && o.image) return o.image;
  return null;
}

export function thumb(src, name, size = 44) {
  const initials = (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const box = h('div', { class: 'thumb', style: `width:${size}px;height:${size}px` });
  const fallback = () => box.replaceChildren(h('span', {}, initials));
  if (!src) fallback();
  else box.append(h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: fallback }));
  return box;
}

export const rupees = (n) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

export function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ts).toLocaleString();
}

export function inMins(ts) {
  if (!ts) return '—';
  const m = Math.round((ts - Date.now()) / 60000);
  return m <= 0 ? 'any moment' : `in ${m} min`;
}

// Paste a product URL from any supported app -> { platform, listing }.
export function detectListing(url, platforms) {
  const hits = [];
  for (const [key, p] of Object.entries(platforms)) {
    for (const pattern of p.urlPatterns || []) {
      const m = url.match(new RegExp(pattern));
      if (m?.groups?.pid) { hits.push({ platform: key, listing: { ...m.groups }, hint: p.detectHint }); break; }
    }
  }
  // Same link shape on two apps (Amazon vs Amazon Now, Flipkart vs Minutes):
  // the app with a matching hint wins, otherwise the plain one.
  const pick = hits.find((x) => x.hint && new RegExp(x.hint, 'i').test(url)) || hits.find((x) => !x.hint) || hits[0];
  return pick ? { platform: pick.platform, listing: pick.listing } : null;
}

export function productUrl(platform, listing) {
  if (!platform?.productUrl) return null;
  const vars = withDerived(platform, listing);
  // Path-like values (Flipkart's /slug/p/itm…) go in as-is; IDs are encoded.
  return platform.productUrl.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    const v = String(vars[k] ?? '');
    return v.startsWith('/') ? v : encodeURIComponent(v);
  });
}

export const ERROR_HINTS = {
  skipped_after_failures: 'Skipped in this run after several failures in a row on this app. It will try again on the next run.',
  timed_out: "This app was still busy when the check hit its time limit, so this product wasn't checked this time. It will try again on the next run.",
  needs_site_access: "Chrome hasn't allowed the tracker to read this store's site yet. Open Settings → Products and click \"Allow access\".",
  instamart_unresolved: 'Instamart has no product page for this ID at your location. Either the product is not listed near you, or this is a product ID rather than the variant ID. Open the product in the Instamart app/site, copy its instamart.in/p/… link, and paste it in Edit.',
  no_location: 'This platform prices by lat/long. Add a location in Settings → Locations first.',
  not_serviceable: "This app doesn't deliver to this pincode right now.",
  wrong_location: "The site answered for a different pincode than this one, so the reading was left out. It's usually fine on the next check.",
  location_failed: "Couldn't switch this app to this pincode. Check the app is open and logged in on the server, then it retries on the next check.",
  delivery_check_failed: "Couldn't check whether this app delivers to this pincode. It retries on the next check.",
  blocked_or_logged_out: 'Blocked or logged out. Open the site in this browser, log in / set location, then retry.',
  missing_storeId: 'Needs the Instamart store ID for this location (Locations tab).',
  missing_latitude_longitude: 'Location needs latitude and longitude.',
  missing_pincode: 'Location needs a pincode.',
  root_not_found: 'Response shape changed or product not served at this location.',
  price_missing: 'Price not found in response; the parse paths may need updating.',
  extract_no_match: 'Page did not contain the expected product data.',
  http_429: 'Rate limited. Increase the delay between requests.',
};

// "▼ ₹50 · was ₹749" / "Back in stock" badge for a recent change, or null.
export function changeBadge(change, { short = false } = {}) {
  if (!change) return null;
  const parts = [];
  if (change.fromPrice != null) {
    const diff = change.toPrice - change.fromPrice;
    const raw = (Math.abs(diff) / change.fromPrice) * 100;
    const pct = raw < 1 ? raw.toFixed(1) : Math.round(raw);
    parts.push(h('span', { class: `chg ${diff < 0 ? 'down' : 'up'}`, title: `Was ${rupees(change.fromPrice)} · changed ${ago(change.at)}` },
      `${diff < 0 ? '▼' : '▲'} ${rupees(Math.abs(diff))}${short ? '' : ` (${pct}%)`}`));
  }
  if (change.stock) {
    parts.push(h('span', { class: `chg ${change.stock === 'back' ? 'back' : 'out'}`, title: `Changed ${ago(change.at)}` },
      change.stock === 'back' ? (short ? 'Restocked' : 'Back in stock') : short ? 'Now OOS' : 'Went out of stock'));
  }
  return parts;
}

// "Varies ₹1,289–₹1,291 · stock varies" for a listing that keeps switching between stores.
export function variesNote(v, platformLabel = 'The app') {
  if (!v) return null;
  const priceTxt = v.minPrice === v.maxPrice ? rupees(v.minPrice) : `${rupees(v.minPrice)}–${rupees(v.maxPrice)}`;
  const stockMixed = v.inStockChecks > 0 && v.inStockChecks < v.checks;
  const title = `${platformLabel} keeps switching between nearby stores for this address. ` +
    `Over the last 3 hours: ${priceTxt}, in stock on ${v.inStockChecks} of ${v.checks} checks. ` +
    'Alerts for this product are paused until it settles.';
  return h('span', { class: 'pill varies', title }, `Varies ${priceTxt}${stockMixed ? ' · stock varies' : ''}`);
}

// A run's progress counts only while its heartbeat is fresh; otherwise the run died mid-way.
export const liveProgress = (rp) => (rp && Date.now() - (rp.at || 0) < 2 * 60 * 1000 ? rp : null);

/** Search: every word typed must appear in the product's name, SKU or benchmark. "rice 100" finds "Rice Face Wash 100 ml". */
export function matchesQuery(p, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [p.name, p.sku, p.map].filter((v) => v != null).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Wire a search box: re-renders on typing, Esc clears, "/" focuses it from anywhere on the page. */
export function wireSearch(input, onChange) {
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(onChange, 80); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && input.value) { e.stopPropagation(); input.value = ''; onChange(); } });
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = document.activeElement;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (!input.offsetParent) return; // hidden (another tab)
    e.preventDefault();
    input.focus();
    input.select();
  });
}

/** Text with the searched words marked. */
export function highlight(text, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const s = String(text ?? '');
  if (!words.length || !s) return s;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return s.split(re).map((part, i) => (i % 2 ? h('mark', { class: 'hit' }, part) : part));
}

/** The search box markup (input + "/" hint + result count). */
export function searchBox(id, placeholder) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.innerHTML = '<circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
  return h('div', { class: 'search' },
    h('div', { class: 'field' }, icon,
      h('input', { type: 'search', id, placeholder, autocomplete: 'off', spellcheck: 'false', 'aria-label': placeholder }),
      h('kbd', {}, '/')),
    h('span', { class: 'count', id: `${id}-count` }));
}

/**
 * Hover text for a price: where the checking device read it on the app's page, and which
 * delivery spot the page was for. Lets a wrong price be traced from any device on the team.
 */
export function sourceNote(o) {
  if (!o?.ok) return '';
  const lines = [];
  if (o.title) lines.push(o.title);
  const line = (label, value, s) => {
    if (!s) return;
    lines.push(`${label} ${value}: ${s.rule}`);
    if (s.around) lines.push(`   “${s.around}”`);
  };
  line('Price', rupees(o.price), o.source?.price);
  line('MRP', rupees(o.mrp), o.source?.mrp);
  if (o.pageLocation) lines.push(`Page was delivering to: ${o.pageLocation}`);
  if (o.ts) lines.push(`Checked ${ago(o.ts)}${o.locationName ? ` for ${o.locationName}` : ''}`);
  return lines.join('\n');
}
