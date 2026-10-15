# cache

The shared on-disk store under the XDG cache home: one file per account, its
lock and its back-off. It holds observations, not truth, and can be deleted at
any time.

Imports `domain` only. Requires Effect's `FileSystem` and `Path` (e.g.
`BunServices.layer`) and `Processes`.

- `Cache.ts`: the `Cache` service. `read(account, fetch, { maxAge, refresh })`
  returns the cached snapshot while it is younger than `maxAge` (5 min), else
  runs `fetch` under the account's lock, re-reading the file first in case
  another process just fetched. A failed fetch gives the last snapshot marked
  `stale` with its original `observedAt` and the failure that made it stale, or `Unknown` with the fetch's
  reason. `record(snapshot)` keeps a snapshot obtained elsewhere when it is
  newer.
- `Entry.ts`: the file's schema (`account`, `snapshot?`, `backoff?`) and the
  pure rules: freshness, and the back-off after a 429 (`retry-after`, else 5
  min doubling to 1 h, cleared by a success). A back-off holds even for
  `refresh`.
- `Lock.ts`: `withLock(path)`, a lock file created exclusively and holding the
  holder's pid and the time it took the lock. A lock whose pid no longer runs,
  or older than `staleAfter` (2 min), is taken over. A reader that waits
  longer than `timeout` (30 s) gets the stale snapshot or
  `Unknown{unreachable}` without fetching.
- `Processes.ts`: this process's pid and whether another pid runs.

Files are `<provider>.<url-encoded id>.json` and `.lock` in
`$XDG_CACHE_HOME/slash-usage`, else `~/.cache/slash-usage`.

`testing.ts` has `fakeProcesses(pid, running)`. The two-process lock test is
`test/cache.slow.test.ts`.
