---
title: Scaffold the package and its gates
tags: [build]
group: Milestone 1
completed_at: 2026-10-02T22:26:42Z
outcome: completed
---

Set up `@lemol/slash-usage` as one Bun + Effect 4 package ([spec §1](../../docs/specs/milestone-1.md#1-the-package)).

## What to build

- `package.json` with subpath exports `./domain`, `./usage`, `./cli`, a `slash-usage` bin, and `effect` as an exact peer dependency at 4.0.0.
- `tsconfig.json`, biome, and the scripts: `check` (lint, typecheck, unit tier) and `check:all` (adds the slow tier).
- `src/<module>/` stubs for `domain`, `sources`, `cache`, `config`, `usage`, `cli`, each with a short README.
- `test/boundaries.test.ts` enforcing the module graph in the architecture.

## Done when

`bun run check` and `bun run check:all` pass on the empty modules, and the boundaries test fails when `sources` imports `cache`.
