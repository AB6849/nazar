// Checking address-based apps for any pincode, not just the address saved in this browser.
//
// Blinkit and JioMart take latitude/longitude on every request (locationMode "headers").
// Zepto and Instamart read the delivery spot from cookies (locationMode "cookies"): before
// checking a pincode we write that app's location cookies for it, and afterwards put the
// browser's own cookies back, so shopping on this browser isn't affected.

/** True when the app is checked once per pincode (rather than once, at the browser's address). */
export const perLocation = (platform) => platform?.locationMode === 'headers' || platform?.locationMode === 'cookies';

import { warmUp } from './session.js';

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
        const res = await fetch(`https://bff-gateway.zepto.com/serviceability-service/api/v1/serviceability?lat=${latitude}&long=${longitude}`, { credentials: 'include', cache: 'no-store' });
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
      return [enc({ latitude, longitude }), String(latitude), String(longitude), enc(serviceability), stores[0].storeId];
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
 * browser's own cookies back. Throws { code: 'not_serviceable' } if the app doesn't deliver there.
 */
export async function useLocation(platformKey, location) {
  const setter = SETTERS[platformKey];
  if (!setter || location?.latitude == null || location?.longitude == null || !chrome.cookies) return async () => {};
  const originals = new Map();
  for (const spec of setter.cookies) originals.set(key(spec), await readCookie(spec));
  const values = await setter.build({ latitude: Number(location.latitude), longitude: Number(location.longitude) });
  for (let i = 0; i < setter.cookies.length; i++) await writeCookie(setter.cookies[i], values[i], originals.get(key(setter.cookies[i])));
  return async () => {
    for (const spec of setter.cookies) {
      const o = originals.get(key(spec));
      if (o) await writeCookie(spec, o.value, o).catch(() => {});
      else await chrome.cookies.remove({ url: spec.url, name: spec.name }).catch(() => {});
    }
  };
}
