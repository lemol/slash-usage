# sources

One file per source (`claude-code`, `codex`, `pi`): discover credentials,
resolve each to an `AccountId`, fetch windows in the order cli, endpoint,
files. Endpoint fetchers belong to their provider so any source holding its
credential can use them. Recorded, scrubbed fixtures live in `testing/`.

Imports `domain` only. Never writes a harness credential, never refreshes a
token.

> Status: empty (milestone 1, tasks 04–06).
