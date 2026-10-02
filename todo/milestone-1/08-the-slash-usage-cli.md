---
title: The slash-usage CLI
tags: [cli]
depends_on: [7]
---
The `slash-usage` binary ([spec §6](../../docs/specs/milestone-1.md#6-the-cli)).

## What to build

- `slash-usage [account]`: a table (account, plan, window, used, resets in, via, age); unknown rows show the reason, stale rows their age.
- `--json` (`Reading[]`), `--refresh`, `--sources`.
- `slash-usage observe --from claude-statusline`: reads stdin, records it, prints nothing.
- The opt-in live suite: `SLASH_USAGE_LIVE=1 bun test test/live`.
- The README's usage section, including a statusline snippet that tees into `observe`.

## Done when

The milestone's [done-when](../../docs/specs/milestone-1.md#8-done-when) holds, checked with the live suite on both machines (§8), and `bun run check:all` passes.
