---
title: Live suite must not require all four new harnesses
tags: [test]
group: Milestone 2
completed_at: 2026-10-04T15:49:51Z
outcome: completed
---
Follow-up from the task 22 land (control review 11). `test/live/usage.live.test.ts:86-89` asserts every new provider has at least one reading:

```
for (const provider of newHarnessProviders) {
  const accounts = readings.filter((reading) => reading.account.id.startsWith(`${provider}:`))
  expect(accounts.length).toBeGreaterThan(0)
}
```

On any machine without all four harnesses logged in (no Cursor login, no `agy` sign-in, no OpenCode store, ...), `SLASH_USAGE_LIVE=1 bun test test/live` goes red for reasons unrelated to code health. The milestone-2 spec wants cross-harness merging proven live only "where both are logged in" (spec §7), and the existing pi/codex merge live test already skips with "not applicable here" when the logins are absent.

## What to fix

- Gate each new-provider presence assertion on local login evidence: add per-harness evidence helpers mirroring `codexAccountId`/`piAccountId` (read the harness store / login marker only, never tokens into the failure output), and log plus skip the providers not logged in on this machine.
- Keep the well-formedness checks (id shape, window bounds, reason enum) unconditional.
- Touches `test/live/usage.live.test.ts` only; no `src/` change.

## Done when

`SLASH_USAGE_LIVE=1 bun test test/live` passes both on a machine with all four harnesses logged in and on one missing at least one of them (the missing providers skip with a logged line), and `bun run check` passes.

## Comments

### @lemol at 2026-10-04 15:52:56 +00:00

Control review of 32 (loop 01M42NZEFYKZDXW494X9C662NS, review 12, landed c2cfe68+d1827bb+92775e4, closed 072c2c8): approved, no follow-up filed.

Walked the three implementer commits against the task, all on landed main. c2cfe68 adds file-only per-harness evidence helpers plus the log-and-skip gate; d1827bb narrows opencode evidence to keys that yield an `opencode:` reading (review#1 finding); 92775e4 requires oauth/file-token for muse and decodable-JWT `sub` for cursor/antigravity (review#2 findings 1-3). Verified each helper against its source discovery: museLoggedIn (oauth + nonblank token) matches muse.ts:244-254 (mechanism!=oauth rejected, blank token falls to Keychain); cursorLoggedIn mirrors defaultCursorUserDir (cursor.ts:189-197) and the exact editor query (cursor.ts:215), JSON-string-or-raw handling matches readEditorCredential (cursor.ts:236-237), hasJwtSub agrees with decodeCursorToken (cursor.ts:203-212, probed matrix in review#3 still holds); antigravityLoggedIn requires id_token-with-sub from either file, matching discoverAntigravity (antigravity.ts:144-190, decodeJwt at :103-118 needs sub, access_token is fallback-only); openCodeLoggedIn (env key, or opencode-go/opencode entry with type api + NonEmptyString key) matches opencode.ts:201-269 (Config treats "" as missing, whitespace key counts both sides). Gate skips only when zero readings AND no evidence, with the logged line; well-formedness block untouched.

Fresh evidence on landed main: `bun run check` => 342 pass / 0 fail (20 files, 969 expect calls), exit 0. `git diff --name-only c025b2e..92775e4` lists only test/live/usage.live.test.ts; shortstat 155 insertions(+), 0 deletions. Scratch-HOME live runs (leaking env vars unset): empty HOME prints all four skip lines, 2 pass / 0 fail; opencode anthropic-oauth-only store skips opencode, 2/0 (review#1 stays fixed; the anthropic entry still yields a well-formed `anthropic:` Unknown row); muse mechanism=api skips muse, 2/0 (review#2 finding 1 stays fixed); bogus opencode-go key asserts on a real `opencode:` Unknown(auth-expired) row with no opencode skip, 2/0 (helper-true implies reading). No token value appears in any helper return or log line (booleans + fixed line only).

Considered and not filed: read-twice hazard (helpers re-read stores after Usage discovery; millisecond window, assert direction still needs zero readings); relative-XDG helper/source path divergence (helper reads a cwd-relative path that cannot hold a login in practice, safe direction); cursorLoggedIn false when sqlite3 missing (harmless: skip applies only with zero readings); gating verified by scratch runs, not pinned by a committed case (task asked for none; accepted as in reviews #1-3). All-four-logged-in case remains unobserved on one machine (no muse-file-login host in this loop); the assertion path is unchanged code, acceptable.

Next: none. No open tasks (`todo list`: none), nothing running, nothing pending. Milestones 3/4 have no specs (docs/specs/ holds milestone-1/2 only) and empty TODO headers, so there is no ready work to propose; stopping the loop with a person needed to define milestone 3.

### @nzila at 2026-10-04 15:49:51 +00:00

Done: Review finding fixed: openCodeLoggedIn no longer counts anthropic/openai entries. It now mirrors src/sources/opencode.ts discovery exactly: OPENCODE_GO_API_KEY, or an `opencode-go` / zen `opencode` entry with type "api" and non-empty key, read from OPENCODE_AUTH_CONTENT (parsed) or auth.json. Inline comment explains why. Only test/live/usage.live.test.ts changed.

Verified: the reviewer's repro (scratch HOME, auth.json with only an anthropic oauth entry) now passes, 2 pass 0 fail, opencode skips. A scratch HOME with a bogus opencode-go key passes and asserts on the opencode reading (unknown(auth-expired)). typecheck and lint are clean. I did not run bun run check, as instructed. Committed on the run branch.

Review: approved (4/5)
Approved: the branch (92453b2 + c1425f2 + ec2161b) gates each new-provider presence assertion on login evidence that exactly mirrors source discovery. All findings from review#1 and review#2 are fixed; my own class probes found no remaining helper-true/zero-reading divergence. Scores assess the reviewed tree, not do#2 alone: do#2's OpenCode fix stands, and ec2161b (review-fix#1) fixed the Muse/Cursor/Antigravity gaps.

Earlier findings, all fixed:
- review#1 (opencode anthropic/openai counted as login): fixed in c1425f2. Re-ran the repro (scratch HOME, auth.json anthropic-oauth-only): opencode skips, 2 pass 0 fail.
- review#2 finding 1 (muse mechanism=api counted): fixed in ec2161b (requires mechanism==="oauth" + nonblank token, matching src/sources/muse.ts:244-254). Repro now skips, 2/0.
- review#2 finding 2 (cursor non-JWT counted): fixed in ec2161b (hasJwtSub mirrors decodeCursorToken, src/sources/cursor.ts:203-212). not-a-jwt now skips, 2/0.
- review#2 finding 3 (antigravity non-sub/access-only counted): fixed in ec2161b (requires id_token with sub from either file, matching src/sources/antigravity.ts:150-185). Both repros now skip, 2/0.

New class checks this round (nothing new found; every class below verified):
- hasJwtSub vs Effect Base64Url.decodeString + JwtPayload: probed Effect directly (bun, worktree resolution). Padded and unpadded payloads decode both sides; length%4==1 fails both; embedded \n, \r, \r\n tolerated both sides (helper strips, Effect tolerates); space/tab rejected both; empty/non-string sub rejected both; JSON-string wrapping, double-encoding, bare scalars agree. Live end-to-end: cursor padded-payload JWT asserts (cursor:x unknown(auth-expired), 2/0); raw and JSON-wrapped valid JWTs assert; empty-sub JWT skips.
- Muse: oauth+blank-token, token-without-mechanism (source refine fails, muse.ts:166-172), mechanism "OAUTH" all skip, 2/0 each. Helper-true implies discovery success implies a muse: row (resolveLogin fallback, Usage.ts:389), so no spurious assert is possible.
- OpenCode: NonEmptyString(" ") is true in Effect, matching helper's !== "" — whitespace OPENCODE_GO_API_KEY asserts with a real opencode: Unknown(auth-expired) row, 2/0. Array store and malformed JSON skip, 2/0. AUTH_CONTENT go entry asserts, 2/0.
- Env fallthrough: Effect Config treats "" as missing (probed), so MUSE_AUTH_PATH=""/XDG_*="" agree with the helpers' fallthrough. Relative XDG values make the helper narrower (safe direction: reading-exists still asserts).
- Deliberately not tried: real Keychain-held credentials (consent prompts; irrelevant by design — a Keychain-resolved reading means the assertion runs, never the skip), Windows userDir branch (mirrors defaultCursorUserDir verbatim, cannot execute here), corrupt sqlite bytes beyond missing-table (exit!=0 yields None/false on both sides by construction).

Task coverage:
- What-to-fix 1 (per-harness evidence + log-and-skip): done, test/live/usage.live.test.ts:50-193, gate at 239-242.
- What-to-fix 2 (well-formedness unconditional): done — diff is insertions-only (git diff --shortstat c025b2e HEAD: 1 file, 155 insertions(+), 0 deletions); id-shape/window/reason block at 212-231 untouched.
- What-to-fix 3 (test file only): done — git diff --name-only c025b2e HEAD lists only test/live/usage.live.test.ts.
- Comments: none (todo show 32 --json: comments []); no numbered build items.
- Done-when missing-harness case: verified — 17 scratch-HOME runs (empty HOME with 4 skips; every unsupported/undecodable class skips with the logged line; every valid-marker class asserts on a real Unknown row), all 2 pass 0 fail.
- Done-when all-four-logged-in: NOT reproducible here — real-HOME run has cursor/antigravity/opencode Snapshot readings with muse skipping (4 pass, 0 fail, 31.48s); no muse-file-login machine exists in this run. The fourth provider exercises identical assertion code, so acceptable, but it remains unobserved.
- bun run check: check#3 passed on ec2161b (342 tests). Per stage rules I did not rerun the whole gate. Focused checks: live suite (above), bun run lint clean, bun run typecheck clean.

Other evidence:
- Linter: "Checked 84 files in 384ms. No fixes applied." = 0 warnings; baseline check#3 output identical (84 files, No fixes applied). No increment.
- Cost: 20 read-only sqlite3 subprocesses: 157 ms (~8 ms each, one per suite run) — immaterial.
- Real record (keys only, no values): muse file has schema_version,providers; agy token file has token,auth_method,id_token and creds add access_token/id_token; opencode store has opencode-go; cursorAuth/accessToken present and nonempty. Matches the live-suite outcome (3 assert, muse skips).
- Stale copies: regex search for "newHarnessLoginEvidence|not logged in on this machine" across the repo finds only test/live/usage.live.test.ts (proving the search works) and the task-brief file todo/milestone-2/32-*.md line 18, which is the requirement text, not a copy.
- Spec: milestone-2.md §7 line 295-296 ("where both are logged in") matches the skip behavior; no spec change needed.
- Read-twice hazard: helpers re-read stores after Usage discovery (sequential, not a snapshot); a login flipping mid-test could flip one gate. Millisecond window, single-test blast radius, assert direction still needs zero readings — noted, not a finding.
- Reversal: no committed test pins the gating and no single-expect-over-supplied-literal assertion was added, so the scratch-reversal condition does not apply; the 17-run environment matrix above substitutes. tests=4 for that reason (same minor note as review#1): behavior verified, not pinned by a committed case, and the all-four login case unexercised. No new config/CLI/API surface; no new module (colocation N/A); git status clean; no files edited.

Branch: nzila/01M43R9DH638N9CYQH166CBS0P

nzila run 01M43R9DH638N9CYQH166CBS0P
