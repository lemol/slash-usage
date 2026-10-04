---
title: Muse source
tags: [source, muse]
depends_on: [12, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New credential-touching reader against an undocumented endpoint; read-only with Schema decode at the edge.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T06:20:25Z
outcome: completed
---
Read Muse subscription windows through the key endpoint ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 12).

## What to build

- Discovery: the auth file with the confirmed overrides, then the Keychain item when the login keeps the token out of the file. Read-only, bounded prompt deadline, never the refresh token.
- Identity plus endpoint: resolve the stable user id, then `POST https://api.meta.ai/muse-code/key` with redirects refused and a 15 second bound. Map inactive or API-key logins to `Unknown{unsupported-plan}`.
- Tests behind fake HTTP, Keychain and file-system layers using the spike fixture; no test touches the network or the Keychain.

## Done when

A logged-in Muse account reads its rolling and weekly windows, an API-key login reads `Unknown{unsupported-plan}`, and `bun run check` passes.

## Comments

### @nzila at 2026-10-04 06:20:25 +00:00

Done: Resolved the land rebase onto 29c93b3c76f83e89404664b18e372344f4bf470a. Both conflicted files were additive across sides, so both intents survive:

- src/sources/index.ts: kept base's full Cursor export block alongside this run's Muse exports (discoverMuse, Muse/MuseCredential/MuseKeychain/MuseKeyResponse/MuseLogin/MuseOptions, plus Muse/readMuse from the second commit, which auto-merged).
- src/sources/testing.ts: kept both Keychain imports and both fakes (fakeCursorKeychain with its doc comment, fakeMuseKeychain); the fakeSecurity hang parameter merged cleanly.
- src/sources/README.md (second commit): kept base's Cursor discovery/reading paragraph plus this run's Muse paragraph.

Also fixed one stray `<` left on the CursorKeychain import line by the first resolution, amended into the top commit. No rebase in progress; tree clean on nzila/01M42PNZ857Y2JASP4KVAH5YVD (5faaa15 onto 29c93b3).

Verification (each run separately, no full gate): `bun run lint` clean, `bun run typecheck` clean, `bun test src/sources/ test/boundaries.test.ts` 188 pass / 0 fail. Harness-consumer search `grep -rln testing src test --include=*.test.ts` confirmed the sources tests cover the shared-harness change.

Review: approved (5/5)
# review#1: muse source (slash-usage:18) — approved

The diff (3399430, 4170140; plan e39697a) delivers the task: discovery from auth file + Keychain, identity + key-endpoint read with redirect refusal and a 15s bound, and 40 fake-layer tests. Two trivial nits below; no defect found. I did not edit the branch; probes ran in a /tmp scratch copy (since removed).

#### Done-when cases (each pinned)
1. Logged-in account reads rolling + weekly windows — `src/sources/muse.test.ts:340` "reads rolling and weekly windows from the recorded fixture". Fails unless the request is POST https://api.meta.ai/muse-code/key with `Bearer` + `x-api-version: 1.0.0` + body `{"onboard":false}`, the account is `muse:user@example.com` / plan `Recorded Tier`, and windows equal `[{5h,0.1,resets},{week,0.73,resets}]` with `via:endpoint`. Backed by the decode test (:41), "a missing weekly window stays absent" (:410), and "classifies the rolling window from its duration" (:432).
2. API-key login reads Unknown{unsupported-plan} — at source level as ReadError: file route (:160 "a non-oauth mechanism is an API-key login"), Keychain route (:192 "a Keychain item with only an API key"), end-to-end with zero HTTP requests (:418 "an API-key login makes no HTTP request"), plus inactive-subscription (:399) and the 403 row of "maps %j to %s" (:489). The Unknown{} rendering itself is Usage (task 22), explicitly out of scope in the plan; the reason value it will map is pinned.
3. `bun run check` passes — gate check#1 passed on 4170140 (279 tests). This session observed: `bun run lint` clean, `bun run typecheck` clean, muse 40/0, claude-code+boundaries 32/0. Full `check` not rerun per review instructions.

#### Reversal (scratch copy)
Flipped `src/sources/muse.ts:349` `{ redirect: "error" }` → `"follow"`: "refuses redirects" (`muse.test.ts:371`) fails (0 pass / 1 fail). The security property is genuinely pinned, not self-supplied.

#### What-to-build walk
1. Discovery — done: `discoverMuse` (`muse.ts:186-312`), `MuseKeychain` (`muse.ts:67-109`; read-only `security` args :82, 5s bound :97, darwin-only :78). `rg refresh src/sources/muse.ts` is empty: no refresh field, dropped by schema; "drops the refresh token" test (:98) pins it.
2. Identity + endpoint — done: identity `makeAccountId("muse", user_email)` (:475); POST :343-359 with redirect refusal (:349) + 3xx→unreachable (:361) + 15s bound (:353); inactive/API-key/403/no-windows → unsupported-plan (:244, :301, :373, :421, :462).
3. Fake-layer tests — done: only fakeHttp/fakeFiles/fakeMuseKeychain/fakeSecurity; spike fixture `testing/muse-key.json` imported (:31) and decoded (:41). Off-darwin the command test asserts zero spawns.

#### Task comments
The task file has no Comments section. The brief's Answers are human overlap acknowledgments ("Seen it, carry on") needing no code action.

#### Class checks (scratch probes, all coherent)
- mechanism: exact `oauth` only; `OAuth`/`OAUTH`/` oauth`/`sso`/`api-key`/`apikey`/`bearer` → unsupported-plan, Keychain untouched (0 calls); blank mechanism + token → shape-changed; token-less + Keychain token works with oauth/absent/blank-token.
- Keychain secrets: non-JSON/array → shape-changed; `{}`/blanks → no-credential; blank-token+api_key → unsupported-plan.
- Auth file: `{}`/no-providers/null-meta → shape-changed, no Keychain; empty meta → Keychain.
- Statuses: 301/307/308 → refused-redirect unreachable (class holds past 302); 201/204 empty → shape-changed, no crash. Retry-After garbage/-5 → rate-limited without delay.
- Edges: subs_usage absent → unsupported-plan; weekly-only → `[week]`; blank email → shape-changed absent; negative percent → 0; absent resets_at/tier omit the keys.
- Deliberately not probed: IMF-date variants (parser duplicated verbatim from anthropic.ts — diffed, identical modulo names/indent), Keychain exits beyond 44/1/0 (adapter identical to Claude's), empty-env Config edge (same pattern as Config.ts:101).

#### Fixture / scale / re-reads / external follow-ups
- Fixture numbers check against the fixture itself: 10→0.1, 73→0.73, 300min→5h; epochs are Sun 2026-10-04 06:10:54Z (rolling) and Mon 2026-10-05 00:00Z (weekly) — consistent with a 2026-10-04 recording. No fixture-encoded bug.
- Cost: one file read + ≤1 Keychain read + ≤1 POST per call; counts pinned by tests (reads single-entry, calls 0/1, requests 0/1). No loop or fan-out, nothing unmeasured.
- Each input read once per call; no shared mutable state. External follow-ups: 429 retryAfter feeds Usage back-off (task 22); 401 retries next poll (launcher refreshes out-of-band; we never touch refresh); Keychain prompt bounded then retried next poll.
- Real record on this machine (keys only, no values printed): ~/.config/muse/auth.json exists, mechanism `oauth`, no file token, storage marker present — exactly the Keychain path implemented; extra meta keys are ignored by Schema.Struct. MUSE_AUTH_PATH/XDG unset. Keychain and network untouched by reviewer and tests.
- Prod HTTP is FetchHttpClient at the composition root (`src/cli/bin.ts:12`), so RequestInit `redirect:"error"` takes effect; the 3xx check covers any other client.

#### Nits (not blocking)
- F1 quality: header comment `muse.ts:28-33` still says "Draft decode … Task 18 grows this into the full source" — this diff IS task 18. Reword to completed state.
- F2 quality: `export const shapeError` (`muse.ts:150`) has no external importer (rg shows only muse.ts uses; not re-exported from index). Siblings that share export it (anthropic/openai); loners keep it private (pi.ts:48). Drop the `export`.
- Optional hardening (unnamed by task; all probed coherent): pin non-JSON Keychain secret → shape-changed, malformed 200 body → shape-changed, weekly-only snapshot, subs_usage-absent → unsupported-plan.

#### Linter / verification provenance
- `bun run lint` (biome): 0 warnings — `Checked 83 files in 114ms. No fixes applied.` Base not separately measured; N=0 cannot exceed any baseline.
- Every plan verification step re-observed this session (not trusted from do#1): lint, typecheck, muse 40/0, claude-code 25/0, boundaries 7/0, and the literal rg search, which names muse.test.ts + claude-code.test.ts as the plan predicted.
- Tests colocated (`muse.test.ts` beside `muse.ts`; `fakeMuseKeychain` in module `testing.ts`); module graph respected (effect/effect-http/effect-process + domain only); domain untouched.

Branch: nzila/01M42PNZ857Y2JASP4KVAH5YVD

nzila run 01M42PNZ857Y2JASP4KVAH5YVD
