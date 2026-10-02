---
title: "Domain: accounts, windows, readings"
tags: [domain]
depends_on: [1]
---
The pure model ([architecture](../../docs/architecture.md#domain-model), [spec §2](../../docs/specs/milestone-1.md#2-domain)).

## What to build

- `Provider`, `AccountId` (`<provider>:<stable id>`), `Account`, `Source` descriptors, `Window`, `Snapshot`, `Reading = Snapshot | Unknown{reason, detail}` as Schemas / discriminated unions.
- Window classification from a reported duration (300 min → `5h`, 10080 → `week`, month-length → `month`, else a `Duration`), and `usedRatio` normalisation from a declared unit (percent or fraction).
- Account merge: credentials with the same `AccountId` become one account listing every source.

## Done when

Unit tests cover classification (a 10080-minute "primary" window is `week`), unit normalisation both ways, and the merge of a pi `openai-codex` credential with a `~/.codex` one into a single account.
