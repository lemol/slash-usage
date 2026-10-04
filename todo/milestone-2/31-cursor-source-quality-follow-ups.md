---
title: Cursor source quality follow-ups
tags: [source]
---
Follow-up from the task 19 land, quality-only, no behavior change. Found in control review of task 26 (review 9); same class as the muse.ts header fixed there and the antigravity.ts header fixed in task 29.

## What to fix

- `src/sources/cursor.ts:28-32` header comment still says "Draft decode ... Task 19 grows this into the full source" — this IS task 19 (Cursor source, landed). Reword to completed state, same pattern as the muse.ts header fix in task 26 (`src/sources/muse.ts:28-33`) and the antigravity.ts header fix in task 29. Keep every provenance fact (endpoint, task 13 spike, recorded 2026-10-04, fixture path, billing-date shifting, percentage units) and leave the still-true notes at lines 34-36 alone.

Out of scope: the schema-level `Draft decode` notes (`cursor.ts:87`, `opencode.ts:27,59`) carry no false forward reference — they describe recorded fixtures — and stay as is.

## Done when

Fixed and `bun run check` passes. Touches `src/sources/cursor.ts` only; no `README.md`, `index.ts` or `src/usage` change, so it stays disjoint from the usage wiring work in task 22.
