---
title: bun.lock still names Biome after the switch to oxlint
tags: [bug]
completed_at: 2026-10-15T17:12:17Z
outcome: completed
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

## Comments

### @lemol at 2026-10-15 17:41:56 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): reviewed ff88560 and 47075d5. bun.lock is the only file changed; its root devDependencies match package.json; `grep -c biomejs bun.lock` = 0. Setup in the control#1 worktree installed `node_modules` and left `git status` clean, so the setup no longer dirties the lock. Accepted. The bun.lock note on 37 no longer applies once 37 is based on 47075d5.

### @nzila at 2026-10-15 17:12:17 +00:00

Done: Committed the setup-produced bun.lock (only file changed, +242/-12). Lock root devDependencies match package.json exactly (@stylistic/eslint-plugin, @types/bun, effect, oxfmt, oxlint, typescript); `grep -c biomejs bun.lock` = 0. Ran no install. Ran lint (oxfmt --check + oxlint: 0 warnings/errors) and typecheck (tsc clean) separately; did not run the full gate or tests (no code changed, no values to search for).

Review: approved (5/5)
Approved; no findings. Read the complete uncompressed diff from base 650298510f2abbc8b7272402ba650607a1ac3966 to 497d1a2. The sole commit 497d1a2 answers the lock-refresh task and changes only bun.lock (+242/-12). Working tree clean; git diff --check passes.

Comments: read both the brief and `todo show 40`, plus the complete current task file todo/40-bun-lock-still-names-biome-after-the-switch-to-oxlint.md. Zero comments, no authors; no pre-start comments supplied. No separate Tests/Done-when sections or Decisions.

Work item 1 done: read-only Bun probe parsed both locks and compared all root dependency maps against package.json. HEAD dependencies, devDependencies and peerDependencies match exactly; all six required devDependencies are present and no @biomejs/ text remains. The same probe detects the known-bad base: rootDevDependenciesMatch=false and nine Biome entries, versus true and zero on HEAD. Setup-produced provenance and no install are reported by do#1; reviewer ran no install.
Work item 2 done: actual check.command is `bun run check`, matching the task. check.passed names reviewed commit 497d1a2. Read gate.output: lint and typecheck passed; 368 tests across 21 files passed, zero failures. The implementer's stated gap (no full gate or tests during do) is covered by the recorded check-stage execution. No whole-gate rerun, as instructed.
Work item 3 done: git diff --numstat confirms bun.lock is the only changed file, 242 insertions/12 deletions, matching the report.

No new persistent test was added under the lock-only constraint. Acceptance is checked directly by the manifest/lock probe and recorded gate. No added expect assertion requires scratch reversal. Inputs tried: both actual lock revisions and all root dependency maps. Frozen installs and cross-platform installs deliberately not attempted because installs are forbidden. No new application predicates, external events, migrations, modules or config fields.

Measured dependency footprint with the probe: base 39 package records/10,190 bytes; HEAD 153 records/35,759 bytes. Added development-tool metadata does not add per-account runtime work. Platform bindings are optional dependencies.

Validated removed-text search on base (`grep -nF '@biomejs/biome'` found the root and package entry); whole-tree hidden-file search for '@biomejs/' returned only task lines 14 and 16 (historical diagnosis naming 851df51) and 25 (acceptance prohibition). No live dependency declaration remains among these occurrences.

Recorded project linter reports 0 warnings and 0 errors; no warning class applies. Base warning count was not measured, so no baseline comparison is claimed. Review made no edits or commits and did not touch shared installs.

Branch: nzila/01M508HHE0ZJBHRRCDDQJ37KYP

nzila run 01M508HHE0ZJBHRRCDDQJ37KYP
