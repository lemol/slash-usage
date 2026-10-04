---
title: Cursor source
tags: [source, cursor]
depends_on: [13, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New credential-touching reader against an undocumented endpoint; read-only session reuse with Schema decode at the edge.", "rubricVersion": 1}'
---
Read Cursor monthly quota through the usage summary ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 13).

## What to build

- Discovery: the editor session plus the CLI agent token from the spike, read-only; both resolve to one account and merge.
- Identity from the JWT `sub` decoded locally; endpoint `GET https://cursor.com/api/usage-summary` with the session cookie and `Origin` header. Monthly pools become scoped windows resetting at the cycle end; the Grok Bot lane stays best effort.
- Tests behind fake HTTP and file-system layers using the spike fixture; no test touches the network or a live database.

## Done when

A logged-in Cursor account reads its monthly pools with the cycle-end reset, and `bun run check` passes.
