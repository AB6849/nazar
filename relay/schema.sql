-- Nazar relay: one row per team, plus history and changes that viewers pull.
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,            -- sha256 of the team code (the code itself is never stored)
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  config_version INTEGER NOT NULL DEFAULT 0,
  config TEXT,                    -- JSON: { products, locations, sessionLocationId }
  latest TEXT,                    -- JSON: latest price per product/app/location
  run_state TEXT,                 -- JSON: last run time, totals, next run
  server_seen_at INTEGER,         -- last time the server device checked in
  run_requested_at INTEGER        -- a viewer pressed "Run now"
);

CREATE TABLE IF NOT EXISTS observations (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS obs_team_seq ON observations (team_id, seq);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_team_seq ON events (team_id, seq);
CREATE INDEX IF NOT EXISTS events_team_ts ON events (team_id, ts);
