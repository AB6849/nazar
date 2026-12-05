// Always-on page for a spare phone or laptop left running Nazar.
// - Keeps the screen awake (Wake Lock), so Android doesn't freeze the browser.
// - Starts a check itself if the scheduled one is overdue (mobile browsers can pause alarms).
// - Plays the chime here when the browser has no offscreen audio.
import { $, h, send, ago, liveProgress, productUrl } from './shared.js';
import { describeEvent, uniqueEvents } from '../src/alerts.js';
import { play } from './chime-player.js';

let platforms = {};
let wakeLock = null;
let lastNudge = 0;

async function keepAwake() {
  try {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    // Some browsers never answer this request; don't let it hold anything up.
    wakeLock = await Promise.race([navigator.wakeLock.request('screen'), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
    wakeLock.addEventListener('release', () => { wakeLock = null; render(); });
  } catch {
    wakeLock = null;
  }
  render();
}

const mins = (ts) => {
  if (!ts) return '—';
  const m = Math.round((ts - Date.now()) / 60000);
  return m <= 0 ? 'now' : `${m} min`;
};

async function render() {
  const [{ runState = {}, runProgress, nextRunAt } = {}, store] = await Promise.all([
    send('status').catch(() => ({})),
    chrome.storage.local.get(['products', 'settings', 'recentEvents']),
  ]);
  const settings = store.settings || {};
  const products = store.products || [];
  const prices = products.reduce((n, p) => n + Object.keys(p.listings || {}).length, 0);
  const progress = liveProgress(runProgress);
  const interval = (settings.intervalMinutes || 10) * 60000;
  const overdue = !progress && runState.lastRunAt && Date.now() - runState.lastRunAt > interval + 90000;

  $('#pulse').className = `pulse ${progress ? 'busy' : overdue ? 'warn' : ''}`;
  $('#state').textContent = progress
    ? `Checking prices… ${progress.done} of ${progress.total}`
    : overdue ? 'Check overdue, starting one now' : products.length ? 'Watching your shelves' : 'Add products in Settings to start';
  $('#bar').hidden = !progress;
  if (progress) $('#bar i').style.width = `${Math.round((progress.done / Math.max(progress.total, 1)) * 100)}%`;

  $('#last').textContent = runState.lastRunAt ? ago(runState.lastRunAt).replace(' ago', '') : '—';
  $('#next').textContent = progress ? 'running' : mins(nextRunAt || (runState.lastRunAt ? runState.lastRunAt + interval : 0));
  $('#watch').textContent = String(prices);

  const tg = !!(settings.telegramToken && settings.telegramChatId);
  $('#checks').replaceChildren(
    line(!!wakeLock, wakeLock ? 'Screen kept awake' : 'Screen may sleep. Tap anywhere on this page to keep it awake'),
    line(tg, tg ? 'Telegram alerts on' : 'Telegram alerts off. Set them up in Settings → Alerts so changes reach your own phone'),
    line(settings.chime !== false, settings.chime !== false ? 'Chime on' : 'Chime off'),
  );

  const events = uniqueEvents(store.recentEvents || []).slice(0, 12);
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const linkFor = (e) => { const l = byId[e.productId]?.listings?.[e.platform]; return l ? productUrl(platforms[e.platform], l) : null; };
  $('#events').replaceChildren(...(events.length
    ? events.map((e) => {
        const text = describeEvent(e, platforms[e.platform]?.label);
        const head = h('b', {}, text.split(': ')[0]);
        return h('div', { class: 'ev' }, h('time', {}, ago(e.ts).replace(' ago', '')),
          linkFor(e) ? h('a', { href: linkFor(e), target: '_blank', rel: 'noopener', class: 'ev-link' }, head) : head,
          h('small', {}, text.split(': ').slice(1).join(': ')));
      })
    : [h('div', { class: 'empty' }, 'No changes yet. They will appear here, on Telegram, and with a chime.')]));

  // Mobile browsers can pause background alarms: nudge a run if one is overdue (at most every 2 min).
  if (overdue && Date.now() - lastNudge > 120000) {
    lastNudge = Date.now();
    send('runNow').catch(() => {});
  }
}

const line = (ok, text) => h('div', {}, h('span', { class: ok ? 'ok' : 'no' }, ok ? '✓' : '!'), h('span', {}, text));

$('#run').addEventListener('click', () => { send('runNow'); setTimeout(render, 400); });
document.addEventListener('click', () => { if (!wakeLock) keepAwake(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });

chrome.storage.onChanged.addListener(() => render());
chrome.runtime.onMessage?.addListener((msg) => {
  if (msg?.target === 'page' && msg.type === 'chime') play(msg.kind, msg.volume);
  return false;
});

(async () => {
  platforms = await send('getPlatforms').catch(() => ({}));
  render();
  keepAwake();
  setInterval(render, 30000);
})();
