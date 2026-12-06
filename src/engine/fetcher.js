import { fill, placeholders } from './template.js';
import { parseResponse } from './parse.js';
import { attachSiteCookies } from '../dnr.js';
import { ensureSession, tokenFresh, warmUp } from '../session.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetch and parse one listing on one platform for one location.
 * Runs in the service worker with the user's cookies for that platform
 * (credentials: 'include'), the same way the platform's own web app calls it.
 */
export async function fetchListing(platform, vars, { debug = false, onNote, fetchImpl = fetch, rawText = false } = {}) {
  const missing = [...placeholders(platform.request)].filter((k) => vars[k] == null || vars[k] === '');
  if (missing.length) return { ok: false, error: `missing_${missing.join('_')}` };

  const req = fill(platform.request, vars);
  const init = {
    method: req.method || 'GET',
    headers: req.headers || {},
    credentials: 'include',
    cache: 'no-store',
  };
  if (req.body != null) init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);

  const delays = platform.retryDelays || [1500, 4000];
  const started = Date.now();
  const cookies = () => attachSiteCookies(platform.label, platform);
  // Short-lived site logins (Myntra): renew before asking, if the token has expired.
  if (platform.session && !(await tokenFresh(platform.session))) {
    onNote?.(`Renewing ${platform.label} login…`);
    await ensureSession(platform.session, { beforeFetch: cookies });
    onNote?.(null);
  }
  let renewed = false;
  let warmed = false;

  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      if (platform.cookieDomain) await cookies();
      res = await fetchImpl(req.url, { ...init, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      if (attempt < delays.length) {
        await sleep(delays[attempt]);
        continue;
      }
      return { ok: false, error: `network: ${e.message}`, ms: Date.now() - started };
    }

    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) {
      await sleep(delays[attempt]);
      continue;
    }

    if ((res.status === 401 || res.status === 403) && platform.session && !renewed) {
      renewed = true;
      if (await ensureSession(platform.session, { force: true, beforeFetch: cookies })) continue;
    }

    // A bot check (AWS WAF, used by Zepto) answers 202 with a challenge page instead of the
    // product until the site's own page has run and renewed its token, which lasts only minutes.
    // A browser someone shops in keeps it fresh; a checker alone doesn't. Load the site once, then ask again.
    if (res.headers?.get?.('x-amzn-waf-action') === 'challenge') {
      if (!warmed) {
        warmed = true;
        onNote?.(`Passing ${platform.label}'s bot check…`);
        const ran = await warmUp(`${new URL(req.url).origin}/`);
        onNote?.(null);
        if (ran) continue;
      }
      return { ok: false, status: res.status, error: 'blocked_or_logged_out', ms: Date.now() - started };
    }

    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? 'blocked_or_logged_out' : `http_${res.status}`;
      return { ok: false, status: res.status, error: hint, ms: Date.now() - started };
    }

    const text = await res.text();
    if (rawText) return { ok: true, text, status: res.status, ms: Date.now() - started }; // a brand page: batch.js reads it
    const parsed = parseResponse(text, platform.parse, vars);
    const result = { ...parsed, status: res.status, ms: Date.now() - started };
    if (debug) result.raw = text.slice(0, 4000);
    return result;
  }
}
