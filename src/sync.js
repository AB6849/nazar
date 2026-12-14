// Team sync through the Nazar relay (relay/ folder, a Cloudflare Worker).
//
//   mode 'server': this device checks prices, uploads every check and change, and picks up
//                  product edits and "Run now" requests from viewers.
//   mode 'viewer': this device never visits the shops. It pulls prices, history and changes
//                  from the relay, and shows them (popup, history, desktop notifications).
//   mode 'off':    works alone, as before.
//
// Kept in chrome.storage.local under `sync` (not in `settings`, so backups never carry the team code).

import { getObservations, addObservations, pruneOlderThan } from './store.js';
import { notifyEvents, addUnseen, eventKey, uniqueEvents } from './alerts.js';
import { playChime } from './chime.js';
import { getState, DEFAULT_SETTINGS } from './state.js';
import { getPlatformConfig } from './config.js';
import { SPOT_HEARTBEAT_MS, isSpot } from './history.js';

export const SYNC_ALARM = 'sync';
const PUSH_CHUNK = 2000;
const MAX_PAGES_PER_POLL = 25;
// When a server first connects, upload only the last day (the free database plan has a daily write limit).
const FIRST_PUSH_WINDOW_MS = 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

export async function getSync() {
  const { sync } = await chrome.storage.local.get('sync');
  return { mode: 'off', ...(sync || {}) };
}

async function patchSync(patch) {
  const next = { ...(await getSync()), ...patch };
  await chrome.storage.local.set({ sync: next });
  return next;
}

export const isViewer = async () => (await getSync()).mode === 'viewer';

const cleanUrl = (u) => String(u || '').trim().replace(/\/+$/, '');

export async function api(sync, method, path, body) {
  const res = await fetch(`${cleanUrl(sync.url)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${sync.code}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000), // a stalled connection must not hang the minute sync or a check
  });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !data?.ok) {
    const err = new Error(data?.error || `relay_http_${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- shared config (products, pincodes, which pincode the browser address is) ----------

// Settings that control the team server, so any device on the team can change them.
// Desktop notifications and the chime stay per device.
export const TEAM_SETTINGS = [
  'intervalMinutes', 'requestDelayMs', 'jitterMs', 'maxConsecutiveFailures', 'enabledPlatforms',
  'priceAlertPct', 'notifyStock', 'telegramToken', 'telegramChatId', 'webhookUrl', 'configUrl', 'retentionDays',
];
const pickTeam = (settings) => Object.fromEntries(TEAM_SETTINGS.map((k) => [k, settings[k] ?? null]));

async function localConfig(sync) {
  const { products, locations, settings } = await getState();
  const cfg = { products, locations, sessionLocationId: settings.sessionLocationId || null, teamSettings: pickTeam(settings) };
  // A viewer that hasn't received the team's settings yet must not overwrite them with its own.
  if (sync.mode === 'viewer' && !sync.hasTeamSettings) delete cfg.teamSettings;
  return cfg;
}
const configJson = (c) => JSON.stringify([c.products, c.locations, c.sessionLocationId ?? null, c.teamSettings ?? null]);

async function applyRemoteConfig(cfg, version) {
  const sync = await getSync();
  const hasTeamSettings = !!cfg.teamSettings || !!sync.hasTeamSettings;
  const { settings = {} } = await chrome.storage.local.get('settings');
  const nextSettings = { ...settings, sessionLocationId: cfg.sessionLocationId ?? null, ...(cfg.teamSettings ? pickTeam(cfg.teamSettings) : {}) };
  // Record what we're applying first, so the storage change it causes isn't pushed straight back.
  const applied = { products: cfg.products || [], locations: cfg.locations || [], sessionLocationId: cfg.sessionLocationId ?? null, teamSettings: pickTeam({ ...DEFAULT_SETTINGS, ...nextSettings }) };
  if (sync.mode === 'viewer' && !hasTeamSettings) delete applied.teamSettings;
  await patchSync({ configVersion: version, configJson: configJson(applied), hasTeamSettings });
  await chrome.storage.local.set({ products: applied.products, locations: applied.locations, settings: nextSettings });
}

/** Upload products, pincodes and team settings if they were changed on this device since the last sync. */
export async function pushConfigIfChanged() {
  const sync = await getSync();
  if (sync.mode === 'off' || !sync.code) return false;
  const cfg = await localConfig(sync);
  const j = configJson(cfg);
  if (j === sync.configJson) return false;
  const { version } = await api(sync, 'PUT', '/v1/config', cfg);
  await patchSync({ configVersion: version, configJson: j });
  return true;
}

// ---------- connect ----------

export async function createTeam({ url, setupKey, name }) {
  const res = await fetch(`${cleanUrl(url)}/v1/teams`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${setupKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => null);
  if (!data?.ok) throw new Error(data?.error || `relay_http_${res.status}`);
  return data.code;
}

/**
 * Join a team. If the team already has a product list, this device takes it;
 * otherwise this device's list becomes the team's.
 */
export async function connect({ mode, url, code }) {
  if (!['server', 'viewer'].includes(mode)) throw new Error('bad_mode');
  const probe = { url: cleanUrl(url), code: String(code || '').trim() };
  const hello = await api(probe, 'GET', '/v1/hello');
  await chrome.storage.local.remove('pushSent'); // a new connection starts its uploads afresh
  await chrome.storage.local.set({
    sync: {
      mode, ...probe, team: hello.team, connectedAt: Date.now(),
      obsCursor: 0, eventsCursor: 0, backfilled: false,
      lastPushTs: mode === 'server' ? Date.now() - FIRST_PUSH_WINDOW_MS : 0,
      lastPushEventTs: Date.now(),
    },
  });
  if (hello.configVersion > 0) {
    const pull = await api(probe, 'GET', `/v1/pull?config=-1&role=server`);
    if (pull.config) await applyRemoteConfig(pull.config, pull.configVersion);
  } else {
    await pushConfigIfChanged();
  }
  await chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 1, when: Date.now() + 1000 });
  return { team: hello.team, tookTeamList: hello.configVersion > 0 };
}

export async function disconnect() {
  await chrome.storage.local.set({ sync: { mode: 'off' } });
  await chrome.alarms.clear(SYNC_ALARM);
}

export async function ensureSyncAlarm() {
  const sync = await getSync();
  if (sync.mode === 'off') return chrome.alarms.clear(SYNC_ALARM);
  const a = await chrome.alarms.get(SYNC_ALARM);
  if (!a) await chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 1 });
}

// ---------- server ----------

// Only what's new goes to the relay: a check is uploaded when its result differs from the last one
// uploaded for that product, app and pincode, and otherwise once an hour, so the history still
// shows it was being checked. Cuts relay writes about 10x.
export const HEARTBEAT_MS = 60 * 60 * 1000;
const resultOf = (o) => JSON.stringify([o.ok, o.price ?? null, o.mrp ?? null, o.inStock ?? null, !!o.discontinued, o.error ?? null]);

/** Which checks to upload, and the updated "last uploaded" record. Pure, for testing. */
// `beatFor(o)` may give a longer heartbeat for some readings (coverage spots: SPOT_HEARTBEAT_MS).
export function changesOnly(rows, sent = {}, heartbeatMs = HEARTBEAT_MS, beatFor = null) {
  const next = { ...sent };
  const keep = [];
  for (const o of [...rows].sort((a, b) => a.ts - b.ts)) {
    const k = o.key || `${o.productId}|${o.platform}|${o.locationId}`;
    const r = resultOf(o);
    const last = next[k];
    const beat = beatFor?.(o) ?? heartbeatMs;
    // A little slack so an hourly reading isn't skipped because a run started a few seconds early.
    if (last && last.r === r && o.ts - last.ts < beat - 5 * 60 * 1000) continue;
    keep.push(o);
    next[k] = { r, ts: o.ts };
  }
  // Forget series not uploaded in a week (deleted products).
  const cutoff = Date.now() - 7 * 86400000;
  for (const [k, v] of Object.entries(next)) if (v.ts < cutoff) delete next[k];
  return { keep, sent: next };
}

/** Upload checks and changes the relay doesn't have yet. Safe to call any time; catches up after failures. */
export async function serverPush() {
  let sync = await getSync();
  if (sync.mode !== 'server') return { skipped: true };
  const { latest, runState, locations = [] } = await getState();
  const spots = new Set(locations.filter(isSpot).map((l) => l.id));
  const { recentEvents = [] } = await chrome.storage.local.get('recentEvents');
  const events = recentEvents.filter((e) => e.ts > (sync.lastPushEventTs || 0)).reverse();
  const all = (await getObservations({ since: (sync.lastPushTs || 0) + 1 })).filter((o) => o.runId !== 'test');
  if (!all.length && !events.length) return { pushed: 0 };
  const { pushSent = {} } = await chrome.storage.local.get('pushSent');
  const { keep: rows, sent } = changesOnly(all, pushSent, HEARTBEAT_MS, (o) => (spots.has(o.locationId) ? SPOT_HEARTBEAT_MS : null));
  const newestTs = all.reduce((m, o) => Math.max(m, o.ts), sync.lastPushTs || 0);

  for (let i = 0; i < Math.max(rows.length, 1); i += PUSH_CHUNK) {
    const chunk = rows.slice(i, i + PUSH_CHUNK);
    const last = i + PUSH_CHUNK >= rows.length;
    await api(sync, 'POST', '/v1/push', {
      observations: chunk,
      events: last ? events : [],
      latest: last ? latest : undefined,
      runState: last ? runState : undefined,
    });
    const maxTs = chunk.reduce((m, o) => Math.max(m, o.ts), sync.lastPushTs || 0);
    // The newest alert sent, whatever order the list is in (one run's alerts aren't in time order).
    sync = await patchSync({ lastPushTs: maxTs, ...(last && events.length ? { lastPushEventTs: Math.max(sync.lastPushEventTs || 0, ...events.map((e) => e.ts)) } : {}) });
  }
  // Checks that were skipped as unchanged count as handled too.
  await chrome.storage.local.set({ pushSent: sent });
  await patchSync({ lastPushTs: newestTs, lastSyncAt: Date.now(), lastError: null });
  return { pushed: rows.length, skipped: all.length - rows.length, events: events.length };
}

// A check in progress, as the team sees it: started, done of total, when the count last moved, and per
// app. Sent with the minute poll, so the website shows live progress and a stuck check within minutes
// (from 8 to 12 Dec 2026 a stuck check looked like nothing at all).
async function runProgressNow() {
  if (!chrome.storage?.session) return null;
  const { runProgress } = await chrome.storage.session.get('runProgress');
  return runProgress || null;
}
export function progressParam(p) {
  if (!p?.total) return '';
  const compact = {
    s: p.startedAt || Number(String(p.runId || '').split('_')[1]) || null,
    d: p.done,
    t: p.total,
    m: p.movedAt || p.at || null,
    a: Object.fromEntries(Object.entries(p.apps || {}).map(([k, v]) => [k, [v.done, v.total]])),
  };
  return `&progress=${encodeURIComponent(JSON.stringify(compact))}`;
}

/** Every minute on the server: send edits, take viewers' edits, honour "Run now". */
async function serverPoll({ runCycle }) {
  await pushConfigIfChanged();
  const sync = await getSync();
  const pull = await api(sync, 'GET', `/v1/pull?role=server&config=${sync.configVersion ?? -1}${progressParam(await runProgressNow())}`);
  if (pull.config && pull.configVersion !== sync.configVersion) await applyRemoteConfig(pull.config, pull.configVersion);
  await serverPush();
  if (pull.runRequestedAt && pull.runRequestedAt > (sync.runRequestSeen || sync.connectedAt || 0)) {
    await patchSync({ runRequestSeen: pull.runRequestedAt });
    await runCycle('team');
  }
}

// ---------- viewer ----------

async function viewerPoll() {
  await pushConfigIfChanged();
  let sync = await getSync();
  const newEvents = [];
  let pull;
  for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
    pull = await api(sync, 'GET', `/v1/pull?obs=${sync.obsCursor || 0}&events=${sync.eventsCursor || 0}&config=${sync.configVersion ?? -1}`);
    if (pull.observations.length) await addObservations(pull.observations.map((o) => ({ ...o, fromServer: true })));
    newEvents.push(...pull.events);
    if (pull.config && pull.configVersion !== sync.configVersion) await applyRemoteConfig(pull.config, pull.configVersion);
    sync = await patchSync({ obsCursor: pull.obsCursor, eventsCursor: pull.eventsCursor });
    if (!pull.more) break;
  }

  const { recentEvents = [] } = await chrome.storage.local.get('recentEvents');
  const newestFirst = [...newEvents].reverse();
  await chrome.storage.local.set({
    ...(pull.latest ? { latest: pull.latest } : {}),
    ...(pull.runState ? { runState: { ...pull.runState, fromServer: true, serverSeenAt: pull.serverSeenAt } } : {}),
    ...(newEvents.length ? { recentEvents: uniqueEvents([...newestFirst, ...recentEvents]).slice(0, 200) } : {}),
  });

  // The first pull is old history: file it away quietly. After that, every change is news
  // (once: an alert this device already has isn't shown again).
  const seen = new Set(recentEvents.map(eventKey));
  const fresh = uniqueEvents(newEvents).filter((e) => !seen.has(eventKey(e)));
  if (sync.backfilled && fresh.length) {
    const { products, settings } = await getState();
    const { platforms } = await getPlatformConfig();
    const productsById = Object.fromEntries(products.map((p) => [p.id, p]));
    await addUnseen(fresh).catch(() => {});
    if (settings.notify) await notifyEvents(fresh, platforms, productsById).catch(() => {});
    if (settings.chime) await playChime(fresh.some((e) => e.type === 'out_of_stock' || e.type === 'below_map') ? 'alert' : 'soft').catch(() => {});
  }
  await patchSync({ backfilled: true, lastSyncAt: Date.now(), lastError: null, serverSeenAt: pull.serverSeenAt });

  // Viewers don't run checks, so trim old history here.
  const { settings } = await getState();
  const { lastPruneAt = 0 } = await chrome.storage.local.get('lastPruneAt');
  if (settings.retentionDays && Date.now() - lastPruneAt > DAY) {
    await pruneOlderThan(Date.now() - settings.retentionDays * DAY);
    await chrome.storage.local.set({ lastPruneAt: Date.now() });
  }
  return { events: newEvents.length };
}

let polling = null;
/** Run one sync round for this device's role. Never throws; the error is saved for the Settings page. */
export function syncNow(deps) {
  polling ||= (async () => {
    const sync = await getSync();
    try {
      if (sync.mode === 'server') await serverPoll(deps);
      else if (sync.mode === 'viewer') await viewerPoll();
    } catch (e) {
      await patchSync({ lastError: e.message, lastErrorAt: Date.now() });
    }
  })().finally(() => { polling = null; });
  return polling;
}

/** Viewer's "Run now": ask the server to check. */
export async function requestRun() {
  const sync = await getSync();
  await api(sync, 'POST', '/v1/run');
  return { ok: true, remote: true };
}

/**
 * A fetch() that goes through the team relay, for public store pages this device has no
 * permission to read (Shopify stores added from another device). Null when not on a team.
 */
export async function relayFetcher() {
  const sync = await getSync();
  if (sync.mode === 'off' || !sync.code) return null;
  return async (url, init = {}) => {
    const res = await fetch(`${cleanUrl(sync.url)}/v1/fetch?url=${encodeURIComponent(url)}`, {
      headers: { Authorization: `Bearer ${sync.code}` },
      signal: init.signal,
    });
    // The relay answers with the store's own status and body.
    return new Response(await res.text(), { status: Number(res.headers.get('x-upstream-status')) || res.status });
  };
}
