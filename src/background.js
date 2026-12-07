import { mergeLatest } from './latest.js';
import { getPlatformConfig, refreshRemoteConfig } from './config.js';
import { installHeaderRules } from './dnr.js';
import { getState } from './state.js';
import { addObservations } from './store.js';
import { runCycle, runJob, jobVars, sessionLocation, persistListingUpdates } from './runner.js';
import { clearUnseen, showBadge } from './alerts.js';
import { playChime } from './chime.js';
import { perLocation, switchesLocation, useLocation } from './locations.js';
import { myntraCheck, myntraItem } from './delivery.js';
import { sendTelegram, findChat } from './telegram.js';
import { SYNC_ALARM, getSync, syncNow, connect, disconnect, createTeam, ensureSyncAlarm, requestRun, pushConfigIfChanged } from './sync.js';

const ALARM = 'tick';

// The version this code is (a test keeps it equal to manifest.json). After a browser restart,
// Chromium can run the extension's old cached background code under a new manifest; then this
// differs from the manifest's version, and a reload loads the new code. At most once a minute.
export const CODE_VERSION = '1.6.19';
(async () => {
  if (chrome.runtime.getManifest().version === CODE_VERSION) return;
  const { staleReloadAt } = await chrome.storage.local.get('staleReloadAt');
  if (staleReloadAt && Date.now() - staleReloadAt < 60 * 1000) return;
  await chrome.storage.local.set({ staleReloadAt: Date.now() });
  chrome.runtime.reload();
})().catch(() => {});

// The next check is always "last run + interval" (or very soon if that's overdue),
// so reloading the extension or saving settings never pushes the countdown back.
async function schedule({ fromNow = false } = {}) {
  // Viewers don't check prices themselves: no countdown here.
  if ((await getSync()).mode === 'viewer') return chrome.alarms.clear(ALARM);
  const { settings, runState } = await getState();
  const period = Math.max(1, Number(settings.intervalMinutes) || 10);
  const periodMs = period * 60000;
  const existing = await chrome.alarms.get(ALARM);

  let when;
  if (fromNow) when = Date.now() + periodMs;
  else if (runState.lastRunAt) when = Math.max(runState.lastRunAt + periodMs, Date.now() + 5000);
  else when = Date.now() + 5000; // never run yet: start right away

  if (existing && existing.periodInMinutes === period && Math.abs(existing.scheduledTime - when) < 30000) return;
  await chrome.alarms.create(ALARM, { when, periodInMinutes: period });
}

// Self-update: when new files land in this extension's folder (the Windows updater puts them
// there), reload into them. Never in the middle of a check.
const SELF_CHECK = 'selfcheck';
async function reloadIfUpdated() {
  try {
    const onDisk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    if (onDisk.version === chrome.runtime.getManifest().version) return;
    const { runLock } = await chrome.storage.session.get('runLock');
    if (runLock && Date.now() - runLock < 2 * 60 * 1000) return;
    chrome.runtime.reload();
  } catch {
    // Files mid-copy: try again next time.
  }
}

async function init() {
  chrome.alarms.create(SELF_CHECK, { periodInMinutes: 5 });
  const { platforms } = await getPlatformConfig({ refresh: true });
  await installHeaderRules(platforms);
  await schedule();
  await ensureSyncAlarm();
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await init();
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(init);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) runCycle('alarm').catch((e) => console.error('runCycle failed', e));
  if (alarm.name === SYNC_ALARM) syncNow({ runCycle });
  if (alarm.name === SELF_CHECK) reloadIfUpdated();
});

// Product or pincode edits on this device go to the team (shortly after, so a burst of edits is one upload).
let configTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(changes.products || changes.locations || changes.settings)) return;
  // A teammate changed how often to check (it arrives through sync): restart the countdown.
  const s = changes.settings;
  if (s && s.oldValue?.intervalMinutes !== s.newValue?.intervalMinutes) schedule().catch(() => {});
  clearTimeout(configTimer);
  configTimer = setTimeout(() => pushConfigIfChanged().catch(() => {}), 1500);
});

const handlers = {
  async runNow() {
    if ((await getSync()).mode === 'viewer') return requestRun();
    const res = await runCycle('manual');
    if (!res?.skipped) await schedule({ fromNow: true }); // restart the countdown from this run
    return res;
  },

  async settingsChanged() {
    await schedule();
    await refreshRemoteConfig({ force: true });
    const { platforms } = await getPlatformConfig({ refresh: true });
    await installHeaderRules(platforms);
    return { ok: true };
  },

  async syncStatus() {
    const { code, ...rest } = await getSync();
    return { ...rest, hasCode: !!code, codeHint: code ? `${code.slice(0, 8)}…${code.slice(-4)}` : '' };
  },

  async syncCreateTeam({ url, setupKey, name }) {
    try {
      return { ok: true, code: await createTeam({ url, setupKey, name }) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  async syncConnect({ mode, url, code }) {
    try {
      const res = await connect({ mode, url, code });
      await schedule();
      await syncNow({ runCycle });
      if (mode === 'server') runCycle('team').catch(() => {});
      return { ok: true, ...res };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  async syncDisconnect() {
    await disconnect();
    await schedule();
    return { ok: true };
  },

  async syncNow() {
    await syncNow({ runCycle });
    return getSync().then(({ code, ...s }) => s);
  },

  async getPlatforms() {
    const { platforms } = await getPlatformConfig();
    return platforms;
  },

  // Fetch one listing right now and return the parsed result plus the start of the raw body.
  async testListing({ productId, platform, locationId }) {
    if ((await getSync()).mode === 'viewer') return requestRun(); // the team server checks, not this device
    const { platforms } = await getPlatformConfig({ refresh: true });
    await installHeaderRules(platforms);
    const { products, locations, settings } = await getState();
    const product = products.find((p) => p.id === productId);
    if (!product) return { ok: false, error: 'product_missing' };
    const location =
      perLocation(platforms[platform]) && locations.length
        ? locations.find((l) => l.id === locationId) || locations[0]
        : sessionLocation(locations, settings);
    if (!location) return { ok: false, error: 'no_location' };
    const listing = product.listings?.[platform];
    if (!listing?.pid) return { ok: false, error: 'no_listing_for_platform' };
    let restore = null;
    let obs;
    try {
      const spec = platforms[platform];
      if (switchesLocation(spec)) restore = await useLocation(platform, location, { platform: spec, home: sessionLocation(locations, settings) });
      let text = null;
      obs = await runJob({ product, platformKey: platform, listing, location }, spec, { debug: true, onText: (t) => { text = t; } });
      // Same price everywhere, delivery by pincode (Myntra): ask about this pincode too.
      if (spec?.delivery && obs.ok && location.pincode && text) {
        let item = null;
        try { item = myntraItem(JSON.parse(text)?.style, jobVars({ product, platformKey: platform, listing, location }, spec).size); } catch { item = null; }
        const answer = item ? await myntraCheck(spec, location.pincode, [item]) : null;
        const delivers = answer instanceof Map ? answer.get(item.skuId) : undefined;
        if (delivers === false) obs = { ...obs, inStock: false, serviceability: 'not_deliverable' };
        else if (delivers === true) obs = { ...obs, serviceability: 'deliverable' };
      }
    } catch (e) {
      return { ok: false, error: e.code || e.message, locationName: location.name };
    } finally {
      if (restore) await restore();
    }

    await persistListingUpdates([obs]);
    // Save the result so the popup grid shows it right away (without the raw body).
    const { raw, listingUpdate, ...row } = obs;
    row.runId = 'test';
    await addObservations([row]);
    const { latest = {} } = await chrome.storage.local.get('latest');
    latest[row.key] = mergeLatest(latest[row.key], row);
    await chrome.storage.local.set({ latest });
    return obs;
  },

  async previewChime({ kind }) {
    await playChime(kind === 'alert' ? 'alert' : 'soft');
    return { ok: true };
  },

  async telegramFindChat({ token }) {
    try {
      const chat = await findChat(token);
      return chat ? { ok: true, chat } : { ok: false, error: 'Send any message to your bot in Telegram first, then try again.' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  async telegramTest({ token, chatId }) {
    try {
      await sendTelegram({ telegramToken: token, telegramChatId: chatId },
        '<b>nazar</b> · Telegram alerts are on ✅\n\nYou will get a message here whenever a price drops below your benchmark, something goes out of stock, or a price changes.');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },

  async markSeen() {
    await clearUnseen();
    return { ok: true };
  },

  async testNotification() {
    // Mobile browsers may not have desktop notifications at all.
    if (!chrome.notifications) return { ok: false, level: 'unsupported' };
    const level = await chrome.notifications.getPermissionLevel();
    const id = `nazar-test-${Date.now()}`;
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title: 'Nazar · Notifications are on',
      message: 'This is what a price or stock change will look like. Click a real one to open the product.',
      contextMessage: 'Test notification',
    });
    const { notifLinks = {} } = await chrome.storage.session.get('notifLinks');
    notifLinks[id] = 'nazar:popup';
    await chrome.storage.session.set({ notifLinks });
    const { settings } = await getState();
    if (settings.chime) await playChime('soft');
    return { ok: true, level, chime: !!settings.chime };
  },

  async status() {
    const [{ runState }, { runProgress }, alarm] = await Promise.all([
      chrome.storage.local.get('runState'),
      chrome.storage.session.get('runProgress'),
      chrome.alarms.get(ALARM),
    ]);
    const live = runProgress && Date.now() - (runProgress.at || 0) < 2 * 60 * 1000 ? runProgress : null;
    return { runState: runState || {}, runProgress: live, nextRunAt: alarm?.scheduledTime ?? runState?.nextRunAt ?? null };
  },
};

// Clicking a change notification opens that product on the app (or the tracker for a summary).
chrome.notifications?.onClicked.addListener(async (id) => {
  const { notifLinks = {} } = await chrome.storage.session.get('notifLinks');
  const link = notifLinks[id];
  chrome.notifications.clear(id);
  if (link && link.startsWith('http')) chrome.tabs.create({ url: link });
  else chrome.tabs.create({ url: chrome.runtime.getURL('ui/popup.html?tab=1') });
});

// Restore the toolbar badge when the browser or worker starts.
chrome.storage.local.get('unseen').then(({ unseen }) => showBadge(unseen)).catch(() => {});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const fn = handlers[msg?.type];
  if (!fn) return false;
  fn(msg)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});
