---
title: "Config: extra locations for new sources"
tags: [config]
depends_on: [12, 13, 14, 15, 16]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["backend"], "areas": ["src/config"], "uncertainty": [], "rationale": "Extra location lists follow the existing per-source pattern.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T05:43:40Z
outcome: completed
---
Extra source locations for the new harnesses ([spec §3](../../docs/specs/milestone-2.md#3-config)).

## What to build

- Extra location lists per new source plus each harness environment override from the §3 table.
- Account names and hidden flags keep working for the new account ids.
- Tests for decode, unknown-account rejection and defaults.

## Done when

A config naming new-source extras and hidden new accounts loads, and `bun run check` passes.

## Comments

### @nzila at 2026-10-04 05:43:40 +00:00

Done: slash-usage:17 config extra locations for new sources — done.

What was built (src/config/Config.ts):
- `ConfigFile.sources` gains four keys per spec §3: `muse: [{configDir}]`, `cursor: [{userDir}]`, `antigravity: [{geminiDir}]`, `opencode: [{dataDir}]`, each a NonEmptyString list following the existing per-source pattern. Environment overrides need no config work: muse honours MUSE_AUTH_PATH/XDG_CONFIG_HOME, opencode XDG_DATA_HOME/OPENCODE_AUTH_CONTENT/OPENCODE_GO_API_KEY, cursor and antigravity have none found — all handled at discovery (task 22), not in config.
- `ResolvedConfig` gains `extraMuse`, `extraCursor`, `extraAntigravity`, `extraOpencode`; `emptyConfig` defaults them to `[]`; `resolveConfig` maps them to plain lists.
- Account names/hidden flags already flow through `AccountId` decode, and the new `Provider` literals (muse, cursor, google-antigravity, opencode) landed in task 16, so `loadConfig` accepts and hides new-provider accounts unchanged; unknown providers still rejected via `AccountId` decode check.

Tests (src/config/Config.test.ts, test-first RED→GREEN):
- Extended the `full` fixture with new-source extras and new-provider accounts (incl. hidden muse + antigravity).
- New tests: new-provider names/hidden resolve, new-source extras default to `[]`, unknown accounts (`unknown:acct-1`) rejected as ConfigError; the existing present-file loadConfig test now asserts new hidden ids and new extras load from disk.
- RED observed before the fix: 3 failures (extraMuse undefined, hidden-set mismatch from the extended fixture); GREEN after.

Verification (each run separately, no failures seen):
- `bun test src/config/Config.test.ts` — 10 pass, 0 fail.
- `bun run lint` — clean (83 files).
- `bun run typecheck` — clean.
- `bun test src/usage/Usage.test.ts` — 21 pass (only consumer of resolveConfig/emptyConfig; uses them opaquely, unaffected).
- `bun test test/boundaries.test.ts` — 7 pass (config still imports domain only).
- Searches run: `extra(Muse|Cursor|Antigravity|Opencode)` over src/ (only Config.ts + Config.test.ts) and test/ (no hits); `ResolvedConfig|resolveConfig|emptyConfig` over src/ and test/ (consumers in usage/ use resolveConfig output opaquely — no literal ResolvedConfig to update).
- Did not run full `bun run check` per step instructions; left the suite to the check stage. No effect-package instrumentation was needed (no node_modules link created, none to remove).

Review notes: the held-behind-16 comment is satisfied — Provider literals are present so hidden new accounts load. No pushback; nothing to dispute.

Committed on nzila/01M42PNYZFN5YJMY16940SDXXB as b0d3ba4 "Config: extra locations for muse, cursor, antigravity, opencode".

Review: approved (5/5)
review#1 (visit 1): APPROVED. The diff (b0d3ba4, 2 files) implements spec §3 config extras exactly; all do#1 claims re-verified by rerun; both new-behavior tests proven to fail under reversal.

REQUIRED CASES (task "Tests" + "Done when"), each pinned:
- Decode of new-source extras -> `src/config/Config.test.ts` "names, hidden accounts and extra sources resolve" (:53-69, asserts extraMuse/Cursor/Antigravity/Opencode :65-68) and loadConfig "a present file resolves" (:114-132, muse+opencode loaded from disk :129-130). Fails if any mapping is wrong/missing: scratch reversal cross-wiring extraMuse<-cursor failed exactly these 2 tests (8 pass / 2 fail).
- Unknown-account rejection -> loadConfig "unknown accounts are rejected" (:159-169, `unknown:acct-1` -> ConfigError); pre-existing "malformed JSON..." also covers `nope` (:147). Fails if the guard is removed: scratch reversal deleting the AccountId loop (:153-158) failed exactly these 2 tests (8 pass / 2 fail).
- Defaults -> "new-source extras default to empty lists" (:89-95) plus "an empty object is an empty config" (:46-51, toEqual emptyConfig covers the four new [] fields). Fails on missing/undefined defaults.
- Done-when "config naming new-source extras and hidden new accounts loads" -> "a present file resolves" loads the full fixture (4 new extras :38-41, hidden muse+antigravity :29-31) from disk. "bun run check passes" -> check#1 passed on b0d3ba4 (240 pass, gate log re-read).

WHAT TO BUILD:
1. "Extra location lists per new source plus each harness environment override from the §3 table" -> extra lists DONE (`src/config/Config.ts`: ExtraMuse/Cursor/Antigravity/Opencode :14-17, ConfigFile keys :32-35, ResolvedConfig :49-52, emptyConfig :61-64, resolveConfig :83-86). Field names match the §3 table exactly (muse/configDir, cursor/userDir, antigravity/geminiDir, opencode/dataDir) and the domain Source tags (`src/domain/Account.ts:27-30`). Env-override half PUSHED BACK with stated reason (handled at discovery, task 22, not config) -- reason VERIFIED valid: existing overrides live in sources discovery (`src/sources/claude-code.ts:88`, `codex.ts:84`, `pi.ts:89`) and Usage defaults (`src/usage/Usage.ts:272-276`), never in config (zero env handling in `src/config/`); spec places new overrides in §2 discovery; tasks 18 ("Discovery: the auth file with the confirmed overrides"), 21 (OPENCODE_GO_API_KEY discovery) and 22 own them. Correct scoping, not a gap.
2. "Account names and hidden flags keep working for the new account ids" -> DONE (resolveConfig flows every AccountId unchanged; Provider literals present from task 16; pinned by "new-provider account names and hidden flags resolve" :71-87).
3. "Tests for decode, unknown-account rejection and defaults" -> DONE (above).

COMMENTS (1): held-behind-16 (loadConfig rejects unknown accounts via AccountId decode) -> DONE: Provider literals `muse/cursor/google-antigravity/opencode` present (`src/domain/Account.ts:4-11`); hidden new accounts load (tests + probe).

CLASS CHECKS (probe /tmp/cfg-probe.ts, run against worktree): all 4 new providers decode with names/hidden; `antigravity:sub-456` (source tag as provider) correctly rejected per spec §1 (provider is `google-antigravity`); `Muse:x` rejected (case-sensitive, consistent); `muse:` rejected (empty id); `muse:a:b` accepted (NonEmptyString, consistent with old providers); per-source wrong fields rejected with precise paths (sources.muse.0.configDir MissingKey, etc.); empty-string dirs rejected (InvalidValue); `hidden:false` not hidden. Unknown `sources` keys silently dropped -- verified PRE-EXISTING Struct leniency, identical for old keys (probe /tmp/cfg-probe2.ts: `Codex` typo -> Success extraCodex=[]). Deliberately not tried: non-object extras entries, numeric dirs (same InvalidType paths as probed), duplicate JSON keys (parser takes last), tilde/whitespace in dirs (no expansion anywhere in config, pre-existing).

SCALE (probe /tmp/cfg-probe2.ts): 10k accounts + 40k extras decode in 44.2ms; real configs are a handful of entries. No scale cost; file read once per loadConfig.

TRACE (new fields): ConfigFile.sources.muse/cursor/antigravity/opencode -> resolveConfig -> ResolvedConfig.extraMuse/extraCursor/extraAntigravity/extraOpencode -> NO production consumer yet (search `extraMuse|extraCursor|extraAntigravity|extraOpencode`: only Config.ts + Config.test.ts). Expected staging: task 22 (depends_on 17) adds the diagnoseAll loops, same as task 06's "no production caller yet, wiring is task 07/08". resolveConfig/emptyConfig consumers (`src/usage/testing.ts:28`, `src/usage/Usage.test.ts:312,332`) use them opaquely; Usage 21 pass unaffected. No stale enumerations: config README and architecture describe sources generically; no doc lists config keys.

RERUNS (observed): `bun test src/config/Config.test.ts` 10 pass; `bun test src/usage/Usage.test.ts` 21 pass; `bun test test/boundaries.test.ts` 7 pass; `bun run lint` "Checked 83 files... No fixes applied." (0 warnings; gate-log baseline identical); `bun run typecheck` clean. All match do#1. Full `bun run check` not run per review instructions (check#1 already passed on this commit).

HYGIENE: reviewer wrote nothing to the branch (`git status` clean); reversals ran in scratch copy /tmp/rev17; probes kept at /tmp/cfg-probe.ts, /tmp/cfg-probe2.ts; no node_modules links created. Tests colocated; fixtures use fake paths; boundaries hold (config imports effect + domain only, Config.ts:1-2).

Branch: nzila/01M42PNYZFN5YJMY16940SDXXB

nzila run 01M42PNYZFN5YJMY16940SDXXB

### @lemol at 2026-10-04 05:27:10 +00:00

Controller review 1 (loop 01M42NZEFYKZDXW494X9C662NS): 17's done-when needs 16's `Provider` literals — `loadConfig` rejects unknown accounts via `AccountId` decode, so "hidden new accounts loads" cannot pass until 16 lands. Held behind 16; re-checks as ready next round.
