// Self-healing for checks: what counts as a temporary failure, where to "unblock" a shop, and how
// much extra spacing a shop that rate-limits us gets.
//
// A shop that blocks, logs out or rate-limits a browser that nobody browses on usually recovers
// once its own page has loaded again (fresh bot-check / session cookies) or once requests slow down.
// The runner uses this to: open the shop's site and retry when it starts failing, retry anything that
// failed for a temporary reason at the end of the check, and pace a rate-limiting shop more gently.

import { warmUp } from './session.js';

// Failures that a reload of the site, a pause or a second try can fix. Not: "doesn't deliver here",
// "product not found", missing IDs or site access, which need a person.
export function isTransient(error) {
  if (!error) return false;
  if (error === 'blocked_or_logged_out' || error === 'extract_no_match' || error === 'skipped_after_failures') return true;
  if (error.startsWith('network')) return true;
  const m = /^http_(\d{3})$/.exec(error);
  if (!m) return false;
  const code = Number(m[1]);
  return code === 401 || code === 403 || code === 406 || code === 408 || code === 425 || code === 429 || code >= 500;
}

/** The shop's own home page, whose scripts renew its cookies; null when there isn't one fixed site. */
export function siteHome(platform) {
  const url = platform?.session?.warmUrl || platform?.dnr?.referer || platform?.request?.url;
  if (!url || url.includes('{{')) return null;
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    return platform?.session?.warmUrl || platform?.dnr?.referer || `${u.origin}/`;
  } catch {
    return null;
  }
}

/** Open the shop's site in a background tab for a few seconds. Returns whether it ran (rate-limited per site). */
export async function unblock(platform) {
  const home = siteHome(platform);
  return home ? warmUp(home) : false;
}

// Extra spacing (ms) between requests to one shop: doubles (from 2s, up to 12s) after a check
// where it rate-limited us, and eases off by a quarter after each check where it didn't.
export const PACE_MIN_MS = 2000;
export const PACE_MAX_MS = 12000;
export function nextPace(prevMs = 0, rateLimited = false) {
  if (rateLimited) return Math.min(Math.max(prevMs * 2, PACE_MIN_MS), PACE_MAX_MS);
  const eased = Math.floor(prevMs * 0.75);
  return eased < 300 ? 0 : eased;
}

export async function loadPacing() {
  if (!globalThis.chrome?.storage) return {};
  return (await chrome.storage.local.get('pacing')).pacing || {};
}

export async function savePacing(pacing) {
  if (globalThis.chrome?.storage) await chrome.storage.local.set({ pacing });
}
