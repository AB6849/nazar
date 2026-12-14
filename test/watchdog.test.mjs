import test from 'node:test';
import assert from 'node:assert/strict';
import { alertFor, mime } from '../relay/src/watchdog.js';

const now = Date.parse('2026-12-12T10:00:00+05:30');
const min = 60000;
const team = (over = {}) => ({ name: 'Mamaearth', config: JSON.stringify({ teamSettings: { intervalMinutes: 30 } }), server_seen_at: now - min,
  run_state: JSON.stringify({ lastRunAt: now - 40 * min, lastRunMs: 20 * min, nextRunAt: now + 10 * min }), ...over });

test('a healthy checker sends nothing; a team with no checker is never "offline"', () => {
  assert.equal(alertFor(team(), null, now), null);
  assert.equal(alertFor(team({ server_seen_at: null }), null, now), null);
});

test('offline is mailed once, reminded after 6 hours, and "back" is mailed when it recovers', () => {
  const down = team({ server_seen_at: now - 45 * min });
  const m = alertFor(down, null, now);
  assert.equal(m.state, 'offline');
  assert.match(m.subject, /offline/);
  assert.equal(alertFor(down, { state: 'offline', sent_at: now - 30 * min }, now), null);
  assert.match(alertFor(down, { state: 'offline', sent_at: now - 7 * 3600000 }, now).subject, /still/);
  const back = alertFor(team(), { state: 'offline', sent_at: now - 30 * min }, now);
  assert.equal(back.state, 'ok');
  assert.match(back.subject, /back/);
  assert.equal(alertFor(team(), { state: 'ok', sent_at: now - 30 * min }, now), null);
});

test('a stuck check and checks that stopped finishing (the 8-12 Dec case) are mailed', () => {
  const stuck = team({ run_state: JSON.stringify({ lastRunAt: now - 60 * min, nextRunAt: now - 25 * min, progress: { s: now - 25 * min, d: 500, t: 858, m: now - 15 * min, seen: now - 30000 } }) });
  assert.equal(alertFor(stuck, null, now).state, 'stuck');
  const stalled = team({ run_state: JSON.stringify({ lastRunAt: now - 4 * 86400000, lastRunMs: 20 * min, nextRunAt: now - 4 * 86400000 + 30 * min }) });
  assert.equal(alertFor(stalled, null, now).state, 'stalled');
});

test('the mail is well-formed MIME with an encoded subject and body', () => {
  const raw = mime({ from: 'alerts@nazarapp.online', to: 'someone@example.com', subject: 'Nazar: the checker is back', text: 'Prices ₹265', now });
  assert.match(raw, /^From: Nazar <alerts@nazarapp.online>\r\nTo: someone@example.com\r\nSubject: =\?UTF-8\?B\?/);
  const body = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))), 'Prices ₹265');
});
