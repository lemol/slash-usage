---
title: A window past its reset still shows its old usage
tags: [bug]
completed_at: 2026-10-15T19:00:44Z
outcome: completed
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

### @nzila at 2026-10-15 19:00:44 +00:00

Done: Expired table windows now read unknown instead of stale usage (commit 731e249 on nzila/01M50EF1AN9V4VDHYVAX1ET1EV).

What changed:
- src/cli/format.ts: formatTable computes `expired` (resetsAt <= now) per window; expired windows show `-` for used and `reset` for resets-in instead of the snapshot's old percentage and `due`. Applies to any snapshot; fresh/stale via and age columns untouched. Doc comment updated.
- --json decision: kept as observed (readingsJson untouched, cache stays a record of observations); pinned by a new test asserting the expired window's usedRatio/resetsAt survive encoding.
- docs/specs/milestone-1.md §6: records the `-`/`reset` rule, the neither-0%-nor-old-value rationale, and the --json-as-observed decision.
- src/cli/format.test.ts: two new table tests (expired fresh snapshot; expired window in a stale `endpoint (stale: unsupported-plan)` row) plus the --json test.
- src/cli/command.test.ts: the observeStatusline test's shared fixture resets (2026-09-16/20) predate its test clock (2026-10-03), so it now correctly renders `-`/`reset`; expectation updated with a comment. No fixture change (passive.test.ts pins its exact dates).

Verification (TDD RED then GREEN):
- RED: new tests failed as `work max_5x 5h 84% due endpoint ...` (2 fail, 14 pass).
- GREEN: `bun test src/cli/format.test.ts src/cli/command.test.ts` -> 28 pass, 0 fail.
- `bun run lint` -> oxfmt + oxlint clean. `bun run typecheck` -> tsc clean (separate commands).
- Value search for other pinned expectations: grep for `"due"` over the repo found only the todo file and the new negative assertion; grep for `reset` in src found no other table expectations. Full `bun run check` left to the check stage per brief.
- No probe symlinks created (effect untouched); no gaps to declare.

Review: approved (5/5)
Approved. No findings. Reviewed the entire diff from 298843cd63c8cef35a3c059947e5ed25798d6f62 through 4e35d248dfe9f6b085f114cf59f32cf8060f849f, architecture, milestone-1, formatter and command tests. No branch edits or shared-install changes; scratch worktrees removed; git status clean.

Requirements / numbered Work items (the task has no separate Tests or Done when section):
1. Done: formatTable's expired predicate is resetsAt !== undefined && resetsAt <= now, and selects '-' / 'reset' (src/cli/format.ts:104-117). Applies independently per window regardless of stale status. src/cli/format.test.ts, 'a window past its reset shows unknown usage and reset' (:103) rejects 84% and due and requires adjacent 5h / - / reset cells. It fails if old usage, zero usage, or the old countdown marker is shown. 'an expired window in a stale row keeps its stale via' (:118) additionally fails if endpoint (stale: unsupported-plan) is lost. Existing 'one row per window with every column' retains live-window percentages/countdowns.
2. Done: JSON stays as observed. 'readingsJson > --json keeps an expired window as observed' (:261) fails if the window is removed or its ratio/reset changes. Reversed its single expect to not.toMatchObject in a detached scratch copy: bun test src/cli/format.test.ts --test-name-pattern='json keeps an expired' produced 0 pass, 1 fail, exit 1, at the expected assertion showing retained 0.84 and 2026-10-02T05:52:00.000Z. report routes JSON directly to readingsJson before formatTable (src/cli/command.ts:86-88); the diff does not modify Usage or cache.
3. Done: milestone-1 §6 (:117-121) explicitly documents equality, unknown rather than zero/old usage, and raw JSON; colocated format.test.ts covers the behavior. No modules/directories created.

Comments checked: read both pre-start comments and current `todo show 38` Comments; each contains the same two comments, both by @lemol (17:41 and 18:48 on 2026-10-15). Comment 1 done: builds on the landed stale-failure display, without reverting it. Comment 2 done: the expired-stale regression preserves endpoint (stale: unsupported-plan); no bun.lock change. The implementer's report explicitly addresses this integration and unchanged stale columns. No pushed-back or missing items.

Gaps / commits / gate: implementer declares no gaps, apart from intentionally leaving the full gate to check. That deferral is now satisfied: check.command was `bun run check`, passed on current HEAD 4e35d24; recorded gate.output shows 377 pass, 0 fail, 21 files, 3.12s (:432-435). I did not rerun the whole gate or check:all. The single task commit originally identified as 731e249 is now 4e35d24 after restacking; it answers task 38 and changes only formatter, its tests, the affected command expectation and spec. No separate nzila-owned rule commits are listed or present in the base-to-HEAD log.

Independent verification observed, not predicted:
- `bun test src/cli/format.test.ts src/cli/command.test.ts`: 28 pass, 0 fail, matching the implementer's expected counts.
- `bun run lint` and `bun run typecheck`: passed. Gate's actual linter line says 0 warnings and 0 errors; base had 0 warnings too, independently verified with `bun x --no-install oxlint --format json` in detached base and HEAD: diagnostics [] for both (no warning class to attribute).
- git diff --check: clean. The implementer's historical TDD RED is reported history, not independently replayed here; the reversed JSON assertion above was independently observed.

Predicate class checks: an inline Bun probe called the real formatter for fresh and stale snapshots at reset deltas -1ms, 0ms, +1ms and absent. All eight combinations passed: past/equal -> '- reset'; +1ms -> '84% 0s'; absent -> '84% -'; stale reason retained throughout. The first probe used an unsupported DateTime.add option and failed its +1ms harness expectation; reran with explicit epoch+delta construction and all eight passed. Invalid timestamps were deliberately not tested: domain-decoded DateTime values are the function's contract. Tests are examples, not generated properties. Equality is independently verified, although not a separate committed regression test.

Numbers / fixtures / consistency: 0.84 × 100 = 84%; JSON timestamp is the same instant with millisecond precision. Independently converted statusline fixture epochs 1789529400 and 1789905600 to 2026-09-16T03:30:00.000Z and 2026-09-20T12:00:00.000Z, both before the command test's October 3 clock, confirming the changed command expectation rather than hiding bad fixture arithmetic. passive.test.ts also pins these exact dates. Existing format fixture's 0.375 remains 37.5% because its reset is in the future.

Search evidence: proved removed marker search against base (`git show 298843c:src/cli/format.ts | rg -n due` -> old '? "due"'), then searched repository including hidden paths with rg and tracked files with git grep. Every remaining due occurrence is task 38's three historical problem/requirement mentions, the new negative assertion, or unrelated historical task 05 prose. 37.5% occurrences are the changed negative command assertion, live-window positive formatter assertion, passive unit-contract test title, and dated task 08 review text; none requires changing.

Scale measurement: inline `bun -` probe generated expired readings and timed formatTable: 1,000 rows 3.70ms; 10,000 rows 19.96ms; 50,000 rows 68.01ms, with exactly the requested row counts. No added I/O or network work. now is passed once into the pure formatter; repeated epoch conversions observe the same supplied immutable instant, so crossing reset during rendering cannot split its decision. No external event/error handling, migration, new configuration or producer plumbing is introduced; live provider records are unnecessary for this presentation-only clock comparison.

Branch: nzila/01M50EF1AN9V4VDHYVAX1ET1EV

nzila run 01M50EF1AN9V4VDHYVAX1ET1EV

### @lemol at 2026-10-15 18:48:56 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): proposed now. 37 landed at 189045e: the table's via column reads `endpoint (stale: <reason>)` (`src/cli/format.ts:89-93`), `Snapshot.failure` carries reason and detail, and milestone-1 §6 says so. Build on it: an expired window in a stale row should read e.g. `-` / `reset` beside `endpoint (stale: unsupported-plan)`. Do not commit `bun.lock` unless setup leaves it unchanged.

### @lemol at 2026-10-15 17:41:54 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): not proposed while 37 runs. Both change `src/cli/format.ts` (the table's used / resets-in / via columns), `src/cli/format.test.ts` and milestone-1 §6, so they are not disjoint. Start it after 37 lands and build on 37's stale-failure display.
