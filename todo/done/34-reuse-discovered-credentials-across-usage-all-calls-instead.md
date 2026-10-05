---
title: Reuse discovered credentials across Usage.all calls instead of reading the
  Keychain each time
tags: [perf]
completed_at: 2026-10-05T05:58:20Z
outcome: completed
---
## Why

`Usage.all()` caches readings per account, but it has to discover the
accounts first, and discovery runs in full on every call: for each
Keychain-backed source (Claude Code, Cursor) it spawns `/usr/bin/security
find-generic-password`, and it re-reads and decodes the credential files
(Codex `auth.json`, Claude's store, and the rest). The cache lookup only
starts after that.

xonton's home page calls `Usage.all()` on every render. In a CPU profile of
`xonton serve` (2026-10-04) the `security` spawns and credential reads were
roughly 60–100 ms of a ~350 ms page. The `slash-usage` CLI pays the same
cost on each run, without the repetition.

xonton keeps no cache of its own for a source's data (its architecture
expects the source to cache), so the fix belongs here.

## What

- Keep each discovered credential for the life of the `Usage` service, for
  a bounded time (for example 5 minutes), instead of rediscovering it on
  every `all()`.
- Drop a source's kept credential as soon as a read with it fails
  authentication (401/403, or the source's equivalent), and rediscover on
  the next call, so a rotated or refreshed login is picked up at once.
- File-backed credentials may be reused while the file's size and
  modification time are unchanged, which avoids a time bound for them.
- A source that found no credential is remembered for the same bound, so a
  missing login does not spawn `security` on every call either.
- Never prompt: the no-`allowKeychain` behavior stays as it is.

## Done when

- Two `all()` calls within the bound spawn `security` once per
  Keychain-backed source (test with a counting `ChildProcessSpawner`).
- A 401 on a reading drops that source's credential, and the next `all()`
  rediscovers it.
- Editing a credential file is seen on the next `all()`.

## Comments

### @nzila at 2026-10-05 05:58:20 +00:00

Done: do#3: addressed review#1 findings on credential reuse (slash-usage:34), committed as 73992ab on nzila/01M456T3A8AMSVHVAVCWDTYQQ1.

Preserved do#2's uncommitted progress (Antigravity two-file tracking, readAntigravityCli/Endpoint reuse, muse MUSE_AUTH_PATH resolution, README reword, index-export removal, Antigravity edit test) and finished the rest:

- F1/F2 (done in do#2, kept): Antigravity tracks both real files (antigravity-oauth-token + oauth_creds.json); reads reuse cached discovery via readAntigravityCli/readAntigravityEndpoint.
- F3/F4: readLiveSource now validates the kept entry on every call (file stats, Keychain TTL, allowKeychain, opencode env); invalid entries are dropped and treated as a miss. Every miss branch rediscovers inline and cache.set's the fresh credential/failure (no extra provider I/O — an earlier delegate-to-getOrDiagnose version broke pi isolation tests by doubling HTTP consumption, caught by focused tests and reworked).
- F5: claude-code stores allowKeychain in its Keychain leg and passes config.allowKeychain to isValid, so allowKeychain:true calls reuse.
- F6 (do#2, kept): muse tracker resolves MUSE_AUTH_PATH the same way readMuseAuth does.
- F7: opencode entries store OPENCODE_AUTH_CONTENT/OPENCODE_GO_API_KEY alongside auth.json stat; env change invalidates in both diagnose and read paths.
- F8: isValid now fails on ANY allowKeychain mismatch (not just upgrade), so true→false rediscovers and preserves the old Unknown{needs-approval} live behavior (surfaced via stale cache fallback). Pinned by test.
- F9: README snapshot wording updated (kept).
- F10: new colocated src/usage/Credentials.test.ts with a TestClock TTL pin (reuse within 100ms, rediscover after 200ms); TTL option now has a producer/test. Added pins: snapshot-after-edit via request header, allowKeychain downgrade, claude-code allowKeychain reuse.
- F11: readCursorWith index re-export removed (no consumers via barrel, verified by grep); ttl option kept and pinned.
- F12: left as-is — each getter's source and discovery.source both derive from the same ConfigProvider env/args (verified by inspection); no drift observed.

Key debugging result worth knowing: multi-call credential tests MUST issue both calls inside a single Effect provided once — two separately-provided Effects rebuild the Usage layer (fresh credentials map), so the second call always rediscovers and no leak can show. My first F8 draft had this flaw (passed on broken code); the probe caught it; final tests share one provision. Same flaw class fixed in the Antigravity edit test, which additionally needed a fail-fast spawner (real `agy` hangs; real missing `codex` binary fails fast — hence spawner override only where the binary exists).

RED→GREEN reversals watched: F8 test fails on upgrade-only isValid / passes fixed; snapshot test fails with validation neutered / passes fixed; TTL test fails with TTL check neutered / passes fixed; F5 test fails on HEAD 516259b / passes fixed.

Verification (deliberately not `bun run check`): `bun test src/usage/Usage.test.ts src/usage/Credentials.test.ts` → 36 pass (Usage suite 3x stable); boundaries + cursor/muse/antigravity/opencode/codex/pi/claude-code suites → 187 pass; `bun run lint` clean; `bun run typecheck` clean. Value searches: `rg allowKeychain|readCursorWith|re-discovers` (found muse/config/cli tests, all passing), `rg readCursorWith` (only direct-module users), `rg sources/index` (no barrel consumers of the removed export).

Process notes: mid-session I ran `git checkout -- src/usage/Credentials.ts` during a reversal experiment and wiped that file's uncommitted work; recovered from /tmp/Credentials.fixed2.ts (pre-experiment copy), re-ran oxfmt/lint/typecheck and the focused suites to confirm byte-correct recovery (456-line diff intact, 36 pass). No node_modules links created. Full gate left to the check stage.

Review: approved (4/5)
# review#2: approved (score 4)

Whole task diff re-read from b5f5496 (7 files, +2199/-644). All twelve review#1 findings are fixed in code; every task-named case is pinned by a test I reversed in a scratch copy. Worktree untouched (`git status` clean); no `node_modules` links created.

#### Done-when — all pinned, all reversals bite (scratch /tmp/slash-rev2, since removed)

1. "Two all() calls spawn security once per Keychain-backed source" — PINNED by `credential reuse > two all() calls within the bound spawn security once per Keychain-backed source` (Usage.test.ts). Reversal (isValid forced false): fails `Expected: 1 Received: 2`.
2. "401 drops the credential, next all() rediscovers" — PINNED by `... > a 401 on a reading drops that source's credential...`. Reversal (drop neutered to Effect.void, 15 sites): fails `Expected: > 1 Received: 1`.
3. "Editing a credential file is seen on the next all()" — PINNED for Codex (`editing a credential file is seen...`, asserts `openai:org-second`), for Antigravity (`editing Antigravity credential files...`), and for snapshot (`snapshot with refresh uses current credentials after a file edit`, asserts request header `org-second`). Reversal (sameStat forced true): all three fail (`Expected: "openai:org-second" Received: "openai:org-first"`, header `org-second` vs `org-first`, Antigravity `Expected: true Received: false`).

#### What (5 bullets) — all done

- Bounded keeping: default 5m (`Duration.minutes(5)`, Credentials.ts:245), enforced in isValid (297). TTL pin: Credentials.test.ts TestClock test (reuse within 100ms, rediscover after 200ms); TTL-check neutered reversal fails `Expected: 2 Received: 1`.
- Drop on 401/403: every readLiveSource branch taps `auth-expired` to drop (e.g. 986-988); source mappings unchanged from review#1.
- File-stat reuse: codex/pi/muse/cursor/opencode/claude-file plus Antigravity both real files (793-796); Antigravity reads reuse cached discovery via readAntigravityCli/Endpoint (1405-1414).
- Missing login remembered: pinned by `a source that found no credential is remembered for the bound` (zero new security spawns on second all()).
- Never prompt: downgrade test (`dropping allowKeychain stops reusing the Keychain credential`) pins true→false rediscovery serving the stale snapshot with no new requests; upgrade-only reversal fails the stale assertion. allowsKeychain stored per-leg (480) and checked both directions (288-295).

#### review#1 findings — status

F1 fixed (both Antigravity paths tracked, edit test bites). F2 fixed (cached discovery reuse). F3/F4 fixed (readLiveSource validates via isValid 950-973, deletes on invalid, every miss branch cache.set's; snapshot test bites). F5 fixed (allowKeychain stored + validated; reuse-with-flag test passes). F6 fixed in code (MUSE_AUTH_PATH resolved in diagnose 638-645 and read 1217-1225). F7 fixed in code (opencodeEnv stored/compared in both paths 849-863, 959-972). F8 fixed + pinned. F9 fixed (README reworded; `rg "always uses current credentials"` → zero hits; remaining `re-discovers` hits are dated todo/done history or still-true plan/test names, search proven against known hits). F10 fixed (colocated Credentials.test.ts + TTL pin). F11 fixed (readCursorWith gone from sources/index.ts; only direct-module users remain). F12 left as-is per implementer's reason; both derivations flow from the same ConfigProvider env, no drift observed.

#### Notes (not blocking)

- Opencode env-change invalidation and MUSE_AUTH_PATH-custom tracking are fixed in code but have no dedicated multi-call tests (only the code paths' symmetry with pinned file-stat tests covers them).
- `isValid` TTL `==` boundary and upgrade-direction (false→true) multi-call transition are unpinned; single-call coverage exists.
- Nit: claude-code's stored allowKeychain field is unobservable (its discovery ignores the flag; the documented reuse test passes with or without the field) and the `cached.opencodeEnv === undefined` fallback branch is unreachable (all opencode sets store env). Harmless.
- Class checks: sameStat covers all four Option combos; creation/deletion share the symmetric `return false`; same-size-different-mtime invalidates (safe direction; granularity flaky by design, deliberately not probed). sourceKey is an exhaustive 7-tag switch, typechecked. Stat is taken before discovery in every getter (safe-direction staleness). Cache is in-memory only. Real `/usr/bin/security` deliberately not probed (live secrets); counting-spawner tests cover the invocation shape.
- Cost: 8 reuse tests pass in 765ms; committed assertions pin 1 spawn/source across 2 calls (3 total vs ~6 uncached for 2 calls, ~15 for 5). No wall-time test; spawn counts are the pinned proxy per the task's profile framing.
- Verification: `bun test src/usage/Usage.test.ts src/usage/Credentials.test.ts` → 36 pass; boundaries → 7 pass; 7 source suites → 180 pass; `bun run lint` exit 0 (oxfmt clean on 88 files, oxlint silent exit 0 — N=0 warnings/errors vs base M=0); `bun run typecheck` clean. Full `bun run check` left to the check stage. Task comments: none (`todo show 34` → `"comments":[]`).

#### Scores

correctness=5 (every Done-when case pinned with a biting reversal; every What bullet done), scope=5 (exactly the task; F11/F12 handled as directed), tests=4 (all named cases pinned; code-fixed opencode-env/MUSE_AUTH_PATH edges and two boundary transitions unpinned), quality=4 (idiomatic, lint/typecheck clean, docs updated; Credentials.ts is 1537 lines with one colocated test file and two harmless-dead branches). Overall 4.

Branch: nzila/01M456T3A8AMSVHVAVCWDTYQQ1

nzila run 01M456T3A8AMSVHVAVCWDTYQQ1
