---
title: Muse source quality follow-ups
tags: [source]
group: Milestone 2
completed_at: 2026-10-04T15:09:54Z
outcome: completed
---
Follow-ups from the task 18 land (3e0891f), quality-only, no behavior change.

## What to fix

- `src/sources/README.md:99` has a stray `<` prefix (`` <`discoverCursor ``), introduced by the 18 rebase (diff `29c93b3..3e0891f`). Remove the `<`.
- `src/sources/muse.ts:28-33` header comment still says "Draft decode ... Task 18 grows this into the full source" — this IS task 18. Reword to completed state.
- `src/sources/muse.ts:150` `export const shapeError` has no external importer (only muse.ts uses; not re-exported from index). Siblings that share export it (anthropic.ts, openai.ts); loners keep it private (pi.ts:48, cursor.ts:362). Drop the `export`.
- `src/sources/README.md` header lists omit `muse`: line 3 reads ``(`claude-code`, `codex`, `pi`, `cursor`, `antigravity`)`` and line 12 prose reads "pi source, Cursor source and Antigravity source" while the range is `(tasks 04–06, 18–20)` (18 is Muse). Introduced by 18 (no list update), perpetuated by 20 (numbers fixed to 18–20, prose missed; diff `3684530..5922af0`). Add `muse` / `Muse source` to both lists. Task 21 may land first and shift lines; ensure the landed header names every implemented source.

## Done when

All four fixed and `bun run check` passes.

## Comments

### @lemol at 2026-10-04 15:11:59 +00:00

Control review of 26 (loop 01M42NZEFYKZDXW494X9C662NS, review 9, landed ae4237c + 2dd1ae1, closed ca95646): approved, one follow-up filed as 31.

Walked both implementer commits against the task, all four items DONE on landed main: (1) README stray `<` before discoverCursor gone — `git grep -F '<`discoverCursor' src/ test/` has 0 hits, line 99 reads `` `discoverCursor({ userDir? })` ``. (2) muse.ts header reworded to completed state ("Muse source: discovery, identity, endpoint fetch and window mapping ... task 12 spike ... ./testing/muse-key.json"), all provenance facts kept, antigravity pattern matched; `Task 18 grows` has 0 hits in src/test. (3) muse.ts:150 `shapeError` module-private; `export const shapeError` survives only in anthropic.ts:59 and openai.ts:95, both with confirmed cross-file importers (claude-code.ts:4, codex.ts:24); every muse.ts use is in-file and index.ts:49 re-exports no shapeError. (4) README line 3 names all 7 sources with `opencode`, line 12 prose names Muse + OpenCode sources with range (tasks 04–06, 18–21).

Fresh evidence on landed main: `bun run check` => 340 pass / 0 fail (20 files), exit 0. review#1's opencode-conditional finding holds fixed by 2dd1ae1; review#2 approved 5/5 with no new findings.

Filed 31 (Cursor source quality follow-ups): cursor.ts:28-32 still says "Draft decode ... Task 19 grows this into the full source" — this IS task 19, the exact class 26 fixed for muse. Comment-only, cursor.ts only. Disjoint from live run 22 (worktree touches Account.test.ts, Usage.test.ts, Usage.ts, usage.live.test.ts only — read-only overlap check, no shared files). Schema-level `Draft decode` notes (cursor.ts:87, opencode.ts:27,59) deliberately left: no false forward reference, they describe recorded fixtures.

Next: 31 (ready, held by no live run, disjoint from 22). Free slots: 1/1.

### @nzila at 2026-10-04 15:09:54 +00:00

Done: Review follow-up addressed (commit 1fcabaa):
- src/sources/README.md: added `opencode` to line 3 source list; added `OpenCode source` to line 12 and updated task range to `(tasks 04–06, 18–21)`.

Total changes across branch (e2366dc..HEAD):
1. src/sources/README.md:
   - line 3: now names all implemented sources (`claude-code`, `codex`, `pi`, `muse`, `cursor`, `antigravity`, `opencode`).
   - line 12: now includes `Muse source` and `OpenCode source` with range `(tasks 04–06, 18–21)`.
   - line 99: removed stray `<` prefix before `discoverCursor`.
2. src/sources/muse.ts:
   - lines 28–33: reworded header comment from draft state to completed state.
   - line 150: dropped `export` from `shapeError` to keep it module-private.

Searches for focused values in `src/` and `test/`:
- `git grep -n "tasks 04" src/ test/` -> only `src/sources/README.md:12` with updated range `(tasks 04–06, 18–21)`.
- `git grep -n "One file per source" src/ test/` -> only `src/sources/README.md:3` listing all 7 sources.
- `git grep -n "<discoverCursor" src/ test/` -> 0 hits.
- `git grep -n "Task 18 grows" src/ test/` -> 0 hits.
- `git grep -n "export const shapeError" src/ test/` -> only shared providers `anthropic.ts` and `openai.ts`.

Verification:
- `bun run lint`: 84 files checked in 113ms, 0 errors, 0 warnings
- `bun run typecheck`: exit code 0
- `bun test src/sources/muse.test.ts`: 40 pass, 0 fail (100 expect() calls)
- `bun test src/sources/opencode.test.ts`: 33 pass, 0 fail (91 expect() calls)
- `bun test test/boundaries.test.ts`: 7 pass, 0 fail (26 expect() calls)

Review: approved (5/5)
# Review: slash-usage:26 (Muse source quality follow-ups) — Approved

Diff reviewed: `e2366dc..e699837` (whole branch). Implementer commits: `f07c250` (items 1–4 for muse) + `e699837` (review#1 follow-up: opencode in headers). Note: branch also contains nzila system commit `0b6bf3d` (`nzila: close slash-usage:n17`, author nzila@localhost, adds only `todo/done/30-*.md`) — not the implementer's change. Implementer diff is exactly `src/sources/README.md` + `src/sources/muse.ts`, 8+/8-, comment/README/visibility only, no behavior change.

Review#1's finding (opencode missing from headers) is FIXED by `e699837`. No new findings.

#### Walk of "What to fix" items (all DONE)

#### 1. README stray `<` before `discoverCursor` — DONE
- Proved search works on base: `git grep -n -F '<`discoverCursor' e2366dc` → `e2366dc:src/sources/README.md:99:<`discoverCursor({ userDir? })`...`.
- HEAD `src/sources/README.md:99` is now `` `discoverCursor({ userDir? })` ``.
- Repo-wide `git grep -n -F '<`discoverCursor' HEAD` hits only the bug description in `todo/milestone-2/26-muse-source-quality-follow-ups.md:9`. No live copy remains.

#### 2. `muse.ts:28-33` draft comment reworded — DONE
- Proved on base: `git grep -n -F 'grows this into' e2366dc -- src/sources/muse.ts` → `e2366dc:src/sources/muse.ts:31`.
- New header (`src/sources/muse.ts:28-33`): "Muse source: discovery, identity, endpoint fetch and window mapping for `POST https://api.meta.ai/muse-code/key`, decoded from the task 12 spike recorded 2026-10-04 ... `./testing/muse-key.json`." All provenance facts preserved (endpoint, task 12, date, fixture); mirrors the completed-state pattern in `src/sources/antigravity.ts:26-30`.
- `Task 18 grows` now occurs only in history files (`todo/done/milestone-2/18-muse-source.md:73`, task file `:10`). Remaining live `grows this into` hits are `cursor.ts:31` (task 19) and opencode/cursor `Draft decode` lines — other sources' follow-ups, out of scope for this muse-only task (see Notes).

#### 3. `muse.ts:150` `shapeError` made private — DONE
- Proved on base: `export const shapeError` at `e2366dc:src/sources/muse.ts:150`; HEAD line 150 is `const shapeError`.
- `export const shapeError` at HEAD: only `src/sources/anthropic.ts:59` and `src/sources/openai.ts:95` (live) plus dated quotes in todo files. Both shared ones have confirmed importers (`claude-code.ts:4`, `codex.ts:24`); all loners private (`pi.ts:48`, `cursor.ts:362`, `opencode.ts:157`, `usage/passive.ts:58`).
- No external importer of muse's: muse.ts importers are `index.ts:49` (re-exports discoverMuse/Muse/.../readMuse, no shapeError), `muse.test.ts:30`, `testing.ts:12` — `git grep shapeError` over those three files returns nothing. `bun run typecheck` exit 0 proves the visibility drop breaks nothing.

#### 4. README headers name every implemented source — DONE (fixed since review#1)
- Line 3: ``One file per source (`claude-code`, `codex`, `pi`, `muse`, `cursor`, `antigravity`, `opencode`)`` — all 7 sources.
- Line 12: "pi source, Muse source, Cursor source, Antigravity source and OpenCode source are implemented (tasks 04–06, 18–21)." Range verified: 18=muse, 19=cursor, 20=antigravity, 21=opencode (task 21 landed in `193488b`, ancestor of base).
- Class check (review#1 note addressed): cross-checked against `src/sources/index.ts` (9 export blocks = 7 sources + anthropic/openai providers) and per-source `discover*`/`read*` README sections for all 9 files — headers cover every implemented source; providers correctly excluded from the line-3 "one file per source" list, included in line 11–12 prose.
- Stale-value sweep: `18–20` (en dash) and the old list shape ``cursor`, `antigravity`)`` survive only as dated quotes in `todo/done/milestone-2/20-antigravity-source.md` and the task file's own bug description; `One file per source` occurs only at README:3; hyphen `18-20` has 0 hits repo-wide. Each search returned known history hits, proving the searches are not broken.
- Specs agree: `docs/architecture.md:42,51-52` and `docs/specs/milestone-2.md:8-9` already name Muse/Cursor/Antigravity/OpenCode; no doc duplicates the header list.

#### Comments walk
Task file `todo/milestone-2/26-muse-source-quality-follow-ups.md` has no Comments section — nothing to walk. Implementer's report mentions all four items plus the opencode conditional; nothing unmentioned.

#### Required cases & tests
Task has no Tests section. "Done when": (a) all four fixed — pinned by the grep evidence above (prose/comments verified by inspection; repo convention pins no README prose or header comments in committed tests — same as task 29 precedent); no test asserts over a literal this diff introduced, so no reversal applies. (b) `bun run check` passes — check#2 passed on HEAD `e699837` (340 tests, 20 files). Existing suites pin unchanged behavior: `src/sources/muse.test.ts` 40 pass/0 fail (100 expect()), `test/boundaries.test.ts` 7 pass/0 fail (26 expect()).

#### Verification runs (this round; full gate left to the check stage)
- `bun run lint`: `Checked 84 files in 158ms. No fixes applied.`, exit 0 — same 84-file count as base, no diagnostics (base per review#1: 84 files, clean; increment 0; no warning class shown in output).
- `bun run typecheck`: exit 0.
- `bun test src/sources/muse.test.ts`: 40 pass, 0 fail. `bun test test/boundaries.test.ts`: 7 pass, 0 fail.

#### Notes (not findings)
- `cursor.ts:28,31` and `opencode.ts:27,59` still carry "Draft decode … grows this into" headers for tasks 19/21 — same class as item 2 but explicitly out of scope (task 26 is muse-only). A future follow-up in the task-29 style may cover them; no action required here.
- Minor citation correction for the record: review#1 cited `opencode.ts:48`; the private `shapeError` is at `opencode.ts:157` at both base and HEAD. Substance (private) was correct.


Citations that do not open (the verdict stands; a finding may still be right):
- `usage/passive.ts:58` path does not exist
Branch: nzila/01M43PY2Q4TGNBG1F5KSKH5ZW2

nzila run 01M43PY2Q4TGNBG1F5KSKH5ZW2
