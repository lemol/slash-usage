---
title: Usage wiring for new sources
tags: [usage]
depends_on: [18, 19, 20, 21, 17]
triage: '{"complexity": "moderate", "risk": "low", "workDomains": ["backend"], "areas": ["src/usage"], "uncertainty": [], "rationale": "New diagnose and read branches follow the existing fetch-order pattern.", "rubricVersion": 1}'
---
Wire the new sources into discovery and reads ([spec §4](../../docs/specs/milestone-2.md#4-usage-wiring)).

## What to build

- `diagnoseAll` gains one loop per new source (default plus config extras); `readLive` gains one branch per source tag in fetch order; `fallbackAccountId` covers the new tags.
- `firstSuccess`, cache, lock and back-off reused unchanged; the CLI renders new accounts with no new flags.
- Fixture test proving same-account logins across harnesses merge into one row; live entries for the new accounts.

## Done when

`slash-usage` shows Muse, Cursor, Antigravity and OpenCode accounts or `Unknown` with the spec reason, and `bun run check:all` passes.
