import test from 'node:test';
import assert from 'node:assert/strict';

// A tiny cookie jar standing in for chrome.cookies.
const jar = [];
const match = (c, { url, name }) => c.name === name && new URL(url).hostname.endsWith(c.domain.replace(/^\./, ''));
globalThis.chrome = {
  cookies: {
    getAll: async (q) => jar.filter((c) => match(c, q)),
    set: async (d) => {
      const host = new URL(d.url).hostname;
      const c = { name: d.name, value: d.value, domain: d.domain || host, hostOnly: !d.domain, path: d.path, secure: d.secure, sameSite: d.sameSite, expirationDate: d.expirationDate };
      const i = jar.findIndex((x) => x.name === c.name && x.domain === c.domain);
      if (i >= 0) jar[i] = c; else jar.push(c);
    },
    remove: async ({ url, name }) => { const i = jar.findIndex((c) => match(c, { url, name }) && c.hostOnly); if (i >= 0) jar.splice(i, 1); },
  },
};
// Zepto's bot check: until zepto.com has loaded in a tab, the lookup answers 202 with no body.
let botCheckPassed = true;
const opened = [];
const tabListeners = new Set();
globalThis.chrome.tabs = {
  onUpdated: { addListener: (f) => tabListeners.add(f), removeListener: (f) => tabListeners.delete(f) },
  create: async ({ url }) => { opened.push(url); botCheckPassed = true; setTimeout(() => tabListeners.forEach((f) => f(1, { status: 'complete' })), 0); return { id: 1 }; },
  remove: async () => {},
};
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (!botCheckPassed) return new Response(null, { status: 202 });
  const lat = Number(u.searchParams.get('lat'));
  const stores = lat > 13 ? [] : [{ serviceable: true, storeId: `store-${lat}`, storeConstruct: 'X' }, { serviceable: true, storeId: 'second', storeConstruct: 'Y' }];
  return new Response(JSON.stringify({ data: { stores } }));
};

const { useLocation, perLocation } = await import('../src/locations.js');
const value = (name, domain) => jar.find((c) => c.name === name && (domain ? c.domain === domain : c.hostOnly))?.value;

test('Instamart: both cookie copies point at the pincode, then go back to the original', async () => {
  jar.push({ name: 'userLocation', value: 'HOME', domain: 'instamart.in', hostOnly: true, path: '/' });
  jar.push({ name: 'userLocation', value: 'HOME', domain: '.instamart.in', hostOnly: false, path: '/' });
  const restore = await useLocation('instamart', { latitude: 12.92, longitude: 77.65 });
  const set = JSON.parse(decodeURIComponent(value('userLocation')));
  assert.deepEqual([set.lat, set.lng], [12.92, 77.65]);
  assert.equal(value('userLocation', '.instamart.in'), value('userLocation'));
  await restore();
  assert.equal(value('userLocation'), 'HOME');
  assert.equal(value('userLocation', '.instamart.in'), 'HOME');
});

test("Zepto: picks the pincode's own store; a pincode Zepto doesn't serve is reported, not guessed", async () => {
  const restore = await useLocation('zepto', { latitude: 12.92, longitude: 77.65 });
  assert.equal(value('prev_store_id'), 'store-12.92');
  assert.equal(JSON.parse(decodeURIComponent(value('serviceability'))).primaryStore.storeId, 'store-12.92');
  assert.equal(value('latitude'), '12.92');
  await restore();
  assert.equal(value('prev_store_id'), undefined); // there was none before
  await assert.rejects(useLocation('zepto', { latitude: 13.5, longitude: 77.6 }), { code: 'not_serviceable' });
});

test("Zepto: an empty answer (bot check) loads zepto.com once and asks again, then says blocked, not 'no delivery'", { timeout: 20000 }, async () => {
  botCheckPassed = false;
  const restore = await useLocation('zepto', { latitude: 12.92, longitude: 77.65 });
  assert.deepEqual(opened, ['https://www.zepto.com/']);
  assert.equal(value('prev_store_id'), 'store-12.92');
  await restore();
  // Still blocked, and the site was just loaded: no second tab within 10 minutes, and an honest error.
  botCheckPassed = false;
  chrome.tabs.create = async () => { throw new Error('should not open again'); };
  await assert.rejects(useLocation('zepto', { latitude: 12.92, longitude: 77.65 }), { code: 'blocked_or_logged_out' });
  botCheckPassed = true;
});

test('apps without a location setter, or a pincode without coordinates, change nothing', async () => {
  const before = JSON.stringify(jar);
  await (await useLocation('amazonNow', { latitude: 1, longitude: 2 }))();
  await (await useLocation('zepto', { name: 'no coords' }))();
  assert.equal(JSON.stringify(jar), before);
  assert.equal(perLocation({ locationMode: 'cookies' }), true);
  assert.equal(perLocation({ locationMode: 'session' }), false);
});
