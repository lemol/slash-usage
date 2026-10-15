---
title: bun.lock still names Biome after the switch to oxlint
tags: [bug]
---
## Symptom

Every run's setup installs into its worktree and leaves `bun.lock` modified
(+242/-12 in the control worktree of loop 01M507YGH9RJ79K47Q6ZQKSV32,
2026-10-15). The committed lock is stale.

## Cause

851df51 (`chore: replace Biome with oxlint and oxfmt`) changed
`package.json` devDependencies (dropped `@biomejs/biome`, added
`@stylistic/eslint-plugin`, `oxfmt`, `oxlint`) but did not commit the lock.
`git show HEAD:bun.lock` still lists `@biomejs/biome` and none of the new
packages. A lone clone (this is an open-source library) cannot
`bun install --frozen-lockfile`, and each worktree shows a dirty `bun.lock`
that a run may commit by accident.

## Work

1. Commit the `bun.lock` the worktree's setup produced. Do not run an install
   yourself; the setup already did. Confirm the lock's root `devDependencies`
   match `package.json` and that it holds no `@biomejs/*` entry.
2. `bun run check` passes.
3. Touch nothing but `bun.lock`.
