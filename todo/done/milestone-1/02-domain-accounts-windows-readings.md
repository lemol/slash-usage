---
title: "Domain: accounts, windows, readings"
tags: [domain]
depends_on: [1]
group: Milestone 1
completed_at: 2026-10-03T03:07:04Z
outcome: completed
---
The pure model ([architecture](../../docs/architecture.md#domain-model), [spec §2](../../docs/specs/milestone-1.md#2-domain)).

## What to build

- `Provider`, `AccountId` (`<provider>:<stable id>`), `Account`, `Source` descriptors, `Window`, `Snapshot`, `Reading = Snapshot | Unknown{reason, detail}` as Schemas / discriminated unions.
- Window classification from a reported duration (300 min → `5h`, 10080 → `week`, month-length → `month`, else a `Duration`), and `usedRatio` normalisation from a declared unit (percent or fraction).
- Account merge: credentials with the same `AccountId` become one account listing every source.

## Done when

Unit tests cover classification (a 10080-minute "primary" window is `week`), unit normalisation both ways, and the merge of a pi `openai-codex` credential with a `~/.codex` one into a single account.

## Comments

### @leza.lutonda at 2026-10-03 03:07:04 +00:00

Done in src/domain/{Account,Window,Reading}.ts with colocated tests. Decisions:
- Source is a tagged union on `_tag`: `claude-code{configDir}`, `codex{home}`, `pi{agentDir}`.
- Both Snapshot and Unknown carry the full `Account` (not just the id), so `--json` and the table can show plan and sources for every reading.
- `mergeAccounts` takes `Sighting`s ({id, source, plan?, name?}): the resolved identity of a credential, never its secret. Accounts keep first-seen order; plan and name are the first known; a source seen twice is listed once.
- Spans: exactly 300 min → 5h, exactly 10080 min → week, 28–31 days inclusive → month, else the Duration.
- `usedRatio` clamps to 0..1 (over-limit counts as fully used); the Window schema rejects values outside 0..1.
- JSON goes through `Schema.toCodecJson(Reading)` (DateTimeUtc and Duration need it).
