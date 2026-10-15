---
title: A stale reading drops the failure that made it stale
tags: [bug]
completed_at: 2026-10-15T18:19:44Z
outcome: completed
---
## Symptom

`slash-usage --refresh --allow-keychain` (2026-10-13 03:22Z) shows Muse as
`endpoint (stale)` aged 23h 48m. Neither the table nor `--json` says why the
refresh failed. The failure was `unsupported-plan: Muse reported no quota
windows` (the key endpoint left out `subs_usage`), and the only way to see it
is to remove the cache entry.

## Cause

The architecture says a failed fetch returns the last snapshot marked `stale`.
`src/cache/Cache.ts:148-153` builds that snapshot as
`{ ...entry.snapshot, account, stale: true }` and drops the `reason` and
`detail` it was given. `Snapshot` (`src/domain/Reading.ts`) has no field for
them.

## Work

1. Domain: give a stale snapshot the failure that made it stale, e.g. an
   optional `failure: { reason: UnknownReason, detail }` present exactly when
   `stale` is true. Decide whether that replaces the `stale` boolean or sits
   beside it (`--json` consumers read `stale` today).
2. Update `docs/architecture.md` (Snapshot, and "A failed fetch returns the
   last snapshot marked `stale`") and milestone-1 §4/§6 to match.
3. Cache: keep the failure when serving stale. A later success clears it.
4. CLI: the table's via column reads `endpoint (stale: unsupported-plan)`;
   `--json` carries the full detail.
5. Tests: `Cache.test.ts` (stale keeps reason and detail), `format.test.ts`.

## Comments

### @nzila at 2026-10-15 18:19:44 +00:00

Done: Implemented plan (both tasks, one commit): `Snapshot.failure?: {reason, detail}` beside `stale` (Reading.ts; UnknownReason moved above Snapshot); Cache `fallback` sets it, `current` strips it (used by `record` too, so success/record clear it); table via reads `endpoint (stale: <reason>)`, stale without failure keeps `(stale)`; --json carries failure. Docs updated: architecture.md (Snapshot, Reading an account), milestone-1 §4/§6, cache and domain READMEs.
Tests added test-first per plan: 4 Cache tests, Usage Muse assertion, 2 format tests (RED→GREEN for these was observed by the planner in scratch; I wrote them in the same pass as the implementation and did not re-run at base).
Ran separately: `bun run lint` (clean), `bun run typecheck` (clean), `bun test src/cache src/domain src/usage src/cli` → 126 pass / 0 fail. Search for affected tests: `grep -rn "stale" src` per plan. bun.lock restored, not committed. Did not run `bun run check`.

Review: approved (4/5)
Approved. I read the whole diff from 47075d5 to 7fae9e2: the plan commit e08fddf and the fix commit 7fae9e2.

Work items:
1. Domain: done. src/domain/Reading.ts adds `StaleFailure = Schema.Struct({ reason: UnknownReason, detail })` and `failure: Schema.optionalKey(StaleFailure)` beside `stale`. It keeps `stale` for --json consumers, which is the plan's Decision, and the code matches it.
2. Docs: done. docs/architecture.md has the Snapshot line plus "carrying the failure's `reason` and `detail` ... the next success clears it". milestone-1 §4 adds "carries the failure that made it stale" and §6 adds "(`endpoint (stale: unsupported-plan)`) ... `--json` carries the reason and detail". The cache and domain READMEs are updated too.
3. Cache: done. In src/cache/Cache.ts, `fallback` sets `failure: { reason, detail }`. `current` destructures `failure` away. `current` is used on the fresh-cache return, the re-read return, a fetch success and now `record`, so files never store a failure and a success clears it.
4. CLI: done. src/cli/format.ts shows `${via} (stale: ${failure.reason})`. A stale reading without a failure still shows `(stale)`. JSON goes through the schema codec, so it carries `failure`.
5. Tests: done (see below).

Comments: I read the brief's pre-start comments and the task file's Comments section via `todo show slash-usage:37`. There is 1 comment, by @lemol, saying "Do not commit bun.lock". Done: `git diff 47075d5 --stat` shows no bun.lock.

Gaps the implementer stated:
- "Did not run `bun run check`": done. check#1 passed `bun run check` (the brief's check.command) at 7fae9e2 with 374 tests. The gate log at /Users/lemol/.nzila/attempts/01M50AE2BXQFS8R6PSCCC5TA2F/output.log reports "Found 0 warnings and 0 errors."
- "Did not re-run RED at base": done by me, below.

Tests and how each would fail. I checked by reverting files in a scratch worktree, now removed:
- Cache.test.ts "stale failure > a stale snapshot carries the reason and detail that made it stale": with Cache.ts at base, it fails.
- Cache.test.ts "while backing off the failure is the back-off": fails at base.
- Cache.test.ts "a recorded snapshot is kept without a failure": fails at base, because `record` kept the key. The reverted Cache suite gave 21 pass / 3 fail.
- Cache.test.ts "a later success clears it": passes at base. It cannot fail on any likely regression, because a fetched snapshot never carries a failure. It is a weak guard, but harmless.
- format.test.ts "a stale row names the failure that made it stale": with format.ts at base, it fails. Received "endpoint (stale)".
- format.test.ts readingsJson "a stale reading carries its failure's reason and detail": this is the single expect over request-supplied values. I reversed it by dropping the `failure` field from the Snapshot schema, and the test fails (toMatchObject).
- Usage.test.ts live wiring for Muse: asserts `failure: { reason: "unsupported-plan", ... }`.

Commands I ran:
- `bun test src/cache src/domain src/usage src/cli`: 126 pass / 0 fail.
- `bun run lint`: format clean. The gate log shows 0 warnings at HEAD, and the base passed the same gate.

Commits: e08fddf touches only the plan file. 7fae9e2 is the fix.

Class check:
- Producers of `stale: true`: `grep -rn stale src` finds only Cache.ts:153 (`fallback`). Every other producer (the sources, passive.ts, test/fixtures) sets `stale: false`.
- Every route into `fallback`: fetch failure, back-off (before and after the lock) and LockTimeout. All of them pass a reason and detail.
- Old cache files have no `failure`. Because the key is optional, they still decode.

Non-blocking nits (I am not requiring changes for these):
- src/cache/README.md:14 is 106 characters long (`awk 'length>80'`), while the rest of the file wraps at about 80.
- docs/specs/milestone-1.md §6 wraps raggedly: "reason and detail. Exit 0" sits on a line of its own.
- The interface doc in src/cache/Cache.ts:58 ("A failed fetch gives the last snapshot marked stale, or `Unknown`") does not mention the failure.
- "present exactly when stale" is upheld by the Cache, not by the schema. That is acceptable.

No scale cost: this is O(1) per reading.

Branch: nzila/01M508HBH5PQ3RRP6ZWJ04C27G

nzila run 01M508HBH5PQ3RRP6ZWJ04C27G

### @lemol at 2026-10-15 16:58:50 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): the setup leaves `bun.lock` modified in every worktree because the committed lock is stale. That is task 40, running beside this one. Do not commit `bun.lock` here; restore it (`git checkout bun.lock`) before you commit.
