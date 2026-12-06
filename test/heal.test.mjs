import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isTransient, siteHome, nextPace } from '../src/heal.js';

test('temporary failures are retried; ones that need a person are not', () => {
  for (const e of ['blocked_or_logged_out', 'extract_no_match', 'http_429', 'http_403', 'http_503', 'network: timeout', 'skipped_after_failures']) assert.equal(isTransient(e), true, e);
  for (const e of ['not_serviceable', 'instamart_unresolved', 'root_not_found', 'needs_site_access', 'missing_pid', 'http_404', null]) assert.equal(isTransient(e), false, String(e));
});

test("each shop's site to unblock it; none for a per-brand store", () => {
  assert.equal(siteHome({ dnr: { referer: 'https://www.zepto.com/' }, request: { url: 'https://www.zepto.com/pn/prod/pvid/{{pid}}' } }), 'https://www.zepto.com/');
  assert.equal(siteHome({ session: { warmUrl: 'https://www.myntra.com/' } }), 'https://www.myntra.com/');
  assert.equal(siteHome({ request: { url: 'https://1.rome.api.flipkart.com/api/4/page/fetch' } }), 'https://1.rome.api.flipkart.com/');
  assert.equal(siteHome({ request: { url: 'https://{{domain}}/products/{{pid}}.js' } }), null);
});

test('spacing doubles after rate limits (2s to 12s) and eases off after clean checks', () => {
  assert.equal(nextPace(0, true), 2000);
  assert.equal(nextPace(2000, true), 4000);
  assert.equal(nextPace(10000, true), 12000);
  assert.equal(nextPace(4000, false), 3000);
  assert.equal(nextPace(300, false), 0);
  assert.equal(nextPace(0, false), 0);
});

// ---- whole checks against a fake shop ----

const store = {};
const session = {};
const tabsOpened = [];
const listeners = new Set();
const shop = { blockedUntilVisit: false, rateLimitOnce: new Set(), alwaysBlocked: false };
globalThis.chrome = {
  runtime: { id: 'test', getURL: (p) => `chrome-extension://test/${p}` },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in store).map((k) => [k, structuredClone(store[k])])),
      set: async (o) => Object.assign(store, structuredClone(o)),
      remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
    },
    session: {
      get: async (keys) => Object.fromEntries([].concat(keys).filter((k) => k in session).map((k) => [k, session[k]])),
      set: async (o) => Object.assign(session, o),
      remove: async (k) => { for (const x of [].concat(k)) delete session[x]; },
    },
  },
  alarms: { get: async () => null },
  declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
  action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setBadgeTextColor: async () => {}, setTitle: async () => {} },
  tabs: {
    onUpdated: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) },
    create: async ({ url }) => { tabsOpened.push(url); shop.blockedUntilVisit = false; setTimeout(() => listeners.forEach((f) => f(7, { status: 'complete' })), 0); return { id: 7 }; },
    remove: async () => {},
  },
};
// Just enough IndexedDB for saving readings.
globalThis.indexedDB = {
  open: () => {
    const req = {};
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => {
        const tx = { objectStore: () => ({ add: () => {} }) };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    };
    setTimeout(() => { req.result = db; req.onsuccess?.(); }, 0);
    return req;
  },
};

const PLATFORMS = {
  platforms: {
    shop: {
      label: 'Shop',
      locationMode: 'session',
      retryDelays: [],
      dnr: { hosts: ['shop.test'], referer: 'https://shop.test/' },
      request: { url: 'https://shop.test/p/{{pid}}', method: 'GET' },
      parse: { extract: { regex: '<script>(\\{.*?\\})</script>', group: 1 }, fields: { price: 'price' }, numbers: ['price'], stockDefault: 'in' },
    },
  },
};
const bundled = fs.readFileSync(new URL('../src/platforms.json', import.meta.url), 'utf8');
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.endsWith('src/platforms.json')) return new Response(JSON.stringify({ ...JSON.parse(bundled), ...PLATFORMS }));
  const pid = url.split('/p/')[1];
  if (shop.alwaysBlocked || shop.blockedUntilVisit) return new Response('denied', { status: 403 });
  if (shop.rateLimitOnce.delete(pid)) return new Response('slow down', { status: 429 });
  return new Response(`<script>{"price":"${100 + Number(pid)}"}</script>`);
};

const { runCycle } = await import('../src/runner.js');

const setUp = (n) => {
  for (const k of Object.keys(store)) delete store[k];
  store.products = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, listings: { shop: { pid: String(i) } } }));
  store.locations = [{ id: 'l1', name: 'Here' }];
  store.settings = { requestDelayMs: 0, jitterMs: 0, retryPauseMs: 0, notify: false, chime: false, retentionDays: 0, enabledPlatforms: ['shop'] };
};

test('a shop that blocks until its site is opened: opened once, every product read', { timeout: 30000 }, async () => {
  setUp(6);
  shop.blockedUntilVisit = true;
  const res = await runCycle('test');
  assert.deepEqual(tabsOpened, ['https://shop.test/']);
  assert.deepEqual(res.totals, { jobs: 6, ok: 6, failed: 0, events: 0 });
  assert.deepEqual(res.skippedPlatforms, {});
});

test('a product rate-limited once is read on the second pass, and the shop gets more spacing', { timeout: 30000 }, async () => {
  setUp(3);
  shop.rateLimitOnce = new Set(['1']);
  const res = await runCycle('test');
  assert.equal(res.totals.ok, 3);
  assert.equal(store.pacing.shop, 2000);
  assert.equal(tabsOpened.length, 1); // a rate limit isn't a reason to open the site
});

test('a shop that stays blocked: tries a bounded number of times, then reports it', { timeout: 30000 }, async () => {
  setUp(8);
  shop.alwaysBlocked = true;
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (String(url).includes('/p/')) calls.push(url); return realFetch(url, init); };
  const res = await runCycle('test');
  globalThis.fetch = realFetch;
  shop.alwaysBlocked = false;
  assert.equal(res.totals.ok, 0);
  assert.ok(res.skippedPlatforms.shop, 'the shop is reported as skipped');
  assert.ok(calls.length <= 4 + 4, `at most two rounds of 4 tries, got ${calls.length}`);
});
