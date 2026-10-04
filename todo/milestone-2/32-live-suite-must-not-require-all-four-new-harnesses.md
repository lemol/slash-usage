---
title: Live suite must not require all four new harnesses
tags: [test]
---
Follow-up from the task 22 land (control review 11). `test/live/usage.live.test.ts:86-89` asserts every new provider has at least one reading:

```
for (const provider of newHarnessProviders) {
  const accounts = readings.filter((reading) => reading.account.id.startsWith(`${provider}:`))
  expect(accounts.length).toBeGreaterThan(0)
}
```

On any machine without all four harnesses logged in (no Cursor login, no `agy` sign-in, no OpenCode store, ...), `SLASH_USAGE_LIVE=1 bun test test/live` goes red for reasons unrelated to code health. The milestone-2 spec wants cross-harness merging proven live only "where both are logged in" (spec §7), and the existing pi/codex merge live test already skips with "not applicable here" when the logins are absent.

## What to fix

- Gate each new-provider presence assertion on local login evidence: add per-harness evidence helpers mirroring `codexAccountId`/`piAccountId` (read the harness store / login marker only, never tokens into the failure output), and log plus skip the providers not logged in on this machine.
- Keep the well-formedness checks (id shape, window bounds, reason enum) unconditional.
- Touches `test/live/usage.live.test.ts` only; no `src/` change.

## Done when

`SLASH_USAGE_LIVE=1 bun test test/live` passes both on a machine with all four harnesses logged in and on one missing at least one of them (the missing providers skip with a logged line), and `bun run check` passes.
