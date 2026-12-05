# The Nazar website (nazarapp.online)

Customers use Nazar in any browser or on their phone. No extension to install.
The checking laptop (the extension in "This device checks prices" mode) keeps doing the checks.

```
 Checking laptop (extension)  ──▶  Relay + website  ◀──  Customers (any browser, phone)
```

## Pages

`nazarapp.online` itself is the public landing page (`web/index.html`). The app people sign in to is at `nazarapp.online/app` (`web/app.html`), with these pages:

- **Prices**: every product on every app at a pincode, with recent changes highlighted. Hover a price to see where on the app's page it was read. **Run now** asks the laptop to check.
- **Changes**: price moves, stock-outs and restocks, newest first, each linking to the product.
- **Price history**: trend per product and what everything sold at on any day.
- **Products**: add by pasting product links from any app, edit, delete. The laptop picks up changes within a minute.
- **Pincodes**: add by pincode.
- **Team**: who has access, invite links (admins), and the shared check and alert settings.

## Accounts

- **The first person** opens the site, chooses **set up your team with its team code**, and pastes the team code (`nzr_…`) from Nazar on the checking laptop. They become the team's admin.
- **Everyone else** gets an invite link from an admin (**Team → Invite someone**). Each link works once, for 7 days.
- Passwords are at least 10 characters and stored as salted PBKDF2 hashes. Six wrong passwords lock the account for 15 minutes. Changing your password signs out your other devices.
- The team code stays a device key. People sign in with email and password, so a customer never needs it.

## Running it

The website is served by the relay (`relay/src/index.js`) from `relay/build/web`, which `npm run pack` builds from `web/` plus the extension's display code.

```bash
npm run pack && (cd relay && npx wrangler deploy)
```

A relay set up before the website needs its database upgraded once:

```bash
cd relay && npx wrangler d1 execute nazar --remote --file=migrations/001-website.sql
```

### Your own address

1. Add the domain to your Cloudflare account (**Add a site**), then change the nameservers at the shop you bought it from to the two Cloudflare gives you.
2. Once Cloudflare shows the domain as **Active**, uncomment the `routes` lines in `relay/wrangler.toml` and run `npx wrangler deploy`.

## Local testing

```bash
cd relay && npm run db:local && npm run dev   # then open http://localhost:8787
RELAY_URL=http://localhost:8787 npm test      # includes the website account tests
```
