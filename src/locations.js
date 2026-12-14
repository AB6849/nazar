// Checking address-based apps for any pincode, not just the address saved in this browser.
//
// Blinkit and JioMart take latitude/longitude on every request (locationMode "headers").
// Zepto and Instamart read the delivery spot from cookies (locationMode "cookies"): before
// checking a pincode we write that app's location cookies for it, and afterwards put the
// browser's own cookies back, so shopping on this browser isn't affected.
// Amazon and Flipkart keep the delivery pincode on their own servers, per browser session
// (locationMode "switch"): before checking a pincode we tell the site to deliver there, the way
// its own "change pincode" box does, and afterwards set it back.
// Myntra prices are the same everywhere; only delivery differs, which delivery.js checks.

/** True when the app is checked one pincode at a time, switching the app's location in between. */
export const switchesLocation = (platform) => platform?.locationMode === 'cookies' || platform?.locationMode === 'switch';

/** True when the app is asked once per pincode (rather than once, at the browser's address). */
export const checkedPerLocation = (platform) => platform?.locationMode === 'headers' || switchesLocation(platform);

/** True when the app has a reading per pincode: asked per pincode, or read once with delivery checked per pincode (Myntra). */
export const perLocation = (platform) => checkedPerLocation(platform) || !!platform?.delivery;

/**
 * True when this app is checked at this location. A location can be limited to some apps (`apps`):
 * the coverage planner adds one spot per dark store, meant only for the quick-commerce app(s) whose
 * store it stands for. Pincodes added by hand have no `apps` and are checked on every app.
 */
export const checkedHere = (location, platformKey) => !Array.isArray(location?.apps) || location.apps.includes(platformKey);

import { warmUp } from './session.js';
import { fetchListing } from './engine/fetcher.js';

const locErr = (code) => Object.assign(new Error(code), { code });

// Pages fetched with the browser's own login for that site. A bot check (AWS WAF: Amazon's home page
// answers 202 with a challenge page until its own page has run and renewed the token, which lasts only
// minutes) is passed the way product checks pass it: load the site once in a tab, then ask again.
// Reading the challenge page as the site's page is what made every Amazon pincode switch fail (1.6.18).
export const WARM_GAP_MS = 60 * 1000;
async function sitePage(url, init = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20000), ...init });
    if (res.headers?.get?.('x-amzn-waf-action') === 'challenge') {
      if (attempt === 0 && (await warmUp(`${new URL(url).origin}/`, { gapMs: WARM_GAP_MS }))) continue;
      throw locErr('blocked_or_logged_out');
    }
    if (res.status === 401 || res.status === 403) throw locErr('blocked_or_logged_out');
    if (!res.ok) throw locErr(`http_${res.status}`);
    return res.text();
  }
}

const unescapeHtml = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Amazon's home page -> what its "Deliver to" box needs: the modal's address and token, and the current pincode. */
export function amazonGlow(html) {
  if (/validateCaptcha|api-services-support@amazon/.test(html)) throw locErr('blocked_or_logged_out');
  const attr = html.match(/id="nav-global-location-data-modal-action"[^>]*data-a-modal="([^"]+)"/) || html.match(/data-a-modal="([^"]+)"[^>]*id="nav-global-location-data-modal-action"/);
  let modal = null;
  try { modal = attr && JSON.parse(unescapeHtml(attr[1])); } catch { modal = null; }
  const token = modal?.ajaxHeaders?.['anti-csrftoken-a2z'];
  if (!modal?.url || !token) throw locErr('location_failed');
  const here = html.match(/id="glow-ingress-line2"[^>]*>([^<]*)</)?.[1].match(/\b(\d{6})\b/)?.[1] || null;
  return { modalUrl: new URL(unescapeHtml(modal.url), 'https://www.amazon.in').href, token, pincode: here };
}

/** The "choose your location" box -> the token its pincode form sends. */
export function amazonCsrf(html) {
  const m = html.match(/CSRF_TOKEN\s*["']?\s*:\s*["']([^"']+)["']/);
  if (!m) throw locErr('location_failed');
  return m[1];
}

// Each app whose pincode lives on the site's servers: `apply(location)` points it there and returns a
// function that sets it back.
const SWITCHERS = {
  // The same calls Amazon's own "Deliver to" box makes: open the box (for its token), send the pincode.
  amazon: {
    async apply(location) {
      const glow = amazonGlow(await sitePage('https://www.amazon.in/'));
      const csrf = amazonCsrf(await sitePage(glow.modalUrl, { headers: { 'anti-csrftoken-a2z': glow.token, 'x-requested-with': 'XMLHttpRequest' } }));
      const change = async (zipCode) => {
        const text = await sitePage('https://www.amazon.in/portal-migration/hz/glow/address-change?actionSource=glow', {
          method: 'POST',
          headers: { 'anti-csrftoken-a2z': csrf, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          body: JSON.stringify({ locationType: 'LOCATION_INPUT', zipCode, deviceType: 'web', storeContext: 'generic', pageType: 'Gateway', actionSource: 'glow' }),
        });
        let j = null;
        try { j = JSON.parse(text); } catch { /* not JSON */ }
        if (!j || !(Number(j.isValidAddress) === 1 || j.isValidAddress === true)) throw locErr(j ? 'not_serviceable' : 'location_failed');
      };
      if (glow.pincode !== String(location.pincode)) await change(String(location.pincode));
      return async () => {
        if (glow.pincode && glow.pincode !== String(location.pincode)) await change(glow.pincode).catch(() => {});
      };
    },
  },
  // Flipkart saves the pincode a request carries and answers that request for the one saved before
  // it, so a small request (the home page) saves the pincode, and the product pages after it are for there.
  flipkart: {
    async apply(location, { platform, home }) {
      const save = async (pincode) => {
        const req = { ...platform.request, body: { ...platform.request.body, pageUri: '/', locationContext: { pincode: String(pincode) } } };
        const res = await fetchListing({ ...platform, request: req }, {}, { rawText: true });
        if (!res.ok) throw locErr(res.error || 'location_failed');
      };
      await save(location.pincode);
      return async () => {
        if (home?.pincode && String(home.pincode) !== String(location.pincode)) await save(home.pincode).catch(() => {});
      };
    },
  },
};

const YEAR_S = 365 * 24 * 3600;
const enc = (o) => encodeURIComponent(JSON.stringify(o));

// Each app: the cookies that hold the location, and how to build them for a spot.
const SETTERS = {
  instamart: {
    // Instamart keeps two copies (instamart.in and .instamart.in) and refreshes the first on
    // every page, so both are written.
    cookies: [
      { url: 'https://instamart.in/', name: 'userLocation' },
      { url: 'https://instamart.in/', name: 'userLocation', domain: '.instamart.in' },
    ],
    async build({ latitude, longitude }) {
      const v = enc({ address: '', lat: latitude, lng: longitude, id: '', annotation: '', name: '' });
      return [v, v];
    },
  },
  zepto: {
    cookies: [
      { url: 'https://www.zepto.com/', name: 'user_position' },
      { url: 'https://www.zepto.com/', name: 'latitude' },
      { url: 'https://www.zepto.com/', name: 'longitude' },
      { url: 'https://www.zepto.com/', name: 'serviceability' },
      { url: 'https://www.zepto.com/', name: 'prev_store_id' },
    ],
    // Zepto prices from a dark store; ask Zepto which stores serve this spot.
    async build({ latitude, longitude }) {
      const ask = async () => {
        const res = await fetch(`https://bff-gateway.zepto.com/serviceability-service/api/v1/serviceability?lat=${latitude}&long=${longitude}`, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20000) });
        return (await res.json().catch(() => null))?.data || null;
      };
      // Zepto's bot-check pass lasts only minutes. Someone shopping on Zepto keeps it fresh; a
      // checker nobody browses on doesn't, and its product pages then come back without the
      // product. So let zepto.com load first (at most once every 3 minutes, so once per check),
      // before this pincode's cookies are written. Checks that did this passed; ones that didn't failed.
      await warmUp('https://www.zepto.com/');
      // Without the bot-check cookies the lookup answers 202 with an empty body. If it still does,
      // try once more (warmUp is rate-limited, so this only reloads when the first one didn't run).
      let data = await ask();
      if (!data && (await warmUp('https://www.zepto.com/'))) data = await ask();
      if (!data) throw Object.assign(new Error('blocked_or_logged_out'), { code: 'blocked_or_logged_out' });
      const stores = (data.stores || []).filter((s) => s.serviceable && s.storeId);
      if (!stores.length) throw Object.assign(new Error('not_serviceable'), { code: 'not_serviceable' });
      const fmt = (s) => s && { etaInMinutes: '10', isDeliverable: true, isNightlyStore: !!s.isNightlyStore, serviceable: true, storeConstruct: s.storeConstruct, storeId: s.storeId };
      const serviceability = { primaryStore: fmt(stores[0]), secondaryStore: fmt(stores[1]) || null, storesData: Object.fromEntries(stores.map((s) => [s.storeId, fmt(s)])) };
      const values = [enc({ latitude, longitude }), String(latitude), String(longitude), enc(serviceability), stores[0].storeId];
      // The stores that answer for this spot: pincodes served by the same ones see the same prices and stock.
      values.store = [stores[0].storeId, stores[1]?.storeId].filter(Boolean).join('+');
      return values;
    },
  },
};

const key = (c) => `${c.name}|${c.domain || ''}`;

async function readCookie(spec) {
  const all = await chrome.cookies.getAll({ url: spec.url, name: spec.name });
  // Host-only copy when no domain is given; the dotted-domain copy otherwise.
  return all.find((c) => (spec.domain ? c.domain === spec.domain : c.hostOnly)) || null;
}

async function writeCookie(spec, value, original) {
  await chrome.cookies.set({
    url: spec.url,
    name: spec.name,
    value,
    path: original?.path || '/',
    ...(spec.domain ? { domain: spec.domain } : {}),
    secure: original?.secure ?? true,
    sameSite: original?.sameSite && original.sameSite !== 'unspecified' ? original.sameSite : 'lax',
    expirationDate: original?.expirationDate || Math.floor(Date.now() / 1000) + YEAR_S,
  });
}

/**
 * Point an app at a pincode for the checks that follow. Returns a function that puts the
 * browser's own location back. Throws { code: 'not_serviceable' } if the app doesn't deliver there.
 * `ctx` = { platform, home }: the app's spec, and the location the browser's own address matches.
 */
export async function useLocation(platformKey, location, ctx = {}) {
  const switcher = SWITCHERS[platformKey];
  if (switcher) return location?.pincode ? switcher.apply(location, ctx) : async () => {};
  const setter = SETTERS[platformKey];
  if (!setter || location?.latitude == null || location?.longitude == null || !chrome.cookies) return async () => {};
  const originals = new Map();
  for (const spec of setter.cookies) originals.set(key(spec), await readCookie(spec));
  const values = await setter.build({ latitude: Number(location.latitude), longitude: Number(location.longitude) });
  for (let i = 0; i < setter.cookies.length; i++) await writeCookie(setter.cookies[i], values[i], originals.get(key(setter.cookies[i])));
  const restore = async () => {
    for (const spec of setter.cookies) {
      const o = originals.get(key(spec));
      if (o) await writeCookie(spec, o.value, o).catch(() => {});
      else await chrome.cookies.remove({ url: spec.url, name: spec.name }).catch(() => {});
    }
  };
  // The dark store(s) this pincode is served from, where the app says (Zepto); the runner checks each
  // product once per store and copies the reading to the other pincodes the store serves.
  if (values.store) restore.store = values.store;
  return restore;
}
