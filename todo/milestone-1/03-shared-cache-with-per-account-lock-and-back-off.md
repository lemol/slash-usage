---
title: Shared cache with per-account lock and back-off
tags: [cache]
depends_on: [2]
---
The on-disk observation store every process shares ([architecture](../../docs/architecture.md#cache), [spec §4](../../docs/specs/milestone-1.md#4-cache-and-the-usage-service)).

## What to build

- One file per account under the XDG cache home (`~/.cache/slash-usage/`), holding the last snapshot, its identity, and any back-off.
- A per-account lock file carrying the holder's pid and start time; a dead holder's lock is taken over.
- Back-off after a 429: `retry-after`, else 5 min doubling to 1 h, cleared by a success.
- Reads that return the last snapshot marked `stale` with its original `observedAt`.

## Done when

Unit tests cover freshness, stale fallback and back-off; a slow-tier test runs two processes against one account and sees exactly one fetch.
