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
import { checkedPerLocation, checkedHere, switchesLocation, useLocation } from './locations.js';
import { loadItems, saveItems, rememberItem, knownItem, myntraCheck } from './delivery.js';
import { isTransient, unblock, nextPace, loadPacing, savePacing } from './heal.js';
import { batchGroups, readBrand, agrees } from './batch.js';

// Platform `resolver` hooks: turn an ID that didn't work into one that does.
const RESOLVERS = { instamartVariant: (listing) => resolveInstamartVariant(listing.pid) };
const RESOLVE_ON = new Set(['root_not_found', 'empty_list', 'extract_no_match']);
const RESOLVE_RETRY_MS = 6 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A live run refreshes its lock every 15s; one silent for 2 min died (e.g. Chrome stopped the worker).
const LOCK_STALE_MS = 2 * 60 * 1000;
// No check may run longer than this. A request that never answers used to hang a check forever while
// its heartbeat kept the lock fresh, so every later check was turned away as "already running": the
// phone checked nothing from 8 to 12 Dec 2026 while still syncing every minute. Now a shop still busy
// at the limit is cut off (its unchecked products read "timed_out"), and the lock stops being renewed.
export const maxRunMs = (settings) => Math.max(20, Number(settings?.intervalMinutes || 10) * 1.5) * 60000;
const HEARTBEAT_MS = 15 * 1000;
const DAY = 24 * 60 * 60 * 1000;
// Scheduled checks spread each shop's requests over this share of the interval instead of firing
// them back to back: shops see a steady trickle, not a burst every half hour.
export const SPREAD_SHARE = 0.5;

/** Brand-page reading -> the same observation a product page gives. */
export function listObservation(job, it) {
  const { product, platformKey, listing, location } = job;
  const rule = { rule: 'brand page (many products on one page)' };
  return {
    ts: Date.now(),
    key: seriesKey(product.id, platformKey, location.id),
    productId: product.id,
    productName: product.name,
    sku: product.sku || '',
    platform: platformKey,
    pid: listing.pid,
    locationId: location.id,
    locationName: location.name,
    ok: true,
    price: it.price ?? null,
    mrp: it.mrp ?? it.price ?? null,
    inStock: !!it.inStock,
    discontinued: false,
    title: it.title ?? null,
    unit: null,
    image: it.image ?? null,
    serviceability: null,
    pageLocation: null,
    source: { price: rule, mrp: rule },
    via: 'brand_page',
    error: null,
    status: 200,
    ms: null,
  };
}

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
      // A location limited to some apps (a coverage spot for one app's dark store) is skipped by the others.
      const here = locations.filter((l) => checkedHere(l, platformKey));
      const locs = checkedPerLocation(platform) && (platform.locationMode === 'headers' || here.length) ? here : [sessionLoc];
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
  // A page that says where it delivers (Amazon's "Deliver to"): a reading for another pincode isn't this one's.
  if (res.ok && platform.checkPincode && location.pincode && res.pageLocation && !String(res.pageLocation).includes(String(location.pincode))) {
    res = { ...res, ok: false, error: 'wrong_location' };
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
    // The dark store that answered, where the page says (Blinkit merchant_id, Instamart podId).
    ...(res.ok && res.storeId != null && res.storeId !== '' ? { store: String(res.storeId) } : {}),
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
  let runLimitMs = 45 * 60000; // set from the interval once settings are read
  const heartbeat = setInterval(async () => {
    if (Date.now() - startedAt > runLimitMs + 5 * 60000) return; // hung past the limit: let the lock go stale
    const { runProgress } = await chrome.storage.session.get('runProgress');
    await chrome.storage.session.set({ runLock: Date.now(), ...(runProgress ? { runProgress: { ...runProgress, at: Date.now() } } : {}) });
  }, HEARTBEAT_MS);
  try {
    await refreshRemoteConfig();
    const { platforms } = await getPlatformConfig({ refresh: true });
    await installHeaderRules(platforms);

    const state = await getState();
    const { settings } = state;
    runLimitMs = settings.runLimitMs ?? maxRunMs(settings); // (a setting only so tests needn't wait)
    const timedOut = {};
    const sameStore = {}; // per shop: readings copied between pincodes served by the same dark store
    const finishers = {}; // per shop: mark what it hasn't checked as timed out
    const sessionLoc = sessionLocation(state.locations, settings);
    // Myntra's delivery-check details per product (delivery.js), kept between checks.
    const deliveryItems = await loadItems();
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
    const pushProgress = () => chrome.storage.session.set({ runProgress: { runId, startedAt, done: observations.length, total, at: Date.now(), movedAt: Date.now(), apps } });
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

    // Self-healing (see heal.js): extra spacing for shops that rate-limited us recently.
    const pacing = await loadPacing();
    const nextPacing = { ...pacing };
    // Brand pages (batch.js): what each shop's last full read of a brand didn't find, and how this check went.
    const { batchHints = {} } = await chrome.storage.local.get('batchHints');
    const nextHints = { ...batchHints };
    const batchInfo = {};
    const spread = trigger === 'alarm';

    // Platforms run in parallel; requests within a platform run one at a time, spaced out, with a
    // circuit breaker so a blocked platform isn't hammered. Before the breaker trips, the shop's own
    // site is opened once to unblock it and the failed products are checked again; at the end, anything
    // that failed for a temporary reason gets one more, slower try.
    await Promise.all(
      Object.entries(byPlatform).map(([key, list]) => { let limit; return Promise.race([(async () => {
        const platform = platforms[key];
        const max = settings.maxConsecutiveFailures;
        // A shop with a fixed safe rate (`minSpacingMs`, Zepto) isn't slowed further: its extra spacing
        // grew after every recovered block and stretched Zepto to 37 minutes a check (1.6.17-1.6.19).
        const fixedRate = !!platform.minSpacingMs;
        const extraMs = fixedRate ? 0 : pacing[key] || 0;
        // Space requests to one shop: the usual short gap; on a scheduled check, the shop's share of the
        // spreading window; and never closer than the shop's `minSpacingMs` (Zepto blocks an address
        // that asks about 100 times in 5 minutes). Counted from the start of the last request.
        let spreadMs = 0;
        let lastStart = 0;
        const gap = (k = 1) => {
          const base = (settings.requestDelayMs + Math.random() * settings.jitterMs) * k + extraMs;
          const every = Math.max(k === 1 ? spreadMs * (0.8 + Math.random() * 0.4) : 0, platform.minSpacingMs || 0);
          return sleep(Math.max(base, every ? every - (Date.now() - lastStart) : 0));
        };
        let requests = 0;
        const pace = async () => { if (requests++ > 0) await gap(); };
        let cooled = false;
        // Apps whose location is switched (Zepto, Instamart, Amazon, Flipkart): check one pincode at a time.
        const cookieMode = switchesLocation(platform);
        // Apps that name the store answering (Blinkit, Instamart, Zepto) go pincode by pincode too, so a
        // pincode's first reading says which store serves it before the rest are asked for.
        const namesStore = !!platform.parse?.fields?.storeId || key === 'zepto';
        if (cookieMode || namesStore) list.sort((a, b) => String(a.location.id).localeCompare(String(b.location.id)));
        let restore = null;
        let atLocation = null;
        let locationError = null;
        // Dark stores: a product read at one pincode is the same at every other pincode served by the
        // same store(s), so it is read once per store and copied (no request) to the others. The store
        // comes from the pincode lookup (Zepto) or from the pincode's first reading (Blinkit, Instamart).
        const storeReadings = new Map(); // `${productId}|${store}` -> a good reading
        const stores = {}; // locationId -> store
        let copied = 0;
        const fromSameStore = async (job) => {
          if (!namesStore) return null;
          if (cookieMode) await goTo(job.location);
          const st = stores[job.location.id];
          const orig = st && !locationError ? storeReadings.get(`${job.product.id}|${st}`) : null;
          if (!orig || orig.locationId === job.location.id) return null;
          copied++;
          return { ...orig, ts: Date.now(), key: seriesKey(job.product.id, key, job.location.id), locationId: job.location.id, locationName: job.location.name, sameStoreAs: orig.locationId, runId };
        };
        let healed = false;
        let rateLimited = false;

        // Moving to another pincode asks the app itself on Zepto (its store lookup) and on Amazon and
        // Flipkart (their pincode box), so that counts as a request and is spaced like one. With one
        // spot per dark store there can be dozens of moves a check (Zepto blocks ~100 requests in 5 min).
        const moveAsks = key === 'zepto' || platform.locationMode === 'switch';
        const goTo = async (location) => {
          if (!cookieMode || location.id === atLocation?.id) return;
          if (restore) await restore();
          restore = null;
          atLocation = location;
          locationError = null;
          if (moveAsks) await pace();
          try {
            restore = await useLocation(key, location, { platform, home: sessionLoc });
            if (restore?.store) stores[location.id] = restore.store;
          } catch (e) {
            locationError = e.code || 'location_failed';
          }
          // Counted from when the move finished: Zepto's first one waits for its site to load before asking.
          if (moveAsks) lastStart = Date.now();
        };
        const check = async (job) => {
          lastStart = Date.now();
          await goTo(job.location);
          const obs = locationError
            ? { ...skippedObs(job, locationError), error: locationError, skippedBecause: undefined }
            : await runJob(job, platform, { onNote: (n) => setNote(key, n), ...(platform.delivery ? { onText: (t) => rememberItem(deliveryItems, job.listing.pid, jobVars(job, platform).size, t) } : {}) });
          if (obs.error === 'http_429') rateLimited = true;
          obs.runId = runId;
          if (obs.ok && !locationError && namesStore) {
            if (!stores[job.location.id] && obs.store) stores[job.location.id] = obs.store;
            const st = stores[job.location.id];
            // A reading from another store than this pincode's (the app moved it mid-check) isn't copied.
            if (st && (!obs.store || obs.store === st || key === 'zepto')) storeReadings.set(`${job.product.id}|${st}`, obs);
          }
          return obs;
        };
        // Open the shop's own site so it renews its cookies (bot check, session). A cookie-located app's
        // site loads at the browser's own address, then this pincode is set again.
        const heal = async () => {
          if (healed) return false;
          healed = true;
          setNote(key, `Unblocking ${platform.label}…`);
          const here = atLocation;
          if (cookieMode) { if (restore) await restore(); restore = null; atLocation = null; }
          const ran = await unblock(platform);
          if (here) await goTo(here);
          setNote(key, null);
          return ran;
        };

        const results = [];
        const slot = []; // where each product's reading sits in `observations`
        const record = async (i, obs) => {
          if (slot[i] == null) { slot[i] = observations.push(obs) - 1; apps[key].done++; } else observations[slot[i]] = obs;
          results[i] = obs;
          await recordLatest(obs);
          await pushProgress();
        };
        let finished = false;
        finishers[key] = async () => {
          if (finished) return;
          finished = true;
          const left = list.map((_, i) => i).filter((i) => results[i] == null);
          if (!left.length) return;
          timedOut[key] = left.length;
          for (const i of left) await record(i, { ...skippedObs(list[i], 'timed_out'), error: 'timed_out', skippedBecause: undefined, runId });
        };

        try {
          // Brand pages first: one search page answers dozens of products. A couple of them are also
          // read from their own product page; if the two disagree, this check doesn't use brand pages.
          const done = new Set(); // products already answered this check
          if (platform.batch && settings.brandPages !== false) {
            setNote(key, 'Reading brand pages…');
            const info = { wanted: 0, found: 0, pages: 0, audited: 0, used: false, error: null, mismatch: null };
            const batchPlatform = { ...platform, request: platform.batch.request };
            // Each brand at each pincode: read its pages (at that pincode), then check a couple of the products
            // it found on their own pages; if they disagree, that brand at that pincode is checked product by product.
            for (const g of batchGroups(list, platform).values()) {
              const pids = g.idx.map((i) => list[i].listing.pid);
              const hk = `${key}|${g.brand.toLowerCase()}|${g.location.id}`;
              info.wanted += pids.length;
              await goTo(g.location);
              if (locationError) continue;
              await pace();
              const r = await readBrand({
                platform, brand: g.brand, location: g.location, pids, hint: batchHints[hk], pace,
                fetchPage: (vars) => { lastStart = Date.now(); return fetchListing(batchPlatform, vars, { rawText: true, onNote: (n) => setNote(key, n) }); },
              });
              info.pages += r.pages;
              if (r.error) info.error = r.error;
              if (r.error === 'http_429') rateLimited = true;
              if (r.hint) nextHints[hk] = r.hint;
              const fromList = new Map();
              for (const i of g.idx) { const it = r.found.get(list[i].listing.pid); if (it) fromList.set(i, it); }
              info.found += fromList.size;
              const sample = [...fromList.keys()].sort(() => Math.random() - 0.5).slice(0, platform.batch.audit ?? 2);
              let mismatch = null;
              for (const i of sample) {
                await pace();
                const obs = await check(list[i]);
                await record(i, obs);
                done.add(i);
                if (obs.ok) info.audited++;
                if (!agrees(obs, fromList.get(i))) {
                  const it = fromList.get(i);
                  mismatch = { pid: list[i].listing.pid, page: [obs.price, obs.mrp, obs.inStock], list: [it.price, it.mrp, it.inStock] };
                }
              }
              if (mismatch) { info.mismatch = mismatch; continue; }
              info.used = true;
              for (const [i, it] of fromList) if (!done.has(i)) { await record(i, { ...listObservation(list[i], it), runId }); done.add(i); }
            }
            batchInfo[key] = info;
            setNote(key, null);
          }
          const left = list.length - done.size;
          if (spread && left > 1) {
            const windowLeft = startedAt + Number(settings.intervalMinutes || 10) * 60000 * SPREAD_SHARE - Date.now();
            spreadMs = Math.max(0, windowLeft) / left;
          }

          let streak = [];
          for (let i = 0; i < list.length; i++) {
            if (done.has(i)) continue;
            const same = await fromSameStore(list[i]);
            if (same) { await record(i, same); continue; }
            await pace();
            const obs = await check(list[i]);
            await record(i, obs);
            // An app not delivering to one pincode isn't the app failing.
            if (locationError) continue;
            if (obs.ok) { streak = []; continue; }
            streak.push(i);
            if (streak.length < max) continue;
            // About to give up on this shop: unblock it once, then check this run of failures again.
            if (isTransient(obs.error) && (await heal())) {
              for (const j of streak) { await gap(); await record(j, await check(list[j])); }
              streak = streak.filter((j) => !results[j].ok);
              if (streak.length < max) continue;
            }
            // A shop that limits requests per address lets it back in after a pause: wait it out once
            // and carry on, instead of skipping the rest (and space it out more next time).
            if (platform.coolDownMs && !cooled && isTransient(obs.error)) {
              cooled = true;
              setNote(key, `${platform.label} is limiting requests: pausing ${Math.round(platform.coolDownMs / 60000)} min…`);
              await sleep(settings.coolDownMs ?? platform.coolDownMs); // (a setting only so tests needn't wait)
              setNote(key, null);
              for (const j of streak) { await gap(); await record(j, await check(list[j])); }
              streak = streak.filter((j) => !results[j].ok);
              if (streak.length < max) { if (!fixedRate) rateLimited = true; continue; }
            }
            // Mark the rest as skipped so they show a reason instead of waiting forever.
            for (let j = i + 1; j < list.length; j++) if (!done.has(j)) await record(j, { ...skippedObs(list[j], results[i].error), runId });
            break;
          }

          // Second pass: whatever failed for a temporary reason, once more after a pause and slower
          // (and with the site unblocked, unless that already happened this check).
          const retry = list.map((_, i) => i).filter((i) => results[i] && !results[i].ok && isTransient(results[i].error)
            && !(results[i].skippedBecause && !isTransient(results[i].skippedBecause)));
          if (retry.length) {
            setNote(key, `Retrying ${retry.length} that failed…`);
            await sleep(settings.retryPauseMs ?? (rateLimited ? 30000 : 10000)); // (a setting only so tests needn't wait)
            if (retry.some((i) => results[i].error !== 'http_429')) await heal();
            let fails = 0;
            for (const j of retry) {
              const same = await fromSameStore(list[j]);
              if (same) { await record(j, same); continue; }
              await gap(2);
              const obs = await check(list[j]);
              await record(j, obs);
              fails = obs.ok ? 0 : fails + 1;
              if (fails >= max) break; // still blocked: leave the rest as they are
            }
            setNote(key, null);
          }

          // Same price everywhere, delivery by pincode (Myntra): one delivery check per pincode for every product.
          if (platform.delivery && !checkedPerLocation(platform)) {
            const pincodes = state.locations.filter((l) => l.pincode && checkedHere(l, key));
            const all = list.map((job, i) => ({ job, i, obs: results[i] })).filter((r) => r.obs);
            const readings = all.filter((r) => r.obs.ok);
            // A product that couldn't be read says so at every pincode.
            for (const r of all) {
              if (r.obs.ok) continue;
              for (const loc of pincodes) {
                if (loc.id === r.obs.locationId) continue;
                const obs = { ...r.obs, key: seriesKey(r.job.product.id, key, loc.id), locationId: loc.id, locationName: loc.name };
                observations.push(obs);
                await recordLatest(obs);
              }
            }
            if (pincodes.length && readings.length) {
              setNote(key, 'Checking delivery by pincode…');
              const itemOf = new Map();
              for (const r of readings) {
                const size = jobVars(r.job, platform).size;
                let item = knownItem(deliveryItems, r.job.listing.pid, size);
                if (!item) {
                  // Answered by a brand page and never read on its own page: read it once for its delivery details.
                  await pace();
                  lastStart = Date.now();
                  await fetchListing(platform, jobVars(r.job, platform), { rawText: true, onText: (t) => rememberItem(deliveryItems, r.job.listing.pid, size, t) });
                  item = knownItem(deliveryItems, r.job.listing.pid, size);
                }
                if (item) itemOf.set(r.i, item);
              }
              const items = [...new Map([...itemOf.values()].map((it) => [it.skuId, it])).values()];
              apps[key].total += readings.length * pincodes.filter((l) => l.id !== sessionLoc.id).length;
              for (const loc of pincodes) {
                await pace();
                lastStart = Date.now();
                const answer = items.length ? await myntraCheck(platform, loc.pincode, items, { pace }) : { error: 'delivery_check_failed' };
                for (const r of readings) {
                  const delivers = answer instanceof Map ? answer.get(itemOf.get(r.i)?.skuId) : undefined;
                  const here = loc.id === r.obs.locationId;
                  const base = { ...r.obs, ts: Date.now(), key: seriesKey(r.job.product.id, key, loc.id), locationId: loc.id, locationName: loc.name };
                  let obs;
                  if (delivers === false) obs = { ...base, inStock: false, serviceability: 'not_deliverable' };
                  else if (delivers === true) obs = { ...base, serviceability: 'deliverable' };
                  else if (here) continue; // no answer: this pincode's own reading stands
                  else obs = { ...base, ok: false, price: null, mrp: null, inStock: null, error: answer.error || 'delivery_check_failed' };
                  if (here) await record(r.i, obs);
                  else { observations.push(obs); apps[key].done++; await recordLatest(obs); }
                }
                await pushProgress();
              }
              setNote(key, null);
            }
          }
        } finally {
          if (restore) await restore();
        }

        const skipped = results.filter((r) => r.error === 'skipped_after_failures');
        if (skipped.length) skippedPlatforms[key] = { reason: skipped[0].skippedBecause, skipped: skipped.length };
        nextPacing[key] = fixedRate ? 0 : nextPace(extraMs, rateLimited);
        if (Object.keys(stores).length) sameStore[key] = { copied, stores };
      })(), new Promise((resolve) => { limit = setTimeout(resolve, Math.max(0, startedAt + runLimitMs - Date.now())); })]).then(async () => {
        clearTimeout(limit);
        if (finishers[key]) await finishers[key]();
      }); })
    );
    await savePacing(nextPacing);
    await chrome.storage.local.set({ batchHints: nextHints });
    await saveItems(deliveryItems);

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
        version: chrome.runtime.getManifest?.().version ?? null, // lets the website offer what this checker supports
        lastTotals: totals,
        skippedPlatforms,
        ...(Object.keys(batchInfo).length ? { brandPages: batchInfo } : {}),
        ...(Object.keys(timedOut).length ? { timedOut } : {}),
        ...(Object.keys(sameStore).length ? { sameStore } : {}),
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
