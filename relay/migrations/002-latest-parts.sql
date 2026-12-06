-- Run once on a relay created before latest prices were split over rows:
--   npx wrangler d1 execute nazar --remote --file=migrations/002-latest-parts.sql
-- Latest prices, split over rows (one big team's outgrows D1's 2 MB row limit as a single column).
CREATE TABLE IF NOT EXISTS latest_parts (
  team_id TEXT NOT NULL,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,             -- JSON object: a slice of { "productId|app|locationId": latest entry }
  PRIMARY KEY (team_id, part)
);
