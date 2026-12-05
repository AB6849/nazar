// Requests from the service worker carry Origin: chrome-extension://<id> and no Referer.
// Most quick-commerce APIs reject that, so we rewrite those headers with session rules,
// scoped to requests this extension makes (initiatorDomains = our own id).
// Users' normal browsing on these sites is untouched.

const RULE_ID_BASE = 1000;
const COOKIE_RULE_BASE = 5000;

// Several things install the rules at startup (install, startup, the first run); one at a time,
// or two of them add rule 1000 together and Chrome rejects the second.
let installing = Promise.resolve();
export function installHeaderRules(platforms) {
  installing = installing.catch(() => {}).then(() => install(platforms));
  return installing;
}

async function install(platforms) {
  const addRules = [];
  let id = RULE_ID_BASE;

  for (const p of Object.values(platforms)) {
    const d = p.dnr;
    if (!d?.hosts?.length) continue;
    const requestHeaders = [];
    if (d.origin) requestHeaders.push({ header: 'Origin', operation: 'set', value: d.origin });
    if (d.referer) requestHeaders.push({ header: 'Referer', operation: 'set', value: d.referer });
    if (d.userAgent) requestHeaders.push({ header: 'User-Agent', operation: 'set', value: d.userAgent });
    for (const [header, value] of Object.entries(d.extraHeaders || {})) requestHeaders.push({ header, operation: 'set', value });
    if (!requestHeaders.length) continue;

    for (const host of d.hosts) {
      addRules.push({
        id: id++,
        // A path-scoped rule (e.g. Amazon Now's /tez/) outranks the host-wide one.
        priority: d.path ? 2 : 1,
        action: { type: 'modifyHeaders', requestHeaders },
        condition: {
          urlFilter: `||${host}${d.path || '/'}`,
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ['xmlhttprequest', 'other'],
        },
      });
    }
  }

  if (!chrome.declarativeNetRequest?.updateSessionRules) return; // browser without header rules
  const existing = await chrome.declarativeNetRequest.getSessionRules();
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: existing.filter((r) => r.id < COOKIE_RULE_BASE).map((r) => r.id),
    addRules,
  });
}

// Some sites (Myntra) only answer with their own cookies, and Chrome doesn't attach them to
// requests from the extension's background worker. Just before such a request we read the
// site's current cookies from this browser and attach them, again only to our own requests.
// Nothing is stored: the rule is rebuilt from the live cookies every time.
export function cookieHeader(cookies) {
  return cookies.filter((c) => c.name && c.value != null).map((c) => `${c.name}=${c.value}`).join('; ');
}

export async function attachSiteCookies(platformKey, platform) {
  const domain = platform.cookieDomain;
  const hosts = platform.dnr?.hosts || [];
  if (!domain || !hosts.length || !chrome.cookies || !chrome.declarativeNetRequest?.updateSessionRules) return;
  const header = cookieHeader(await chrome.cookies.getAll({ domain }));
  const ids = hosts.map((_, i) => COOKIE_RULE_BASE + i + 10 * Math.abs(hashKey(platformKey) % 100));
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: ids,
    addRules: header
      ? hosts.map((host, i) => ({
          id: ids[i],
          priority: 3,
          action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Cookie', operation: 'set', value: header }] },
          condition: { urlFilter: `||${host}/`, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest', 'other'] },
        }))
      : [],
  });
}

function hashKey(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
}
