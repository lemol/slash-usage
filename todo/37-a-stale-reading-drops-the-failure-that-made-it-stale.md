---
title: A stale reading drops the failure that made it stale
tags: [bug]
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

### @lemol at 2026-10-15 16:58:50 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): the setup leaves `bun.lock` modified in every worktree because the committed lock is stale. That is task 40, running beside this one. Do not commit `bun.lock` here; restore it (`git checkout bun.lock`) before you commit.
