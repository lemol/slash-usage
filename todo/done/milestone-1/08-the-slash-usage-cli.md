---
title: The slash-usage CLI
tags: [cli]
depends_on: [7]
group: Milestone 1
completed_at: 2026-10-04T01:31:16Z
outcome: completed
---
The `slash-usage` binary ([spec §6](../../docs/specs/milestone-1.md#6-the-cli)).

## What to build

- `slash-usage [account]`: a table (account, plan, window, used, resets in, via, age); unknown rows show the reason, stale rows their age.
- `--json` (`Reading[]`), `--refresh`, `--sources`.
- `slash-usage observe --from claude-statusline`: reads stdin, records it, prints nothing.
- The opt-in live suite: `SLASH_USAGE_LIVE=1 bun test test/live`.
- The README's usage section, including a statusline snippet that tees into `observe`.

## Done when

The milestone's [done-when](../../docs/specs/milestone-1.md#8-done-when) holds, checked with the live suite on both machines (§8), and `bun run check:all` passes.

## Comments

### @nzila at 2026-10-04 01:31:16 +00:00

Done: do#3: committed the pending todo progress notes as 0430305 on nzila/01M425Z9495RWABXP0Z9HXBB70; worktree is now clean for land.

The land#1 conflict was a single uncommitted file, `todo/milestone-1/08-the-slash-usage-cli.md`, containing only nzila tooling progress comments (no code, no spec changes). Verified with `git diff` that the hunk adds only the `## Comments` section with the prior do-step summaries. Committed as `chore(todo): record slash-usage:08 progress notes` (0430305). Branch now holds, in order: dabf855 (CLI feature), ca71934 (review#1 fixes), 6643765 (review#2 fixes, already check-passed and review-approved), 0430305 (todo notes only).

Verification: `git status --short` clean after commit; `node_modules/effect` confirmed a real directory from worktree setup, not an overlay symlink I created, so nothing to remove. No code changed since check#3 passed (225 tests) and review#3 approved, so no test re-runs were needed.

Review: approved (5/5)
review#4 (whole diff 14b801e..HEAD, 16 files; new since review#3 is only 0430305, the 6-line todo comment — no code): approved, no remaining findings.

Scope note: `superpowers:requesting-code-review` still not installed (`read_skill` returned unknown-skill); this review follows the brief's discipline directly. Per the verify-and-stop skill, this round reuses still-current results where the tree is unchanged and adds fresh proof where it matters.

Top finding: none. do#3's claims verify exactly: `git status --short` clean, `node_modules/effect` is a real directory from worktree setup (drwxr-xr-x, Oct 3 — not an overlay), and `git diff 6643765..HEAD --stat` shows only `todo/milestone-1/08-the-slash-usage-cli.md` (+6). No code changed since check#3/check#4 passed and review#3 approved.

Earlier findings — all closed, re-verified with fresh probes this round:
- review#1 F1 (fallback `ok`): fixed, stands. 8-case `formatSources` probe (run from a temp copy in the worktree, removed after): fallback-only anthropic → no standalone `ok`; mixed pi → `ok; auth-expired`; resolved-only → `ok`; empty+failure → failure; all-empty → `no supported login`; openai-fallback-only at pi → no `ok`; resolved+failure → `ok`+failure; unsupported-only → `unsupported: …`. All correct. Real-binary seeded-expired probe shows the claude-code row as `anthropic:claude-code:<tmp>/.claude  auth-expired: Claude OAuth token has expired` with no `ok`, and the table shows the `unknown: auth-expired` row. Pinned (`format.test.ts:125,144`).
- review#1 F2 (slow observe): fixed, stands. Slow suite 5 pass observed; Keychain evidence re-read: `security find-generic-password -s "Claude Code-credentials"` exits 0 under real HOME, 44 under temp HOME — the "inherits that HOME" comment holds.
- review#1 F3 (README ids): fixed, stands. `rg -n "155d577c|05e36a49" .` → exit 1, 0 lines; same pattern hits `dabf855:README.md:17-19` (search proven). Example now uses `org-example`/`acct-example`.
- review#1 F4 (collision wording): fixed, stands. Only `src/usage/Usage.ts:98` matches "never collide", reads "In practice it never collides".
- review#1 F5-F7 (sources-filter message, observe account choice, unpinned edges): fixed/documented, stand. Binary probes (isolated HOME): `nope --sources` → `No sources match "nope".` exit 0; `claude --sources` → claude-code row only.
- review#2 F1/F2 (table `--json` filter-no-match, README qualification): fixed in 6643765, stand. Binary: `nope --json` → `[]` exit 0; `nope --sources --json` → `[]`; `nope` → message; empty `--json` → `[]`; empty table → `No accounts found.` — all exit 0. Reversal re-run by me in scratch /tmp/scratch-rev4 (removed after): restoring the unguarded condition fails `report > --json with a filter that matches nothing prints an empty array` with `Expected: "[]"` / `Received: "No accounts match "nope"."` — the test observes real behavior.

What to build (todo 08:10-14): all done.
1. Table — done (`formatTable` src/cli/format.ts:57-85, filter in `report` src/cli/command.ts:65-73). `resets-in` hyphen vs spec/todo "resets in" carried over; same columns, one token — noted, not a finding.
2. `--json`/`--refresh`/`--sources` — done (`readingsJson`, refresh passthrough, `sources()` + `formatSources`/`sourcesJson`). `--sources --json` extra is documented in README — sensible, not a finding.
3. `observe --from claude-statusline` — done, silent success (slow seeded test asserts empty stdout+stderr; unit pins record+reject).
4. Live suite — done: 4 pass with the var observed this round (Claude endpoint rows + ChatGPT cli rows, well-formedness, pi+Codex merge fired), 4 skip without; excluded from `check:all` via package.json:22-23 (`test:unit` ignores, `test:slow` matches only `.slow.test.ts`); no CI dir exists.
5. README usage + tee snippet — done (README:10-69, snippet :64, bash/zsh note :49).

Comments (single @lemol comment, committed as 0430305): claims re-derived — "51 focused" → now 56 pass observed; "4 slow" → now 5 pass; "live 4 pass on this machine" → re-observed here; fallback-id Unknown rows + cli-only `@effect/platform-bun` present and pinned. Its 51/4 counts name commit dabf855, so they are dated history, not stale live claims — correctly left as-is.

Required cases pinned (this diff's tests; failure conditions): table columns/rows (`format.test.ts:31` — header tokens, 3 lines, 37.5%/62%/2h 5m/7d; re-checked against the inline fixture: 0.375→37.5%, 06:05−04:00=2h5m, 10-10 minus 10-03=7d); Unknown reason (:61); stale+age (:74, 12m = 03:48→04:00); `--json` (:169-185 + `command.test.ts:78` ids + slow `[]` + live); account filter (`command.test.ts:93`); NEW json-filter-empty (:104, reversal above); `--refresh` (calls==2); `--sources` rows (:91) + fallback-no-ok (:125, regex guards the "token"-contains-"ok" false positive) + mixed-ok (:144) + report listing/filter (:131,149); observe record/reject (:159-188 + slow split); `Usage.sources` grouping (`Usage.test.ts:290`); fallback expired/unsupported-plan/no-login (live-wiring tests); pi+Codex merge fixture (`Usage.test.ts:568`, id `openai:account-placeholder`, sources [codex, pi]) + live merge (`usage.live.test.ts:91-101`, fired this round). All example-based; no generators to assess.

Predicate class checks (inputs tried / deliberately not): `formatSources` 8 cases above, all correct; `matches`/filters via binary — tried nope/WORK-context/claude/nvidia-shape/empty-store/`--from wrong-value` (ERROR exit 1, correct, documented, still unpinned by test); not tried: unicode/casefold (code unchanged since review#1's case-variant coverage), TTY observe (headless, 3-line path at command.ts:152-154, documented in README), empty-string filter (`includes("")` reads all, unchanged), resolved-id-literally-equal-to-fallback-string (the documented "in practice" collision, accepted). `formatDuration` re-probed: 0/999/1000/59999/60000/3599999/3600000/3660000/86400000/90000000/-5000/30d → 0s/0s/1s/59s/1m/59m/1h/1h 1m/1d/1d 1h/0s/30d, all correct. `defaultSource`: XDG-only/HOME-unset → 3x `(unknown)` + unreachable exit 0 (observed); fully-unset HOME → ConfigError exit 1 from layer setup (observed, correct — cache dir needs HOME). `sourcesJson` drops `retryAfter` (binary JSON probe confirms reason/detail only). `observe` first-Anthropic selection: code unchanged, review#1's probe stands.

Cost at scale (fresh measurement, probe with stub providers over the real `Usage.layer` + real `Cache`, removed after): `after report#1: resolve=1 read=1 keychain=2`; `after report#2 (cached): resolve=2 read=1 keychain=3`; `after sources(): resolve=3 read=1 keychain=4`; `after report(refresh): resolve=4 read=2 keychain=6`. So the fetch cache dedupes reads (refresh refetches), but identity re-resolves on every `all()`/`sources()` call (+1 resolve, +1–2 keychain each) — the WeakMap at `src/sources/anthropic.ts:104` is keyed by per-call credential objects. `src/sources`, `src/cache`, `src/config`, `src/domain` are byte-identical to base (empty diff), so this path predates the diff: statusline `observe` ≈ 1 profile HTTP/prompt with no discovery backoff remains a follow-up, not a finding against this diff.

External events (fresh reads): Keychain item present under real HOME (exit 0) / absent under temp HOME (exit 44); `~/.codex/auth.json` + `~/.pi/agent/auth.json` exist, `~/.claude/.credentials.json` absent (Keychain holds it); live suite 4 pass re-observed (pro endpoint rows + ChatGPT cli rows; ids redacted here, printed by the live run only, never committed). Other-side-next-step unchanged (harness refreshes under its own lock; 429 → backoff on fetch path only; 401/403 → fallback Unknown — pinned). Secret scan over src/test/README/todo/docs: only REDACTED placeholders, a property-name assertion, and prior-review prose mentioning scan patterns — no live secret.

Quantities/values/prose/unreachable/verification/trace/colocation: 56/5/4/4-skip all re-derived this round (each suite run separately); `0.1.0` in package.json:3 + command.ts:168 (pair in sync, `--version` → `slash-usage v0.1.0`) plus 3 pre-existing unrelated codex userAgent strings; `No accounts/sources match` each in code+test+README only; `fallbackAccountId` in exactly 4 refs (def+use, import+use); `locateAll|resolveAll` absent now, 3 hits at base (search proven). README example numbers illustrative within drift (live 3%/96%/0%/19% vs 1%/96%/0%/19% — 5h drift is usage). Prose claims re-checked: expiry-before-HTTP, Keychain-inherits-HOME, first-Anthropic-in-discovery-order, retryAfter-cache-concern all hold in code. `no supported login` reachable (empty pi store); zero-window snapshot unreachable; fallback collision theoretical (documented). Lint: `Checked 69 files, No fixes applied`, 0 warnings; base had 0 over 63 files (+6 files, no new warnings). Typecheck passes. Trace: no new flags/config in 0430305; diff's surface ([account], --json/--refresh/--sources, observe --from) flows report→readingsJson/sourcesJson/formatTable and observe→observeStatusline→service.observe, composed at bin.ts:11-18; no test-only producers. Colocation per AGENTS.md (command/format tests beside sources; slow+live under test/). Whole gate not run (check stage owns it; check#4 passed 225 on this commit).

Done-when: live suite exists and passes on this machine (endpoint, CLI, merge paths all fired); `bun run check:all` is the check/land stage's gate. Still pending by design: the second live machine (enterprise `unsupported-plan` + passive paths — needs that hardware).

Branch: nzila/01M425Z9495RWABXP0Z9HXBB70

nzila run 01M425Z9495RWABXP0Z9HXBB70

### @lemol at 2026-10-04 01:03:25 +00:00

Implemented and committed as dabf855 on nzila/01M425Z9495RWABXP0Z9HXBB70: table/--json/--refresh/--sources, observe --from claude-statusline, test/live suite, README usage section. Verified: typecheck, lint, 51 focused unit tests, 4 slow bin tests, live suite 4 pass on this machine (Claude endpoint + Codex CLI + pi merge asserted). Deliberate changes: Usage discovery keeps unresolvable logins as fallback-id Unknown rows; test/boundaries.test.ts allows @effect/platform-bun for cli only.
