// Test helper for test/sync.relay.test.mjs (not part of the extension).
// One Nazar device for the relay test: a fake `chrome` with storage saved to a temp file,
// and its own in-memory history database. Prints one JSON line with what it saw.
import 'fake-indexeddb/auto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const [, , step, RELAY, CODE] = process.argv;
const stateFile = join(tmpdir(), `nazar-sync-${CODE.slice(-8)}-${step.startsWith('server') ? 'server' : 'viewer'}.json`);

const local = existsSync(stateFile) && !step.endsWith('1') && step !== 'scenario' ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const save = () => writeFileSync(stateFile, JSON.stringify(local));
const session = {};
const pick = (s, keys) => {
  const list = keys == null ? Object.keys(s) : [].concat(keys);
  return Object.fromEntries(list.filter((k) => k in s).map((k) => [k, structuredClone(s[k])]));
};
const area = (s, persist) => ({
  get: async (k) => pick(s, k),
  set: async (o) => { Object.assign(s, structuredClone(o)); persist?.(); },
  remove: async (k) => { [].concat(k).forEach((x) => delete s[x]); persist?.(); },
});
const notifications = [];
const alarms = {};
globalThis.chrome = {
  runtime: { getURL: (p) => `ext://${p}`, getManifest: () => ({ version: 'test' }) },
  storage: { local: area(local, save), session: area(session), onChanged: { addListener() {} } },
  alarms: { create: async (n, o) => { alarms[n] = o; }, get: async (n) => alarms[n], clear: async (n) => delete alarms[n] },
  notifications: { create: async (id, o) => notifications.push(o), getPermissionLevel: async () => 'granted' },
};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => String(url).startsWith('ext://')
  ? Promise.resolve(new Response(readFileSync(join(ROOT, String(url).slice(6)))))
  : realFetch(url, opts);

const sync = await import('../src/sync.js');
const store = await import('../src/store.js');
const H = 3600000;
const now = Date.now();
const obs = (ts, price) => ({ ts, key: 'p1|zepto|l1', productId: 'p1', productName: 'Rice Face Wash', platform: 'zepto', locationId: 'l1', ok: true, price, inStock: true, runId: `run_${ts}` });
const self = fileURLToPath(import.meta.url);
const other = (s) => JSON.parse(execFileSync(process.execPath, [self, s, RELAY, CODE], { encoding: 'utf8' }).trim().split('\n').pop());
let ranOnServer = false;
const fakeRun = async () => { ranOnServer = true; };

const steps = {
  // Server: own product list, two checks and one old change, then connect and upload.
  async server1() {
    Object.assign(local, {
      products: [{ id: 'p1', name: 'Rice Face Wash', listings: { zepto: { pid: 'z1' } } }],
      locations: [{ id: 'l1', name: 'Agara' }],
      settings: { notify: true, chime: false, telegramToken: 'SECRET', intervalMinutes: 10 },
    });
    await store.addObservations([obs(now - 2 * H, 256), obs(now - H, 249)]);
    local.latest = { 'p1|zepto|l1': obs(now - H, 249) };
    local.recentEvents = [{ ts: now - H, type: 'price_drop', productId: 'p1', platform: 'zepto', price: 249 }];
    save();
    await sync.connect({ mode: 'server', url: RELAY, code: CODE });
    // connect() only uploads changes after connecting; this old one was before, like a real first connect.
    local.sync.lastPushEventTs = 0;
    save();
    await sync.serverPush();
    return { ok: true };
  },
  // Server, later: picks up the viewer's edit, makes one new check with a change.
  async server2() {
    await sync.syncNow({ runCycle: fakeRun });
    const names = local.products.map((p) => p.name);
    const serverSettings = { interval: local.settings.intervalMinutes, token: local.settings.telegramToken, chime: local.settings.chime };
    await store.addObservations([obs(Date.now(), 239)]);
    local.latest = { 'p1|zepto|l1': obs(Date.now(), 239) };
    local.recentEvents = [{ ts: Date.now(), type: 'price_drop', productId: 'p1', platform: 'zepto', price: 239 }, ...local.recentEvents];
    save();
    await sync.serverPush();
    return { names, serverSettings };
  },
  async server3() {
    await sync.syncNow({ runCycle: fakeRun });
    return { ran: ranOnServer };
  },
  // One run's alerts stored oldest-first (as runs used to), then two more uploads.
  async dupes() {
    Object.assign(local, { products: [], locations: [], settings: { chime: false } });
    save();
    await sync.connect({ mode: 'server', url: RELAY, code: CODE });
    local.sync.lastPushEventTs = 0;
    const t = Date.now() - 60000;
    local.recentEvents = [
      { ts: t, type: 'out_of_stock', productId: 'a', platform: 'instamart', locationId: 'l1' },
      { ts: t + 20000, type: 'out_of_stock', productId: 'b', platform: 'instamart', locationId: 'l1' },
      { ts: t + 40000, type: 'back_in_stock', productId: 'c', platform: 'instamart', locationId: 'l1' },
    ];
    save();
    let sentAgain = 0;
    for (let i = 0; i < 3; i++) {
      await store.addObservations([obs(Date.now() + i, 100)]);
      const r = await sync.serverPush();
      if (i > 0) sentAgain += r.events || 0;
    }
    // An old-version device sending the same alert again: the relay keeps one.
    await sync.api(local.sync, 'POST', '/v1/push', { events: [local.recentEvents[2]] });
    const pull = await sync.api(local.sync, 'GET', '/v1/pull?obs=0&events=0&config=0');
    return { alertsStored: pull.events.length, sentAgain };
  },
  // The viewer drives the story.
  async scenario() {
    other('server1');
    // This Mac had Telegram cleared and its own interval: it must not wipe the team's settings.
    Object.assign(local, { settings: { notify: true, chime: true, telegramToken: '', intervalMinutes: 30 }, products: [] });
    await sync.connect({ mode: 'viewer', url: RELAY, code: CODE });
    const viewerTookProducts = local.products.map((p) => p.name);
    const viewerTookSettings = { interval: local.settings.intervalMinutes, token: local.settings.telegramToken, chime: local.settings.chime };
    await sync.syncNow({});
    const hist = await store.getSeries('p1', 'zepto', 'l1');
    const viewerLatestPrice = local.latest['p1|zepto|l1'].price;
    const backfillNotified = notifications.length;

    local.products = [...local.products, { id: 'p2', name: 'Added on the Mac', listings: {} }];
    local.settings = { ...local.settings, intervalMinutes: 15 };
    save();
    await sync.pushConfigIfChanged();
    const { names, serverSettings } = other('server2');

    await sync.syncNow({});
    const newChangeNotified = notifications.length;
    const newHistoryRows = (await store.getSeries('p1', 'zepto', 'l1')).length;

    await sync.requestRun();
    const { ran } = other('server3');
    const { runCycle } = await import('../src/runner.js');
    const r = await runCycle('alarm');
    return {
      viewerTookProducts, viewerTookSettings, serverSettings, viewerHistoryRows: hist.length, viewerLatestPrice, backfillNotified,
      viewerEditReachedServer: names, newChangeNotified, newHistoryRows,
      viewerRunNowRanOnServer: ran, viewerNeverChecks: r.skipped,
    };
  },
};

const out = await steps[step]();
const s = await sync.getSync();
if (s.lastError) out.lastError = s.lastError;
console.log(JSON.stringify(out));
