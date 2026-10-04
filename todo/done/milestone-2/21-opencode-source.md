---
title: OpenCode source
tags: [source, opencode]
depends_on: [15, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New Go quota reader plus provider-login routing; read-only with Schema decode at the edge.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T14:58:46Z
outcome: completed
---
Read the OpenCode Go quota and route OpenCode provider logins ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 15).

## What to build

- Go: discovery from `OPENCODE_GO_API_KEY` then the auth file; `GET https://opencode.ai/zen/go/v1/usage` with the Bearer key. Percent yields `usedRatio`; `403 EntitlementError` maps to `Unknown{unsupported-plan}`.
- Provider logins: read the store like pi, route `anthropic` and `openai-codex` entries through the existing endpoint fetchers, list the rest as unsupported. No local request-count estimation.
- Tests behind fake HTTP and file-system layers using the spike fixtures; no test touches the network.

## Done when

A Go subscription reads its three dollar windows, a shared Anthropic login merges with its pi row, and `bun run check` passes.

## Comments

### @lemol at 2026-10-04 15:00:47 +00:00

Control review of 21 (loop 01M42NZEFYKZDXW494X9C662NS, landed 193488b): approved, no new tasks filed.

Walked 6160e1f..9ad8bb3 against the task: Go discovery env-then-file with Bearer fetch (opencode.ts discoverOpenCode/readOpenCodeGo), percent windows to usedRatio with missing-is-absent, 403 to unsupported-plan (any-403, fail-closed; spec notes EntitlementError unprobed), provider routing anthropic+openai through existing fetchers with the rest in unsupported, no request-count estimation, no store writes or token refresh (rg for writeFile/refresh: no matches), fixtures scrubbed (REDACTED placeholders), tests on fake HTTP/files colocated with fakes in testing.ts. The openai-codex/dollar wording in the pre-spike task text was superseded by spike 15 §0.4 (store key is openai with metadata.accountID; endpoint carries no dollars); architecture.md and milestone-2.md were updated deliberately. Stale "Task 21 grows" draft gone from code (only this history file quotes it); no discoverOpenCode/readOpenCode callers in src/usage or src/cli (task 22 scope, confirmed). review#1-3 findings all hold fixed, including Finite>=0 percent rejection.

Fresh evidence on landed main: bun run check => 340 pass / 0 fail (20 files); rg secret-pattern scan of opencode.ts and both fixtures => no matches; todo check => no problems.

Dispositioned without filing (review#3 agreed, no change requested): live 403 body / real 429 headers unobserved (no key to probe — cannot do better), any-403 mapping (harmless fail-closed direction), http-date 429 path handled but only numeric pinned. Filing any of these would displace milestone-blocking work for no gain.

Next: 22 (usage wiring, all five deps done) and 26 (muse follow-ups; all four refs re-verified exact on landed main: README header lists, README stray <, muse.ts:31 draft comment, muse.ts:150 unimported export). Disjoint file sets (src/usage+cli vs src/sources/muse.ts+README header).

### @nzila at 2026-10-04 14:58:46 +00:00

Done: Resolved catch-up rebase conflict in `src/sources/README.md` onto 6160e1f (`main`).

#### Conflict Resolution
- Replayed `git rebase 6160e1fd180318c05439ba099d892871ff56d664` which conflicted in `src/sources/README.md`.
- Both sides' documentation survived:
  - Base `main` additions: `discoverAntigravity`, `resolveAntigravity`, and `readAntigravity` documentation.
  - Branch additions: `discoverOpenCode`, `readOpenCodeGo`, provider routing (`readOpenCodeAnthropic`, `readOpenCodeOpenAI`), and `readOpenCode` documentation including the env Go key behavior and empty `OPENCODE_AUTH_CONTENT` handling.
- Rebase completed cleanly; `git status` confirms no rebase in progress and working tree clean.

#### Value Search & Verification
- Value search: `git grep -n -E "OpenCodeGoUsage|OpenCodeAuthStore|OPENCODE_GO_API_KEY|opencode-go|discoverOpenCode" src/ test/`
  Matches confined to `src/sources/README.md`, `src/sources/index.ts`, `src/sources/opencode.ts`, `src/sources/opencode.test.ts`, and `src/sources/testing/` fixtures.
- Static checks (separate commands, each to completion):
  - `bun run lint`: exit code 0 (checked 84 files, no diagnostics)
  - `bun run typecheck`: exit code 0 (`tsc -p tsconfig.json`)
- Focused tests:
  - `bun test src/sources/opencode.test.ts test/boundaries.test.ts`: 37 pass, 0 fail (114 expectations)
  - `bun test src/sources/antigravity.test.ts`: 13 pass, 0 fail (41 expectations)
- Full gate `bun run check` intentionally left for the system check stage.

Review: approved (5/5)
review#3 of 6160e1f..d0a16dc (7 files, whole diff from base; checkout clean, `git diff --check` clean, no branch writes). Earlier findings all hold fixed, nothing new.

Earlier rounds: review#1's four findings stay fixed — env-key survival tests pass (`an env Go key survives an unreadable store / a corrupt store / a malformed provider login`, opencode.test.ts:197-244), architecture/spec say account-level percent windows (architecture.md:132-135, milestone-2.md:166-169), the stale `Task 21 grows this` draft is gone (`rg 'Task 21 grows' .` returns nothing; the same rg finds it at line 6 in `git show 6160e1f:src/sources/opencode.ts`, proving the search works), and empty AUTH_CONTENT is documented plus regression-tested (README.md:135, opencode.test.ts:246-256). review#2's Important finding (invalid numeric percents accepted) is fixed: `OpenCodeGoWindow.percent` is now `Schema.Finite.check(isGreaterThanOrEqualTo(0))` (opencode.ts:43). Class probe re-ran: `-1` REJECTED, `1e400` REJECTED, `"lots"`/`null` REJECTED, `0`->0, `31`->0.31, `150`->1 (capped). No new finding sits in code an earlier round already read.

What-to-build walk: (1) Go discovery env-then-file plus Bearer GET — done (`discoverOpenCode` opencode.ts:177-338, `readOpenCodeGo` opencode.ts:340-473; pins `prefers the env key, then opencode-go, then opencode`, `the env key is the bearer value`, `reads the three percent windows with one bearer GET`). (2) Provider routing — done (`readOpenCodeAnthropic`/`readOpenCodeOpenAI`/unsupported scan opencode.ts:325-335,475-503; pins `routes openai and anthropic oauth, and lists openai-codex`, `an openai oauth login is read through the ChatGPT endpoint`). The task's `openai-codex` key and dollar amounts are pushed back per spike §0.4/spec §0 (store key is `openai` with `metadata.accountID`; endpoint carries no dollars) — documented in spec:137-155 and README.md:135, not omitted. (3) Fake HTTP/files tests on spike fixtures, no network — done (harness opencode.test.ts:80-109; fixtures `testing/opencode-{auth,go-usage}.json`; no live calls). No local request-count code in the diff. Done-when: three windows read (0/.31/.26 from fixture 0/31/26, opencode.test.ts:320-343), shared Anthropic login merges with pi row (`a shared Anthropic oauth login merges with its pi row`, asserts one `anthropic:organization-placeholder` with pi+opencode sources), check gate left to the check stage (check#4: 340 pass). Task comments: `todo show 21 --json` returns `comments: []` — nothing to walk. Usage/CLI wiring has no `discoverOpenCode`/`readOpenCode` caller (`rg` in src/usage src/cli: no matches, exit 1) — intentionally task 22; the `opencode` case in `fallbackAccountId` (Usage.ts:117) is pre-existing task-16 domain work.

Test-integrity evidence: URL reversal in a scratch copy outside the worktree (code line 349 only, comment untouched) makes exactly one test fail — `reads the three percent windows with one bearer GET`, 32 pass/1 fail — then scratch deleted; the bearer and ratio assertions are live. New invalid-percent tests fail with the fix stashed per review-fix#1 and pass with it (399-418). `a window without percent is absent` rules out missing-is-zero; `Go failure` table pins 401/403/429-reasons; `an unparseable resetsAt is shape-changed` rejects bad dates. No property generator in the diff; hand-built classes only. Secrets: `rg` for LEAK-ME/env-go-key/oc-claude/oc-oai/drop-me in opencode.ts: no matches; tests assert non-containment of secrets in discovery/snapshot JSON. Colocated: opencode.test.ts beside opencode.ts, fakes in testing.ts; boundaries suite passes (same-module `./anthropic`/`./openai` imports are allowed — violations() returns [] when targetModule === module).

Scale (measured, not quoted): decode+unsupported-scan of N-entry stores gives 100/3,091B -> 4.5ms, 10,000/328,891B -> 35.4ms, 100,000/3,388,891B -> 112.0ms — linear, one scan, no per-entry HTTP. Reads: one auth.json read per discovery, one Bearer GET per Go read, no internal retry (429 surfaces `rate-limited`+retryAfter for task-22 backoff; 15s timeout maps `unreachable`); rotation between calls is rediscovered, no refresh/store writes. Live 403 body and real 429 headers remain unobserved (spec calls 403 unprobed) — open question noted, not an approval basis. 403 maps to `unsupported-plan` for any 403 body, slightly broader than the spec's EntitlementError-only sentence; harmless fail-closed direction, no change requested. 429 http-date/invalid retry-after paths are handled in code but only numeric `30` is test-pinned; same verdict.

Verification run here: `bun test src/sources/opencode.test.ts test/boundaries.test.ts` => 40 pass/0 fail (opencode file alone 33/0); `bun run lint` => `Checked 84 files, No fixes applied`, 0 warnings (83-file base was 0; the increment is main-side files from the rebase, this diff's files are clean); `bun run typecheck` => exit 0. Full `bun run check` left to the check stage per instructions.

Branch: nzila/01M42S934ANJNRF3Y0DYFX3XJR

nzila run 01M42S934ANJNRF3Y0DYFX3XJR
