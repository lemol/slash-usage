---
title: Reuse discovered credentials across Usage.all calls instead of reading the
  Keychain each time
tags: [perf]
---
## Why

`Usage.all()` caches readings per account, but it has to discover the
accounts first, and discovery runs in full on every call: for each
Keychain-backed source (Claude Code, Cursor) it spawns `/usr/bin/security
find-generic-password`, and it re-reads and decodes the credential files
(Codex `auth.json`, Claude's store, and the rest). The cache lookup only
starts after that.

xonton's home page calls `Usage.all()` on every render. In a CPU profile of
`xonton serve` (2026-10-04) the `security` spawns and credential reads were
roughly 60–100 ms of a ~350 ms page. The `slash-usage` CLI pays the same
cost on each run, without the repetition.

xonton keeps no cache of its own for a source's data (its architecture
expects the source to cache), so the fix belongs here.

## What

- Keep each discovered credential for the life of the `Usage` service, for
  a bounded time (for example 5 minutes), instead of rediscovering it on
  every `all()`.
- Drop a source's kept credential as soon as a read with it fails
  authentication (401/403, or the source's equivalent), and rediscover on
  the next call, so a rotated or refreshed login is picked up at once.
- File-backed credentials may be reused while the file's size and
  modification time are unchanged, which avoids a time bound for them.
- A source that found no credential is remembered for the same bound, so a
  missing login does not spawn `security` on every call either.
- Never prompt: the no-`allowKeychain` behavior stays as it is.

## Done when

- Two `all()` calls within the bound spawn `security` once per
  Keychain-backed source (test with a counting `ChildProcessSpawner`).
- A 401 on a reading drops that source's credential, and the next `all()`
  rediscovers it.
- Editing a credential file is seen on the next `all()`.
