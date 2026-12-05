import { withDerived } from './engine/template.js';
import { sizeFromProduct } from './size.js';
export { sizeFromProduct };
import { mergeLatest } from './latest.js';
import { getPlatformConfig, refreshRemoteConfig } from './config.js';
import { installHeaderRules } from './dnr.js';
import { fetchListing } from './engine/fetcher.js';
import { getState, seriesKey } from './state.js';
import { addObservations, pruneOlderThan } from './store.js';
import { computeEvents, notifyEvents, postWebhook, addUnseen } from './alerts.js';
import { playChime } from './chime.js';
import { telegramChanges } from './telegram.js';
import { resolveInstamartVariant } from './resolvers.js';
import { getSync, serverPush, relayFetcher } from './sync.js';
import { perLocation, useLocation } from './locations.js';

// Platform `resolver` hooks: turn an ID that didn't work into one that does.
const RESOLVERS = { instamartVariant: (listing) => resolveInstamartVariant(listing.pid) };
const RESOLVE_ON = new Set(['root_not_found', 'empty_list', 'extract_no_match']);
const RESOLVE_RETRY_MS = 6 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A live run refreshes its lock every 15s; one silent for 2 min died (e.g. Chrome stopped the worker).
const LOCK_STALE_MS = 2 * 60 * 1000;
const HEARTBEAT_MS = 15 * 1000;
const DAY = 24 * 60 * 60 * 1000;

// Used for session platforms when no location has been added yet.
export const BROWSER_LOCATION = { id: 'browser', name: "Browser's saved address" };

export function sessionLocation(locations, settings) {
  return locations.find((l) => l.id === settings.sessionLocationId) || locations[0] || BROWSER_LOCATION;
}

/**
 * Expand products × platforms × locations into jobs.
 * - "headers" platforms (Blinkit, JioMart) take lat/long per request,
 *   so they run once per location.
 * - "session" platforms (Zepto, Instamart, Flipkart Minutes, Amazon Now, BigBasket, DMart) price
 *   by the address saved in the browser, so they run once, tagged with the
 *   location Settings says that address matches.
 */
export function buildJobs({ products, locations, settings }, platforms) {
  const enabled = settings.enabledPlatforms;
  const sessionLoc = sessionLocation(locations, settings);
  const jobs = [];

  for (const product of products) {
    if (product.paused) continue;
    for (const [platformKey, listing] of Object.entries(product.listings || {})) {
      const platform = platforms[platformKey];
      if (!platform || !listing?.pid) continue;
      if (enabled && !enabled.includes(platformKey)) continue;
      // Per-pincode apps run once per pincode (cookie-based ones fall back to the browser's address with no pincodes).
      const locs = perLocation(platform) && (platform.locationMode === 'headers' || locations.length) ? locations : [sessionLoc];
      for (const location of locs) jobs.push({ product, platformKey, listing, location });
    }
  }
  return jobs;
}

export function jobVars({ listing, location, platformKey, product }, platform) {
  return withDerived(platform, {
    size: platform.sizeFromProduct ? listing.size || sizeFromProduct(product) : undefined,
    ...(platform.vars || {}),
    ...listing,
    latitude: location.latitude,
    longitude: location.longitude,
    pincode: location.pincode,
    storeId: location.storeIds?.[platformKey],
  });
}

// Sites on the brand's own domain (Shopify) need the user's OK per domain.
export const siteOrigin = (domain) => `https://${domain}/*`;

export async function runJob(job, platform, opts = {}) {
  const host = platform.hostVar && job.listing[platform.hostVar];
  const allowed = !host || !chrome.permissions || (await chrome.permissions.contains({ origins: [siteOrigin(host)] }));
  // No permission for this store on this device (e.g. a teammate added it from their Mac):
  // the team relay fetches the store's public product data instead.
  const viaRelay = !allowed ? await relayFetcher() : null;
  let res = allowed || viaRelay
    ? await fetchListing(platform, jobVars(job, platform), { ...opts, ...(viaRelay ? { fetchImpl: viaRelay } : {}) })
    : { ok: false, error: 'needs_site_access' };
  const { product, platformKey, location } = job;
  let { listing } = job;
  let listingUpdate = null;

  const resolver = RESOLVERS[platform.resolver];
  const recentlyFailed = listing.resolveFailedAt && Date.now() - listing.resolveFailedAt < RESOLVE_RETRY_MS;
  if (!res.ok && resolver && RESOLVE_ON.has(res.error) && !listing.resolvedFrom && (!recentlyFailed || opts.debug)) {
    opts.onNote?.('Matching product IDs…');
    const r = await resolver(listing);
    opts.onNote?.(null);
    if (r.variantId) {
      listing = { ...listing, pid: r.variantId, resolvedFrom: listing.pid };
      res = await fetchListing(platform, jobVars({ ...job, listing }, platform), opts);
      listingUpdate = listing;
    } else {
      listingUpdate = { ...listing, resolveFailedAt: Date.now() };
      res = { ...res, error: r.error || res.error };
    }
  } else if (!res.ok && resolver && RESOLVE_ON.has(res.error) && listing.resolveFailedAt && !listing.resolvedFrom) {
    // Already tried to match this ID and failed: keep saying so instead of a vaguer error.
    res = { ...res, error: 'instamart_unresolved' };
  }

  return {
    listingUpdate,
    ts: Date.now(),
    key: seriesKey(product.id, platformKey, location.id),
    productId: product.id,
    productName: product.name,
    sku: product.sku || '',
    platform: platformKey,
    pid: listing.pid,
    locationId: location.id,
    locationName: location.name,
    ok: !!res.ok,
    price: res.price ?? null,
    mrp: res.mrp ?? null,
    inStock: res.ok ? !!res.inStock : null,
    discontinued: !!res.discontinued,
    title: res.title ?? null,
    unit: res.unit ?? null,
    image: res.image ?? null,
    serviceability: res.serviceability ?? null,
    pageLocation: res.pageLocation ?? null,
    source: res.source ?? null, // which rule gave the price/MRP, and the page text around it
    error: res.ok ? null : res.error,
    status: res.status ?? null,
    ms: res.ms ?? null,
    ...(opts.debug ? { raw: res.raw } : {}),
  };
}

// Save IDs a resolver fixed (or the time it failed) back onto the products.
export async function persistListingUpdates(observations) {
  const updates = observations.filter((o) => o.listingUpdate);
  if (!updates.length) return;
  const { products = [] } = await chrome.storage.local.get('products');
  for (const o of updates) {
    const p = products.find((x) => x.id === o.productId);
    if (p?.listings?.[o.platform]) p.listings[o.platform] = o.listingUpdate;
  }
  await chrome.storage.local.set({ products });
}

export async function runCycle(trigger = 'alarm') {
  // A viewer device never visits the shops; the team's server does.
  if ((await getSync()).mode === 'viewer') return { skipped: 'viewer' };
  const { runLock } = await chrome.storage.session.get('runLock');
  if (runLock && Date.now() - runLock < LOCK_STALE_MS) return { skipped: 'already_running' };
  await chrome.storage.session.set({ runLock: Date.now() });

  const runId = `run_${Date.now()}`;
  const startedAt = Date.now();
  const heartbeat = setInterval(async () => {
    const { runProgress } = await chrome.storage.session.get('runProgress');
    await chrome.storage.session.set({ runLock: Date.now(), ...(runProgress ? { runProgress: { ...runProgress, at: Date.now() } } : {}) });
  }, HEARTBEAT_MS);
  try {
    await refreshRemoteConfig();
    const { platforms } = await getPlatformConfig({ refresh: true });
    await installHeaderRules(platforms);

    const state = await getState();
    const { settings } = state;
    const jobs = buildJobs(state, platforms);
    const total = jobs.length;
    const observations = [];
    const skippedPlatforms = {};

    // Written after every check so the popup and settings page fill in live.
    const latest = { ...state.latest };
    const recordLatest = (obs) => {
      const { listingUpdate, ...o } = obs;
      latest[o.key] = mergeLatest(latest[o.key], o);
      if (!obs.image && latest[o.key].image) obs.image = latest[o.key].image;
      return chrome.storage.local.set({ latest });
    };

    const byPlatform = {};
    for (const j of jobs) (byPlatform[j.platformKey] ||= []).push(j);

    // Per-app progress for the UI: how many done, and what it's doing right now.
    const apps = Object.fromEntries(Object.entries(byPlatform).map(([k, l]) => [k, { done: 0, total: l.length, note: null }]));
    const pushProgress = () => chrome.storage.session.set({ runProgress: { runId, done: observations.length, total, at: Date.now(), apps } });
    const setNote = (key, note) => { apps[key].note = note; pushProgress(); };
    const skippedObs = (job, reason) => ({
      ts: Date.now(),
      key: seriesKey(job.product.id, job.platformKey, job.location.id),
      productId: job.product.id,
      productName: job.product.name,
      sku: job.product.sku || '',
      platform: job.platformKey,
      pid: job.listing.pid,
      locationId: job.location.id,
      locationName: job.location.name,
      ok: false,
      error: 'skipped_after_failures',
      skippedBecause: reason,
    });

    // Platforms run in parallel; requests within a platform run one at a time,
    // spaced out, with a circuit breaker so a blocked platform isn't hammered.
    await Promise.all(
      Object.entries(byPlatform).map(async ([key, list]) => {
        let consecutiveFails = 0;
        // Cookie-located apps (Zepto, Instamart): check one pincode at a time, switching the app's location between them.
        const cookieMode = platforms[key].locationMode === 'cookies';
        if (cookieMode) list.sort((a, b) => String(a.location.id).localeCompare(String(b.location.id)));
        let restore = null;
        let atLocation = null;
        let locationError = null;
        try {
        for (let i = 0; i < list.length; i++) {
          if (i > 0) await sleep(settings.requestDelayMs + Math.random() * settings.jitterMs);
          if (cookieMode && list[i].location.id !== atLocation) {
            if (restore) await restore();
            restore = null;
            atLocation = list[i].location.id;
            locationError = null;
            try {
              restore = await useLocation(key, list[i].location);
            } catch (e) {
              locationError = e.code || 'location_failed';
            }
          }
          const obs = locationError
            ? { ...skippedObs(list[i], locationError), error: locationError, skippedBecause: undefined }
            : await runJob(list[i], platforms[key], { onNote: (n) => setNote(key, n) });
          obs.runId = runId;
          observations.push(obs);
          apps[key].done++;
          await recordLatest(obs);
          await pushProgress();

          // An app not delivering to one pincode isn't the app failing.
          if (locationError) continue;
          consecutiveFails = obs.ok ? 0 : consecutiveFails + 1;
          if (consecutiveFails >= settings.maxConsecutiveFailures) {
            skippedPlatforms[key] = { reason: obs.error, skipped: list.length - i - 1 };
            // Mark the rest as skipped so they show a reason instead of waiting forever.
            for (const job of list.slice(i + 1)) {
              const s = { ...skippedObs(job, obs.error), runId };
              observations.push(s);
              apps[key].done++;
              await recordLatest(s);
            }
            await pushProgress();
            break;
          }
        }
        } finally {
          if (restore) await restore();
        }
      })
    );

    await persistListingUpdates(observations);
    for (const o of observations) delete o.listingUpdate;
    await addObservations(observations);

    const productsById = Object.fromEntries(state.products.map((p) => [p.id, p]));
    // Alert on the confirmed values (stock flips need two matching checks), not the raw reading.
    // Same for prices: a wild jump only counts once it has read the same twice.
    const confirmed = observations.map((o) => (o.ok && latest[o.key]?.ok ? { ...o, inStock: latest[o.key].inStock, price: latest[o.key].price, mrp: latest[o.key].mrp, suppressed: latest[o.key].suppressed } : o));
    const events = computeEvents(confirmed, state.latest, productsById, settings);

    const finishedAt = Date.now();
    const totals = {
      jobs: total,
      ok: observations.filter((o) => o.ok).length,
      failed: observations.filter((o) => !o.ok).length,
      events: events.length,
    };

    const recentEvents = [...[...events].sort((a, b) => b.ts - a.ts), ...((await chrome.storage.local.get('recentEvents')).recentEvents || [])].slice(0, 200);
    const nextAlarm = await chrome.alarms.get('tick');

    await chrome.storage.local.set({
      latest,
      recentEvents,
      runState: {
        lastRunId: runId,
        lastRunAt: startedAt,
        lastRunMs: finishedAt - startedAt,
        lastTrigger: trigger,
        lastTotals: totals,
        skippedPlatforms,
        nextRunAt: nextAlarm?.scheduledTime ?? null,
      },
    });

    await addUnseen(events).catch(() => {});
    await telegramChanges(settings, events, platforms, productsById).catch((e) => console.warn('telegram failed', e.message));
    if (settings.notify) await notifyEvents(events, platforms, productsById).catch(() => {});
    if (settings.chime && events.length) await playChime(events.some((e) => e.type === 'out_of_stock' || e.type === 'below_map') ? 'alert' : 'soft');
    if (settings.webhookUrl) {
      const hook = await postWebhook(settings.webhookUrl, {
        source: 'nazar',
        runId,
        startedAt,
        finishedAt,
        totals,
        events,
        observations,
      });
      if (hook.error) await chrome.storage.local.set({ lastWebhookError: { at: finishedAt, error: hook.error } });
    }

    await maybePrune(settings.retentionDays);
    // Team server: send this run to the viewers right away (the minute sync retries if this fails).
    await serverPush().catch(() => {});
    return { ok: true, runId, totals, skippedPlatforms };
  } finally {
    clearInterval(heartbeat);
    await chrome.storage.session.remove(['runLock', 'runProgress']);
  }
}

async function maybePrune(retentionDays) {
  const { lastPruneAt = 0 } = await chrome.storage.local.get('lastPruneAt');
  if (Date.now() - lastPruneAt < DAY || !retentionDays) return;
  await pruneOlderThan(Date.now() - retentionDays * DAY);
  await chrome.storage.local.set({ lastPruneAt: Date.now() });
}
