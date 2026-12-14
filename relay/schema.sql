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
  data TEXT NOT NULL,
  series TEXT                     -- "productId|app|locationId", for the website's price history
);
CREATE INDEX IF NOT EXISTS obs_team_seq ON observations (team_id, seq);
CREATE INDEX IF NOT EXISTS obs_team_series ON observations (team_id, series, ts);
CREATE INDEX IF NOT EXISTS obs_team_ts ON observations (team_id, ts);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_team_seq ON events (team_id, seq);
CREATE INDEX IF NOT EXISTS events_team_ts ON events (team_id, ts);

-- Website accounts: each person on a team signs in with their own email and password.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  pass TEXT NOT NULL,             -- PBKDF2 hash
  role TEXT NOT NULL DEFAULT 'member',  -- 'admin' can invite and remove people
  created_at INTEGER NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER
);
CREATE INDEX IF NOT EXISTS users_team ON users (team_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,            -- sha256 of the cookie token
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,            -- sha256 of the invite token
  team_id TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- Latest prices, split over rows (one big team's outgrows D1's 2 MB row limit as a single column).
CREATE TABLE IF NOT EXISTS latest_parts (
  team_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,             -- JSON object: a slice of { "productId|app|locationId": latest entry }
  PRIMARY KEY (team_id, part)
);

-- The last checker alert mailed per team (src/watchdog.js).
CREATE TABLE IF NOT EXISTS alert_state (
  team_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
