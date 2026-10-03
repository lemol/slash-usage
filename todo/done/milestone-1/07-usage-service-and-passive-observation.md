---
title: Usage service and passive observation
tags: [usage]
depends_on: [3, 4, 5, 6]
group: Milestone 1
completed_at: 2026-10-03T23:20:06Z
outcome: completed
---
Wire sources, cache and config into the service library users import ([architecture](../../docs/architecture.md#the-usage-service), [spec §4–5](../../docs/specs/milestone-1.md#4-cache-and-the-usage-service)).

## What to build

- `Usage.all`, `Usage.snapshot(account, {maxAge, refresh})`, `Usage.observe(snapshot)` as an Effect service with a live layer and a test layer.
- The read path: fresh cache → lock → re-read → fetch order → write; failure → stale or `Unknown`.
- Config (optional file → Schema): account names, extra sources, hidden accounts.
- Parsers `fromClaudeRateLimitEvent` (stream-json, utilisation 0–1) and `fromClaudeStatusline` (statusline stdin, `used_percentage`).

## Done when

Tests with fake sources cover the read path, an `observe` newer and older than the cache, and an enterprise Claude account that only has passive snapshots.

## Comments

### @nzila at 2026-10-03 23:20:06 +00:00

Done: slash-usage:07 review fixes — all four findings addressed test-first, committed as e2132bf on nzila/01M41YY0Z3YEZJJFHPJS42H40W.

What changed:
1. pi cross-provider leak (MAJOR): `readLive` pi branch now filters by `providerOf(account.id)` — an anthropic account tries only the pi store's anthropic login, openai only openai-codex. A store with only the other provider's login yields `no-credential` without touching the network. Added 3 live-wiring tests in `Usage.test.ts` (pi provider isolation): anthropic+openai-only → Unknown + 0 HTTP both sides; reverse; both-logins with anthropic enterprise failure → Unknown unsupported-plan with openai never hit.
2. Extra claude-code Keychain shadow (MAJOR): `discoverClaudeCode` gains `skipKeychain` (file-only; absent file reports "Claude credential file is absent"). Extras use it in `locateAll`; `readLive` gets the resolved config threaded through `UsageDeps.readAccount(account, config)` so extra sources skip the Keychain on refetch too (default path unchanged Keychain→file). Added 2 live-wiring tests: expired Keychain + valid extra → 1 account; valid Keychain + valid extra → 2 accounts via a token-dispatch HTTP fake (identity comes from the profile endpoint, so positional fakes could not distinguish). Plus 2 source-level `skipKeychain` tests in `claude-code.test.ts` (Keychain never consulted, `keychain.calls.count === 0`).
3. Negative resets (MINOR): shared `Instant` in `passive.ts` now requires epoch >= 0; `-100` is shape-changed in both parsers. Added one test per parser.
4. Stale-success gap: added Usage test — snapshot, advance 10 min, succeeding fetch returns fresh (`stale: false`) with new used/observedAt. Also updated `src/sources/README.md` `discoverClaudeCode` one-liner.

No pushback: all four findings held as written.

Verification (each run separately, no chaining; whole-gate `bun run check` deliberately not run — check stage owns it):
- RED first: new tests failed 7/7 on unfixed code (3 pi, 2 passive, extra-dir 0-vs-1 and 1-vs-2 readings — the exact shadowing signature).
- GREEN: `bun test Usage.test.ts passive.test.ts claude-code.test.ts pi.test.ts Config.test.ts boundaries.test.ts` → 81 pass 0 fail.
- `bun run typecheck` → exit 0. `bun run lint` → clean (63 files; one biome `--write` pass for formatting only, then re-verified).
- Value search `rg skipKeychain|providerOf(account|readAccount src/`: implementers are only Usage.ts + testing.ts fake (one-arg fn, assignable — typecheck confirms); no other pins.

Review: approved (5/5)
Top finding: all four review#1 findings are fixed, and every fix is pinned by a test proven to fail without it — scratch RED (pre-fix sources + new tests) fails exactly the 9 fix-pinning tests, GREEN is 0 fail. No new findings; approving.

What to build (4 items; line numbers from rg -n / Read output this round):
1. Usage.all/snapshot/observe as Effect service with live+test layers — done. src/usage/Usage.ts:77 `Usage`, :98 `Usage.layer`, src/usage/testing.ts:17 `testLayer`, src/usage/Usage.ts:124 `makeUsage`. UsageDeps.readAccount is now (account, config) (:65-69) so refetch knows extras; testing.ts fake stays one-arg, assignable (typecheck exit 0 confirms).
2. Read path fresh→lock→re-read→fetch→write; failure→stale/Unknown — done, gaps closed. readLive src/usage/Usage.ts:306 filters pi by providerOf(account.id) (:343-352, providerOf at src/domain/Account.ts:13) and skips Keychain for extra claude-code dirs (:317-325); firstSuccess :368 unchanged. Stale-success test added (:203).
3. Config file→Schema: names, extra sources, hidden — done, extra bug fixed. discoverClaudeCode gains skipKeychain (src/sources/claude-code.ts:71 option, :78 doc, :102 skip, :124 absent-file error); extras use it in locateAll (Usage.ts:186-194) and readLive (:321). Default path unchanged Keychain→file.
4. Parsers fromClaudeRateLimitEvent / fromClaudeStatusline — done. src/usage/passive.ts:83 and :130; shared Instant :7-8 now `Finite.check(isGreaterThanOrEqualTo(0))`, mirroring the existing pattern at src/sources/anthropic.ts:16.

Comments: `todo show slash-usage:07 --json` has comments:[] — nothing to walk.

Done-when pins (each: test name, file:line, what failure looks like):
- Fresh hit (no 2nd fetch): Usage.test.ts:117 `all discovers every account and caches it` — fails if 2nd all() fetches (expect(calls).toBe(1)).
- Stale failure keeps original time: :138 — expects stale:true, used 0.3, observedAt 04:00:00Z; fails on 0.5/now/Unknown.
- Empty→Unknown with reason: :164 — toEqual auth-expired/token expired.
- Refresh refetches: :182 — used 0.2 not 0.1.
- Stale→success (was missing, now added): :203 — stale:false, used 0.7, observedAt 04:10. Scratch mutation (2nd fake → 0.3) gives `1 fail`, proving non-tautology.
- Observe newer/older: :235 — 0.4 kept, older 0.9 ignored, fetch count stays 1.
- Enterprise passive-only: :254 — Unknown unsupported-plan → passive 0.375 → stale after 10min.
- pi isolation ×3: :352/:381/:410 — Unknown no-credential + 0 HTTP both sides, and enterprise-failure-no-fallthrough (1 anthropic / 0 openai requests). Fail pre-fix (scratch RED below).
- Extra claude-code ×2: :439 (expired Keychain + valid extra → 1 reading org-extra, 4 windows) / :467 (valid + valid → 2 readings via token-dispatch HTTP fake). Fail pre-fix with 0/1 readings.
- Source skipKeychain ×2: claude-code.test.ts:123/:138 — extra token served, keychain.calls.count === 0; absent file reports "Claude credential file is absent". Fail pre-fix (calls 1).
- Negative epoch ×2: passive.test.ts:88/:150 — resetsAt/resets_at -100 → shape-changed. Fail pre-fix (1969 success).

Reversal proof (scratch /tmp/scratch-rev2 = git archive HEAD + Usage.ts/passive.ts/claude-code.ts from e2132bf~1, outside branch): `bun test Usage+passive+claude-code` → 42 pass 9 fail, the 9 being exactly the fix-pinning tests above; stale-success passes pre-fix (pins pre-existing behavior, mutation-proven instead). do#2's "RED 7/7" undercounts the same run — it omits the 2 source-level skipKeychain tests, which also fail pre-fix. Corrected count, not a code issue.

Findings from review#1 — all fixed, nothing new:
1. FIXED pi cross-provider leak. Filter at Usage.ts:345/349; wrong-provider store yields no-credential without network (0-HTTP assertions).
2. FIXED extra claude-code Keychain shadow. skipKeychain threaded through discovery and refetch; end-to-end probe (two-account scenario, /tmp/rev2/probe-keychain.ts): READINGS 2, KEYCHAIN_CALLS 2 (default discover+refetch only), HTTP 4.
3. FIXED negative resets. Instant :7-8; both parsers reject -100.
4. FIXED stale-success gap. Test :203 + mutation proof above.
No new finding in code an earlier round already read.

Class checks (probe /tmp/rev2/probe-class.ts output): resetsAt 0/-0 → epoch OK; float 1789529400.5 → .500Z OK (no crash); millis 1789529400000 → year 58677 OK (garbage-in, spec silent — same deliberate scope as review#1); 'soon' → shape-changed with safe path; -100 → shape-changed; statusline 0/float OK; NaN utilization → shape-changed; skipKeychain without configDir → HOME file, 0 calls; explicit skipKeychain:false → Keychain consulted (calls 1); explicit dir beats CLAUDE_CONFIG_DIR with skip. Not tried: boolean/object utilization and non-ISO-string resets (same InvalidType paths as NaN/'soon' just exercised), ISO offsets (DateTimeUtcFromString contract), negative used_percentage (review#1 tried → shape-changed).

External events: real corpus rate_limit_event re-extracted this round (`python3` over attempts/01M2N58RXT42S9NQ4REVDN4N69/output.log): `resetsAt 1789529400`, unifiedWindows five_hour {1, 1789529400} seven_day {0.66, 1789905600} — epoch seconds, 0–1, no negatives; ≥0 constraint consistent. Retry semantics unchanged (observe newer-wins). Statusline field names still unconfirmed against a live payload — open question carried over, not blocking.

Reads-more-than-once / crash: extras now touch Keychain 0× (probe above, was 2× per extra before); file deleted between discovery and refetch → no-credential → stale/Unknown, safe (same as default). Config loaded once per call (unchanged). No new crash window.

Cost at scale (measured, /tmp/rev2/probe-cost.ts): `10 accounts x 20ms fake fetch via Usage.all: 245ms` — still sequential, unchanged from review#1's 237ms; fine for 1–2 accounts.

Spec match: arch provider/fetcher sentence (architecture.md:90, pi openai-codex reads ChatGPT windows) still holds — guarded by the pre-existing live test `a pi openai-codex login and Codex CLI on one account read as one row`, green in the 81. Spec §4–5 silent on pi provider mixing and Keychain scoping; no sentence contradicts the fixes. README one-liner updated (sources/README.md:14-21).

Quantities re-derived: claude-max.json keys → 4 non-null windows (five_hour 37.5, seven_day 62, seven_day_opus 0, seven_day_oauth_apps 12.5; sonnet null, extra_usage not a window) matches toHaveLength(4) at Usage.test.ts:464/:608. do#2's counts verified: 3 pi + 2 extra-live + 2 source + 2 parser + 1 stale-success tests; 81 pass re-observed; typecheck 0; lint 63 files clean. No counts in commit message/comments to stale.

Whole-repo search: `rg -n "Keychain first"` hits only new claude-code.ts:78 (proves search live; old sentence would match as prefix — no stale copy). Old `readAccount: (account: Account)` and old `Union([Schema.Finite, Schema.DateTimeUtcFromString])` → 0 hits. readAccount implementers only Usage.ts + testing.ts. Duplicate detail string "Pi store has no supported subscription login" in Usage.ts:356 and pi.ts:208 is same-meaning/different-layer; tests disambiguate via _tag + 0-HTTP assertions — cosmetic, no change. Secrets scan: no sk-*/Bearer literals outside REDACTED placeholders.

Config trace: no new config-file field in e2132bf; extraClaudeCode gains a second consumer (readLive :321). Explicit configPath still test-only until CLI task 08; live layer loads the default path in production — expected at this stage, not a finding (same as review#1).

Colocation: no new modules; all tests beside sources ✓. git status clean — reviewer wrote nothing to the branch (probes/scratch in /tmp only).

Linter: `bun run lint` → `Checked 63 files in 66ms. No fixes applied` — 0 warnings, no class; base c368332 had 54 files 0 warnings (review#1). N=M=0.

Verification (observed): focused `bun test Usage+passive+claude-code+pi+Config+boundaries` → 81 pass 0 fail; `bun run typecheck` exit 0; `bun run lint` clean. Whole-gate `bun run check` deliberately not run (check stage owns it; check#2 passed 202 tests on e2132bf).

Non-blocking notes: (a) readLive matches extras by exact configDir string — a hand-built account (or default dir also listed as extra) could split discovery vs refetch credential source; discovery-issued accounts round-trip verbatim so unreachable in practice. (b) Carried over from review#1, untouched: unknown config keys stripped, seven_day_opus ignored in passive per spec.


Citations that do not open (the verdict stands; a finding may still be right):
- `sources/README.md:14-21` path does not exist
Branch: nzila/01M41YY0Z3YEZJJFHPJS42H40W

nzila run 01M41YY0Z3YEZJJFHPJS42H40W
