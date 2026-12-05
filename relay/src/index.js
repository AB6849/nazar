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

const PAGE = 2000; // history rows per pull
const KEEP_DAYS = 120;
const MAX_BODY = 8 * 1024 * 1024;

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
    const insObs = env.DB.prepare('INSERT INTO observations (team_id, ts, data) VALUES (?, ?, ?)');
    for (const o of obs) if (o && Number.isFinite(o.ts)) stmts.push(insObs.bind(team.id, o.ts, JSON.stringify(pick(o))));
    // The same alert sent twice (older Nazar versions did) is stored once.
    const insEv = env.DB.prepare('INSERT INTO events (team_id, ts, data) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM events WHERE team_id = ?1 AND ts = ?2 AND data = ?3)');
    for (const e of events) if (e && Number.isFinite(e.ts)) stmts.push(insEv.bind(team.id, e.ts, JSON.stringify(e)));
    stmts.push(env.DB.prepare(
      'UPDATE teams SET latest = COALESCE(?, latest), run_state = COALESCE(?, run_state), server_seen_at = ? WHERE id = ?'
    ).bind(body.latest ? JSON.stringify(body.latest) : null, body.runState ? JSON.stringify(body.runState) : null, now, team.id));
    // Trim old history now and then.
    if (Math.random() < 0.05) {
      const cutoff = now - KEEP_DAYS * 86400000;
      stmts.push(env.DB.prepare('DELETE FROM observations WHERE team_id = ? AND ts < ?').bind(team.id, cutoff));
      stmts.push(env.DB.prepare('DELETE FROM events WHERE team_id = ? AND ts < ?').bind(team.id, cutoff));
    }
    for (let i = 0; i < stmts.length; i += 400) await env.DB.batch(stmts.slice(i, i + 400));
    return json({ ok: true, observations: obs.length, events: events.length });
  },

  // Anyone on the team: everything new since their last pull.
  async 'GET /v1/pull'(req, env, team) {
    const url = new URL(req.url);
    const obsSince = Number(url.searchParams.get('obs')) || 0;
    const evSince = Number(url.searchParams.get('events')) || 0;
    const haveConfig = Number(url.searchParams.get('config'));
    const isServer = url.searchParams.get('role') === 'server';
    if (isServer) await env.DB.prepare('UPDATE teams SET server_seen_at = ? WHERE id = ?').bind(Date.now(), team.id).run();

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
      latest: isServer ? undefined : team.latest ? JSON.parse(team.latest) : null,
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

  async 'POST /v1/run'(req, env, team) {
    await env.DB.prepare('UPDATE teams SET run_requested_at = ? WHERE id = ?').bind(Date.now(), team.id).run();
    return json({ ok: true });
  },
};

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const { pathname } = new URL(req.url);
    const route = routes[`${req.method} ${pathname}`];
    if (!route) return fail(404, 'not_found');
    try {
      if (pathname === '/v1/teams') return await route(req, env);
      const team = await teamFor(req, env);
      if (!team) return fail(401, 'wrong_team_code');
      return await route(req, env, team);
    } catch (e) {
      return fail(e.status || 500, e.status ? e.message : 'server_error');
    }
  },
};
