---
title: "Config: extra locations for new sources"
tags: [config]
depends_on: [12, 13, 14, 15]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["backend"], "areas": ["src/config"], "uncertainty": [], "rationale": "Extra location lists follow the existing per-source pattern.", "rubricVersion": 1}'
---
Extra source locations for the new harnesses ([spec §3](../../docs/specs/milestone-2.md#3-config)).

## What to build

- Extra location lists per new source plus each harness environment override from the §3 table.
- Account names and hidden flags keep working for the new account ids.
- Tests for decode, unknown-account rejection and defaults.

## Done when

A config naming new-source extras and hidden new accounts loads, and `bun run check` passes.
