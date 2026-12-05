// Accounts for the Nazar website: each person on a brand's team has their own email and
// password. Passwords are stored as PBKDF2 hashes; sessions as SHA-256 of a random token held
// in an HttpOnly cookie. Devices (the checking laptop, extensions) keep using the team code.

const ITERATIONS = 100000; // the most Workers allows for PBKDF2
const SESSION_DAYS = 30;
const MAX_FAILS = 6;
const LOCK_MS = 15 * 60 * 1000;
export const COOKIE = 'nz_s';

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/../g).map((b) => parseInt(b, 16)));
export const randomToken = (bytes = 24) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${hex(salt)}$${await pbkdf2(password, salt, ITERATIONS)}`;
}

export async function checkPassword(password, stored) {
  const [kind, iter, salt, hash] = String(stored || '').split('$');
  if (kind !== 'pbkdf2' || !hash) return false;
  const got = await pbkdf2(password, unhex(salt), Number(iter));
  let d = got.length ^ hash.length;
  for (let i = 0; i < Math.min(got.length, hash.length); i++) d |= got.charCodeAt(i) ^ hash.charCodeAt(i);
  return d === 0;
}

export const cleanEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
export const passwordProblem = (p) =>
  typeof p !== 'string' || p.length < 10 ? 'password_too_short' : p.length > 200 ? 'password_too_long' : null;

export function readCookie(req, name) {
  const raw = req.headers.get('Cookie') || '';
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return '';
}

export function sessionCookie(token, req) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return token
    ? `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`
    : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export async function startSession(env, userId) {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256(token), userId, now, now + SESSION_DAYS * 86400000),
    // Old sessions are cleaned up as people sign in.
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
  ]);
  return token;
}

/** The signed-in person and their team, or null. */
export async function sessionUser(req, env) {
  const token = readCookie(req, COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.team_id, s.id AS sid FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.expires_at > ?`
  ).bind(await sha256(token), Date.now()).first();
  return row || null;
}

/** Password check with a lock after repeated failures, so a password can't be guessed. */
export async function login(env, email, password) {
  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!user) {
    await hashPassword('timing'); // takes as long as a real check
    return { error: 'wrong_login' };
  }
  if (user.locked_until && user.locked_until > Date.now()) return { error: 'locked' };
  if (!(await checkPassword(password, user.pass))) {
    const fails = (user.fails || 0) + 1;
    await env.DB.prepare('UPDATE users SET fails = ?, locked_until = ? WHERE id = ?')
      .bind(fails >= MAX_FAILS ? 0 : fails, fails >= MAX_FAILS ? Date.now() + LOCK_MS : null, user.id).run();
    return { error: fails >= MAX_FAILS ? 'locked' : 'wrong_login' };
  }
  if (user.fails) await env.DB.prepare('UPDATE users SET fails = 0, locked_until = NULL WHERE id = ?').bind(user.id).run();
  return { user };
}
