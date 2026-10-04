---
title: "Spike: cursor CLI agent token and usage summary"
tags: [spike, cursor]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["CLI agent token path", "macOS state.vscdb location", "usage-summary rate limiting"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
---
Record where the Cursor CLI agent keeps its login and what the usage summary returns ([spec §0.2](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Find the CLI agent token path and confirm whether it shares the editor login; confirm the macOS `state.vscdb` location.
- Confirm `GET https://cursor.com/api/usage-summary` with the `WorkosCursorSessionToken` cookie and an `Origin` header returns the monthly pools and billing-cycle bounds; note any rate limiting.
- Record a scrubbed fixture in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed token locations, the summary shape and the rate-limit behaviour, and a draft Schema decodes the fixture.
