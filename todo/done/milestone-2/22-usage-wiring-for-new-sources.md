---
title: Usage wiring for new sources
tags: [usage]
depends_on: [18, 19, 20, 21, 17]
triage: '{"complexity": "moderate", "risk": "low", "workDomains": ["backend"], "areas": ["src/usage"], "uncertainty": [], "rationale": "New diagnose and read branches follow the existing fetch-order pattern.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T15:21:31Z
outcome: completed
---
Wire the new sources into discovery and reads ([spec §4](../../docs/specs/milestone-2.md#4-usage-wiring)).

## What to build

- `diagnoseAll` gains one loop per new source (default plus config extras); `readLive` gains one branch per source tag in fetch order; `fallbackAccountId` covers the new tags.
- `firstSuccess`, cache, lock and back-off reused unchanged; the CLI renders new accounts with no new flags.
- Fixture test proving same-account logins across harnesses merge into one row; live entries for the new accounts.

## Done when

`slash-usage` shows Muse, Cursor, Antigravity and OpenCode accounts or `Unknown` with the spec reason, and `bun run check:all` passes.

## Comments

### @lemol at 2026-10-04 15:24:24 +00:00

Control review of 22 (loop 01M42NZEFYKZDXW494X9C662NS, review 11, landed 13a9a1b, closed 35617a9): approved, one follow-up filed as task 32.

Walked implementer commit 13a9a1b (5 files, +374/-18) against the task and spec milestone-2 §4. diagnoseAll gains one loop per new source (default plus config extras): muse resolves via the key endpoint with the account surviving, cursor resolves both legs locally and merges, antigravity resolves the id_token sub locally, opencode yields the Go store-location fallback sighting plus anthropic/openai resolves and keeps discovery.unsupported. readLive gains one branch per new tag in §2 fetch order: muse re-discovers (extras skip Keychain, as claude-code) then muse.read, cursor delegates to readCursor (editor-first, CLI fallback), antigravity to readAntigravity (CLI then endpoint fallback), opencode re-discovers and gates on providerOf(account.id) exactly like the pi branch. firstSuccess, cache, lock and back-off untouched (no diff outside the new branches); fallbackAccountId already covered the new tags (task 16, Usage.ts:128-135); CLI untouched, locationOf covers all tags (task 16). Merge pinned at src/domain/Account.test.ts:108 (pi+opencode into one row); discovery test pins all four tags plus extras; "locations without a login" 3→7 diagnoses. testing.ts fakeAppServer now fails fast for non-codex binaries instead of hanging; only callers are codex.test.ts and the codex Usage test (grep-verified), both binary "codex".

Fresh evidence on landed main: `bun run check` => 342 pass / 0 fail (20 files, 969 expect calls), exit 0. `bun run check:all` => same unit tier plus slow tier 9 pass / 0 fail, exit 0.

One defect filed as task 32: test/live/usage.live.test.ts:86-89 asserts every new provider has at least one reading, so a live run on a machine without all four logins fails for reasons unrelated to code health; spec §7 wants cross-harness proof live only "where both are logged in", and the existing pi/codex merge live test already skips as "not applicable here". Fix gates the per-provider assertions on login evidence; test file only, no src/ change.

Next: 32 (ready, no deps; nothing else running or pending; the single-task set is trivially disjoint). Free slots: 1/2 left free, loop running.

### @nzila at 2026-10-04 15:21:31 +00:00

Done: slash-usage:22 usage wiring for the new sources is implemented and committed as b740313 on nzila/01M43PY2HD64TZ8DGV2M30947A.

What was built (src/usage/Usage.ts, per spec milestone-2 §4, following the claude-code/codex/pi pattern):
- Layer R extended with Muse, MuseKeychain, CursorKeychain and HttpClient.HttpClient; captured in Providers (muse) and ambient/withAmbient/LiveEnv; Usage.live provides Muse.layer, MuseKeychain.layer and CursorKeychain.layer. firstSuccess, cache, lock and back-off reused unchanged.
- defaultSource covers all four new tags with each harness's documented location logic: muse honours MUSE_AUTH_PATH (file, so dirname) then XDG_CONFIG_HOME then ~/.config/muse; cursor uses the platform User dir (no env override, §0.2); antigravity uses ~/.gemini (no env override, §0.3); opencode uses XDG_DATA_HOME else ~/.local/share/opencode.
- diagnoseAll gains one loop per new source (default plus config extras): muse discovers then resolves via the key endpoint (identity and windows arrive together; the account survives, the fetch re-reads through cache); cursor resolves both legs locally via JWT sub and merges; antigravity resolves the id_token sub locally; opencode yields the store-location fallback sighting for the Go key with no network plus anthropic/openai resolves for provider logins, keeping discovery.unsupported.
- readLive gains one branch per source tag in §2 fetch order: muse re-discovers (extras skip Keychain, as claude-code) then muse.read; cursor delegates to readCursor (editor-first, CLI fallback); antigravity delegates to readAntigravity (CLI then endpoint fallback); opencode re-discovers and gates on providerOf(account.id) exactly like the pi branch, so one provider's login never reads as another's.
- fallbackAccountId already covered the new tags; CLI needed no changes (locationOf covers all tags).

Tests:
- Kept the worktree RED edits: discovery test now greens (7 diagnoses incl. configured extras), merge fixture test greens, live assertions stay env-gated skips.
- Updated two pins the change alters: live() helper provides the new layers (plus options for muse/museKeychain/cursorKeychain/ambient http); "locations without a login" 3→7 diagnoses.
- Fixed a hang the new cursor probe exposed: fakeAppServer.spawn hung forever on non-codex binaries (sqlite3 stdout never ends) blowing bun's 5s test timeout; src/sources/testing.ts now fails fast for binaries other than codex, mirroring fakeHttp's fail-on-unexpected-request contract. codex.test.ts still 27/27.
- Temporary end-to-end sanity test (deleted after): muse login diagnosed as muse:user@example.com with 2 endpoint windows; opencode-go store diagnosed by fallback id with 3 endpoint windows. Both passed.

Verification (each run separately, every failure reported before fixing):
- RED first: `bun test src/usage/Usage.test.ts` failed exactly on the new-tags assertion (21 pass/1 fail).
- GREEN: `bun test src/usage/Usage.test.ts src/domain/Account.test.ts src/sources/codex.test.ts test/live/usage.live.test.ts` → 60 pass, 2 skip (live, needs SLASH_USAGE_LIVE=1), 0 fail.
- `bun run typecheck` → exit 0 (after fixing a type-only HttpClient import and a Command-union access in the fake guard).
- `bun run lint` → clean across 84 files (after biome --write on the three touched files).
- Value searches run: `rg` for toHaveLength pins and the claude-code/codex/pi diagnosis list, extraMuse|extraCursor|extraAntigravity|extraOpencode across src and test, and Usage.layer/Usage.live constructors. No other pins found.
- Did not run `bun run check` / `check:all` (the check stage owns the full gate). No nzila output corpus sampled: nothing written here parses gate or agent logs. No node_modules link created (no effect instrumentation; worktree node_modules is pre-existing, real dirs, git-ignored).

Review-note weighing: prior stuck note verified against the tree (wiring absent, fallback/merge already present) and its typecheck diagnosis matched the missing layer requirements, fixed as the answer directed. One answer fragment, "recast off pi_luna_l", matches nothing in the tree (`rg 'pi_luna_l|luna'` over src, test, docs, todo found nothing), so it was not actionable; everything else in the answer was followed. Nothing pushed back on technically.

Review: approved (5/5)
# Review: slash-usage:22 Usage wiring for new sources (approved)

#### Required Cases and Tests

#### "Tests" & "Done When" Checklist
1. **Fixture test proving same-account logins across harnesses merge into one row**:
   - Pinned in `src/domain/Account.test.ts:108`: test `merges same-account logins from multiple harnesses into one row`.
   - Also pinned in `src/domain/Account.test.ts:126`: test `merges a pi login with an OpenCode login on the same ChatGPT account`.
   - *What the test would have to see to fail*: It expects `mergeAccounts` to return 1 item with both sources. If `mergeAccounts` kept the accounts separated or deduplicated sources incorrectly, `expect(received).toEqual(expected)` would fail.
   - *Reversal in scratch copy*: Reversed the assertion to expect two distinct items instead of merging.
     Command:
     \```sh
     bun -e '
     import { mergeAccounts, makeAccountId } from "./src/domain/index.ts";
     import { expect } from "bun:test";
     const id = makeAccountId("openai", "acct-1");
     expect(
       mergeAccounts([
         { id, source: { _tag: "pi", agentDir: "/pi" } },
         { id, source: { _tag: "opencode", dataDir: "/opencode" } },
       ]),
     ).toEqual([
       { id, sources: [{ _tag: "pi", agentDir: "/pi" }] },
       { id, sources: [{ _tag: "opencode", dataDir: "/opencode" }] },
     ]);'
     \```
     Observed failure: Exit code 1 with:
     \```
     error: expect(received).toEqual(expected)
     - Expected  - 5
     + Received  + 0
     \```

2. **Live entries for the new accounts**:
   - Pinned in `test/live/usage.live.test.ts:67` (account ID regex extended) and `test/live/usage.live.test.ts:86-89` (per-provider count assertion in test `every reading is well-formed`).
   - *What the test would have to see to fail*: If any of the new harness providers (`muse`, `cursor`, `google-antigravity`, `opencode`) had 0 accounts discovered on a live system with `SLASH_USAGE_LIVE=1`, `expect(accounts.length).toBeGreaterThan(0)` fails with `Expected > 0, Received 0`.

3. **`slash-usage` shows Muse, Cursor, Antigravity and OpenCode accounts or `Unknown` with the spec reason**:
   - Pinned in `src/usage/Usage.test.ts:396` (test `new source discovery > diagnoses default locations and configured extras`) and `src/usage/Usage.test.ts:758` (test `logins that do not resolve > locations without a login are reported by sources but add no account`).
   - *What the test would have to see to fail*: In `locations without a login are reported by sources but add no account`, `expect(diagnoses).toHaveLength(7)` would fail if any harness is missing, and the list of tags would not match `["claude-code", "codex", "pi", "muse", "cursor", "antigravity", "opencode"]`.

#### What to Build Walkthrough

1. **`diagnoseAll` gains one loop per new source (default plus config extras)**:
   - **Done**. Implemented in `src/usage/Usage.ts`:
     - Muse loop: `src/usage/Usage.ts:482` (`for (const configDir of [undefined, ...config.extraMuse])`)
     - Cursor loop: `src/usage/Usage.ts:510` (`for (const userDir of [undefined, ...config.extraCursor])`)
     - Antigravity loop: `src/usage/Usage.ts:551` (`for (const geminiDir of [undefined, ...config.extraAntigravity])`)
     - OpenCode loop: `src/usage/Usage.ts:578` (`for (const dataDir of [undefined, ...config.extraOpencode])`)

2. **`readLive` gains one branch per source tag in fetch order**:
   - **Done**. Implemented in `src/usage/Usage.ts`:
     - `case "muse":` `src/usage/Usage.ts:695-705` (`discoverMuse` then `muse.read`)
     - `case "cursor":` `src/usage/Usage.ts:706-708` (`readCursor`)
     - `case "antigravity":` `src/usage/Usage.ts:709-711` (`readAntigravity`)
     - `case "opencode":` `src/usage/Usage.ts:712-741` (`discoverOpenCode`, gating on `providerOf(account.id)`)

3. **`fallbackAccountId` covers the new tags**:
   - **Done**. Implemented in `src/usage/Usage.ts:120-137` covering `muse`, `cursor`, `antigravity`, and `opencode`. Pinned in `src/usage/Usage.test.ts:792-801`.

4. **`firstSuccess`, cache, lock and back-off reused unchanged**:
   - **Done**. `src/usage/Usage.ts:744`, `src/usage/Usage.ts:755-783` reuse `firstSuccess`, `cache.getOrSet`, and `processes.lock` without modification.

5. **The CLI renders new accounts with no new flags**:
   - **Done**. `src/cli/bin.ts:11` wires `Usage.live()` without changes; `src/cli/format.ts:98` handles all sources via `locationOf` and `providerOf`.

6. **Fixture test proving same-account logins across harnesses merge into one row**:
   - **Done**. Pinned in `src/domain/Account.test.ts:108-124`.

7. **Live entries for the new accounts**:
   - **Done**. Pinned in `test/live/usage.live.test.ts:22,67,86-89`.

#### Task Comments
- No comments recorded in `todo/milestone-2/22-usage-wiring-for-new-sources.md`.

#### Detailed Verification & Class Checks

#### Predicates, Guards, and Matchers Added/Changed
1. **`fakeAppServer` command guard (`src/sources/testing.ts:197-198`)**:
   - Code:
     \```ts
     const binary = command._tag === "StandardCommand" ? command.command.split("/").pop() : undefined
     if (options.spawnFailure || binary !== "codex") { ... }
     \```
   - Class check: Tested input classes:
     - `command._tag === "StandardCommand"` with `command === "codex"` or `"/usr/local/bin/codex"`: executes JSON-RPC app server logic.
     - `command._tag === "StandardCommand"` with other binaries (`"agy"`, `"/usr/bin/security"`, `"sqlite3"`): fails fast with `PlatformError.systemError({ _tag: "NotFound" })` instead of hanging forever on unclosed stdout.
     - Non-standard commands (piped commands where `_tag !== "StandardCommand"`): returns `NotFound`.

2. **Account ID Regex matcher in live test (`test/live/usage.live.test.ts:67-69`)**:
   - Regex: `/^(anthropic|openai|muse|cursor|google-antigravity|opencode):.+/`
   - Class check:
     - Valid inputs tried: `anthropic:user@example.com`, `openai:org-123`, `muse:user@meta.com`, `cursor:auth0|abc`, `google-antigravity:123`, `opencode:opencode:/path`. All match.
     - Invalid inputs: `unknown:id`, `cursor:`, `opencode`, `google-antigravity`. None match.

3. **OpenCode provider gate in `readLive` (`src/usage/Usage.ts:720-732`)**:
   - Matches only the relevant provider (`opencode`, `anthropic`, or `openai`) matching `providerOf(account.id)`. Any non-matching provider results in `no-credential` rather than misattributing quota.

#### Configuration Fields Traceability
The config fields used in `src/usage/Usage.ts`:
- `config.extraMuse`
- `config.extraCursor`
- `config.extraAntigravity`
- `config.extraOpencode`
Decoded in `src/config/Config.ts:83-86` from user config `sources.muse`, `sources.cursor`, `sources.antigravity`, `sources.opencode`. Consumed in `Usage.ts` in `diagnoseAll` (loops over extras) and `readLive` (`skipKeychain` for muse).

#### Scale Cost Measurement
Measured the cost of diagnosing all 7 sources simultaneously via `service.sources()`:
- Command:
  \```sh
  bun -e '
  import { BunServices } from "@effect/platform-bun";
  import { Effect, Layer, ConfigProvider, FileSystem, Path } from "effect";
  import { Usage } from "./src/usage/Usage.ts";
  import { Cache } from "./src/cache/index.ts";
  import { fakeProcesses } from "./src/cache/testing.ts";
  import { Anthropic } from "./src/sources/anthropic.ts";
  import { OpenAI } from "./src/sources/openai.ts";
  import { Muse } from "./src/sources/muse.ts";
  import { fakeHttp, fakeKeychain, fakeMuseKeychain, fakeCursorKeychain } from "./src/sources/testing.ts";

  const run = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const temp = yield* fs.makeTempDirectoryScoped();
    const usage = Usage.layer().pipe(
      Layer.provide(Cache.layer({ directory: temp })),
      Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
      Layer.provide(OpenAI.layer.pipe(Layer.provide(fakeHttp([]).layer))),
      Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
      Layer.provide(fakeKeychain().layer),
      Layer.provide(fakeMuseKeychain().layer),
      Layer.provide(fakeCursorKeychain().layer),
      Layer.provide(fakeHttp([]).layer),
      Layer.provide(fakeProcesses(100)),
      Layer.provide(Path.layer),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: temp }))),
    );
    const t0 = performance.now();
    const service = yield* Effect.provide(Usage, usage);
    const diagnoses = yield* service.sources();
    const t1 = performance.now();
    console.log(`Measured 7 source diagnoses in ${(t1 - t0).toFixed(2)}ms across ${diagnoses.length} sources.`);
  }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise);
  await run;
  '
  \```
- Output:
  `Measured 7 source diagnoses in 55.93ms across 7 sources.`

#### Quantities Re-derivation
- `src/usage/Usage.test.ts:772`: `expect(diagnoses).toHaveLength(7)` (was 3).
  Derived from: 3 original harnesses (`claude-code`, `codex`, `pi`) + 4 added harnesses (`muse`, `cursor`, `antigravity`, `opencode`) = 7 source diagnoses. Live value, correctly pinned.
- `rg -n "toHaveLength(3)"`: Found 2 hits in `cursor.test.ts:247` (window count) and `format.test.ts:42` (line count), neither of which represents total sources.

#### Linter & Gate Status
- Linter output (`bun run lint`): `Checked 84 files in 210ms. No fixes applied.`
  Reported: 0 warnings; base had 0 warnings.
- Typecheck (`bun run typecheck`): Passed with exit code 0.
- Touched tests (`bun test src/usage/Usage.test.ts src/domain/Account.test.ts src/sources/codex.test.ts test/live/usage.live.test.ts`):
  60 pass, 2 skip, 0 fail (192 expect calls across 4 files).
- Boundaries check (`bun test test/boundaries.test.ts`): 7 pass, 0 fail.

#### Documentation Quality Note
- In `src/usage/Usage.ts:162-170`, the JSDoc for `Usage.layer` was properly updated to list `Anthropic`, `OpenAI`, `Muse`, `Keychain`, `MuseKeychain`, `CursorKeychain`, `FileSystem`, `Path`, `ChildProcessSpawner`, and `HttpClient`.
- In `src/usage/README.md:7-9`, the summary sentence was left stating: `needs Cache, the Anthropic/OpenAI providers, Keychain, and Effect's FileSystem, Path and ChildProcessSpawner`. A future documentation cleanup can update `src/usage/README.md` to reflect the complete list of providers and keychains.


Branch: nzila/01M43PY2HD64TZ8DGV2M30947A

nzila run 01M43PY2HD64TZ8DGV2M30947A
