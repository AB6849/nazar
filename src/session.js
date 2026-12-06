// Keeps a site login fresh for sites whose access cookie is short-lived (Myntra's `at` lasts one hour).
// The site renews it when one of its pages loads. So when the token has expired we:
//   1. fetch the site's home page in the background (the response sets a fresh cookie), and if that
//      isn't enough,
//   2. open the home page in a background tab for a few seconds so the site's own scripts run,
//      then always close it.
// At most one renewal per site every 10 minutes.

const RETRY_GAP_MS = 10 * 60 * 1000;
const lastAttempt = new Map();

// Myntra's `at` cookie is a base64-encoded JWT; read its `exp` (seconds).
export function tokenExpiry(cookieValue) {
  if (!cookieValue) return 0;
  const tryJwt = (jwt) => {
    const part = jwt.split('.')[1];
    if (!part) return 0;
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')));
    return Number(json.exp) || 0;
  };
  try {
    return tryJwt(cookieValue.includes('.') ? cookieValue : atob(decodeURIComponent(cookieValue)));
  } catch {
    return 0;
  }
}

export async function tokenFresh({ url, cookie }, marginMs = 2 * 60 * 1000) {
  if (!chrome.cookies) return true; // can't inspect cookies here; let the site's own answer decide
  const c = await chrome.cookies.get({ url, name: cookie });
  const exp = tokenExpiry(c?.value);
  return exp * 1000 - Date.now() > marginMs;
}

function openBriefly(url, holdMs = 3500, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let tabId = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpd);
      clearTimeout(cap);
      if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
      resolve();
    };
    const onUpd = (id, info) => {
      if (id === tabId && info.status === 'complete') setTimeout(finish, holdMs);
    };
    const cap = setTimeout(finish, timeoutMs); // never leave the tab behind
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.create({ url, active: false }).then((t) => { tabId = t.id; }).catch(finish);
  });
}

/**
 * Let a site's own page run once so it renews its cookies (e.g. Zepto's bot check, which a fresh
 * or restarted browser doesn't have yet, and whose token lasts only minutes). At most once per
 * site every `gapMs` (3 minutes by default). Returns whether it ran (false when rate-limited or
 * with no tabs to open, e.g. in tests or on the website).
 */
export async function warmUp(url, { gapMs = 3 * 60 * 1000 } = {}) {
  if (!globalThis.chrome?.tabs) return false;
  const key = `warm:${new URL(url).host}`;
  if (Date.now() - (lastAttempt.get(key) || 0) < gapMs) return false;
  lastAttempt.set(key, Date.now());
  await openBriefly(url, 6000, 25000);
  return true;
}

/**
 * Make sure the site's access cookie is valid. `session` = { url, cookie, warmUrl }.
 * `force` renews even if the cookie looks fine (after the site answered 401).
 */
export async function ensureSession(session, { force = false, beforeFetch } = {}) {
  if (!force && (await tokenFresh(session))) return true;
  const key = session.url;
  if (Date.now() - (lastAttempt.get(key) || 0) < RETRY_GAP_MS) return tokenFresh(session, 0);
  lastAttempt.set(key, Date.now());

  try {
    await beforeFetch?.();
    await fetch(session.warmUrl, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15000) });
  } catch { /* fall through to the tab */ }
  if (await tokenFresh(session)) return true;

  await openBriefly(session.warmUrl);
  return tokenFresh(session, 0);
}
