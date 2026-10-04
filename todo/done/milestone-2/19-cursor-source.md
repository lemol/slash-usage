---
title: Cursor source
tags: [source, cursor]
depends_on: [13, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New credential-touching reader against an undocumented endpoint; read-only session reuse with Schema decode at the edge.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T06:15:58Z
outcome: completed
---
Read Cursor monthly quota through the usage summary ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 13).

## What to build

- Discovery: the editor session plus the CLI agent token from the spike, read-only; both resolve to one account and merge.
- Identity from the JWT `sub` decoded locally; endpoint `GET https://cursor.com/api/usage-summary` with the session cookie and `Origin` header. Monthly pools become scoped windows resetting at the cycle end; the Grok Bot lane stays best effort.
- Tests behind fake HTTP and file-system layers using the spike fixture; no test touches the network or a live database.

## Done when

A logged-in Cursor account reads its monthly pools with the cycle-end reset, and `bun run check` passes.

## Comments

### @nzila at 2026-10-04 06:15:58 +00:00

Done: Cursor review findings addressed on nzila/01M42Q4FRYJJFSY6P65NR0TCTM (commit a8ed039), test-first, 3 files changed (+60/-6).

Finding 1 (correctness, held — no pushback): `readEditorCredential` decoded the sqlite output only as a JSON string, so raw (unquoted) JWTs as observed on the live store skipped the editor leg. Fix in `src/sources/cursor.ts`: try the JSON-string decode, fall back to the raw trimmed output before `decodeCursorToken` (safe: it only accepts JWT-with-`sub`; it trims internally). New test "accepts a raw unquoted JWT editor value" RED-confirmed (`(fail) Cursor discovery > accepts a raw unquoted JWT editor value`) before the fix, GREEN after. Existing malformed-leg skip test unchanged and still passing.

Finding 2 (pins, held — no pushback): added the 4 requested tests to `src/sources/cursor.test.ts`: unscoped `month` fallback from `totalPercentUsed` (0.42, with reset), 403→`unsupported-plan`, IMF `retry-after`→60s back-off, both-tokens-valid reads as the editor account in 2 requests. TDD note: 3 of the 4 passed on first run (behavior already correct, as the reviewer probed); the IMF test initially failed only on my own fixture date (Jan 2026 is before the TestClock start Oct 2026, yielding 0s) — corrected to `Sat, 03 Oct 2026 04:01:00 GMT` per the sibling precedent in `anthropic.test.ts:160`/`openai.test.ts:116`, then GREEN. Suite now 20 pass / 0 fail / 51 expects (was 15/43).

Finding 3 (quality, held — no pushback): `src/sources/README.md` line 3 now lists (`claude-code`, `codex`, `pi`, `cursor`); line 12 now reads "implemented (tasks 04–06, 19)".

Verification (each run separately; every failure reported before fixing):
- `bun test src/sources/cursor.test.ts` RED run: 18 pass / 2 fail (raw-JWT defect + my IMF past-date fixture) → after fixes: 20 pass / 0 fail.
- `bun run lint`: first run failed — 1 format error in the new tests. Fixed via `bunx biome check --write src/sources/cursor.test.ts`; rerun clean over 83 files.
- `bun run typecheck`: clean.
- `bun run test:boundaries`: 7 pass / 0 fail (module graph holds).
- `bun test src/sources/claude-code.test.ts`: 25 pass / 0 fail (shared `testing.ts` consumer intact).
- Value search `grep -rn "totalPercentUsed|unsupported-plan|retry-after|WorkosCursorSessionToken|cursor-models" src test -l`: generic hits in Reading/Cache/Usage are domain-level and untouched by this diff (cursor wiring stays task 22's; only `fallbackAccountId("cursor",…)` reference in Usage.test, unrelated); cursor-specific values live only in cursor.ts/cursor.test.ts/README/spec/plan. No wider suite run (check stage owns it).
- No `node_modules` probe link was created in this step, so nothing to remove; `git status` clean apart from the 3 committed files.

Rulings: none beyond the review's own prescriptions; IMF fixture date chosen from sibling precedent (command + lines quoted above). Review score items not taken up: none — all three findings fixed.

Review: approved (5/5)
# review#2: Cursor source — approved (score 5)

All three findings from review#1 are resolved with high fidelity: Finding 1 (raw unquoted JWT in `state.vscdb`) is fixed and tested; Finding 2 (four missing defensive branch tests) is added and verified; Finding 3 (`src/sources/README.md` lines 3 and 12) is updated. Focused tests, lint, typecheck, and boundaries are completely green.

#### Prior findings status

- Finding 1 (correctness): Fixed. In `src/sources/cursor.ts:236-237`, `readEditorCredential` attempts JSON-string decode and falls back to raw `output`, which `decodeCursorToken` trims and decodes. Tested by `accepts a raw unquoted JWT editor value` (`cursor.test.ts:110`). Reversal in scratch copy confirmed: reverting `cursor.ts` to reject raw outputs fails the test with `ReadError: no-credential`.
- Finding 2 (tests): Fixed. Added 4 defensive tests to `src/sources/cursor.test.ts`:
  1. `falls back to an unscoped month window from totalPercentUsed` (`cursor.test.ts:276`)
  2. `a forbidden summary is unsupported-plan` (`cursor.test.ts:291`)
  3. `an IMF retry-after becomes the back-off delay` (`cursor.test.ts:297`)
  4. `two valid tokens read as the editor account` (`cursor.test.ts:308`)
  All 4 were reversed in a scratch copy and confirmed to fail when inverted.
- Finding 3 (quality): Fixed. `src/sources/README.md:3` now enumerates `cursor`, and line 12 lists `Cursor source` and `task 19`.

#### Required cases → pins (brief's What-to-build + Done-when)

- Discovery (editor session + CLI agent token, read-only, merge to one account) → DONE: `discoverCursor` (`src/sources/cursor.ts:246`), `CursorKeychain` (`:137`), `readEditorCredential` (`:223`). Pinned by `cursor.test.ts` "editor session and CLI token merge to one account", "queries state.vscdb read-only, never the refresh token", "accepts a raw unquoted JWT editor value", and "two valid tokens read as the editor account".
- Identity (JWT `sub` decoded locally, endpoint GET with session cookie and Origin) → DONE: `decodeCursorToken` (`cursor.ts:203`), `resolveCursor` (`:289`), `getSummary` (`:382`). Pinned by "reads monthly pools with the cycle-end reset" and "a malformed editor value skips its leg".
- Monthly pools (scoped windows resetting at cycle end) → DONE: `readWith` (`cursor.ts:491`). Pinned by "reads monthly pools with the cycle-end reset" and "falls back to an unscoped month window from totalPercentUsed".
- Grok Bot lane best effort → DONE: `getSand` (`cursor.ts:462`). Pinned by "a failed Grok lane never fails the monthly bars".
- Tests behind fake HTTP and process layers with spike fixtures (hermetic) → DONE: `fakeHttp`, `fakeSecurity`, `fakeCursorKeychain` in `src/sources/cursor.test.ts:28-56`.
- Done-when: A logged-in Cursor account reads monthly pools with cycle-end reset (`cursor.test.ts:155`), and `bun run check` passes (`check#2` passed at `841f582`, 258 pass).
- Task Comments: `todo show 19` lists none.

#### Verification observed (rerun, not predicted)

- `bun test src/sources/cursor.test.ts`: 20 pass / 0 fail / 51 expect() calls [193ms].
- `bun run lint`: 0 warnings, 0 fixes across 83 files (`Checked 83 files in 101ms. No fixes applied`); baseline at `4673161` had 0 warnings across 83 files ("0 warnings; base had 0").
- `bun run typecheck`: clean (0 errors).
- `bun run test:boundaries`: 7 pass / 0 fail / 26 expect() calls [77ms].
- `bun test src/sources/claude-code.test.ts`: 25 pass / 0 fail / 69 expect() calls [226ms].
- Real on-disk record: `sqlite3 "file:$HOME/Library/Application Support/Cursor/User/globalStorage/state.vscdb?mode=ro" "SELECT key, length(value), substr(value, 1, 1), substr(value, -1, 1) FROM ItemTable WHERE key = 'cursorAuth/accessToken';"` yielded `cursorAuth/accessToken|392|e|A` (raw unquoted JWT, handled correctly).
- Live HTTP probe: `curl -s -i "https://cursor.com/api/usage-summary"` yielded HTTP/2 401 with `{"error":"not_authenticated","description":"The user does not have an active session or is not authenticated"}` (matches mapping to `auth-expired`).
- Cost at scale: `sqlite3` missing file exits 1 in 0.006s; `security` missing item exits 44 in 0.035s; focused test suite runs 20 tests in 0.193s.
- Predicate class checks: decoded output tested across quoted JWT, raw JWT, CRLF raw JWT, whitespace, JSON non-string, JSON object, garbage strings, and missing `sub`; all yield expected values or absence without exception.
- Stale text search: `git grep -n "and pi source are implemented (tasks 04–06)"` returned 0 hits across repository; proven by matching `841f582^:src/sources/README.md:12` on parent commit.

Branch: nzila/01M42Q4FRYJJFSY6P65NR0TCTM

nzila run 01M42Q4FRYJJFSY6P65NR0TCTM
