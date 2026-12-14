// Mails the operator when a team's checker goes offline, gets stuck or stops finishing checks, and
// again when it is back. Runs on the relay's cron (wrangler.toml [triggers]).
//
// Mail goes through Cloudflare Email Routing (free): the recipient (secret ALERT_TO) must be a verified
// destination address on the account, and the sender is ALERT_FROM (an address on nazarapp.online).
// The address is a secret, not in wrangler.toml, so it stays out of the repository.

import { checkStatus } from '../../web/status.js';

const BAD = { offline: 'is offline', stuck: 'is stuck', stalled: 'has stopped finishing checks' };
const RENOTIFY_MS = 6 * 3600000; // still broken: remind every 6 hours, not every 5 minutes

const when = (ts) => (ts ? new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : 'never');

/** What to mail for one team, given its row and the last alert sent: null for nothing. */
export function alertFor(team, last, now = Date.now()) {
  const rs = team.run_state ? JSON.parse(team.run_state) : {};
  const cfg = team.config ? JSON.parse(team.config) : {};
  const intervalMs = Number(cfg.teamSettings?.intervalMinutes || 30) * 60000;
  const st = checkStatus(rs, { serverSeenAt: team.server_seen_at, intervalMs, now });
  // A team that has never had a checker isn't "offline".
  if (!team.server_seen_at) return null;
  const bad = BAD[st.kind] ? st.kind : null;
  const name = team.name || 'Your team';
  if (bad) {
    if (last?.state === bad && now - last.sent_at < RENOTIFY_MS) return null;
    const detail = {
      offline: `It was last in touch ${when(team.server_seen_at)}. Check the phone is on, charged and online, and that Termux is running (nazar start).`,
      stuck: `The check has been at ${st.done} of ${st.total} since ${when(st.movedAt)}. Run "nazar restart" on the phone; otherwise it is cut off at its time limit.`,
      stalled: `It is online, but no check has finished since ${when(st.finishedAt)}. Run "nazar restart" on the phone.`,
    }[bad];
    return {
      state: bad,
      subject: `Nazar: the checker ${BAD[bad]}${last?.state === bad ? ' (still)' : ''}`,
      text: `${name}: the price checker ${BAD[bad]}.\n\n${detail}\n\nPrices on the website are from ${when(st.finishedAt)}.\n\nhttps://nazarapp.online\n`,
    };
  }
  if (last && last.state !== 'ok') {
    return {
      state: 'ok',
      subject: 'Nazar: the checker is back',
      text: `${name}: the price checker is working again${st.kind === 'checking' ? ` (checking now, ${st.done} of ${st.total})` : `; last check finished ${when(st.finishedAt)}`}.\n\nhttps://nazarapp.online\n`,
    };
  }
  return null;
}

/** A plain-text mail as MIME, for Email Routing's send_email binding. */
export function mime({ from, to, subject, text, now = Date.now() }) {
  const enc = (s) => `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(s)))}?=`;
  const body = btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/.{76}/g, '$&\r\n');
  return [
    `From: Nazar <${from}>`,
    `To: ${to}`,
    `Subject: ${enc(subject)}`,
    `Date: ${new Date(now).toUTCString()}`,
    `Message-ID: <${now}.${Math.random().toString(36).slice(2)}@${from.split('@')[1]}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

export async function watchdog(env, now = Date.now()) {
  if (!env.ALERT_MAIL || !env.ALERT_TO || !env.ALERT_FROM) return;
  const { results: teams } = await env.DB.prepare('SELECT t.id, t.name, t.config, t.run_state, t.server_seen_at, a.state, a.sent_at FROM teams t LEFT JOIN alert_state a ON a.team_id = t.id WHERE t.server_seen_at IS NOT NULL').all();
  for (const t of teams) {
    const mail = alertFor(t, t.state ? { state: t.state, sent_at: t.sent_at } : null, now);
    if (!mail) continue;
    try {
      const { EmailMessage } = await import('cloudflare:email');
      await env.ALERT_MAIL.send(new EmailMessage(env.ALERT_FROM, env.ALERT_TO, mime({ from: env.ALERT_FROM, to: env.ALERT_TO, ...mail, now })));
      await env.DB.prepare('INSERT INTO alert_state (team_id, state, sent_at) VALUES (?, ?, ?) ON CONFLICT(team_id) DO UPDATE SET state = excluded.state, sent_at = excluded.sent_at').bind(t.id, mail.state, now).run();
    } catch (e) {
      console.error('alert mail failed', e?.message || e);
    }
  }
}
