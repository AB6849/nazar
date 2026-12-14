// Website accounts against a real relay. Runs only when one is up:
//   cd relay && npm run dev      (then)  RELAY_URL=http://localhost:8787 npm test
import test from 'node:test';
import assert from 'node:assert/strict';

const RELAY = process.env.RELAY_URL;
const SETUP = process.env.RELAY_SETUP_KEY || 'local-dev-setup-key';
const skip = !RELAY && 'set RELAY_URL to run';

// A browser stand-in: keeps the session cookie and sends the site's header.
function browser() {
  let cookie = '';
  return async (method, path, body, { header = true } = {}) => {
    const res = await fetch(`${RELAY}${path}`, {
      method,
      headers: { ...(header ? { 'X-Nazar': '1' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0];
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
}

const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('admin signs up with the team code, invites a member once; members cannot invite', { skip }, async () => {
  const { code } = await (await fetch(`${RELAY}/v1/teams`, { method: 'POST', headers: { Authorization: `Bearer ${SETUP}` }, body: '{"name":"Web test"}' })).json();
  const admin = browser();
  const id = unique();
  assert.equal((await admin('POST', '/v1/auth/signup', { teamCode: 'nzr_wrong', email: `a${id}@example.test`, password: 'long-enough-pw' })).error, 'wrong_team_code');
  assert.equal((await admin('POST', '/v1/auth/signup', { teamCode: code, email: `a${id}@example.test`, password: 'short' })).error, 'password_too_short');
  assert.equal((await admin('POST', '/v1/auth/signup', { teamCode: code, name: 'Admin', email: `A${id}@Example.test`, password: 'long-enough-pw' })).ok, true);
  assert.equal((await admin('GET', '/v1/me')).user.role, 'admin');
  assert.equal((await admin('GET', '/v1/state')).team, 'Web test');

  const { invite } = await admin('POST', '/v1/invites');
  const member = browser();
  assert.equal((await member('POST', '/v1/auth/signup', { invite, name: 'M', email: `m${id}@example.test`, password: 'member-password' })).ok, true);
  assert.equal((await member('GET', '/v1/me')).user.role, 'member');
  assert.equal((await member('POST', '/v1/invites')).error, 'admins_only');
  assert.equal((await browser()('POST', '/v1/auth/signup', { invite, email: `x${id}@example.test`, password: 'another-password' })).error, 'invite_invalid');
  assert.equal((await member('POST', '/v1/push', { observations: [] })).error, 'devices_only');

  // Edits from the website reach the devices' config.
  const state = await member('GET', '/v1/state');
  const put = await member('PUT', '/v1/config', { products: [{ id: 'p1', name: 'Soap', listings: { blinkit: { pid: '1' } } }], locations: state.config.locations || [] });
  assert.equal(put.ok, true);
  const pull = await (await fetch(`${RELAY}/v1/pull?config=-1`, { headers: { Authorization: `Bearer ${code}` } })).json();
  assert.equal(pull.config.products[0].name, 'Soap');

  // Removing a member signs them out.
  const { members } = await admin('GET', '/v1/members');
  await admin('POST', '/v1/members/remove', { id: members.find((m) => m.role === 'member').id });
  assert.equal((await member('GET', '/v1/state')).error, 'sign_in_required');
});

test('sign-in: emails ignore case, changes need the site header, wrong passwords lock the account', { skip }, async () => {
  const { code } = await (await fetch(`${RELAY}/v1/teams`, { method: 'POST', headers: { Authorization: `Bearer ${SETUP}` }, body: '{"name":"Lock test"}' })).json();
  const id = unique();
  const email = `l${id}@example.test`;
  const b = browser();
  await b('POST', '/v1/auth/signup', { teamCode: code, email, password: 'right-password' });
  assert.equal((await b('POST', '/v1/run', null, { header: false })).error, 'bad_origin');
  assert.equal((await b('POST', '/v1/auth/logout')).ok, true);
  assert.equal((await b('GET', '/v1/state')).error, 'sign_in_required');
  assert.equal((await b('POST', '/v1/auth/login', { email: email.toUpperCase(), password: 'right-password' }, { header: false })).error, 'bad_origin');
  assert.equal((await b('POST', '/v1/auth/login', { email: email.toUpperCase(), password: 'right-password' })).ok, true);
  const other = browser();
  for (let i = 0; i < 5; i++) assert.equal((await other('POST', '/v1/auth/login', { email, password: 'wrong' })).error, 'wrong_login');
  assert.equal((await other('POST', '/v1/auth/login', { email, password: 'wrong' })).error, 'locked');
  assert.equal((await other('POST', '/v1/auth/login', { email, password: 'right-password' })).error, 'locked');
  // The team code still works for devices.
  assert.equal((await (await fetch(`${RELAY}/v1/hello`, { headers: { Authorization: `Bearer ${code}` } })).json()).team, 'Lock test');
});

test('the dark-store map is only for a signed-in team, and is not a public file', { skip }, async () => {
  const anon = await fetch(`${RELAY}/v1/darkstores`);
  assert.equal(anon.status, 401);
  for (const path of ['/darkstores.json', '/web/../darkstores.json', '/app/../darkstores.json']) {
    const r = await fetch(`${RELAY}${path}`);
    assert.notEqual(r.headers.get('content-type')?.includes('application/json') && r.status === 200, true, `${path} must not serve the map`);
  }
  const { code } = await (await fetch(`${RELAY}/v1/teams`, { method: 'POST', headers: { Authorization: `Bearer ${SETUP}` }, body: '{"name":"Map test"}' })).json();
  const b = browser();
  const id = unique();
  await b('POST', '/v1/auth/signup', { teamCode: code, name: 'A', email: `map${id}@example.test`, password: 'long-enough-pw' });
  const map = await b('GET', '/v1/darkstores');
  if (map.status === 404) return; // a relay built without the map (npm run pack copies it when data/darkstores has it)
  assert.deepEqual(map.apps, ['blinkit', 'zepto', 'instamart']);
  assert.ok(map.stores.blinkit.length > 100 && map.spots.length > 100);
  const dev = await fetch(`${RELAY}/v1/darkstores`, { headers: { Authorization: `Bearer ${code}` } });
  assert.equal(dev.status, 200);
});
