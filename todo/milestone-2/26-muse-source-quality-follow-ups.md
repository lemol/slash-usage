---
title: Muse source quality follow-ups
tags: [source]
---
Follow-ups from the task 18 land (3e0891f), quality-only, no behavior change.

## What to fix

- `src/sources/README.md:99` has a stray `<` prefix (`` <`discoverCursor ``), introduced by the 18 rebase (diff `29c93b3..3e0891f`). Remove the `<`.
- `src/sources/muse.ts:28-33` header comment still says "Draft decode ... Task 18 grows this into the full source" — this IS task 18. Reword to completed state.
- `src/sources/muse.ts:150` `export const shapeError` has no external importer (only muse.ts uses; not re-exported from index). Siblings that share export it (anthropic.ts, openai.ts); loners keep it private (pi.ts:48, cursor.ts:362). Drop the `export`.

## Done when

All three fixed and `bun run check` passes.
