---
title: "Spike: antigravity agy usage and auth"
tags: [spike, antigravity]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["agy bucket shape", "agy config dir and multi-account behavior", "retrieveUserQuota fallback shape"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T05:07:56Z
outcome: completed
---
Record how the agy CLI reports quota and where its auth lives ([spec §0.3](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Confirm `agy -p "/usage" --output-format json` returns `command.data.groups[].buckets[]` with `remaining_fraction` and `reset_time` without starting an agent turn.
- Find the agy configuration directory, multi-account behaviour and environment override; confirm the Cloud Code Assist `retrieveUserQuota` fallback via `~/.gemini/oauth_creds.json`.
- Record a scrubbed fixture in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed bucket shape, config location and fallback behaviour, and a draft Schema decodes the fixture.

## Comments

### @lemol at 2026-10-04 05:07:56 +00:00

Recorded live (agy 1.2.16): /usage exits 0, num_turns 0, zero tokens, groups[].buckets[] with remaining_fraction + reset_time; /quota same shape. Identity is id_token sub in antigravity-oauth-token (response has none); geminiDir=~/.gemini, no env override; single active account. retrieveUserQuota shape from public sources, not probed live (oauth token expired 2025-07, no refresh). Added fixture, AntigravityUsage draft Schema + test, spec 0.3/2/3 updates. bun run check green (229 pass).
