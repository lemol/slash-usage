---
title: Antigravity source quality follow-ups
tags: [source]
---
Follow-ups from the task 20 land (52e828d), quality-only, no behavior change.

## What to fix

- `src/sources/antigravity.ts:26-30` header comment still says "Draft decode ... Task 20 grows this into the full source" — this IS task 20. Reword to completed state (same pattern as the muse.ts header fix in task 26).

## Done when

Fixed and `bun run check` passes. Touches `src/sources/antigravity.ts` only; no `README.md` or `index.ts` change, so it stays disjoint from the OpenCode source work.
