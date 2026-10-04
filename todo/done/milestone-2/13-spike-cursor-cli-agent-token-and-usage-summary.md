---
title: "Spike: cursor CLI agent token and usage summary"
tags: [spike, cursor]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["CLI agent token path", "macOS state.vscdb location", "usage-summary rate limiting"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T05:00:10Z
outcome: completed
---
Record where the Cursor CLI agent keeps its login and what the usage summary returns ([spec §0.2](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Find the CLI agent token path and confirm whether it shares the editor login; confirm the macOS `state.vscdb` location.
- Confirm `GET https://cursor.com/api/usage-summary` with the `WorkosCursorSessionToken` cookie and an `Origin` header returns the monthly pools and billing-cycle bounds; note any rate limiting.
- Record a scrubbed fixture in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed token locations, the summary shape and the rate-limit behaviour, and a draft Schema decodes the fixture.

## Comments

### @lemol at 2026-10-04 05:00:09 +00:00

Spike recorded live 2026-10-04. CLI token = Keychain cursor-access-token (JWT); editor = state.vscdb cursorAuth/accessToken; same sub, distinct tokens. Cookie format WorkosCursorSessionToken=<userId>%3A%3A<JWT> (bare JWT 401s). Summary 200, shape in CursorUsageSummary; Grok lane 200, no reset stamp. No rate headers, no 429. No CLI quota cmd, no env override. Fixtures + Schemas + spec §0.2/§2/§3 updated; bun run check green (228 pass).
