#!/bin/sh
# Puts the Nazar relay online on your free Cloudflare account. Run it once:  sh relay/setup.sh
# It opens your browser to log in to Cloudflare, creates the database, sets a setup key, and deploys.
set -e
cd "$(dirname "$0")"

echo "1/5  Installing tools…"
npm install --no-audit --no-fund >/dev/null

echo "2/5  Logging in to Cloudflare (a browser window opens)…"
npx wrangler whoami >/dev/null 2>&1 || npx wrangler login

echo "3/5  Creating the database…"
if grep -q REPLACE_WITH_ID wrangler.toml; then
  ID=$(npx wrangler d1 create nazar 2>&1 | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)
  if [ -z "$ID" ]; then
    ID=$(npx wrangler d1 list --json | node -e 'const l=JSON.parse(require("fs").readFileSync(0));const d=l.find(x=>x.name==="nazar");console.log(d?d.uuid:"")')
  fi
  [ -n "$ID" ] || { echo "Couldn't create the database. Run: npx wrangler d1 create nazar"; exit 1; }
  sed -i.bak "s/REPLACE_WITH_ID_FROM_wrangler_d1_create/$ID/" wrangler.toml && rm -f wrangler.toml.bak
fi
npx wrangler d1 execute nazar --remote --file=schema.sql >/dev/null

echo "4/5  Setting your setup key…"
KEY=$(node -e 'console.log(require("crypto").randomBytes(18).toString("base64url"))')
printf '%s' "$KEY" | npx wrangler secret put SETUP_KEY >/dev/null 2>&1 || true

echo "5/5  Deploying…"
URL=$(npx wrangler deploy 2>&1 | grep -oE 'https://[a-zA-Z0-9.-]+\.workers\.dev' | head -1)
# The secret needs the worker to exist; set it again now that it does.
printf '%s' "$KEY" | npx wrangler secret put SETUP_KEY >/dev/null

echo ""
echo "Done. Your relay is online."
echo ""
echo "  Relay address:  $URL"
echo "  Setup key:      $KEY"
echo ""
echo "Save the setup key in a password manager. You need it once, to create your team"
echo "in Nazar → Settings → Team sync → First device? Create your team."
