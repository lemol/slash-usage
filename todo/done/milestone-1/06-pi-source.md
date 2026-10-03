---
title: pi source
tags: [source]
depends_on: [4, 5]
group: Milestone 1
completed_at: 2026-10-03T20:22:18Z
outcome: completed
---
pi holds logins to other providers' subscriptions; read them as those providers' accounts ([spec §3](../../docs/specs/milestone-1.md#pi)).

## What to build

- Discovery: `<agentDir>/auth.json` (`~/.pi/agent` or `PI_CODING_AGENT_DIR`). `anthropic` → a Claude credential; `openai-codex` → a ChatGPT credential whose `accountId` is both identity and `ChatGPT-Account-Id`.
- Fetch through the `anthropic` and `openai` endpoint fetchers; tokens used read-only (pi refreshes under its own lock).
- Unsupported keys (`github-copilot`, `google-*`, …) are reported by `--sources` and otherwise ignored.

## Done when

A fixture test shows a pi `openai-codex` login and a `~/.codex` login with the same account id read as one account with both sources.

## Comments

### @nzila at 2026-10-03 20:22:18 +00:00

Done: All 5 review#1 findings fixed on nzila/01M41NTNPJD4D4BGP818RPERNK, committed as 4baacda (3 files, +48/-9). No finding pushed back on.

Fixes
1. README scopes (src/sources/README.md): "stored OAuth scopes include user:profile" replaced with "the stored entry keeps no scope list, so the login's known scopes stand in, including user:profile which the Anthropic provider requires" — matches src/sources/pi.ts comment and bundle evidence.
2. README plan/tiers (README.md): "plan and tiers are unknown until the endpoint answers" replaced with "the entry stores no plan or tier, so plan stays unknown and the endpoint reports windows only" — verified against src/sources/anthropic.ts:191-233 (resolve derives plan only from credential subscription/tier, which pi lacks; read returns the account unchanged).
3. discoverPi comment overclaim (src/sources/pi.ts:73-78): narrowed to "A file with no supported login succeeds" plus "A malformed supported login fails the whole store (shape-changed), even beside a valid login"; added a test pinning atomic shape-changed (malformed anthropic + valid openai-codex fails shape-changed).
4. Null inconsistency (pi.ts:145-147): unsupported now filters `store[key] != null`, so nulled unsupported keys count as absent like nulled supported logins; added test ("github-copilot": null excluded, "google-gemini" object still reported). README notes null entries count as absent.
5. README readPi (README.md): added "or no-credential when the store holds no supported login", matching the pi.ts:182-187 comment.

TDD RED->GREEN: the new null-unsupported test failed before the fix (15 pass 1 fail, received ["github-copilot","google-gemini"] vs expected ["google-gemini"]); after the fix all pass.

Verification (lint and typecheck as separate commands; whole gate not run per instructions)
- bun test src/sources/pi.test.ts src/domain/Account.test.ts test/boundaries.test.ts src/cache/Cache.test.ts: 49 pass, 0 fail.
- bun run lint: clean, 54 files, no fixes applied.
- bun run typecheck: clean (tsc, no output).
- Value searches: git grep "unsupported" (only pi field/tests plus pre-existing untouched unsupported-plan reasons), "openai-codex" (Account.test.ts:22 merge pin covered in the 49-pass run; rest pi tests), "PI_CODING_AGENT_DIR" (README/pi.test.ts/pi.ts, all covered).
- git diff --check clean; no secrets in fixtures; no node_modules instrumentation created, nothing to remove.

Review: approved (5/5)
# review#2: pi source (4baacda) — approved

All 5 review#1 findings fixed and verified against code, tests, and probes. Whole diff from ab47c71 re-read; no new findings, including in code review#1 already read.

#### Done-when (1 case)

- "A fixture test shows a pi openai-codex login and a ~/.codex login with the same account id read as one account with both sources."
- Pinned: `src/sources/pi.test.ts:280` "a pi openai-codex login and a codex login with the same account id read as one account with both sources" (pi-auth.json accountId + codex-credentials.json account_id both account-placeholder, merged via `mergeAccounts`, asserts one `openai:account-placeholder` with pi + codex sources).
- Reversed in scratch `/tmp/pi-reversal2` (codex account_id -> different-account): 0 pass 1 fail at pi.test.ts:308, proving it pins merge. Task has no other required case.

#### What to build (3 bullets)

1. Discovery `<agentDir>/auth.json` (`~/.pi/agent` or `PI_CODING_AGENT_DIR`), anthropic -> Claude, openai-codex -> ChatGPT with accountId as identity + header. Done: `src/sources/pi.ts:80-155`, exported `src/sources/index.ts:18-24`, tested `src/sources/pi.test.ts:52-174` (10 blocks incl. env override, absent/unreadable, malformed, atomic-malformed, null, nulled-unsupported, HOME-less).
2. Fetch through anthropic/openai endpoint fetchers, read-only. Done: `src/sources/pi.ts:157-212` via providers; `rg HttpClient|fetch\(|spawn` on pi.ts finds nothing; only `readFileString`, no writes; refresh tokens discarded (only `Redacted.make(entry.access)`, pi.ts:128,141). Tested pi.test.ts:176-277.
3. Unsupported keys reported by --sources, otherwise ignored. Done (discovery half): pi.ts:146-148 lists non-null non-supported keys; --sources CLI is task 08. Tested pi.test.ts:53-57, 150-165.

#### Comments

`todo show 06` has no Comments section. Nothing to walk.

#### Earlier findings (all 5 fixed)

1. README scopes: now "the stored entry keeps no scope list, so the login's known scopes stand in, including `user:profile`..." (README:81-83), matching pi.ts:60-62. Old phrase "stored OAuth scopes" absent at HEAD (positive control finds it in 9527168:README:81).
2. README plan/tiers: now "the entry stores no plan or tier, so plan stays unknown and the endpoint reports windows only" (README:83-84). Verified: Anthropic `read` returns account unchanged (anthropic.ts:201-233, no plan assignment), `resolve` derives plan only from credential subscription/tier (anthropic.ts:191-199) which pi credentials lack; only OpenAI read sets plan from `plan_type` (openai.ts:244). Old phrase "plan and tiers are unknown" absent at HEAD, found in 9527168.
3. discoverPi comment overclaim: narrowed to "A file with no supported login succeeds" + "A malformed supported login fails the whole store (`shape-changed`), even beside a valid login" (pi.ts:75-78). New test pi.test.ts:117 pins atomic failure (malformed anthropic + valid openai-codex -> shape-changed, no token leak). Probe confirms both directions fail all. Old sentence absent at HEAD, found in 9527168:pi.ts:75.
4. Null inconsistency: unsupported filter is now `store[key] != null` (pi.ts:147); new test pi.test.ts:150 ("github-copilot": null excluded, "google-gemini" kept). Probe: null-unsupported -> unsupported=[] while non-null still reported. Reversal: restoring the pre-fix filter in scratch fails the new test (0 pass 1 fail), corroborating do#2's RED claim. README:86-87 notes "null entries count as absent" — accurate for all keys (supported nulls already `!= null`-skipped, pi.ts:123,136).
5. README readPi no-credential: added "or `no-credential` when the store holds no supported login" (README:94-95), matching pi.ts:187 and tested pi.test.ts:268.

#### Predicate class check (29 probe cases, `bun pi-probe.ts` in scratch, exec-17)

Exact keys pass; `Anthropic`, `ANTHROPIC`, `"anthropic "`, `openai`, `openai_codex`, `OpenAI-Codex`, `""` all correctly unsupported (exact, case-sensitive, no trim); `github-copilot`, `google-gemini`, `google-foo`, live `nvidia` unsupported; null supported/unsupported all absent; `{}` succeeds empty; empty/wrong-type/missing access/expires/accountId all shape-changed with safe kinds (MissingKey/InvalidType/InvalidValue, no values — leak probe with SECRET-VALUE-123 shows kind only); array/null/string/invalid-JSON stores shape-changed; malformed+valid fails all in both orders.
Deliberately not tried: duplicate JSON keys (parser takes last, no class); huge auth.json (KBs, no scale path); non-UTF8/symlink/dir (same unreachable as tested PermissionDenied); tilde in PI_CODING_AGENT_DIR (pi itself doesn't expand — review#1 verified dist/config.js); env whitespace edges (unchanged code path since review#1, matches siblings).

#### External events + real records

- Absent -> no-credential, unreadable -> unreachable, malformed -> shape-changed (tested). Expired anthropic -> auth-expired before HTTP (tested, 0 requests). TOCTOU (pi refreshes between discover and fetch) yields one auth-expired, retried next run — acceptable.
- Live record re-read (keys only, exec-28): top `[openai-codex, nvidia]`; openai-codex `[type, access, refresh, expires, accountId]` oauth 13-digit expires; nvidia `[type, key]` api_key. Matches fixture shape and code. No live anthropic login (omitted key, not null) — consistent with null=absent.
- Nothing parses nzila/agent logs, so no output-corpus sampling applies.

#### Cost at scale (measured, no test pins it)

`bun pi-cost.ts` in scratch (exec-21): readPi both logins = 1 file read + 3 HTTP (profile+usage+wham), 2 snapshots; anthropic-only = 1+2; openai-only = 1+1 (initial openai-only probe failure was my probe feeding responses in wrong order, not code). Sequential, one small read; tests assert HTTP URLs/counts but never file-read count during readPi — same observation as review#1, still harmless.

#### Quantities re-derived (against fixtures, not code)

- OpenAI: 12.5%->0.125, 18000s=300min->5h, reset 1791000000; 45%->0.45, 604800s=10080min->week, 1791500000; plan plus. Matches pi.test.ts:192-203.
- Claude: 37.5->0.375 5h 2026-10-03T09:00; 62->0.62 week 2026-10-09T04:00; opus 0 week no reset; sonnet null skipped; oauth_apps 12.5->0.125 week no reset; extra_usage ignored; id from profile.organization.uuid. Matches pi.test.ts:221-230.
- Commit sizes: 9527168 = 5 files +545/-2, 4baacda = 3 files +48/-9 (`git show --stat`, exec-26) — both do-reports accurate. pi.test.ts = 15 test/test.each blocks = 16 cases (one each-of-2), consistent with do#2's "15 pass 1 fail" RED.
- "tasks 04-06" (README:12): 04+05+06 all present; no stale "tasks 04-05" or "pi remains" (searched whole repo, positive control finds "pi remains for task 06" at ab47c71:README:12).

#### Value searches (live vs dated)

- "pi remains", "tasks 04-05", "stored OAuth scopes", "plan and tiers are unknown", "A file that parses always": all empty at HEAD, each with a positive control hit on the old side (exec-25).
- PI_CODING_AGENT_DIR (7 hits): spec/arch pre-existing + new README/test/src + todo/06 task text — all live.
- openai-codex (21 hits): docs pre-existing, Account.test.ts:22 merge pin (passes in 49-run), new src, todo/06 + todo/done/02 records — all live/accurate history.
- unsupported: new pi field/tests + pre-existing unsupported-plan reasons elsewhere (untouched).

#### Prose claims checked

- README agentDir/scope/plan/header/unsupported/read-only sentences: all match code (pi.ts:60-62, 80-99, 127-147, 183-187) and provider behavior (anthropic.ts:191-233, openai.ts:244). No failing claim remains.

#### Verification (observed)

- Focused `bun test pi+Account+boundaries+Cache` (exec-5): 49 pass 0 fail. Matches do#2.
- `bun run lint` (exec-7): clean, 54 files, no fixes. `bun run typecheck` (exec-7): clean, exit 0. do#2's RED (15 pass 1 fail) corroborated via filter reversal above, not just predicted.
- Gate output.log tail: 167 pass across 11 files — matches check#2.
- `git diff --check ab47c71 HEAD`: exit 0. Secret scan (`sk-|ghp_|gho_|xox|sess-`) over pi.ts/pi.test.ts/pi-auth.json: no hits. `git status`: clean (reviewer wrote nothing to branch; probes live in /tmp and /tmp/pi-reversal2).

#### Linter line

0 warnings/errors; HEAD 54 files, base 51 (3 added files per name-status: pi.ts, pi.test.ts, pi-auth.json — arithmetic, base lint not re-run). From `bun run lint` alone, not the whole gate.

#### Config trace

PI_CODING_AGENT_DIR env + PiOptions.agentDir -> discoverPi -> PiDiscovery -> readPi/readPiAnthropic/readPiOpenAI. No production caller yet (only tests + internal readPi->discoverPi; `rg discoverPi|readPi` outside pi files finds only README prose) — expected, wiring is task 07/08.

#### Structure

Tests colocated (pi.test.ts beside pi.ts; fixture in testing/ with siblings). Imports `effect` + `../domain` + sibling providers only (pi.ts:1-4). Boundaries pass (in 49-run). No new directory.

Branch: nzila/01M41NTNPJD4D4BGP818RPERNK

nzila run 01M41NTNPJD4D4BGP818RPERNK
