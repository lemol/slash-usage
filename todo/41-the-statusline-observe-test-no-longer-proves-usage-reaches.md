---
title: The statusline observe test no longer proves usage reaches the report
tags: [test]
---
## Finding (controller review of 38, 2026-10-15)

38 (994fc4b) made a window past its `resetsAt` render `-` / `reset`. The
`observeStatusline` test in `src/cli/command.test.ts:223-236` uses the shared
statusline fixture, whose resets (2026-09-16/20) predate the test clock
(2026-10-03). So the test now asserts only `passive` and `reset`, and
`not.toContain("37.5%")`.

Before 38 it proved that a statusline's `used_percentage` survives
observe → cache → report. Now nothing in that end-to-end path checks a
usage value: a bug that dropped or zeroed `usedRatio` on the way to the cache
would still pass, since an expired window shows `-` whatever its ratio.

## Work

1. In that test, also read `report({ json: true })` and assert the passive
   snapshot's windows keep the fixture's ratios and `resetsAt` (`--json` keeps
   the snapshot as observed, per milestone-1 §6). Do not change the shared
   fixture's dates: `src/usage/passive.test.ts` pins them.
2. Keep the table assertions (`passive`, `reset`, no `37.5%`).

Test-only. Touches `src/cli/command.test.ts` and nothing else.
