---
name: cloudflare-accounts
description: "Two Cloudflare accounts: amalbobby9295 holds Nazar now; amalbobby306 holds the user's Traben projects plus old Nazar copies. Never touch non-Nazar things."
metadata:
  node_type: memory
  type: project
  originSessionId: 01b54970-8375-4773-bc33-c8d15b09867a
  modified: 2026-12-05T13:23:07.640Z
---

Since 2026-12-05 Nazar's relay (worker `nazar-relay`, D1 `nazar`, domain nazarapp.online) lives in the **amalbobby9295** Cloudflare account; `relay/wrangler.toml` pins its `account_id`.

The **amalbobby306** account also holds the user's other projects (Traben). Old Nazar copies there are only the worker `nazar-relay` and D1 `nazar`.

**Why:** the user warned "be careful, I have my Traben stuff on cloudflare on the 306 account" after a handoff said to "delete the old worker and database" there.

**How to apply:** run `npx wrangler whoami` before any Cloudflare deploy, delete or database command. Never delete or change anything in amalbobby306 except those two Nazar items, and only after asking. Logging wrangler in to one account logs it out of the other on that machine; say so when switching. Related: [[nazar-team-setup]]
