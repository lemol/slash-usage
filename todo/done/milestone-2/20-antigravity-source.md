---
title: Antigravity source
tags: [source, antigravity]
depends_on: [14, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["CLI output quirks pending fixtures"], "rationale": "New CLI-first reader with an endpoint fallback; read-only with Schema decode at the edge.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T06:47:16Z
outcome: completed
---
Read Antigravity quota through the agy CLI with the endpoint fallback ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 14).

## What to build

- CLI first: spawn `agy -p "/usage" --output-format json`, decode buckets, invert `remaining_fraction` to `usedRatio` at the edge, scope per bucket or model group.
- Fallback: Cloud Code Assist `retrieveUserQuota` with the Gemini CLI login when agy is not signed in; best effort.
- Tests behind fake process, HTTP and file-system layers using the spike fixture; the real-process spawn test joins the slow tier.

## Done when

A signed-in machine reads per-bucket windows from the CLI, the fallback covers an unsigned agy, and `bun run check:all` passes.

## Comments

### @nzila at 2026-10-04 06:47:16 +00:00

Done: ## Review follow-ups (slash-usage:20)

#### Implemented
- **F1:** Pinned endpoint 403→`unsupported-plan`, 429 with numeric/IMF/absent `Retry-After`, and empty quota (`{ buckets: [] }` / `{}`)→`unsupported-plan` in `src/sources/antigravity.test.ts` (6 new cases).
- **F2:** `src/sources/README.md` task list now `(tasks 04–06, 18–20)`.
- **F3:** Re-exported `readAntigravityCli` and `readAntigravityEndpoint` from `src/sources/index.ts` (codex/pi precedent).
- **F4:** Comment at `readAntigravityEndpoint` body encode: spec §0.3 records `{"project"}` from `:loadCodeAssist`; fallback posts `{}` best-effort without that probe.

#### Pushed back
- **F5:** Left CLI matcher unchanged. Spike text is the combined phrase “authentication failed or timed out”; substring match on `authentication failed` covers the observed failure. Standalone “timed out” only affects `Unknown` when there is no `oauth_creds.json` fallback token.

#### Search for changed values
- `git grep -n 'readAntigravityCli\|retrieveUserQuota\|tasks 04' src/ test/`

#### Verification (no full `bun run check`)
- `bun test src/sources/antigravity.test.ts test/antigravity.slow.test.ts test/boundaries.test.ts` → 21 pass, 0 fail
- `bun run lint` → clean (84 files)
- `bun run typecheck` → exit 0

Commit: `d3c37d6` on `nzila/01M42S09D4XTJRH4VEC7ABDK4R`.

Review: approved (5/5)
# review#2 — Antigravity source (slash-usage:20): approved

All five review#1 findings are resolved (F1–F4 fixed, F5 pushback accepted). This round re-read the whole diff from ecaa6e7, re-ran the touched suites, probed ~45 inputs against the real code, and verified the Done-when end-to-end against a live signed-in machine. No new required changes.

#### What to build — walk (all done)

1. CLI first (`agy -p "/usage" --output-format json`, invert `remaining_fraction`, scope per group): done — `readAntigravityCli` at `src/sources/antigravity.ts:206`; spawn args pinned by "spawns agy /usage and maps windows with inverted usedRatio" (`src/sources/antigravity.test.ts:81`, args asserted :91-94); inversion `usedRatio(1 - remaining, "fraction")` at :287; scope `group.name ?? bucket.id` at :283. Verified live this round (see Done-when).
2. Endpoint fallback (`retrieveUserQuota` with Gemini CLI login, best effort): done — `readAntigravityEndpoint` at `:347`, routing at `:486-495` (CLI failure → endpoint iff `fallbackToken`, else CLI error surfaces); 429 at `:375`, 401 at `:397`, 403 at `:404`, non-2xx → `unreachable` at `:411`, empty → `unsupported-plan` at `:458`.
3. Tests behind fakes + slow-tier real spawn: done — `src/sources/antigravity.test.ts` (fakeSecurity/fakeHttp/fakeFiles + `testing/antigravity-usage.json` fixture), `test/antigravity.slow.test.ts:23` (real spawn of mock wrapper via `BunServices.layer`). Slow-in-`test/` matches bin/cache/codex precedent (`ls test/*.slow.test.ts` → 4 files); unit test colocated beside source per AGENTS.md.

#### Done when — walk

- Signed-in machine reads per-bucket windows from CLI: pinned (test :81: 4 windows, `via: "cli"`, `usedRatio ≈ 1 − 0.9482234120368958`) AND verified live: `agy -p "/usage" --output-format json` on this machine exits 0, empty stderr, `status: SUCCESS`, `num_turns: 0`, same 2-groups × 2-buckets shape as the fixture; a script running the real `readAntigravity()` with real HOME + real spawn returned `via: cli`, 4 windows (`week,5h,week,5h`), scopes per group, usedRatios exactly `1 − remaining` against a simultaneous CLI capture (0.904315→0.0957, 0.724211→0.2758). Identity masked in output (sub length only).
- Fallback covers unsigned agy: pinned — "falls back to retrieveUserQuota when CLI fails" (:137, `via: "endpoint"`, Bearer header :146) plus 401 (:148), 403 (:154), 429×3 (:160), empty×2 (:178). Live endpoint deliberately unprobed (spec: "not probed live"; tokens never refreshed) — open, as in review#1.
- `bun run check:all` passes: check#3 ran `bun run check` (lint+typecheck+unit) → passed, 309 tests. `check:all` additionally runs `test:slow`; the new slow test passes standalone (1 pass, 490ms) and in my focused rerun. Full `check:all` left to land; my rerun: `bun test src/sources/antigravity.test.ts test/antigravity.slow.test.ts test/boundaries.test.ts` → 21 pass, 0 fail, 70 expect() calls — exactly do#2's predicted "21 pass, 0 fail". `bun run lint` → `Checked 84 files… No fixes applied` (0 warnings shown); `bun run typecheck` → exit 0.

#### Task Comments

Task file `todo/milestone-2/20-antigravity-source.md` has no Comments section — nothing to walk.

#### review#1 findings — disposition

- F1 (pin 429/403/empty): FIXED — 6 new cases at `antigravity.test.ts:154-186` (403; 429 numeric asserting `retryAfter == Duration.seconds(120)`; 429 IMF date → 60s; 429 absent → undefined; `{buckets: []}` and `{}` → `unsupported-plan`). Reversal in scratch copy `/tmp/agy-rev2` (removed after): `seconds(120)`→`seconds(121)` fails exactly `endpoint 429 Retry-After 120` at :176, 12 pass / 1 fail — the pin is live over a code-computed value.
- F2 (README task list): FIXED — `src/sources/README.md:12` now "(tasks 04–06, 18–20)". Verified: 04/05/06 = claude-code/codex/pi done-files, 18/19 = muse/cursor done-files, 20 = this task file. Old shape "04–06, 19" survives only in `todo/done/milestone-2/19-cursor-source.md:32` (dated quote of its own era, stays); search proven by matching `ecaa6e7:README:12` (old side).
- F3 (re-export sub-readers): FIXED — `src/sources/index.ts:9-10` exports `readAntigravityCli, readAntigravityEndpoint` (codex/pi precedent).
- F4 (empty-body comment): FIXED — comment at `antigravity.ts:353-354` states spec §0.3's `{"project"}` comes from a `:loadCodeAssist` probe this best-effort fallback skips.
- F5 (lone "timed out" → `unreachable`): pushback ACCEPTED. Spec §0.3 records the single combined string "authentication failed or timed out", which the matcher covers; a lone timeout mapping to `unreachable` is consistent with the module's own Effect-timeout arm (`:313-320`, reason `unreachable`). Only affects the `Unknown` reason when no `oauth_creds.json` fallback exists.

#### Class checks (this round, real code via fake layers; /tmp probes removed after)

- CLI exit≠0 matcher (7 inputs): spike-exact, `AUTHENTICATION FAILED`, `Error: Unauthenticated (bad token)` → `auth-expired`; `request timed out after 15s`, `Error: timed out…`, `boom: segfault`, empty → `unreachable`. STATUS=ERROR arm (4 inputs): auth strings → `auth-expired`, other/missing error → `unreachable` with fallback detail. All correct.
- JWT decode (9 inputs): two-part, empty, whitespace, non-JSON payload, missing/empty `sub`, bad base64 → `no-credential`, no crash; no-email JWT → sub without email; padded JWT → trimmed. Discovery precedence (4 combos): token-file sub wins with creds fallbackToken; invalid/empty token file + valid creds → creds identity; token + access-only creds → token identity + fallback. All correct. `refresh_token` never read (`grep refresh` hits only the English word "refresh" inside the weekly-limit description).
- Endpoint 429 Retry-After (8 inputs): `120`→120s, `0`→0ms, `-5`→absent (≥0 check), `abc`/`tomorrow`/absent→absent, IMF future→60s, IMF past→0ms clamped-present; all `rate-limited`. Block is line-identical in structure to cursor's (`cursor.ts:402-420`). Statuses 400/404/500 → `unreachable`. Correct.
- Endpoint windows: garbage resetTime → no-reset (default span `5h`); remaining 1.5/−0.2 → usedRatio 0/1 (domain clamp); reset 6d out → `week`; exactly 5h out → `5h` (inclusive boundary, matches plan test); past reset → `5h`; bucket without `remainingFraction` skipped. CLI windows: `daily`/missing/`5H` window → `week`; clamps hold; bucket without `remaining_fraction` skipped; garbage `reset_time` → no-reset. Zero windows: CLI → `shape-changed`, endpoint → `unsupported-plan`. CLI garbage-stdout falls through to endpoint when a fallback token exists (matches codex cli→endpoint→files any-failure precedent, `codex.ts:446-459`), else `shape-changed`. All correct.
- Deliberately not tried: live endpoint with a real token (spec unprobed; refresh forbidden); concurrent double-read races (Usage-level, task 22); non-macOS paths (no Keychain here — N/A, this source uses files only).

#### Newly noted in already-read code (observations, none changes-worthy)

- N1 (new note, code review#1 read): default-span arms disagree — CLI unknown `window` → `"week"` (:285) while endpoint missing `resetTime` → `"5h"` (:443). Both arms are unreachable in recorded shapes (fixture + live always carry `reset_time`; spec endpoint shape always has `resetTime`), the plan is silent, and the endpoint is best-effort. Not requiring a change; a future pin could align them.
- N2 (new note, same code): endpoint span derives from time-until-reset, so a weekly window inside its last 5h would read `"5h"`. Inherent to instant-only data (no duration is reported); the plan's test prescribes exactly this diff-based classification with the inclusive 5h boundary. Accepted limitation.
- `geminiDir`/`agyBinary` options are fed only by tests (verified: `git grep geminiDir|agyBinary` shows non-test hits only for the location-field plumbing from tasks 16/17: `Config.ts`, `format.ts`, `Account.ts`, `Usage.ts`). Usage wiring belongs to task 22 per the plan's Global Constraints — by design, not a finding.
- `d5decde nzila: close slash-usage:n12` (adds an unrelated `todo/done/27-*` file) sits in the `ecaa6e7..HEAD` range as the branch-point commit, not this attempt's work — out of scope, not counted.

#### Quantities re-derived (against the diff's own text, not the summary)

- 4 CLI windows = 2 groups × 2 buckets; fixture `remaining_fraction` literals match the test's `1 − 0.9482234120368958` / `1 − 0.9876626133918762` exactly; live run reproduces the inversion exactly.
- 303 → 309 tests across check#2→check#3 = +6 new F1 cases (1 + 3 + 2) ✓. My 21 = 13 unit + 1 slow + 7 boundaries ✓.
- "(tasks 04–06, 18–20)": each id maps to an existing task file (04/05/06 milestone-1; 18/19 done, 20 open) ✓.
- `readAntigravityCli|readAntigravityEndpoint`: 6 hits (2 defs, 2 internal uses, 2 barrel exports), no other callers, no stale refs. `retrieveUserQuota` URL matches spec verbatim; remaining hits are spec/README/test/detail strings and dated task-14 history ✓.
- Linter: 0 warnings, 84 files vs base 83 (+1 new slow test; plan/todo files outside biome's set); base era clean per do#1/review#1 — no increment to attribute.
- Cost at scale (measured): one `agy` spawn + at most one POST per read, both 15s-bounded, no in-module retry. Slow-tier real-spawn test: 1 pass in 490ms wall (`bun test test/antigravity.slow.test.ts`); full focused 21-test run: 629ms.

#### Verification: predicted vs observed

do#2 predicted "21 pass, 0 fail / lint clean (84 files) / typecheck exit 0" — all three observed exactly. check#3's "309 tests passed" is consistent (303 + 6). Reviewer wrote nothing to the branch (`git status --short` clean) and ran only touched suites.

Branch: nzila/01M42S09D4XTJRH4VEC7ABDK4R

nzila run 01M42S09D4XTJRH4VEC7ABDK4R
