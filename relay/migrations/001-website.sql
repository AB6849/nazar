-- Run once on a relay created before the website (fresh relays get all of this from schema.sql):
--   npx wrangler d1 execute nazar --remote --file=migrations/001-website.sql
ALTER TABLE observations ADD COLUMN series TEXT;
UPDATE observations SET series = json_extract(data, '$.key') WHERE series IS NULL;
CREATE INDEX IF NOT EXISTS obs_team_series ON observations (team_id, series, ts);
CREATE INDEX IF NOT EXISTS obs_team_ts ON observations (team_id, ts);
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
