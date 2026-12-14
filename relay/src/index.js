// Nazar relay: the server device uploads every check here; viewer devices read from here.
//
// Auth: every request carries "Authorization: Bearer <team code>". The team is found by the
// code's SHA-256, so the code itself is never stored. Creating a team needs SETUP_KEY.
//
//   POST /v1/teams          (SETUP_KEY)  { name }                  -> { code, name }
//   GET  /v1/hello                                                  -> { team, serverSeenAt, configVersion }
//   POST /v1/push           (server)     { observations, events, latest, runState }
//   GET  /v1/pull?obs=&events=&config=                              -> new history, changes, latest, config
//   PUT  /v1/config                      { products, locations, sessionLocationId, teamSettings }  -> { version }
//   POST /v1/run                         a viewer asks the server to check now
//   GET  /v1/update/latest | /v1/update/zip   newest extension build, for self-updating devices
//   GET  /v1/fetch?url=                  a public Shopify product .js, for a server without that store's permission
//
// The website (nazarapp.online) signs people in with email and password instead of the team code:
//   POST /v1/auth/signup  { email, name, password, teamCode | invite }   POST /v1/auth/login  { email, password }
//   POST /v1/auth/logout   POST /v1/auth/password   GET /v1/me   GET /v1/state   GET /v1/events   GET /v1/history
//   POST /v1/invites (admin)   GET /v1/members   POST /v1/members/remove (admin)
//   GET /v1/darkstores   the Blinkit/Zepto/Instamart dark-store map for the coverage planner
// Everything else is the site itself (relay/build/web, written by `npm run pack`).

const PAGE = 2000; // history rows per pull
const KEEP_DAYS = 120;
const MAX_BODY = 32 * 1024 * 1024;
// The latest price of every product/app/pincode is kept as JSON split over rows of at most this many
// bytes (D1 caps a row at 2 MB, which one big team's prices outgrow).
const LATEST_PART_BYTES = 900_000;

import { watchdog } from './watchdog.js';
import { COOKIE, sha256 as sha, randomToken, hashPassword, cleanEmail, validEmail, passwordProblem, sessionCookie, startSession, sessionUser, login, readCookie } from './auth.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
const fail = (status, error) => json({ ok: false, error }, status);

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, 'x').replace(/\//g, 'y').replace(/=+$/, '');
  return `nzr_${b64}`;
}

// Constant-time compare for the setup key.
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function readJson(req) {
  const len = Number(req.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) throw Object.assign(new Error('too_large'), { status: 413 });
  try {
    return await req.json();
  } catch {
    throw Object.assign(new Error('bad_json'), { status: 400 });
  }
}

async function teamFor(req, env) {
  const auth = req.headers.get('Authorization') || '';
  const code = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!code) return null;
  return env.DB.prepare('SELECT * FROM teams WHERE id = ?').bind(await sha256(code)).first();
}

const utf8Bytes = (s) => new TextEncoder().encode(s).length;

/** Split { key: entry } into JSON objects of at most LATEST_PART_BYTES each. */
export function latestParts(latest) {
  const parts = [];
  let cur = [];
  let size = 2;
  for (const [k, v] of Object.entries(latest || {})) {
    const item = `${JSON.stringify(k)}:${JSON.stringify(v)}`;
    const n = utf8Bytes(item) + 1;
    if (cur.length && size + n > LATEST_PART_BYTES) { parts.push(`{${cur.join(',')}}`); cur = []; size = 2; }
    cur.push(item);
    size += n;
  }
  parts.push(`{${cur.join(',')}}`);
  return parts.filter((p, i) => i === 0 || p !== '{}');
}

/** The team's latest prices: from latest_parts, or the old single column if it hasn't been split yet. */
async function readLatest(env, team) {
  try {
    const { results } = await env.DB.prepare('SELECT data FROM latest_parts WHERE team_id = ? ORDER BY part').bind(team.id).all();
    if (results.length) return Object.assign({}, ...results.map((r) => JSON.parse(r.data)));
  } catch (e) {
    if (!noPartsTable(e)) throw e;
  }
  return team.latest ? JSON.parse(team.latest) : null;
}

// A relay whose database hasn't had migrations/002-latest-parts.sql yet keeps using the single column.
const noPartsTable = (e) => /no such table: latest_parts/i.test(String(e?.message || e));

const teamById = (env, id) => env.DB.prepare('SELECT * FROM teams WHERE id = ?').bind(id).first();
const userView = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });
const withCookie = (res, cookie) => { res.headers.append('Set-Cookie', cookie); return res; };

// What a viewer needs from each history row (keeps the database and transfers small).
const OBS_FIELDS = ['ts', 'key', 'productId', 'productName', 'sku', 'platform', 'pid', 'locationId', 'locationName', 'ok', 'price', 'mrp', 'inStock', 'discontinued', 'error', 'runId', 'source'];
const pick = (o) => Object.fromEntries(OBS_FIELDS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

const routes = {
  async 'POST /v1/teams'(req, env) {
    if (!env.SETUP_KEY) return fail(500, 'setup_key_not_set');
    const key = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!same(key, env.SETUP_KEY)) return fail(401, 'wrong_setup_key');
    const { name = 'My brand' } = await readJson(req);
    const code = newCode();
    await env.DB.prepare('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)')
      .bind(await sha256(code), String(name).slice(0, 80), Date.now()).run();
    return json({ ok: true, code, name });
  },

  async 'GET /v1/hello'(req, env, team) {
    return json({ ok: true, team: team.name, serverSeenAt: team.server_seen_at, configVersion: team.config_version });
  },

  // The server device, after each run.
  async 'POST /v1/push'(req, env, team) {
    const body = await readJson(req);
    const now = Date.now();
    const obs = Array.isArray(body.observations) ? body.observations.slice(0, 5000) : [];
    const events = Array.isArray(body.events) ? body.events.slice(0, 1000) : [];
    const stmts = [];
    const insObs = env.DB.prepare('INSERT INTO observations (team_id, ts, data, series) VALUES (?, ?, ?, ?)');
    for (const o of obs) if (o && Number.isFinite(o.ts)) stmts.push(insObs.bind(team.id, o.ts, JSON.stringify(pick(o)), typeof o.key === 'string' ? o.key.slice(0, 200) : null));
    // The same alert sent twice (older Nazar versions did) is stored once.
    const insEv = env.DB.prepare('INSERT INTO events (team_id, ts, data) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM events WHERE team_id = ?1 AND ts = ?2 AND data = ?3)');
    for (const e of events) if (e && Number.isFinite(e.ts)) stmts.push(insEv.bind(team.id, e.ts, JSON.stringify(e)));
    stmts.push(env.DB.prepare('UPDATE teams SET run_state = COALESCE(?, run_state), server_seen_at = ? WHERE id = ?')
      .bind(body.runState ? JSON.stringify(body.runState) : null, now, team.id));
    // Trim old history now and then.
    if (Math.random() < 0.05) {
      const cutoff = now - KEEP_DAYS * 86400000;
      stmts.push(env.DB.prepare('DELETE FROM observations WHERE team_id = ? AND ts < ?').bind(team.id, cutoff));
      stmts.push(env.DB.prepare('DELETE FROM events WHERE team_id = ? AND ts < ?').bind(team.id, cutoff));
    }
    for (let i = 0; i < stmts.length; i += 400) await env.DB.batch(stmts.slice(i, i + 400));
    // Latest prices replace the old ones in one batch (all or nothing), so a reader never sees half.
    if (body.latest && typeof body.latest === 'object') {
      const ins = env.DB.prepare('INSERT INTO latest_parts (team_id, part, data) VALUES (?, ?, ?)');
      try {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM latest_parts WHERE team_id = ?').bind(team.id),
          ...latestParts(body.latest).map((d, i) => ins.bind(team.id, i, d)),
          env.DB.prepare('UPDATE teams SET latest = NULL WHERE id = ?').bind(team.id),
        ]);
      } catch (e) {
        if (!noPartsTable(e)) throw e;
        await env.DB.prepare('UPDATE teams SET latest = ? WHERE id = ?').bind(JSON.stringify(body.latest), team.id).run();
      }
    }
    return json({ ok: true, observations: obs.length, events: events.length });
  },

  // Anyone on the team: everything new since their last pull.
  async 'GET /v1/pull'(req, env, team) {
    const url = new URL(req.url);
    const obsSince = Number(url.searchParams.get('obs')) || 0;
    const evSince = Number(url.searchParams.get('events')) || 0;
    const haveConfig = Number(url.searchParams.get('config'));
    const isServer = url.searchParams.get('role') === 'server';
    if (isServer) {
      // A check in progress (see progressParam in src/sync.js), kept as run_state.progress; none = clear it.
      let progress = null;
      try {
        const raw = url.searchParams.get('progress');
        const p = raw && raw.length < 4000 ? JSON.parse(raw) : null;
        if (p && Number.isFinite(p.d) && Number.isFinite(p.t)) progress = JSON.stringify({ ...p, seen: Date.now() });
      } catch { progress = null; }
      await (progress
        ? env.DB.prepare("UPDATE teams SET server_seen_at = ?, run_state = json_set(COALESCE(run_state, '{}'), '$.progress', json(?)) WHERE id = ?").bind(Date.now(), progress, team.id)
        : env.DB.prepare("UPDATE teams SET server_seen_at = ?, run_state = CASE WHEN json_type(run_state, '$.progress') IS NULL THEN run_state ELSE json_remove(run_state, '$.progress') END WHERE id = ?").bind(Date.now(), team.id)
      ).run();
    }

    const [obsRows, evRows] = isServer
      ? [{ results: [] }, { results: [] }]
      : await env.DB.batch([
          env.DB.prepare('SELECT seq, data FROM observations WHERE team_id = ? AND seq > ? ORDER BY seq LIMIT ?').bind(team.id, obsSince, PAGE),
          env.DB.prepare('SELECT seq, data FROM events WHERE team_id = ? AND seq > ? ORDER BY seq LIMIT 500').bind(team.id, evSince),
        ]);
    const o = obsRows.results;
    const e = evRows.results;
    return json({
      ok: true,
      observations: o.map((r) => JSON.parse(r.data)),
      obsCursor: o.length ? o[o.length - 1].seq : obsSince,
      more: o.length === PAGE,
      events: e.map((r) => JSON.parse(r.data)),
      eventsCursor: e.length ? e[e.length - 1].seq : evSince,
      latest: isServer ? undefined : await readLatest(env, team),
      runState: team.run_state ? JSON.parse(team.run_state) : null,
      config: team.config_version !== haveConfig && team.config ? JSON.parse(team.config) : undefined,
      configVersion: team.config_version,
      serverSeenAt: team.server_seen_at,
      runRequestedAt: team.run_requested_at,
    });
  },

  // Product list and pincodes: whoever edits last wins; everyone else picks it up on their next pull.
  async 'PUT /v1/config'(req, env, team) {
    const body = await readJson(req);
    if (!Array.isArray(body.products) || !Array.isArray(body.locations)) return fail(400, 'products_and_locations_required');
    // Keep anything this device didn't send (e.g. team settings from a device on an older version).
    const prev = team.config ? JSON.parse(team.config) : {};
    const next = { ...prev, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) };
    const version = team.config_version + 1;
    await env.DB.prepare('UPDATE teams SET config = ?, config_version = ? WHERE id = ?')
      .bind(JSON.stringify(next), version, team.id).run();
    return json({ ok: true, version });
  },

  // Public Shopify product data, for a server that has no browser permission for that store.
  // Only "https://<store>/products/<handle>.js" is allowed, so this can't be used as an open proxy.
  async 'GET /v1/fetch'(req) {
    const target = new URL(req.url).searchParams.get('url') || '';
    if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/products\/[A-Za-z0-9_%-]+\.js$/i.test(target)) return fail(400, 'url_not_allowed');
    const host = new URL(target).hostname;
    if (/^(localhost|.*\.local|\d+\.\d+\.\d+\.\d+)$/i.test(host)) return fail(400, 'url_not_allowed');
    const up = await fetch(target, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; NazarPriceCheck/1.0)' }, redirect: 'follow' });
    const body = (await up.text()).slice(0, 2_000_000);
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json', 'x-upstream-status': String(up.status), ...CORS, 'Access-Control-Expose-Headers': 'x-upstream-status' } });
  },

  // Self-update for team devices: the newest extension build (uploaded with the relay).
  async 'GET /v1/update/latest'(req, env) {
    const r = await env.ASSETS.fetch(new Request(new URL('/latest.json', req.url)));
    if (!r.ok) return fail(404, 'no_build');
    return json({ ok: true, ...(await r.json()) });
  },
  // How Nazar reads each app (endpoints, fields). Team devices pull this every 15 minutes,
  // so a fix for a changed app reaches everyone without a new version.
  async 'GET /v1/platforms'(req, env) {
    const r = await env.ASSETS.fetch(new Request(new URL('/platforms.json', req.url)));
    if (!r.ok) return fail(404, 'no_build');
    return new Response(r.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
  },
  // The dark-store map (tools/darkstores), for the website's coverage planner. Only for a team (signed in, or a device):
  // it took a day of asking each app to build, so it isn't a public file.
  async 'GET /v1/darkstores'(req, env) {
    const r = await env.ASSETS.fetch(new Request(new URL('/darkstores.json', req.url)));
    if (!r.ok) return fail(404, 'no_store_map');
    return new Response(r.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=3600' } });
  },
  // The Windows kit (setup and updater scripts plus the extension), for a one-line install on the server.
  async 'GET /v1/update/kit'(req, env) {
    const r = await env.ASSETS.fetch(new Request(new URL('/windows-kit.zip', req.url)));
    if (!r.ok) return fail(404, 'no_build');
    return new Response(r.body, { headers: { 'Content-Type': 'application/zip', ...CORS } });
  },
  async 'GET /v1/update/zip'(req, env) {
    const r = await env.ASSETS.fetch(new Request(new URL('/nazar.zip', req.url)));
    if (!r.ok) return fail(404, 'no_build');
    return new Response(r.body, { headers: { 'Content-Type': 'application/zip', ...CORS } });
  },

  // ---------- website ----------

  async 'POST /v1/auth/signup'(req, env) {
    const b = await readJson(req);
    const email = cleanEmail(b.email);
    if (!validEmail(email)) return fail(400, 'bad_email');
    const bad = passwordProblem(b.password);
    if (bad) return fail(400, bad);
    let teamId;
    let role = 'member';
    let inviteId = null;
    if (b.invite) {
      inviteId = await sha(String(b.invite));
      const inv = await env.DB.prepare('SELECT * FROM invites WHERE id = ?').bind(inviteId).first();
      if (!inv || inv.used_at || inv.expires_at < Date.now()) return fail(400, 'invite_invalid');
      teamId = inv.team_id;
    } else if (b.teamCode) {
      const team = await env.DB.prepare('SELECT id FROM teams WHERE id = ?').bind(await sha(String(b.teamCode).trim())).first();
      if (!team) return fail(401, 'wrong_team_code');
      teamId = team.id;
      role = 'admin';
    } else return fail(400, 'invite_or_team_code_required');
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return fail(409, 'email_taken');
    const id = `u_${randomToken(9)}`;
    const stmts = [env.DB.prepare('INSERT INTO users (id, team_id, email, name, pass, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, teamId, email, String(b.name || '').trim().slice(0, 80) || null, await hashPassword(b.password), role, Date.now())];
    // The invite works once; checked again here so two people can't use it at the same moment.
    if (inviteId) stmts.unshift(env.DB.prepare('UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(Date.now(), inviteId));
    const results = await env.DB.batch(stmts);
    if (inviteId && !results[0].meta.changes) {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
      return fail(400, 'invite_invalid');
    }
    return withCookie(json({ ok: true }), sessionCookie(await startSession(env, id), req));
  },

  async 'POST /v1/auth/login'(req, env) {
    const b = await readJson(req);
    const res = await login(env, cleanEmail(b.email), String(b.password || ''));
    if (res.error) return fail(res.error === 'locked' ? 429 : 401, res.error);
    return withCookie(json({ ok: true }), sessionCookie(await startSession(env, res.user.id), req));
  },

  async 'POST /v1/auth/logout'(req, env) {
    const token = readCookie(req, COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha(token)).run();
    return withCookie(json({ ok: true }), sessionCookie('', req));
  },

  async 'POST /v1/auth/password'(req, env, team, user) {
    if (!user) return fail(403, 'sign_in_required');
    const b = await readJson(req);
    const bad = passwordProblem(b.next);
    if (bad) return fail(400, bad);
    const check = await login(env, user.email, String(b.current || ''));
    if (check.error) return fail(401, check.error === 'locked' ? 'locked' : 'wrong_password');
    // Signs out every other session too.
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass = ? WHERE id = ?').bind(await hashPassword(b.next), user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, user.sid),
    ]);
    return json({ ok: true });
  },

  async 'GET /v1/me'(req, env, team, user) {
    return json({ ok: true, user: user ? userView(user) : null, team: { name: team.name } });
  },

  // Everything the prices page needs, in one request.
  async 'GET /v1/state'(req, env, team) {
    return json({
      ok: true,
      team: team.name,
      latest: (await readLatest(env, team)) || {},
      runState: team.run_state ? JSON.parse(team.run_state) : null,
      config: team.config ? JSON.parse(team.config) : { products: [], locations: [] },
      configVersion: team.config_version,
      serverSeenAt: team.server_seen_at,
      runRequestedAt: team.run_requested_at,
    });
  },

  async 'GET /v1/events'(req, env, team) {
    const url = new URL(req.url);
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
    const { results } = await env.DB.prepare('SELECT data FROM events WHERE team_id = ? AND ts < ? ORDER BY ts DESC LIMIT ?')
      .bind(team.id, before, limit).all();
    return json({ ok: true, events: results.map((r) => JSON.parse(r.data)) });
  },

  // Price history: one product (every app) or every product, at one pincode, between two times.
  async 'GET /v1/history'(req, env, team) {
    const q = new URL(req.url).searchParams;
    const since = Number(q.get('since')) || 0;
    const until = Number(q.get('until')) || Date.now();
    const location = q.get('location') || '';
    const product = q.get('product') || '';
    if (until - since > 120 * 86400000) return fail(400, 'range_too_long');
    const stmt = product
      // Series keys start with the product id, so one index range covers all its apps.
      ? env.DB.prepare('SELECT data FROM observations WHERE team_id = ? AND series >= ? AND series < ? AND ts BETWEEN ? AND ? ORDER BY ts LIMIT 50000')
          .bind(team.id, `${product}|`, `${product}}`, since, until)
      : env.DB.prepare('SELECT data FROM observations WHERE team_id = ? AND ts BETWEEN ? AND ? ORDER BY ts LIMIT 50000')
          .bind(team.id, since, until);
    const rows = (await stmt.all()).results.map((r) => JSON.parse(r.data));
    return json({ ok: true, rows: location ? rows.filter((o) => o.locationId === location) : rows });
  },

  async 'POST /v1/invites'(req, env, team, user) {
    if (user?.role !== 'admin') return fail(403, 'admins_only');
    const token = randomToken(24);
    const now = Date.now();
    await env.DB.prepare('INSERT INTO invites (id, team_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha(token), team.id, user.id, now, now + 7 * 86400000).run();
    return json({ ok: true, invite: token, expiresAt: now + 7 * 86400000 });
  },

  async 'GET /v1/members'(req, env, team) {
    const { results } = await env.DB.prepare('SELECT id, email, name, role, created_at FROM users WHERE team_id = ? ORDER BY created_at').bind(team.id).all();
    return json({ ok: true, members: results });
  },

  async 'POST /v1/members/remove'(req, env, team, user) {
    if (user?.role !== 'admin') return fail(403, 'admins_only');
    const { id } = await readJson(req);
    if (!id || id === user.id) return fail(400, 'cannot_remove_yourself');
    const res = await env.DB.prepare('DELETE FROM users WHERE id = ? AND team_id = ?').bind(id, team.id).run();
    if (!res.meta.changes) return fail(404, 'not_found');
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    return json({ ok: true });
  },

  async 'POST /v1/run'(req, env, team) {
    await env.DB.prepare('UPDATE teams SET run_requested_at = ? WHERE id = ?').bind(Date.now(), team.id).run();
    return json({ ok: true });
  },
};

const PUBLIC = new Set(['/v1/teams', '/v1/auth/signup', '/v1/auth/login', '/v1/auth/logout']);
const DEVICE_ONLY = new Set(['POST /v1/push']);

// The website: static files from relay/build/web. Build zips and metadata are never served directly.
async function site(req, env, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'method_not_allowed');
  // "/" is the public landing page; "/app" is the signed-in app (its links are relative, so it must not end in a slash).
  const path = pathname === '/' ? '/index.html' : pathname === '/app' ? '/app.html' : pathname;
  if (path.includes('..')) return fail(404, 'not_found');
  const r = await env.ASSETS.fetch(new Request(new URL(`/web${path}`, req.url)));
  if (!r.ok) return new Response('Not found', { status: 404 });
  const res = new Response(r.body, r);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin'); // the pincode lookup service asks to know which site is calling
  res.headers.set('X-Frame-Options', 'DENY');
  if (path.endsWith('.html')) {
    res.headers.set('Cache-Control', 'no-cache');
    res.headers.set('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self' https://nominatim.openstreetmap.org; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  } else res.headers.set('Cache-Control', 'no-cache');
  return res;
}

export default {
  // Every 5 minutes: mail the operator if a checker is offline or stuck (src/watchdog.js).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(watchdog(env));
  },

  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const { pathname } = new URL(req.url);
    if (!pathname.startsWith('/v1/')) return site(req, env, pathname);
    const route = routes[`${req.method} ${pathname}`];
    if (!route) return fail(404, 'not_found');
    try {
      if (PUBLIC.has(pathname)) {
        // Sign-in forms only from the site's own pages (stops another site signing you in to its account).
        if (pathname.startsWith('/v1/auth/') && req.headers.get('X-Nazar') !== '1') return fail(403, 'bad_origin');
        return await route(req, env);
      }
      // A device sends the team code; a person on the website has a session cookie.
      let team = await teamFor(req, env);
      let user = null;
      if (!team) {
        user = await sessionUser(req, env);
        if (!user) return fail(401, req.headers.get('Authorization') ? 'wrong_team_code' : 'sign_in_required');
        // Cookies ride along on any request to this site, so changes must come from the site's own
        // pages: they send this header, which other sites can't add without the browser asking us first.
        if (req.method !== 'GET' && req.headers.get('X-Nazar') !== '1') return fail(403, 'bad_origin');
        if (DEVICE_ONLY.has(`${req.method} ${pathname}`)) return fail(403, 'devices_only');
        team = await teamById(env, user.team_id);
        if (!team) return fail(401, 'sign_in_required');
      }
      return await route(req, env, team, user);
    } catch (e) {
      return fail(e.status || 500, e.status ? e.message : 'server_error');
    }
  },
};
