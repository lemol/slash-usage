---
title: "Domain: four providers and sources"
tags: [domain]
depends_on: [12, 13, 14, 15]
triage: '{"complexity": "moderate", "risk": "low", "workDomains": ["backend"], "areas": ["src/domain"], "uncertainty": [], "rationale": "Mechanical Provider and Source extensions with many touchpoints; pure code with unit tests.", "rubricVersion": 1}'
---
Extend the pure model for the four new providers ([spec §1](../../docs/specs/milestone-2.md#1-domain)).

## What to build

- `Provider` gains `opencode`, `google-antigravity`, `cursor` and `muse`.
- `Source` gains one tag per harness with the location field each spike fixed; extend `sourceKey`, `fallbackAccountId` and the merge.
- Unit tests for the new account ids and same-account merge across harnesses.

## Done when

New providers and sources round-trip through JSON, and merge tests cover a pi login merging with an OpenCode login on one account.
