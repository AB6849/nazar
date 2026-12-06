import test from 'node:test';
import assert from 'node:assert/strict';

// A browser where opening a tab passes the site's bot check (the site's own page renews the token).
let tokenFresh = false;
const opened = [];
const listeners = new Set();
globalThis.chrome = {
  tabs: {
    onUpdated: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) },
    create: async ({ url }) => { opened.push(url); tokenFresh = true; setTimeout(() => listeners.forEach((f) => f(1, { status: 'complete' })), 0); return { id: 1 }; },
    remove: async () => {},
  },
};

const { fetchListing } = await import('../src/engine/fetcher.js');

const platform = {
  label: 'Zepto',
  request: { url: 'https://www.zepto.com/pn/prod/pvid/{{pid}}', method: 'GET' },
  parse: { extract: { regex: '<script>(\\{.*?\\})</script>', group: 1 }, fields: { price: 'price' }, numbers: ['price'] },
};
const challenge = () => new Response('<html>challenge</html>', { status: 202, headers: { 'x-amzn-waf-action': 'challenge' } });
const product = () => new Response('<script>{"price":"286"}</script>', { status: 200 });
const fetchImpl = async () => (tokenFresh ? product() : challenge());

test('a bot-check challenge loads the site once and asks again', { timeout: 20000 }, async () => {
  const res = await fetchListing(platform, { pid: 'abc' }, { fetchImpl });
  assert.deepEqual(opened, ['https://www.zepto.com/']);
  assert.equal(res.ok, true);
  assert.equal(res.price, 286);
});

test('still challenged right after a warm-up: reported as blocked, no second tab', async () => {
  tokenFresh = false;
  const res = await fetchListing(platform, { pid: 'abc' }, { fetchImpl: async () => challenge() });
  assert.equal(opened.length, 1);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'blocked_or_logged_out');
});
