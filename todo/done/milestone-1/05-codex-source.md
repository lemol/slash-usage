---
title: Codex source
tags: [source, openai]
depends_on: [2]
group: Milestone 1
completed_at: 2026-10-03T14:12:01Z
outcome: completed
---
Read ChatGPT Plus/Pro windows through Codex CLI ([spec §3](../../docs/specs/milestone-1.md#codex)).

## What to build

- Discovery: `<home>/auth.json` (`~/.codex` or `CODEX_HOME`); identity from `tokens.account_id`.
- CLI: `codex app-server` JSON-RPC, `initialize` then `account/rateLimits/read`; an empty answer is retried once.
- The `openai` provider's endpoint fetcher: `GET chatgpt.com/backend-api/wham/usage` with bearer and `ChatGPT-Account-Id`.
- Files fallback: the newest rollout JSONL `token_count` event with `limit_id: "codex"`; `observedAt` is the event's time.
- Windows classified by duration, never by `primary`/`secondary`.

## Done when

Fixture tests cover each of the three paths, a weekly-only primary with a null secondary, and the fall-through order cli → endpoint → files. The app-server test that spawns a process belongs to the slow tier.

## Notes

Codex isn't installed on the person's work machine. Write the tests first against the shapes CodexBar documents, then record real fixtures (scrubbed) on the second machine, which has every harness logged in.

## Comments

### @nzila at 2026-10-03 15:15:33 +00:00

Done: # nzila do#2: Codex source (task 05) review findings resolved

Addressed all findings from review#1 using test-driven development (RED -> GREEN). Pushed back on 0 notes; all review findings held.

#### What was built & fixed

1. **CLI Notification Handling & ID Matching (Finding 1)**
   - `readMessage(expectedId)` in `src/sources/codex.ts` now loops until `msg.id === expectedId`, skipping notifications without `id` (e.g. `remoteControl/status/changed`, `account/updated`) and messages with non-matching IDs.
   - Treats JSON-RPC `msg.error != null` as `ReadError({ reason: "unreachable" })` rather than treating it as an empty answer.
   - Added `notifications?: ReadonlyArray<unknown>` support in `fakeAppServer` (`src/sources/testing.ts`).
   - Added notification emissions (`remoteControl/status/changed`, `account/updated`) to `test/fixtures/fake-codex-app-server.ts` to verify real subprocess stdio notification skipping in the slow tier.

2. **Schema Decoding for CLI and Files (Findings 2 & 5)**
   - Replaced manual interfaces in `src/sources/codex.ts` with `CliWindowSchema`, `CliBucketSchema`, `RolloutWindowSchema`, and `RolloutRateLimitsSchema`.
   - Windows require finite numbers for both duration and percent (`usedPercent`, `windowDurationMins` in CLI; `used_percent`, `window_minutes` in files).
   - If duration is present but percent is missing or has a non-numeric type, Schema decode fails and maps via `shapeError` to `shape-changed` (preventing silent 0% readings and preventing erroneous `unsupported-plan`).
   - Added CLI and rollout schema field names to `safeFields` in `src/sources/openai.ts`.

3. **Recorded Scrubbed Fixtures (Finding 3)**
   - Replaced synthetic rollout fixtures (`src/sources/testing/codex-rollout.jsonl` and `codex-rollout.ts`) with recorded scrubbed wrapped events (`type: "event_msg"`, `payload.type: "token_count"`, `timestamp`), and replaced `codex-spark` with recorded non-codex `premium` event.
   - Updated `src/sources/testing/openai-usage.json` with scrubbed real extra keys (`user_id`, `email`, `allowed`, `limit_reached`, `reset_after_seconds`, `additional_rate_limits: null`).

4. **CLI Rate Limit Extraction (Finding 4)**
   - `extractRawTarget` now selects only `byId?.codex ?? res.rateLimits`. If neither has codex rate limits (e.g. only `premium`), returns `null` (retries once, then falls through to endpoint) rather than falling back to an arbitrary bucket.

5. **Test Parity & Untested Branches (Finding 6)**
   - Added tests in `src/sources/codex.test.ts` for:
     - Notification skipping and ID matching.
     - App-server initialize error (`unreachable`).
     - App-server rateLimits/read JSON-RPC error (`unreachable`).
     - Malformed CLI windows with missing or string `usedPercent` (`shape-changed`).
     - Rejection of fallback to other buckets like `premium`.
     - Malformed rollout events with missing or string `used_percent` (`shape-changed`).
   - Added tests in `src/sources/openai.test.ts` for:
     - Retry-After parity: past HTTP-date (`0`), `"garbage"` (`undefined`), `"-1"` (`undefined`), missing header (`undefined`).
     - Over-limit utilization clamping (`>100` -> `1`).
     - `additional_rate_limits` with scoped windows.

#### RED Phase Failures Observed Before Fixing

1. `Codex CLI path > skips JSON-RPC notifications and matches responses by id`: failed (notification treated as empty answer).
2. `Codex CLI path > fails with unreachable when account/rateLimits/read returns a JSON-RPC error`: failed (received `shape-changed` via empty retry instead of `unreachable`).
3. `Codex CLI path > rejects malformed CLI window with shape-changed when usedPercent is missing or wrong type`: failed (missing yielded `unsupported-plan`; string yielded `Success` with 0%).
4. `Codex CLI path > does not fall back to non-codex limit_ids like premium`: failed (`premium` extracted as codex windows).
5. `Codex Files fallback > rejects malformed rollout window with shape-changed`: failed (missing yielded `unsupported-plan`; string yielded `Success` with 0%).
6. `bun run lint`: failed with 2 formatting issues in `codex.ts` and `codex.test.ts`.
7. `bun run typecheck`: failed with TS2345 in `codex.test.ts` due to unannotated `account.id`.

#### Value and Harness Searches Executed

- `git grep -n "codex app-server" src/ test/` (command name)
- `git grep -n "fakeAppServer" src/ test/` (shared testing harness)
- `git grep -n "rolloutContent" src/ test/` (fixture reference)
- `git grep -n "safeFields" src/ test/` (error masking set)
- `git grep -n "additional_rate_limits" src/ test/` (OpenAI provider payload property)

#### Verification Run on Commit 0105db1

- `bun run lint`: passed cleanly with 0 errors across 51 files.
- `bun run typecheck`: passed cleanly with 0 type errors.
- `bun test test/boundaries.test.ts`: 7 tests passed (module graph and domain purity verified).
- `bun test src/sources/openai.test.ts`: 19 tests passed (Retry-After parity, over-limit clamp, additional_rate_limits, extra keys).
- `bun test src/sources/codex.test.ts`: 24 tests passed (notifications skipping, initialize/read errors, schema validation, bucket filtering, files fallback, fall-through order).
- `bun test test/codex.slow.test.ts`: 2 tests passed in the slow tier (spawns real processes, verifies stdio notifications and retry).

Review: approved (5/5)
# review#3: Codex source (task 05) — approve

Read the whole diff from base b213b1d (3 commits, 19 files). No findings. Review#2's single finding (spawn argv unpinned) is fixed and I reproduced review-fix#1's reversal exactly; all six review#1 findings stay fixed. Live probes today confirm the code interoperates with the real server and files.

#### Done-when cases — pins, numbers re-derived from fixtures, reversals rerun

1. CLI path — `src/sources/codex.test.ts:115` "reads rate limits via codex app-server…" (via `cli`, methods `[initialize, account/rateLimits/read]`, argv `{command:"codex",args:["app-server"]}`, release count) + `test/codex.slow.test.ts:21` (real spawn). Numbers checked against `codex-app-server.json` itself: 15/300→5h 0.15, 50/10080→week 0.5, resets 1791000000/1791500000, plan plus. Fails if via/methods/argv/ratios differ.
2. Endpoint path — `src/sources/openai.test.ts:42` (Bearer + `ChatGPT-Account-Id` + accept headers, via `endpoint`) + `codex.test.ts:390` (fall-through). Numbers from `openai-usage.json`: 12.5/18000s→5h 0.125, 45/604800s→week 0.45 (18000s=300min, 604800s=10080min per `classifySpan` exact-match). My reversal: deleting the `setHeader("ChatGPT-Account-Id")` line (`openai.ts:135`) in a scratch copy → 18 pass / 1 fail.
3. Files path — `codex.test.ts:303` (via `files`, observedAt `2026-10-03T03:30:00.000Z`, 5h 0.25 + week 0.6, plan plus). Checked against `codex-rollout.ts`: newest codex event is the 03:30 line (25/300, 60/10080); older 5%/20% and the 99% `premium` event must lose. Fails if filter/newest/observedAt wrong.
4. Weekly-only null secondary — `openai.test.ts:90` (week 0.8 from `openai-weekly-only.json` 80/604800) + `codex.test.ts:202` (week 0.4, plan pro, from `codex-app-server-weekly-only.json` 40/10080, secondary null). Fails on 0/2 windows or position-based classification.
5. Fall-through cli→endpoint→files — `codex.test.ts:376,390,406,420` (prefers CLI; CLI empty twice→endpoint; CLI+endpoint fail→files; all fail→Failure). Order pinned both directions.
6. Slow tier — `test/codex.slow.test.ts` (2 tests). Unit dry-run contains 0 "slow" lines; `bun test .slow.test.ts` lists it. Fails if renamed.

#### Review#2 finding — fixed, reversal reproduced with failing tests named

Argv now pinned at both tiers: unit asserts `app.commands` length 1 + toMatchObject `{command:"codex",args:["app-server"]}` (`codex.test.ts:139-140`) and `CODEX_HOME` env passthrough (`:144-158`); slow wrappers exit 99 unless `$1` is `app-server` (`test/codex.slow.test.ts:38,90`). My scratch reversal (`["app-server"]`→`["bogus-command-xyz"]` at `codex.ts:138`): unit 25 pass / 2 fail — exactly "reads rate limits via codex app-server…" and "passes CODEX_HOME…" — slow 0 pass / 2 fail. Matches review-fix#1's claim precisely. Its notes are closed: top-level-`rateLimits` pin (`codex.test.ts:160`), unwrapped-rollout pin (`:336`), catch comment back to `// ignore non-json line` (`codex.ts:197`).

#### Review#1 findings — all six stay fixed (spot re-verified, not just trusted)

Notifications skipped by id-match (`readMessage(expectedId)`, `codex.ts:169-200`, error→`unreachable`); Schema on all three paths (`Cli*Schema`, `Rollout*Schema`, endpoint `UsageResponse`) with value-free `shapeError` details (my sweep shows e.g. `primary.usedPercent (InvalidValue)`); wrapped recorded-shape fixtures with `premium` as the non-codex event; extraction strictly `byId.codex ?? rateLimits` (no `Object.values` — 0 hits in tree, control finds it at `bd14825:src/sources/codex.ts:216`); duration-without-percent → `shape-changed`; Retry-After 6-case parity, over-limit clamp, `additional_rate_limits` scoping all pinned.

#### What to build — walk (all done, all in cumulative implementer reports)

1. Discovery `<home>/auth.json`, `tokens.account_id` — `codex.ts:75-109` (+camelCase tolerance). 2. CLI initialize→`account/rateLimits/read`, empty retried once (id 3, `:237-246`) — `:131-302`. 3. Endpoint GET with Bearer + `ChatGPT-Account-Id` — `openai.ts:131-137`. 4. Files newest rollout `token_count`/`limit_id:"codex"`, event-time observedAt — `codex.ts:318-434`. 5. Duration classification — `classifySpan` at `codex.ts:264,274,397,407`, `openai.ts:205`; weekly-primary fixtures pin it.

#### Comments — walk

- `@lemol 2026-10-03 14:00:39` plan (discovery, CLI+retry, endpoint, files, fall-through) — all done at the locations above; do#1's report mentions all five. None missing.

#### Predicate class sweep (scratch script vs real code, /tmp/nzila-review3-class/check.ts)

CLI (11 inputs): negative/zero-dur/numeric-primary/string-resetsAt → `shape-changed`; over-limit 125→1; 0%→0; null-primary+valid-secondary→1 week window; null result ×2 / string `byId.codex` / null windows → empty→retry→`shape-changed`; empty-`byId.codex`+full-`rateLimits` → empty (accepted `??` reading). Files (8 inputs): garbage timestamp line skipped, older wins (no defect — `makeUnsafe` is inside the per-line try/catch); all-garbage→`no-credential`; null windows→`unsupported-plan`; 0%→0; negative→`shape-changed`; `Codex` uppercase skipped; missing ts skipped; `payload.timestamp` fallback works. Deliberately not tried: NaN/Infinity (inexpressible in JSON; `Schema.Finite` rejects by construction), non-UTF8 paths (filesystem layer owns), live non-null `additional_rate_limits` (live is null — open question).

#### External events — live records read today (keys/counts only, no secrets)

- App-server with the code's exact initialize params: `ID 1, NOTIF remoteControl/status/changed, NOTIF account/updated, ID 2` — the interleave that broke round 1; ID2 carries both `rateLimits` and `rateLimitsByLimitId.codex`, window keys exactly `{resetsAt,usedPercent,windowDurationMins}`. Extras ignored by Schema. Reaction (skip, match id) holds.
- Rollout: 351 files; sampled shapes all 9-key `rate_limits` (+`individual_limit`,`spend_control_reached` vs fixture's 7), payload +`info`, top +`ordinal`. Fixture omits these live keys but Struct ignores extras — no behavior impact; refresh opportunistically (note, not a finding).
- Endpoint live not re-probed this round (prior 200 probe stands; header pinned by my reversal). Real empty-answer and non-null `additional_rate_limits` still unobserved — carried open questions.

#### Cost, spec, re-reads, hygiene

- Cost: python replica of the fallback scan over 351 files / 426M → 9640 events, newest `2026-10-03T14:08:17.179Z`, `real 0m3.014s`. Rare fallback, spec-compliant; no change.
- Spec: §3 omits notifications but the server sends them (code must handle — it does); §7 recorded fixtures (shape-recorded, synthetic round values — accepted round 2); arch §6 Schema satisfied all paths. No other mismatches.
- Re-reads unchanged from round 1 (review-fix#1 touched only tests + one comment): auth once; files list-then-read with delete tolerance; CLI sequential reads, crash→timeout→`unreachable`→fall-through.
- Colocation ✓. Linter: 51 files, 0 warnings; clean-archive base 38 files, 0 warnings; +13 all in this diff. New fields `home`/`codexBinary` test-only producers, `usage`/`cli` still empty — tasks 07–08 own wiring (expected, not a finding). Secret scan (`sk-ant-|sk-proj-|eyJ…|xox|ghp_|AKIA` over src/test/todo): 0 hits. Stale: `codex-spark` only at `openai.test.ts:160,182` (intentional scope label); `Codex and pi remain` 0 hits (base had it at README:12); TODO lists only 06–08. Landed prose states no quantities (commits/README/todo carry none); report counts all re-derived: lint 51, typecheck clean, boundaries 7, openai 19, codex 27, slow 2.
- Verification (observed): lint ✓, typecheck ✓, codex 27 ✓, openai 19 ✓, boundaries 7 ✓, slow 2 ✓. Did not run `bun run check` per review rules.

#### Notes (not findings)

- CLI both-null windows → empty→retry→`shape-changed`; files both-null → `unsupported-plan`. Defensible (transient vs recorded) but asymmetric; acceptable.
- All-garbage timestamps → `no-credential` rather than `shape-changed` (near-unreachable label edge).
- `payload.timestamp` fallback works but is untested; no overall CLI deadline (per-take 5s only) — fine against observed 2-notification exchanges.

Branch: nzila/01M410MFNZ4K2KQJ79F33S1GDH

nzila run 01M410MFNZ4K2KQJ79F33S1GDH

### @lemol at 2026-10-03 14:00:39 +00:00

Starting implementation of Codex source and OpenAI provider.
- Discovery: <home>/auth.json (CODEX_HOME or ~/.codex), identity tokens.account_id
- CLI: codex app-server JSON-RPC initialize then account/rateLimits/read with retry on empty
- Endpoint: GET chatgpt.com/backend-api/wham/usage with bearer and ChatGPT-Account-Id
- Files: newest sessions/**/rollout-*.jsonl token_count event with limit_id: "codex"
- Fall-through order: cli -> endpoint -> files
