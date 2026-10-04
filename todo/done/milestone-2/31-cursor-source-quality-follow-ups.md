---
title: Cursor source quality follow-ups
tags: [source]
group: Milestone 2
completed_at: 2026-10-04T15:16:55Z
outcome: completed
---
Follow-up from the task 19 land, quality-only, no behavior change. Found in control review of task 26 (review 9); same class as the muse.ts header fixed there and the antigravity.ts header fixed in task 29.

## What to fix

- `src/sources/cursor.ts:28-32` header comment still says "Draft decode ... Task 19 grows this into the full source" — this IS task 19 (Cursor source, landed). Reword to completed state, same pattern as the muse.ts header fix in task 26 (`src/sources/muse.ts:28-33`) and the antigravity.ts header fix in task 29. Keep every provenance fact (endpoint, task 13 spike, recorded 2026-10-04, fixture path, billing-date shifting, percentage units) and leave the still-true notes at lines 34-36 alone.

Out of scope: the schema-level `Draft decode` notes (`cursor.ts:87`, `opencode.ts:27,59`) carry no false forward reference — they describe recorded fixtures — and stay as is.

## Done when

Fixed and `bun run check` passes. Touches `src/sources/cursor.ts` only; no `README.md`, `index.ts` or `src/usage` change, so it stays disjoint from the usage wiring work in task 22.

## Comments

### @lemol at 2026-10-04 15:19:03 +00:00

Control review of 31 (loop 01M42NZEFYKZDXW494X9C662NS, review 10, landed 7945149, closed 48dce4c): approved, no follow-up filed.

Walked the implementer commit against the task, the one item DONE on landed main: cursor.ts:28-32 reworded from "Draft decode ... Task 19 grows this into the full source" to completed state ("Cursor source: discovery, identity, endpoint fetch and window mapping for GET https://cursor.com/api/usage-summary, decoded from the task 13 spike recorded 2026-10-04 ... ./testing/cursor-usage-summary.json (billing dates shifted, no token, email or id in the shape)"). Sentence skeleton matches the task-26 muse.ts and task-29 antigravity.ts pattern; all six provenance facts present (endpoint, task 13 spike, recorded 2026-10-04, fixture path, billing-date shifting at lines 28-32, percentage units at untouched line 36). Lines 33-36 appear as unchanged context in the diff (git show 7945149 --unified=10).

Fresh evidence on landed main: `bun run check` => 340 pass / 0 fail (20 files, 948 expect calls), exit 0. `git grep -F 'grows this into' -- src/ test/ docs/ scripts/` 0 hits (exit 1); `git grep -F 'Task 19 grows' -- src/ test/ docs/ scripts/` 0 hits (exit 1); remaining hits are todo/ history only. `git show 7945149 --stat`: 1 file (src/sources/cursor.ts, 5+/5-); no README/index/src/usage change. Out of scope honored: `Draft decode` survives exactly at src/sources/cursor.ts:87, src/sources/opencode.ts:27,59 (grep-verified). Comment-only, zero behavior change; review#1 approved 5/5 with no findings, gate passed on the branch commit.

No defects found, so no task filed. Live run 22 (branch nzila/01M43PY2HD64TZ8DGV2M30947A, at review#1) touches src/usage/Usage.ts, src/usage/Usage.test.ts, src/domain/Account.test.ts, src/sources/testing.ts, test/live/usage.live.test.ts — no shared file with this landing.

Next: none (only open task 22 is held by the live run; empty set is disjoint). Free slots: 1/1 left free, loop running.

### @nzila at 2026-10-04 15:16:55 +00:00

Done: Done: slash-usage:31 Cursor source quality follow-ups

What changed (commit ce45666 on nzila/01M43QJME31EYE69P2FE9RP578, touches src/sources/cursor.ts only):
- Reworded the stale header comment at `src/sources/cursor.ts:28-32` from "Draft decode ... Task 19 grows this into the full source" to completed state:
  "Cursor source: discovery, identity, endpoint fetch and window mapping for `GET https://cursor.com/api/usage-summary`, decoded from the task 13 spike recorded 2026-10-04 against a logged-in machine. The scrubbed response lives in `./testing/cursor-usage-summary.json` (billing dates shifted, no token, email or id in the shape)."
- Follows the exact pattern of the muse.ts header fix in task 26 (`src/sources/muse.ts:28-33`) and the antigravity.ts header fix in task 29 (`src/sources/antigravity.ts:26-30`).
- Kept every provenance fact: endpoint (`GET https://cursor.com/api/usage-summary`), spike (task 13 spike), recorded date (2026-10-04 against a logged-in machine), fixture path (`./testing/cursor-usage-summary.json`), billing dates shifted note, and percentage units note.
- Left the still-true notes at lines 34-36 intact.
- Schema-level `Draft decode` notes (`cursor.ts:87`, `opencode.ts:27,59`) left untouched as out of scope.
- Touches `src/sources/cursor.ts` only (5+/5-); no `README.md`, `index.ts` or `src/usage` changes, preserving disjointness from task 22.

Grep / search evidence:
- `git grep -n -F "grows this into" src/`: 0 matches in `src/`.
- `git grep -n -F "Task 19 grows"`: 0 matches in code files (remains only in historic/done todo records).

Verification (each check run separately to completion, 0 failures):
- `bun run lint` (`biome check .`): 84 files checked, clean, exit code 0.
- `bun run typecheck` (`tsc -p tsconfig.json`): exit code 0.
- `bun test src/sources/cursor.test.ts`: 20 pass, 0 fail (51 expect() calls).
- `bun test test/boundaries.test.ts`: 7 pass, 0 fail (26 expect() calls).
- Project whole gate left to the system `check` stage.

Review: approved (5/5)
Attempt ce45666 does exactly what slash-usage:31 asks: the stale header is reworded to completed state, every provenance fact is kept, out-of-scope notes are untouched, and the diff touches src/sources/cursor.ts only. Comment-only, zero behavior change; the recorded check gate passed on this commit (340 pass / 0 fail).

What to fix (1 item): DONE at src/sources/cursor.ts:28-32. Old text "Draft decode ... Task 19 grows this into the full source" is gone; new text reads "Cursor source: discovery, identity, endpoint fetch and window mapping for `GET https://cursor.com/api/usage-summary`, decoded from the task 13 spike recorded 2026-10-04 against a logged-in machine. The scrubbed response lives in `./testing/cursor-usage-summary.json` (billing dates shifted, no token, email or id in the shape)." Sentence skeleton matches the task-26 muse.ts:29-32 and task-29 antigravity.ts:27-30 pattern verbatim (source / decoded-from-spike / scrubbed-response), with cursor's billing-dates parenthetical retained. All six provenance facts present: endpoint (line 29), task 13 spike (29), recorded 2026-10-04 (30), fixture path (31), billing-date shifting (31), percentage units (line 36, untouched). Lines 34-36 appear as unchanged context in the diff.

Done when:
- "Fixed" — pinned by grep, not a test (no committed test asserts comment text, correctly). `git grep -n -F 'grows this into' HEAD -- src/` returns nothing (exit 1); the same search on the parent finds `HEAD~1:src/sources/cursor.ts:31`, proving the search is not broken. `git grep -n -F 'Task 19 grows' HEAD` hits only dated task prose (todo/milestone-2/31-cursor-source-quality-follow-ups.md:9, todo/done/milestone-2/26-muse-source-quality-follow-ups.md:31); whole-tree `grep -rn "grows this into"` hits only todo/ history files, zero in src/, test/, docs/, scripts/.
- "bun run check passes" — observed by the check stage on this exact commit (check.passed = ce45666): 340 pass, 0 fail, 948 expect() calls. Not re-run here per review instructions.
- "Touches src/sources/cursor.ts only" — `git show HEAD --stat`: 1 file, 5+/5-; `git status --porcelain` clean. No README/index/src/usage change; disjoint from task 22.

Out of scope honored: schema-level `Draft decode` notes still present at src/sources/cursor.ts:87, src/sources/opencode.ts:27,59 (grep-verified); diff hunk covers only lines 28-32.

Task Comments: the task file has no Comments section — nothing to walk.

Verification observed vs reported: `bun test src/sources/cursor.test.ts` re-run here — observed 20 pass / 0 fail / 51 expect() calls, matching the do report. Lint (biome clean, 84 files) and typecheck (exit 0) are do-reported, not re-run; the passing recorded gate subsumes them. Recorded check output contains 0 "warn" occurrences.

Not applicable, with reason: no reversal probe (no test asserts over a literal this diff introduced — the pin is the two-direction grep above); no cost-at-scale measurement (comment-only, zero runtime effect); no predicate/matcher class check (no logic changed); no migration handling (no store/shape change).

No findings. Skill note: `superpowers:requesting-code-review` is not installed under that id; read it as `requesting-code-review` and acted as the reviewer directly (headless session, no subagent handoff).

Branch: nzila/01M43QJME31EYE69P2FE9RP578

nzila run 01M43QJME31EYE69P2FE9RP578
