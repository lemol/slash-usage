---
title: "Domain: four providers and sources"
tags: [domain]
depends_on: [12, 13, 14, 15]
triage: '{"complexity": "moderate", "risk": "low", "workDomains": ["backend"], "areas": ["src/domain"], "uncertainty": [], "rationale": "Mechanical Provider and Source extensions with many touchpoints; pure code with unit tests.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T05:36:25Z
outcome: completed
---
Extend the pure model for the four new providers ([spec §1](../../docs/specs/milestone-2.md#1-domain)).

## What to build

- `Provider` gains `opencode`, `google-antigravity`, `cursor` and `muse`.
- `Source` gains one tag per harness with the location field each spike fixed; extend `sourceKey`, `fallbackAccountId` and the merge.
- Unit tests for the new account ids and same-account merge across harnesses.

## Done when

New providers and sources round-trip through JSON, and merge tests cover a pi login merging with an OpenCode login on one account.

## Comments

### @nzila at 2026-10-04 05:36:25 +00:00

Done: Domain: four providers and sources — implemented test-first, committed as f199a52 on nzila/01M42P436HQZZZ12CWKH4N6STG.

Built:
- `src/domain/Account.ts`: `Provider` gains `opencode`, `google-antigravity`, `cursor`, `muse`; `Source` gains `muse{configDir}`, `cursor{userDir}`, `antigravity{geminiDir}`, `opencode{dataDir}` (location fields per spec §3 table); `sourceKey` extended for all four. `mergeAccounts` itself is generic and needed no change — new tags merge via the extended keys.
- `src/usage/Usage.ts`: `fallbackAccountId` extended for all four tags (`<provider>:<tag>:<location>`).
- `src/cli/format.ts`: `locationOf` extended for all four tags (exhaustiveness requires it alongside the union growth).
- `docs/architecture.md`: Provider/Source model lines updated so the doc no longer says the four are "later" — code and architecture agree.

Tests (all new, RED before GREEN):
- `src/domain/Account.test.ts` new `describe("new providers and sources")`: every new provider id decodes and round-trips through JSON; every new source plus an `Account` round-trips through JSON (encode→JSON→decode); a pi login merges with an OpenCode login on one `openai:acct-1` account (the Done-when case — OpenCode provider logins resolve through the existing endpoint fetchers per spec §0.4); a repeated cursor source lists once. Also updated the pre-existing unknown-provider pin from `cursor:x` to `copilot:x` since `cursor` is now known.
- `src/usage/Usage.test.ts`: `fallbackAccountId` pin for the four new tags.
- `src/cli/format.test.ts`: `locationOf` pin for the four new tags.

Verification (focused only, full gate left to the check stage):
- `bun test src/domain/Account.test.ts` RED first (new provider/source decode failures), then GREEN after implementation.
- `bun test src/domain/ src/cli/format.test.ts src/usage/Usage.test.ts test/boundaries.test.ts` → 61 pass, 0 fail.
- `bun run lint` → clean (two self-inflicted findings — import sort, formatting — reported then fixed via `biome check --write` on the two touched test files).
- `bun run typecheck` (`tsc -p tsconfig.json`) → clean.
- Value search for pinned lists: grep for `"anthropic", "openai"`, `cursor:x`-style pins, and `_tag` switches across `src/` and `test/` found only the one `AccountId` pin above plus task-22-owned `diagnoseAll`/`readLive` wiring (diagnoses-length-3 assertions in Usage.test.ts), which this step deliberately leaves for task 22. No full `bun run check` run, per brief.
- No nzila gate-output parsing in this step, so no corpus sampling applied. No effect instrumentation was needed (domain imports only `effect`, untouched); no `node_modules` link created, worktree has no leftover probe files, `git status` clean apart from the commit.

Review: approved (5/5)
review#1 of f199a52 (Domain: four providers and sources): approved. The diff is exactly the task: 6 providers / 7 sources in the pure model, all switches extended, JSON round-trips and the pi+OpenCode merge pinned by tests. No finding requires a change.

Done-when mapping (brief's two cases):
- "New providers and sources round-trip through JSON" -> pinned by src/domain/Account.test.ts:80 "every new provider id decodes and round-trips through JSON" and :89 "every new source round-trips through JSON" (plus an Account-struct round-trip at :100-105). Would fail to see: a tag or provider literal missing from the Schema union -> decode throws. Proven by reversal R1 (below).
- "merge tests cover a pi login merging with an OpenCode login on one account" -> pinned by Account.test.ts:108 "merges a pi login with an OpenCode login on the same ChatGPT account" (openai:acct-1; correct per spec §0.4 key map -- the anthropic-via-OpenCode entry is "expected absent", while the openai entry routes through the OpenAI fetcher). Would fail to see: anything but one account with plan "pro" and sources [pi, opencode] in order. Proven by reversal R3. Note: the merge is generic over plain objects, so this test's runtime pin is merge shape/order; the opencode-tag validity pin is type-level (Sighting annotation) -- R1's typecheck errors confirm tsc carries it.

What-to-build walk:
1. Provider gains opencode, google-antigravity, cursor, muse -> done, src/domain/Account.ts:4-11, names verbatim from spec §1.
2. Source gains one tag per harness with spike-fixed location fields; sourceKey, fallbackAccountId, merge extended -> done: union at Account.ts:27-30, sourceKey at :42-49, fallbackAccountId at src/usage/Usage.ts:111-118. Fields match spec §0.1 (muse configDir), §0.2 (cursor userDir), §0.3 (antigravity geminiDir), §0.4 (opencode dataDir) and the §3 table. mergeAccounts needed no edit -- verified it dispatches only through sourceKey (Account.ts:80) for dedup, so the "mechanical" merge extension is the sourceKey growth; spec §1's "extend mechanically" holds.
3. Unit tests for new account ids and same-account merge -> done: Account.test.ts:77-137 (ids, round-trips, pi+OpenCode merge, cursor dedup), plus Usage.test.ts:723-735 (fallback pins) and format.test.ts:187-195 (locationOf pins).

Comments walk: task 16 has no Comments (todo show prints comments when present; none shown).

Evidence (all observed in this review, branch untouched -- git status clean throughout):
- Focused tests reproduce do#1 exactly: `bun test src/domain/ src/cli/format.test.ts src/usage/Usage.test.ts test/boundaries.test.ts` -> 61 pass, 0 fail, 200 expect() calls.
- Linter (project's alone, not the gate): HEAD `bun run lint` -> "Checked 83 files. No fixes applied.", 0 warnings/errors; base (HEAD~1 in scratch) -> identical clean line. Report: 0 warnings, base had 0, no increment. `bun run typecheck` clean on HEAD.
- Full gate left to the check stage per instructions (check#1 already passed 237 tests on this commit). Never ran `bun run check`.
- Reversals in a scratch copy (removed afterwards; symlinked node_modules read-only, nothing edited through it):
  R1 drop opencode from Source union -> `bun test Account.test.ts`: 9 pass, 1 fail ("every new source round-trips through JSON"); `bun run typecheck` fails in format.ts, format.test.ts, Account.test.ts. (Also shows the merge test passes at runtime without the tag -- its tag pin is type-level, as noted.)
  R2 fallbackAccountId opencode -> "WRONG" -> Usage.test.ts -t fallbackAccountId: 0 pass, 1 fail.
  R3 merge prepends instead of appends -> both merge-shape tests fail, incl. the new pi+OpenCode one (8 pass, 2 fail).
  R4 locationOf cursor appends "XX" -> format.test.ts -t locationOf: 1 fail.
- Predicate class check (TemplateLiteral/tagged-union decodes, via bun -e probe): "muse:x" decodes; "google-antigravity:" throws (empty id); "Muse:x" throws (case-sensitive); "openai:a:b" decodes with providerOf -> "openai" (first-colon split, pre-existing semantics); unknown tag and cross-tag field ({muse,userDir}) throw; " muse:x"/"muse :x" throw; "muse:x " decodes (trailing space is part of the id -- same as old providers); "cursor:x" now decodes, confirming the copilot:x pin swap was required. Deliberately not tried: non-string inputs (Schema-typed, pre-existing) -- same class as before this diff.
- Stale-value search: repo-wide grep for `cursor:x` and "later `opencode`" returns nothing; search proven working by piping base (`git show HEAD~1:...`) through the same patterns (found Account.test.ts:14 and architecture.md:42). `copilot` remains an unknown provider (only `github-copilot` store keys exist -- distinct string). architecture.md:41-42,49-52 now match code exactly (6 providers, 7 tagged sources).
- Exhaustiveness: remaining 3-tag switches (defaultSource kind union Usage.ts:252, readLive branch :454, config ExtraPi, Providers {anthropic,openai} endpoint fetchers) are narrowly typed and owned by tasks 17/18-21/22 per their briefs -- correctly out of scope here, as do#1 disclosed. No other `case "pi"`-style switch needs new tags (searched src/ + test/).
- do#1 verification claims: 61-pass, lint-clean, typecheck-clean all re-observed; RED-first claim corroborated by R1 (runtime RED for round-trip; typecheck RED for merge-tag). do#1's "61 pass" quantity re-derived exactly.

Non-findings (pre-existing, other tasks' -- noted, not charged):
- src/sources/README.md:3 lists three sources while spike files exist -- stale since the spike tasks at base; tasks 18-21 own it.
- architecture.md:129 milestone-1 history and the milestone-2 muse-spike line are dated prose, correctly left as history.
- Usage.test.ts diagnoses-length-3 assertions are task 22's wiring (disclosed).
- New Source tags are produced only by tests/type-level today; producers arrive in tasks 17-22 -- expected spec sequencing, not dead code.
- No scale cost added (pure literals + switch cases; no I/O or new loops): nothing to measure beyond the 315ms focused suite. No secrets in the diff (only /home/me paths). Tests colocated (no new modules).

Branch: nzila/01M42P436HQZZZ12CWKH4N6STG

nzila run 01M42P436HQZZZ12CWKH4N6STG
