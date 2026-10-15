---
title: The statusline observe test no longer proves usage reaches the report
tags: [test]
completed_at: 2026-10-15T19:38:21Z
outcome: completed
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

## Comments

### @nzila at 2026-10-15 19:38:21 +00:00

Done: Extended the observeStatusline test in src/cli/command.test.ts only: it now also reads report({json:true}), finds the passive snapshot and asserts its windows equal 5h 0.375 / week 0.62 with resetsAt from the fixture's epoch values. Table assertions (passive, reset, no 37.5%) kept; fixture untouched.
Verified: bun test src/cli/command.test.ts (12 pass); oxlint and oxfmt --check clean on the file; tsc --noEmit clean. RED check: zeroing the 5h usedRatio in src/usage/passive.ts made the test fail; reverted (git checkout). No values changed, so no value search needed; no nzila output corpus involved.

Review: approved (5/5)
#### Review: approve

Single-commit test-only diff (c02f419) does exactly what task 41 asks. No findings.

#### Required cases (brief has no separate Tests/Done-when sections; the Work list is the contract)
- Work 1 (report json:true asserts passive windows keep fixture ratios + resetsAt): pinned in `src/cli/command.test.ts:229-249`, test "records the statusline input as a passive snapshot". It parses `report({ json: true })`, finds `via === "passive"`, asserts `_tag === "Snapshot"` and `windows` toEqual `[{5h, 0.375, <1789529400 ISO>}, {week, 0.62, <1789905600 ISO>}]`.
- Work 2 (keep table assertions passive/reset/no 37.5%): pinned at `src/cli/command.test.ts:235-239`, unchanged lines retained in the diff.
- Failure condition: zeroing the 5h `usedRatio` anywhere on observe→cache→report makes the new `toEqual` fail. Proved by reversal in a detached scratch worktree (sed `usedRatio(limits.five_hour.used_percentage...)` to `usedRatio(0...)` in scratch `src/usage/passive.ts` only): `bun test src/cli/command.test.ts -t "records the statusline input"` → 1 fail. Scratch removed afterwards; branch untouched (`git status --short` clean, `git worktree list` shows only main + this worktree).
- The milestone-1 §6 premise (--json keeps the snapshot as observed) is independently pinned by `src/cli/format.test.ts:261` "--json keeps an expired window as observed" (re-ran: 1 pass) and the passthrough `readingsJson` (`src/cli/format.ts:166-167`) called from `report` (`src/cli/command.ts:86`).

#### Numbered Work items
1. Done (`src/cli/command.test.ts:229-249`). 2. Done (`src/cli/command.test.ts:235-239`).

#### Comments
Read the full task file (`todo/41-the-statusline-observe-test-no-longer-proves-usage-reaches.md`) and `todo show 41 --json`: comments array is empty, and the brief carries no "Pre-start task comments" section. Comment count 0, no authors. Nothing to walk.

#### Implementer's stated gaps
do#1 states: RED check done (zeroed 5h usedRatio → fail, reverted), "no values changed, so no value search needed; no nzila output corpus involved." Accepted: the diff introduces no prod values, only test literals re-derived from the fixture (see quantities below); no matcher/predicate changed, so the nzila output corpus is out of scope and I deliberately did not probe it.

#### Commit-vs-rule check
One nzila commit on the branch (c02f419, "test(cli): ..."), test-only, touching only `src/cli/command.test.ts` (`git diff ... --stat`: 1 file, +15). In-rule for this task; no branch-hygiene issues.

#### Decisions
The brief records no Decision section; nothing for the code to contradict.

#### Check command
Artifacts name `check.command: bun run check`; check#1 ran it (377 tests, passed at c02f419). Per review instructions I did not re-run the whole gate; I ran the touched surface: `bun test src/cli/command.test.ts` → 12 pass, 0 fail; `bunx oxlint` → 0 warnings/errors; `bunx oxfmt --check` → clean.

#### Class checks
- Fixture-encodes-bug: re-derived every literal from the fixture, not the code: `bun -e` gives 1789529400→2026-09-16T03:30:00.000Z, 1789905600→2026-09-20T12:00:00.000Z, 37.5/100=0.375, 62/100=0.62 (output in log). These match `src/usage/passive.test.ts:135-146` and the new assertions; fixture `src/usage/testing/claude-statusline.json:11-12` untouched (no diff there).
- Constraint "test-only, only command.test.ts; do not change fixture dates": `git diff --stat` shows only that file; grep shows epochs/ratios occur only in fixture, passive.test.ts (pre-existing pins), and the new test — all live and consistent, none stale.
- Cost at scale: no prod code changed; the test does one extra in-memory `report({json:true})`. Measured: full file runs in ~354ms (12 pass, output in log). No perf test needed.
- Double-read: the test calls `report({})` then `report({ json: true })` with no mutation between; both read the same cached snapshot, so no TOCTOU.
- No migration/backfill, no new predicate/matcher/guard, no new module or config field (nothing to trace from an edge; only test producers exist, which is correct for a test-only diff).
- Linter: 0 warnings on the touched file, so no increment over any baseline is possible.
- Style: additions follow surrounding shape (blank lines around the multi-line const and the `find`); oxlint/oxfmt clean.

First review round: no earlier findings to revisit, nothing new raised.

Branch: nzila/01M50GVT5TKF5G1WMZ2GQPZCRK

nzila run 01M50GVT5TKF5G1WMZ2GQPZCRK
