// What the website's status line says about the checker, from the team's run state.
//
// The checker reports a finished check (lastRunAt, lastRunMs, nextRunAt) and, while a check runs, its
// progress every minute (runState.progress: s = started, d = done, t = total, m = when the count last
// moved, a = per app [done, total], seen = when the relay got it). From 8 to 12 Dec 2026 a stuck check
// showed nothing at all; now it shows as stuck within 10 minutes.

export const STUCK_MS = 10 * 60000;
const FRESH_MS = 3 * 60000; // progress the relay heard within this is current

export function checkStatus(rs = {}, { serverSeenAt, intervalMs = 30 * 60000, now = Date.now() } = {}) {
  const finishedAt = rs.lastRunAt ? rs.lastRunAt + (rs.lastRunMs || 0) : 0;
  if (!serverSeenAt || now - serverSeenAt > 30 * 60000) return { kind: 'offline', since: serverSeenAt || null, finishedAt };
  const p = rs.progress;
  if (p && p.t && now - (p.seen || 0) < FRESH_MS) {
    return {
      kind: now - (p.m || p.s || now) > STUCK_MS ? 'stuck' : 'checking',
      done: p.d, total: p.t, startedAt: p.s || null, movedAt: p.m || null, apps: p.a || {}, finishedAt,
    };
  }
  // No progress reported (an older checker, or between checks).
  const overdue = rs.nextRunAt ? now - rs.nextRunAt : 0;
  if (overdue >= intervalMs * 1.5) return { kind: 'stalled', finishedAt };
  return { kind: 'idle', finishedAt, nextRunAt: rs.nextRunAt || null, due: overdue > 0 };
}
