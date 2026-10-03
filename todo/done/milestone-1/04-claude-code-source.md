---
title: Claude Code source
tags: [source, anthropic]
depends_on: [2]
group: Milestone 1
completed_at: 2026-10-03T05:55:59Z
outcome: completed
---
Read Claude Pro/Max windows through Claude Code's stored login ([spec §3](../../docs/specs/milestone-1.md#claude-code)).

## What to build

- Discovery: Keychain item `Claude Code-credentials`, then `<configDir>/.credentials.json` (`~/.claude` or `CLAUDE_CONFIG_DIR`); read `claudeAiOauth.{accessToken, expiresAt, subscriptionType, rateLimitTier, scopes}`, never the refresh token.
- Identity from `GET /api/oauth/profile`.
- The `anthropic` provider's endpoint fetcher: `GET /api/oauth/usage` (`anthropic-beta: oauth-2025-04-20`), decoding `five_hour` and every `seven_day*` window; utilisation arrives as 0–100.
- `Unknown` mapping: expired token → `auth-expired`; missing `user:profile` scope or a response without windows → `unsupported-plan`; 429 → `rate-limited`; decode failure → `shape-changed`.

## Done when

Fixture tests (scrubbed responses, fake HTTP and Keychain layers) cover a Max account, an enterprise account with no windows, an expired token and a changed shape.

## Notes

Two machines to verify on. The person's work machine has an `enterprise` account (`default_claude_max_5x`), reported to get no windows from this endpoint: it checks the `unsupported-plan` path, and the passive path (task 7) covers it. A second machine with a non-enterprise subscription checks the endpoint path for real; record the fixtures there (scrubbed).

## Comments

### @nzila at 2026-10-03 06:12:33 +00:00

Done: ### Summary

Addressed all review findings from review#1 (F1, F2, F3) with test-driven fixes and documentation updates:

#### Review notes addressed:
- None pushed back on; all three findings held and were implemented.
- **F1 (Documentation synchronization)**:
  - Updated `src/sources/README.md` to document recorded live Pro usage/profile fixtures vs synthetic fixtures (max, enterprise, and changed-shape; noted enterprise live recording remains outstanding per milestone 1 / task 07).
  - Qualified the quota window decoding description with `except *_breakdown telemetry`.
  - Narrowed HTTP 429 `Retry-After` specification to numeric or IMF-fixdate format.
- **F2 (Max 20x test coverage)**:
  - Extended the Max account test in `src/sources/claude-code.test.ts` to `test.each` over both `default_claude_max_5x` and `default_claude_max_20x` tiers.
- **F3 (Tier-only plan normalization)**:
  - In `src/sources/anthropic.ts`, normalized known Max tiers (`default_claude_max_5x` -> `max_5x`, `default_claude_max_20x` -> `max_20x`) when `subscriptionType` is null or absent, while retaining enterprise-over-tier precedence.
  - Documented tier normalization behavior in `src/sources/README.md`.
  - Added unit test in `src/sources/claude-code.test.ts` for tier-only logins without subscription.
  - Added parameterized test in `src/sources/anthropic.test.ts` testing plan resolution across all subscription and rate limit tier combinations.

#### TDD RED→GREEN workflow:
- Added tests in `src/sources/anthropic.test.ts` and `src/sources/claude-code.test.ts` for tier-only logins expecting `"max_5x"` and `"max_20x"`.
- Verified RED failure on `bun test src/sources/anthropic.test.ts src/sources/claude-code.test.ts` (4 failures: received raw `"default_claude_max_5x"` and `"default_claude_max_20x"`).
- Implemented plan normalization in `src/sources/anthropic.ts`: `(subscription === "max" || subscription == null) && isMaxTier ? tier.slice("default_claude_".length) : (subscription ?? tier ?? undefined)`.
- Re-ran tests and verified all tests turned GREEN.

#### Task tracking:
- Recorded comment in `todo comment 04 -`.

#### Searches run for changed values:
- `git grep "max_20x" src/ test/`
- `git grep "default_claude_max_5x" src/ test/`

#### Verification checks run:
- Static checks:
  - `bun run lint`: passed, checked 38 files, no fixes needed.
  - `bun run typecheck`: passed with exit code 0.
- Focused test suite:
  - `bun test test/boundaries.test.ts`: 7 passed, 0 failed.
  - `bun test src/sources/anthropic.test.ts src/sources/claude-code.test.ts`: 54 passed, 0 failed.
  - All 61 focused tests passed across 3 files.

Review: approved (5/5)
# Review: slash-usage:04 Claude Code source — approved

do#2 fixes all three review#1 findings exactly as specified, with TDD RED→GREEN I reproduced independently (same 4 failures), docs that now match the code, and no new findings. The whole diff (origin/main..HEAD 09c60b4) is reviewed below.

Base reviewed: origin/main .. HEAD (09c60b4) — the whole diff. do#2's only runtime change is the 4-line plan hunk in `anthropic.ts` (`git diff HEAD~1` shows README + 2 test files + that hunk + todo comment only); discovery, identity, fetch, mapping and breakdown filter are byte-identical to review#1.

#### Earlier findings: all fixed

- F1 (stale parent README) — fixed. `src/sources/README.md:39-43` now reads "except `*_breakdown` telemetry" and "numeric or IMF-fixdate `Retry-After`"; `:48-51` records pro+profile as recorded/scrubbed, max/enterprise/changed-shape as synthetic, enterprise recording outstanding per milestone 1 / task 07. Repo-wide search for the removed phrases finds nothing, and the searches are proven: `rg -n "currently synthetic" .` → NOT FOUND while `git show HEAD~1:src/sources/README.md | rg -n` finds it at :46; same for "HTTP-date" (:42 on the old side). IMF-fixdate claim matches code: `anthropic.ts:33-39` regex requires `Day, DD Mon YYYY HH:MM:SS GMT`.
- F2 (max_20x untested) — fixed. `src/sources/claude-code.test.ts:163-166` is now `test.each` over `default_claude_max_5x`/`_20x`. Pins the branch: scratch-copy mutation dropping 20x from `isMaxTier` (worktree untouched) fails exactly the 4 twenty-x tests — Max 20x, tier-only 20x, plan-table max/20x and null/20x — while all 5x counterparts pass (50 pass / 4 fail).
- F3 (tier-only plan leaks raw vendor strings) — fixed via option (a). `src/sources/anthropic.ts:193-198`: `(subscription === "max" || subscription == null) && isMaxTier ? tier.slice("default_claude_".length) : (subscription ?? tier ?? undefined)`. Pinned by `anthropic.test.ts:109-137` (8-row subscription×tier table) and `claude-code.test.ts:194-213` (tier-only login, both multipliers); README `:44-46` documents precedence + normalization. Reversal in a scratch copy (hunk restored to `subscription === "max" && isMaxTier`, worktree untouched): exactly the 4 tier-only tests fail with raw `default_claude_max_*` received — the same 4 failures do#2 reported RED. Enterprise-over-tier precedence still pinned (`enterprise` row passes in both reversals).

#### Done-when walk (all pinned; numbers checked against fixtures, not code)

1. Max account → `claude-code.test.ts:163` over `testing/claude-max.json` + `testing/claude-profile.json`, now ×2 tiers. Fixture 37.5→0.375, 62→0.62, opus 0→0, oauth_apps 12.5→0.125, sonnet null→absent, resets preserved, plan max_5x/max_20x, id anthropic:organization-placeholder. Fails on any ratio/reset/plan/id change, nulls-as-zeros, or secret leak.
2. Enterprise, no windows → `claude-code.test.ts:248` over `testing/claude-enterprise.json` (all null). Fails on success or reason ≠ unsupported-plan; pins plan "enterprise" despite Max tier.
3. Expired token → `claude-code.test.ts:267` (expiresAt == now ⇒ auth-expired, zero HTTP) + `anthropic.test.ts:84` revalidation + 401⇒auth-expired in `:139`. Fails on any request or wrong reason.
4. Changed shape → `claude-code.test.ts:287` over `testing/claude-changed.json` (string utilization ⇒ shape-changed, detail names "utilization", value not leaked) + `anthropic.test.ts:171/:181/:195`. Fails on success, wrong reason, leaked value.
- 429 rate-limited → `anthropic.test.ts:139` + `:158` Retry-After table (90, future/past HTTP-date, garbage, -1).
- Breakdown → `anthropic.test.ts:220` + `claude-code.test.ts:215` Pro recorded fixture (36→0.36, 89→0.89, 5 null seven_day_* skipped, breakdown skipped, exactly 2 windows; the 14 unknown keys incl. non-null `iguana_necktie{utilization:15.9}` and extra_usage/limits/spend ignored). Code untouched since review#1's reversal proof; still green.

#### What-to-build walk (done; via the branch record)

do#2's summary is incremental (F-fixes only), as was do#1's; the full claim spans the todo comments + do#1, per review#1. Code re-verified at the same lines:
1. Discovery → done: `claude-code.ts:73` discoverClaudeCode, Keychain adapter `:7` (fixed read-only `-w`, 5s bound, exit 44⇒absent). Tests `:55/:66/:78`. `rg refreshToken src/` hits only the scrubbed fixture and the absence assertion — runtime never decodes it.
2. Identity → done: `anthropic.ts:178` resolve() (org uuid ⇒ AccountId, WeakMap per credential object, expiry/scope revalidated). Tests `anthropic.test.ts:42/:63`.
3. Endpoint fetcher → done: `anthropic.ts:202` read() (allowlist + `*_breakdown` skip `:209`, null skip, percent⇒fraction w/ clamp). Tests Max/Pro/weekly-only.
4. Unknown mapping → done: `:70` validateCredential, `:121-158` status map, `:221` no-windows, `:59` shapeError (safe names + issue kinds only).

#### Comments walk (todo/done/milestone-1/04-claude-code-source.md)

- @lemol 06:07 (F1/F2/F3) → done, one by one above; do#2 summary matches the comment.
- @lemol 05:55 (live Pro, breakdown filter, recorded fixtures) → done; review#1 corroborated, F1 gap now closed.
- @codex 05:21 (close with synthetic limitation; 92+2) → dated/superseded for non-enterprise by recording; counts stay as history (see Quantities).
- @codex 04:16 (full synthetic build; task open) → done; superseded as in review#1 (task-authorized read-only live verify; no write path in code).

#### Predicate/class probes: plan normalization (new hunk; /tmp/plan-probe2.ts vs worktree code, worktree unmodified)

Tried (sub × tier ⇒ plan): max+5x⇒max_5x, max+20x⇒max_20x, null+5x⇒max_5x, undef+20x⇒max_20x, enterprise+5x⇒enterprise, pro+ai⇒pro, max+null⇒max, undef+undef⇒none (all 8 match the test table); null/undef+`default_claude_ai`⇒raw passthrough (N1, by design); pro/team+5x⇒subscription wins (precedence generalizes ✓); `""`+5x⇒`""` (N2, degenerate); `MAX`+5x⇒`MAX` (case-sensitive ✓); max+UPPER/padded tier⇒`max` (unknown tier ignored when subscription known ✓); null+`max_1x`⇒raw (first-known for future tiers, consistent with unknown-subscription passthrough ✓); custom+null⇒custom ✓.
Deliberately not tried: non-string subscription/tier (Schema rejects at the type level; malformed-store tests cover it); credential-object mutation between resolves (same-object reuse + new-object independence already tested). Window/Retry-After/config/scope classes not re-probed: that code is untouched since review#1's class probes (`git diff HEAD~1 -- anthropic.ts` is the plan hunk only) and all those tests still pass.

#### Cost at scale (measured; no test covers it)

- `wc -c src/sources/testing/*.json` ⇒ pro.json 3092 B (largest of 4885 total), 26 top-level keys, 2 decoded; `1000x parse/stringify pro.json: 11.3ms` (~11µs/read — negligible; decoder is O(keys), breakdown skipped without touching rows).
- 2 HTTP requests per uncached read; identity memoized per credential object (WeakMap). Multi-account/polling load belongs to Usage/cache by design — expected, not a finding.

#### Real-record evidence / open questions

- Read: `/usr/bin/security … -w >/dev/null` exit 0 (login present, nothing printed); `~/.claude/.credentials.json` absent; CLAUDE_CONFIG_DIR unset (Keychain path is the live one); pro.json keys list confirms recorded live shape (5h, week, 5 null seven_day_*, 14 unknown keys, extra_usage/limits/spend, seven_day_breakdown).
- Open (unchanged; cannot read without violating read-only/gentle rules): live 429/401/403 shapes and the enterprise work-machine response rest on fakes + review, not live proof. Enterprise recorded fixture still outstanding per Notes/task 7. Not blocking: by task design.

#### Hygiene (all clean)

- Secrets: fixtures carry REDACTED/placeholder only (`rg "@"` ⇒ one `REDACTED@example.invalid`); no `sk-ant`; no console/print in runtime; Redacted + disallowEncode pinned.
- Boundaries: `bun test test/boundaries.test.ts` ⇒ 7 pass; runtime imports are effect/effect-http/effect-process + domain + same-module only (subpaths allowed by the checker); tests colocated, fakes in `testing.ts`, fixtures in `testing/`.
- Read-twice/crash: unchanged from review#1; do#2 adds no reads (pure plan computation). No migration.
- Linter: HEAD `biome check .` ⇒ `Checked 38 files… No fixes applied.`; base via `git archive origin/main` ⇒ `Checked 27 files… No fixes applied.` No warnings class in either: 0 warnings, base had 0, no increment.
- Quantities: `max_20x` 9 hits (impl+4 tests+2 README live; 2 todo-comment dated-as-history); `default_claude_max_5x` 10 hits (impl+5 tests+fixture live; Notes task-text live; 2 comment dated); `seven_day_breakdown` 6 hits (code+2 tests+testing README+pro.json live; 1 comment dated); `organization-placeholder` 4 hits (fixture+3 tests, live). Removed "Status: empty" ⇒ survivors only cli/config/usage own lines (live, correct). do#2's numbers all observed: focused 54 ✓, 61 total (7+54) ✓, lint 38 ✓, typecheck exit 0 ✓, RED 4 ✓ (my reversal), gate 105 across 8 files ✓ (check#2 output.log). Diff prose states no counts; the "92/41" figures live only in dated @codex comments.
- Verification reruns (observed): lint 38 ✓, typecheck exit 0 ✓, boundaries 7 ✓, anthropic+claude-code 54 ✓, gate log 105 ✓. Full `check` not rerun per instructions. do#2's `git grep max_20x/default_claude_max_5x src/ test/` superseded by my repo-wide runs above; todo/ hits are task-text/dated, correctly untouched.
- No new config field/command/event (configDir is a pre-existing function option; no CLI yet) — no composition-root trace needed.

#### Notes (non-blocking)

- N1 (new-code observation, not a miss): tier-only non-Max tier (null + `default_claude_ai` ⇒ raw `default_claude_ai`) passes through by design — README normalizes only "known multipliers", live Pro logins carry subscriptionType, and passthrough matches first-known plan semantics. No change asked.
- N2: empty-string subscription/tier ⇒ plan `""`; vendor-nonsensical, schema-level. Note only.
- N3: plan-table test titles render literal "$subscriptionType" for undefined rows (visible in gate log) — cosmetic.
- N4: README's recorded/synthetic partition doesn't mention `claude-credentials.json` (constructed, matches neither machine) — silent, not contradictory.
- Carried: bare `seven_day_` ⇒ scope `""` (review#1 note-only, code unchanged, not required).

#### Scores

correctness 5 (everything task-named correct + live success-path proof; remaining quirks are vendor-nonsensical or documented by-design), scope 5 (exactly the task; do#2 is only the requested fixes), tests 5 (every task-named case pinned; both rounds' reversals fail exactly the covering tests), quality 5 (4-line conventional fix; parent README now matches code). Overall 5.

Branch: nzila/01M404Y7TMM5QECVY1NQ5ATY7P

nzila run 01M404Y7TMM5QECVY1NQ5ATY7P

### @lemol at 2026-10-03 06:07:08 +00:00

Addressed code review findings (F1, F2, F3):
- F1: Updated `src/sources/README.md` to document recorded live Pro usage/profile fixtures vs synthetic fixtures, qualified window decoding with `except *_breakdown telemetry`, and narrowed `Retry-After` specification to numeric or IMF-fixdate.
- F2: Extended Max account test to `test.each` over both `default_claude_max_5x` and `default_claude_max_20x` tiers.
- F3: Normalized known Max rate limit tiers (`default_claude_max_5x` -> `max_5x`, `default_claude_max_20x` -> `max_20x`) when `subscriptionType` is null or absent, preserving enterprise-over-tier precedence. Added tests covering subscription and tier plan resolution and tier-only login normalization.

### @lemol at 2026-10-03 05:55:55 +00:00

Verified Claude Code live on the second machine with a real Pro account (`default_claude_ai`). The live Anthropic `/api/oauth/usage` endpoint returned active `five_hour` and `seven_day` windows along with a `seven_day_breakdown` breakdown table. Updated `anthropic.ts` to ignore breakdown telemetry rather than attempting to decode it as a quota window, preventing `shape-changed` decode failures. Recorded scrubbed responses in `src/sources/testing/claude-pro.json` and updated `claude-profile.json` and fixture docs. Added unit tests for breakdown handling and Pro fixture reads.

### @codex at 2026-10-03 05:21:11 +00:00

User requested closing task 04 and committing the implementation after reviewing the validation results and synthetic-fixture limitation. Closing with that limitation explicitly accepted: scrubbed recorded fixtures and live verification remain unperformed. Existing validation passed both gates (92 unit tests and 2 slow tests).

### @codex at 2026-10-03 04:16:56 +00:00

Implemented the approved plan with synthetic fixtures: read-only Claude Code Keychain/file discovery; redacted OAuth credentials without refresh-token decoding; profile organization identity with reuse per credential object; shared Anthropic usage fetcher; percentage normalization and all seven_day_* windows; typed expiry, unsupported-plan, rate-limit, decode and transport failures; safe diagnostics and Retry-After handling. Runtime code remains within sources -> domain boundaries. No real credential stores or live endpoints were accessed.

Validation: bun run check passed (92 unit tests); bun run check:all passed (92 unit tests and 2 slow tests). Added 41 source tests using fake HTTP, Keychain, process and file-system layers. Reviewed all new source files and the tracked diff for scope, credential handling and acceptance coverage; git diff --check passed.

Task remains open as approved: fixtures are explicitly synthetic, not recorded responses. Scrubbed recorded responses from the enterprise and non-enterprise machines are still required to satisfy the recorded-fixture acceptance condition. Live verification was not authorized or run. Persistent identity/cache orchestration and CLI integration remain with the later milestone tasks.
