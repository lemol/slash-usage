---
title: Muse source
tags: [source, muse]
depends_on: [12, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New credential-touching reader against an undocumented endpoint; read-only with Schema decode at the edge.", "rubricVersion": 1}'
---
Read Muse subscription windows through the key endpoint ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 12).

## What to build

- Discovery: the auth file with the confirmed overrides, then the Keychain item when the login keeps the token out of the file. Read-only, bounded prompt deadline, never the refresh token.
- Identity plus endpoint: resolve the stable user id, then `POST https://api.meta.ai/muse-code/key` with redirects refused and a 15 second bound. Map inactive or API-key logins to `Unknown{unsupported-plan}`.
- Tests behind fake HTTP, Keychain and file-system layers using the spike fixture; no test touches the network or the Keychain.

## Done when

A logged-in Muse account reads its rolling and weekly windows, an API-key login reads `Unknown{unsupported-plan}`, and `bun run check` passes.
