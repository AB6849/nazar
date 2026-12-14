-- Run once: npx wrangler d1 execute nazar --remote --file=migrations/003-alert-state.sql
-- The last checker alert mailed per team (src/watchdog.js), so a broken checker is mailed once, not every 5 minutes.
CREATE TABLE IF NOT EXISTS alert_state (
  team_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,   -- offline | stuck | stalled | ok
  sent_at INTEGER NOT NULL
);
