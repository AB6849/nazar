// Two devices talking through a real relay. Runs only when one is up:
//   cd relay && npm run db:local && npm run dev      (then)  RELAY_URL=http://localhost:8787 npm test
// Each device runs in its own process, so each has its own storage and history database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RELAY = process.env.RELAY_URL;
const SETUP = process.env.RELAY_SETUP_KEY || 'local-dev-setup-key';
const device = fileURLToPath(new URL('../scripts/sync-device.mjs', import.meta.url));
const run = (args) => JSON.parse(execFileSync(process.execPath, [device, ...args], { encoding: 'utf8' }).trim().split('\n').pop());

test('server uploads, viewer sees history, changes, edits and run requests', { skip: !RELAY && 'set RELAY_URL to run' }, async () => {
  const res = await fetch(`${RELAY}/v1/teams`, { method: 'POST', headers: { Authorization: `Bearer ${SETUP}` }, body: '{"name":"Test brand"}' });
  const { code } = await res.json();
  assert.ok(code);
  const out = run(['scenario', RELAY, code]);
  assert.deepEqual(out, {
    viewerTookProducts: ['Rice Face Wash'],
    // The viewer takes the team's settings but keeps its own chime.
    viewerTookSettings: { interval: 10, token: 'SECRET', chime: true },
    // The viewer's change reaches the server; the server's own chime is untouched.
    serverSettings: { interval: 15, token: 'SECRET', chime: false },
    viewerHistoryRows: 2,
    viewerLatestPrice: 249,
    backfillNotified: 0,
    viewerEditReachedServer: ['Rice Face Wash', 'Added on the Mac'],
    newChangeNotified: 1,
    newHistoryRows: 3,
    viewerRunNowRanOnServer: true,
    viewerNeverChecks: 'viewer',
  });
});

test('each alert is uploaded and stored once', { skip: !RELAY && 'set RELAY_URL to run' }, async () => {
  const res = await fetch(`${RELAY}/v1/teams`, { method: 'POST', headers: { Authorization: `Bearer ${SETUP}` }, body: '{"name":"Dupes"}' });
  const { code } = await res.json();
  assert.deepEqual(run(['dupes', RELAY, code]), { alertsStored: 3, sentAgain: 0 });
});
