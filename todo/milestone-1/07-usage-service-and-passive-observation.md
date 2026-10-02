---
title: Usage service and passive observation
tags: [usage]
depends_on: [3, 4, 5, 6]
---
Wire sources, cache and config into the service library users import ([architecture](../../docs/architecture.md#the-usage-service), [spec §4–5](../../docs/specs/milestone-1.md#4-cache-and-the-usage-service)).

## What to build

- `Usage.all`, `Usage.snapshot(account, {maxAge, refresh})`, `Usage.observe(snapshot)` as an Effect service with a live layer and a test layer.
- The read path: fresh cache → lock → re-read → fetch order → write; failure → stale or `Unknown`.
- Config (optional file → Schema): account names, extra sources, hidden accounts.
- Parsers `fromClaudeRateLimitEvent` (stream-json, utilisation 0–1) and `fromClaudeStatusline` (statusline stdin, `used_percentage`).

## Done when

Tests with fake sources cover the read path, an `observe` newer and older than the cache, and an enterprise Claude account that only has passive snapshots.
