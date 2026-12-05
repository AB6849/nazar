---
name: nazar-team-setup
description: "How the user's Nazar deployment is arranged: Windows laptop at home is the server, Macs are viewers, via their own Cloudflare relay"
metadata:
  node_type: memory
  type: project
  originSessionId: 01b54970-8375-4773-bc33-c8d15b09867a
  modified: 2026-12-04T04:52:55.072Z
---

As of 2026-12-04 the user runs Nazar (qcom-price-tracker) as a team setup:
- **Server:** a Windows laptop at home, lid closed on charger. It checks prices, holds the shop logins and Telegram alerts.
- **Viewers:** Macs (the user's own, and later their team's or customers'). They show prices and history and give desktop notifications. They must keep Nazar installed.
- **Relay:** the user's own Cloudflare Worker + D1 at https://nazar-relay.amalbobby306.workers.dev. The team is named "Test".

**Why:** the user treats the Mac as the "customer device" that must keep showing notifications, and the Windows laptop as a free home server. Home Wi‑Fi gets blocked less than a data-centre address.

**How to apply:** never suggest removing Nazar from the Mac. New features must work in both server and viewer mode (see src/sync.js). This same shape is how they plan to sell to brands: one team code per brand. Related: [[nazar-security-constraints]]
