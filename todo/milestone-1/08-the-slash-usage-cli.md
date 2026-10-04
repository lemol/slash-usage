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

## Comments

### @lemol at 2026-10-04 01:03:25 +00:00

Implemented and committed as dabf855 on nzila/01M425Z9495RWABXP0Z9HXBB70: table/--json/--refresh/--sources, observe --from claude-statusline, test/live suite, README usage section. Verified: typecheck, lint, 51 focused unit tests, 4 slow bin tests, live suite 4 pass on this machine (Claude endpoint + Codex CLI + pi merge asserted). Deliberate changes: Usage discovery keeps unresolvable logins as fallback-id Unknown rows; test/boundaries.test.ts allows @effect/platform-bun for cli only.
