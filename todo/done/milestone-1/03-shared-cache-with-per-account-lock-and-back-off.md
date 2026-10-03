---
title: Shared cache with per-account lock and back-off
tags: [cache]
depends_on: [2]
group: Milestone 1
completed_at: 2026-10-03T03:16:29Z
outcome: completed
---
The on-disk observation store every process shares ([architecture](../../docs/architecture.md#cache), [spec §4](../../docs/specs/milestone-1.md#4-cache-and-the-usage-service)).

## What to build

- One file per account under the XDG cache home (`~/.cache/slash-usage/`), holding the last snapshot, its identity, and any back-off.
- A per-account lock file carrying the holder's pid and start time; a dead holder's lock is taken over.
- Back-off after a 429: `retry-after`, else 5 min doubling to 1 h, cleared by a success.
- Reads that return the last snapshot marked `stale` with its original `observedAt`.

## Done when

Unit tests cover freshness, stale fallback and back-off; a slow-tier test runs two processes against one account and sees exactly one fetch.

## Comments

### @leza.lutonda at 2026-10-03 03:16:29 +00:00

Done in src/cache/{Cache,Entry,Lock,Processes}.ts with colocated tests and test/cache.slow.test.ts. Decisions:
- `Cache.read(account, fetch, { maxAge, refresh })` owns the read policy (fresh → cached; else lock, re-read, fetch; failure → stale or Unknown), so the two-process test can prove one fetch. Usage (07) supplies `fetch` and the fetch order.
- New domain error `ReadError{reason, detail, retryAfter?}`: sources fail with it; `rate-limited` records a back-off.
- Back-off: retry-after as given, else 5 min, doubling from the previous delay within 5 min..1 h; cleared by a success; honoured by refresh. Other failures record nothing.
- With refresh, a snapshot only counts if observed after the request began (another process fetched while this one waited).
- Lock holds `{pid, startedAt}` where startedAt is when the lock was taken. Taken over when the pid is dead or the lock is older than 2 min (guards pid reuse). Waiting past 30 s gives the stale snapshot or Unknown{unreachable} without fetching.
- Liveness goes through a `Processes` service (signal 0; EPERM counts as alive) so tests fake it.
- A cached snapshot is returned with the caller's Account, so newly merged sources show.
- `record(snapshot)` keeps a newer snapshot, for observe() in 07.
- File system via Effect's FileSystem/Path; added @effect/platform-bun 4.0.0. test/boundaries.test.ts now lets tests and testing.ts import @effect/platform-bun.
- Open for 04/07: credential→identity memo (Claude profile) isn't cached yet; a CacheError (unwritable dir) fails the read, so usage should decide whether to fetch uncached.
