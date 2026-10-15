---
title: A window past its reset still shows its old usage
tags: [bug]
---
## Symptom

The same run shows the stale Muse 5h window as `84%` with resets-in `due`.
The window reset at 2026-10-12T05:52Z, almost a day earlier. Whatever its
usage is now, it is not 84%.

## Cause

`formatTable` (`src/cli/format.ts:96-104`) writes `due` when `resetsAt <= now`
but still prints the snapshot's `usedRatio`.

## Work

Missing is not zero: once a window's `resetsAt` is at or before `now`, its
usage is unknown, not 0% and not the old value.

1. Table: such a window shows `-` for used and `reset` for resets-in (instead
   of `due`). This applies to any snapshot, but in practice only stale or old
   ones reach it.
2. Decide whether `--json` stays raw (the snapshot as observed, `resetsAt`
   lets the consumer judge) or Usage drops expired windows. Recommendation:
   keep `--json` as observed and fix only the table, so the cache stays a
   record of observations.
3. Note the rule in milestone-1 §6 and cover it in `format.test.ts`.

## Comments

### @lemol at 2026-10-15 18:48:56 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): proposed now. 37 landed at 189045e: the table's via column reads `endpoint (stale: <reason>)` (`src/cli/format.ts:89-93`), `Snapshot.failure` carries reason and detail, and milestone-1 §6 says so. Build on it: an expired window in a stale row should read e.g. `-` / `reset` beside `endpoint (stale: unsupported-plan)`. Do not commit `bun.lock` unless setup leaves it unchanged.

### @lemol at 2026-10-15 17:41:54 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): not proposed while 37 runs. Both change `src/cli/format.ts` (the table's used / resets-in / via columns), `src/cli/format.test.ts` and milestone-1 §6, so they are not disjoint. Start it after 37 lands and build on 37's stale-failure display.
