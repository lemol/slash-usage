# Milestone 2: the rest of the harnesses

Drafted 2026-10-04 from the milestone-2 brainstorm. This spec refines the
[architecture](../architecture.md) and must not contradict it. The four spikes
in §0 confirm the marked unknowns; each spike updates its own section with the
recorded shape before implementation starts.

At the end of this milestone, `slash-usage` lists Muse, Cursor, Antigravity
and OpenCode subscription accounts next to the Claude and ChatGPT ones, with
the same table, `--json` and `--sources` behaviour. A person logged into one
account through two harnesses (for example pi and OpenCode holding the same
Anthropic login) still sees one row.

## 0. Spikes

Each spike runs against the real harness on a logged-in machine, records the
request and response shapes, and names the stable identity field and the token
location. Nothing below ships until its spike confirms it. A spike is done
when it delivers: the recorded shape, the identity field, the token location
(including any environment override), and a scrubbed fixture for `testing/`.

1. **muse (recorded 2026-10-04, task 12).** `POST
   https://api.meta.ai/muse-code/key` with body `{"onboard": false}`, header
   `x-api-version: 1.0.0` and the login's Bearer token returns HTTP 200
   `application/json` carrying `subs_usage.window`, `subs_usage.weekly`,
   `is_subs_active` and `subs_tier_name`, plus `user_full_name`,
   `user_email`, `user_avatar_url`, `subs_tier_id` and subscription flags
   (`has_payment_method`, `require_payment`, `can_subscribe`,
   `show_subs_upsell`, `is_subs_upgrade_available`); no `user_id` field
   exists. Identity is `user_email`. The token lives in
   `<configDir>/auth.json` — `MUSE_AUTH_PATH`, else
   `$XDG_CONFIG_HOME/muse/auth.json`, else `~/.config/muse/auth.json`, per
   the launcher's `read_credential` — as `providers.meta.access_token` with
   `mechanism: "oauth"`, or in the `ai.meta.dev.credentials` Keychain item
   (`{secret_schema_version, api_key, access_token}` JSON) when the file
   carries no `access_token` (the file then holds identity and metadata with
   a `storage` marker). `subs_usage.window` is the rolling 5h window
   (`used_percent`, `window_duration_mins: 300`, `resets_at` epoch seconds);
   `subs_usage.weekly` carries `used_percent` and `resets_at`. No rate-limit
   headers observed. Scrubbed fixture:
   `src/sources/testing/muse-key.json`, decoded by the draft
   `MuseKeyResponse` Schema.
2. **cursor (recorded 2026-10-04, task 13).** The CLI agent token lives in
   the Keychain item `cursor-access-token` (a JWT from
   `https://authentication.cursor.sh`; a `cursor-refresh-token` item sits
   beside it and is never touched). `~/.cursor/cli-config.json` carries
   identity only (`authInfo` with `email`, `displayName`, `userId`, `authId`),
   no token. The editor login lives in
   `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`,
   `ItemTable` key `cursorAuth/accessToken`, beside `cursorAuth/refreshToken`
   (holding the same value on the recorded machine), `cachedEmail`,
   `cachedSignUpType` and `stripeMembershipType`; no
   `glass.lastSignedInAuthId` key exists there. Both tokens are JWTs with the
   same `sub` (hash-matched) but different payloads: one account, distinct
   tokens. Identity is the JWT `sub`; the cookie user id is the `sub` after
   its last `|`. The recorded editor token had expired while the CLI token
   stayed valid, so discovery tries both and merges. The source location
   field is `userDir`, defaulting to the platform Cursor `User` directory;
   the Keychain names are fixed. `GET
   https://cursor.com/api/usage-summary` with cookie
   `WorkosCursorSessionToken=<userId>%3A%3A<JWT>` returns HTTP 200
   `application/json` carrying `billingCycleStart`/`billingCycleEnd` (ISO),
   `membershipType`, `limitType`, `isUnlimited`, two display messages,
   `individualUsage.plan` (cents `used`/`limit`/`remaining`, `breakdown` with
   `included`/`bonus`/`total`, `autoPercentUsed`/`apiPercentUsed`/
   `totalPercentUsed` in percentage units), `individualUsage.onDemand`
   (`limit`/`remaining` null when off) and `teamUsage` (`{}` here). A bare
   JWT without the `<userId>%3A%3A` prefix 401s with
   `{"error":"not_authenticated",...}`. `Origin` is sent but not required
   for the GET (200 with and without). No rate-limit headers appear on the
   200 or the 401s and no 429 was observed; the shared back-off applies
   unseen. `POST .../api/dashboard/get-sand-usage-status` with `{}` and an
   `Origin` header returns HTTP 200 with the Grok Bot lane (`usagePercent`,
   `hasAvailableUsage`, `hasNonZeroIncludedLimit`, upgrade recommendations,
   `onDemandSettings`, plan labels); the recorded response carries no reset
   stamp. `GET .../api/auth/me` answers 204 empty with and without a cookie
   and is not a useful probe. No CLI quota command exists (`status`/`about`
   report auth and account only), and no environment override for session
   discovery was found (`CURSOR_API_KEY` and `CURSOR_API_ENDPOINT` appear in
   `cursor-agent --help` but are unprobed). Scrubbed fixtures:
   `src/sources/testing/cursor-usage-summary.json` and
   `src/sources/testing/cursor-sand-usage.json`, decoded by the draft
   `CursorUsageSummary` and `CursorSandUsage` Schemas.
3. **antigravity (recorded 2026-10-04, task 14).** `agy -p "/usage"
   --output-format json` (agy 1.2.16; `/quota` is an alias returning the same
   `command.name: "usage"`) exits 0 with `status: "SUCCESS"`, `num_turns: 0`,
   all `usage` token counters 0, an empty `conversation_id` and no new
   conversation record: it starts no agent turn and consumes no inference
   quota. `command.data.groups[]` carries `name`, `description` and
   `buckets[]` with `id`, `name`, optional `description`, `window` (`"5h"` /
   `"weekly"`), `remaining_fraction` (0..1) and `reset_time` (ISO). Recorded
   groups: `Gemini Models` (Gemini Flash, Gemini Pro) and `Claude and GPT
   models` (Claude Opus, Claude Sonnet, GPT-OSS), each with weekly and 5h
   buckets; untouched buckets omit `description`. The response carries no
   identity. Identity is the `sub` claim of the `id_token` in
   `<geminiDir>/antigravity-cli/antigravity-oauth-token` (`{token:
   {access_token, token_type, refresh_token, expiry}, auth_method:
   "consumer", id_token}`, with `email` beside `sub`). The CLI handles auth
   internally: the file token had expired while `/usage` still returned live
   data, and with `HOME` pointed elsewhere it fails `authentication failed or
   timed out` — the location field is `geminiDir`, default `~/.gemini`, with
   no environment override found (no config/auth flags in `agy --help`, no
   `*_HOME` / `*_CONFIG` names in the binary). One active account:
   `<geminiDir>/google_accounts.json` holds `{active, old: []}` and
   `selectedAuthType` is `"oauth-personal"`. Fallback:
   `<geminiDir>/oauth_creds.json` holds the Gemini CLI OAuth login
   (`{access_token, scope, token_type, id_token, expiry_date,
   refresh_token}`); `POST
   https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with
   `{"project"}` (the project via `:loadCodeAssist`) returns `{buckets:
   [{modelId, tokenType, remainingFraction, resetTime}]}` — request counts,
   never tokens, best effort. Not probed live: the recorded `access_token`
   expired 2025-07 and tokens are never refreshed. Scrubbed fixture:
   `src/sources/testing/antigravity-usage.json`, decoded by the draft
   `AntigravityUsage` Schema.
4. **opencode (recorded 2026-10-04, task 15).** The store is
   `<dataDir>/auth.json`, the location field being `dataDir`:
   `$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`, per `opencode
   debug paths`. An `XDG_DATA_HOME` override moves the data dir and
   `OPENCODE_AUTH_CONTENT` replaces the store content inline (both confirmed
   live); `OPENCODE_GO_API_KEY` appears nowhere in the binary and stays a
   slash-usage-only override. Entries are keyed by provider id with
   `{type: "oauth", access, refresh, expires}` or `{type: "api", key}`
   shapes; the recorded store holds `github-copilot` (oauth) and
   `openrouter`, `opencode`, `ollama`, `nvidia`, `opencode-go` (api). `GET
   https://opencode.ai/zen/go/v1/usage` with the `opencode-go` Bearer key
   (the `opencode` key returns the identical pool) answers HTTP 200
   `application/json` carrying only `usage.rolling`, `usage.weekly` and
   `usage.monthly`, each with `status` (`"ok"` observed), `percent` in
   percentage units and ISO `resetsAt`: rolling resets in ~5h, weekly Monday
   00:00Z (a calendar week), monthly on a 30-day cycle (recorded
   2026-10-16, not a calendar month). The response carries no identity, plan
   or dollar amount: dollar caps live per model per plan in the Go docs
   ($15/$30/$60/Unlimited monthly on Go; 5h 20%, week 50%), so the $12/$30/$60
   slices are the top-tier Go-plan caps, not endpoint data. A bogus key 401s
   with `{"type":"error","error":{"type":"AuthError","message":"Unauthorized"}}`;
   the 403 EntitlementError is unprobed (no unsubscribed key exists here).
   No rate-limit headers appear on the 200 or the 401; the shared back-off
   applies unseen. No identity endpoint accepts an API key
   (`console/api/user` and `console/api/orgs` 401; `zen/go/v1/{user,
   account, me, subscription, status, limits}` and `zen/v1/user` 404), so the
   Go account id falls back to the store location and both keys merge into
   one row. Key map: `openai` (ChatGPT Plus/Pro OAuth, zero-setup) routes
   through the OpenAI fetcher with identity `metadata.accountID`
   (`openai-codex` occurs in the binary only inside the
   `opencode-openai-codex-auth` OAuth redirect marker, never as a store
   key); an `anthropic` oauth entry routes through the Anthropic fetcher but
   is expected absent (API key normally; subscription login only via
   unbundled third-party plugins since 1.3.0); `opencode`/`opencode-go`
   read Go usage; every other key is listed by `--sources` as unsupported.
   Neither login was present on the recorded machine, so task 21 decodes
   both defensively. Scrubbed fixtures:
   `src/sources/testing/opencode-go-usage.json` and
   `src/sources/testing/opencode-auth.json`, decoded by the draft
   `OpenCodeGoUsage` and `OpenCodeAuthStore` Schemas.

## 1. Domain

- **Provider** gains `opencode`, `google-antigravity`, `cursor` and `muse`.
- **Source** gains one tag per harness: `muse`, `cursor`, `antigravity` and
  `opencode`. Each carries its single location field, following the existing
  `configDir` / `home` / `agentDir` pattern; the spikes in §0 fix the exact
  field per source. `sourceKey`, `fallbackAccountId` and the merge in
  `mergeAccounts` extend mechanically.
- Window classification and `usedRatio` are unchanged. A Cursor calendar month
   classifies as `month`; OpenCode percent windows (shares of the plan cap,
   not dollar amounts) normalise to `usedRatio`
   like any percent; Antigravity `remaining_fraction` inverts to
  `1 - remaining` at the edge, so the domain never sees a remaining value.

## 2. Sources

### `muse`

- **Discovery:** `<configDir>/auth.json`, `configDir` being
  `~/.config/muse`, `XDG_CONFIG_HOME` or `MUSE_AUTH_PATH`; then the
  `ai.meta.dev.credentials` Keychain item when the login keeps the token out
  of the file. Muse writes that item from its own unsigned binary, so any
  other reader gets a Keychain password dialog (the no-UI Keychain query flag
  does not suppress it). The read is therefore opt-in: without
  `allowKeychain` (config file, `--allow-keychain`, or the `Usage` call
  option) discovery only checks the item exists by its attributes, which never
  prompts, and the login is `Unknown{needs-approval}` under the account id
  from the auth file's `user_email`. With it, the read is read-only, waits two
  minutes for the person to answer, and is shared for a minute so a run reads
  the item once. macOS itself shows that one read's dialog twice when the
  person clicks "Allow"; "Always Allow" ends both. Never the refresh token.
- **Identity:** `user_email` in the key response (§0.1). A login whose key
  read fails keeps the auth file's `user_email` as its id, so the account
  stays the same and a failed fetch serves the last snapshot as stale.
- **Endpoint:** `POST https://api.meta.ai/muse-code/key` as above, Bearer
  login, redirects refused so the token only reaches that host.
  `subs_usage.window` is the rolling window and `subs_usage.weekly` the
  weekly one; resets arrive as epoch seconds; `subs_tier_name` is the plan.
- **No windows:** an inactive subscription (`is_subs_active` false) or an
  API-key login carries no subscription and is `Unknown{unsupported-plan}`.
  An active subscription also comes back without `subs_usage` in two
  opposite states, and the response alone cannot tell them apart: while
  any window is spent, and while no window is open. On 2026-10-11 it did
  with the week spent, minutes after the TUI recorded a `quota_hit`, and
  on 2026-10-12 after a 429 for the spent 5h window. After that window
  reset at 20:45Z it stayed missing until 2026-10-13T03:45Z, through use
  that did not count against the subscription; one counted call then
  brought it back, with the new 5h window resetting exactly 5h after that
  call. A further probe on 2026-10-17T00:09Z, after a counted call opened
  a window, returned `subs_usage` again (5h 10%, week 11%). The client
  (1.4.4) types the field as optional; its other source of usage is a
  `subscription` event on model streams, which slash-usage does not open.
  That read is `Unknown{no-windows}`, not `unsupported-plan` (the plan
  has windows) and not `rate-limited` (nothing is spent while no window
  is open, and no back-off is recorded), and the cache serves the last
  snapshot as stale.
- There is no machine-readable quota command and no files path. The TUI
  `/usage` (1.4.4) shows session tokens and a subscription block fed by the
  same key response; when that response omits `subs_usage`, the block reads
  "Currently unavailable" (seen 2026-10-11).

### `cursor`

- **Discovery:** the editor session first (`<userDir>/globalStorage/state.vscdb`
  `cursorAuth/accessToken`; `glass.lastSignedInAuthId` was absent on the
  recorded machine), then the CLI agent token (Keychain item
  `cursor-access-token`, §0.2). Both resolve to the same account and merge.
- **Identity:** the JWT `sub`, decoded locally without a network probe.
- **Endpoint:** `GET https://cursor.com/api/usage-summary` with cookie
  `WorkosCursorSessionToken=<userId>%3A%3A<JWT>` (`userId` is the `sub`
  after its last `|`) and an `Origin` header, sent though not required for
  the GET. Cursor bills monthly: the reset is the billing-cycle end, and
  the windows are the per-pool used/limit pairs with `scope` naming the
  pool (Cursor models, other models). On-demand spend/limit is a separate
  dollar cap on the same cycle. A Grok Bot weekly lane, when present, is
  best effort and never fails the monthly bars.
- No CLI quota command and no files path exist; the spike confirms.

### `antigravity`

- **CLI:** `agy -p "/usage" --output-format json` (alias `/quota`). It
  starts no agent turn and consumes no inference quota, so it is safe to
  poll. Buckets give `remaining_fraction` and `reset_time`; `scope` names
  the bucket or model group, and the span classifies from the reset
  duration.
- **Endpoint:** the Cloud Code Assist `retrieveUserQuota` call with the
  Gemini CLI OAuth login (`~/.gemini/oauth_creds.json`) is the fallback when
  `agy` is not signed in. It returns remaining requests, never tokens, and
  is best effort.
- **Discovery:** the `agy` binary, which handles authentication internally;
  `<geminiDir>/antigravity-cli/antigravity-oauth-token` (`geminiDir` default
  `~/.gemini`, no environment override, §0.3) for identity only, never its
  refresh token.
- **Identity:** the `sub` claim of the `id_token` in
  `antigravity-oauth-token`; the `/usage` response carries no identity (§0.3).
- There is no files path: conversation databases hold no usage.

### `opencode`

OpenCode is two things: the Go subscription quota, and OpenCode's provider
logins as a source. One `opencode` source discovers both.

- **Go discovery:** `OPENCODE_GO_API_KEY` first, then `<dataDir>/auth.json`
  (`$XDG_DATA_HOME/opencode`, else `~/.local/share/opencode`;
  `OPENCODE_AUTH_CONTENT` replaces the store content, §0.4). OpenCode v2
  writes no `auth.json`; when it is absent, the active rows of the
  `credential` table in `<dataDir>/opencode.db` are the store, read through
  a read-only `sqlite3` subprocess (task 42).
- **Go endpoint:** `GET https://opencode.ai/zen/go/v1/usage` with the Bearer
  key. The response carries only the three percent windows
  (rolling/weekly/monthly with `status`, `percent`, `resetsAt`); percent
  yields `usedRatio`. It carries no dollar amounts, so dollar remaining
  stays out: the $12/$30/$60 caps are the top-tier Go-plan slices in the
  docs, and caps vary per model and plan. A 401 `AuthError` means a bad key
  (`Unknown{auth-expired}`); a 403 EntitlementError (unprobed) means no Go
  subscription and is `Unknown{unsupported-plan}`.
- **Go identity:** the endpoint returns no identity, so the account id is the
  store-location fallback (§0.4). The `opencode` and `opencode-go` keys read
  the same pool and merge into one account.
- **Provider logins:** the authentication store is read like pi's: the
  `openai` entry (ChatGPT OAuth, identity `metadata.accountID`) and an
  `anthropic` oauth entry route through the existing endpoint fetchers;
  `anthropic` API-key entries hold no subscription and are ignored for
  quota. Other keys are listed by `slash-usage --sources` as
  not yet supported and otherwise ignored. Local request-count estimates
  are not vendor truth: missing stays absent.
- There is no CLI quota command and no files path.

## 3. Config

Extra locations per new source, following the existing pattern, plus each
harness's documented environment override:

| source       | extra field | environment                                |
| ------------ | ----------- | ------------------------------------------ |
| `muse`       | `configDir` | `MUSE_AUTH_PATH`, `XDG_CONFIG_HOME`        |
| `cursor`     | `userDir`     | none found (§0.2)                          |
| `antigravity`| `geminiDir`  | none found (§0.3)                          |
| `opencode`   | `dataDir`   | `XDG_DATA_HOME`, `OPENCODE_AUTH_CONTENT`, `OPENCODE_GO_API_KEY` (§0.4) |

Account names and hidden flags work for the new account ids unchanged.

## 4. Usage wiring

`diagnoseAll` gains one loop per new source (default location plus config
extras), `readLive` gains one branch per source tag following the fetch order
in §2, and `fallbackAccountId` covers the new tags. `firstSuccess`, the
cache, the per-account lock and the 429 back-off are reused unchanged.

## 5. The CLI

No new flags. The table, `--json` and `--sources` render the new accounts
directly. Passive `observe` stays Claude-only in this milestone.

## 6. Testing

- Sources: recorded, scrubbed fixtures per vendor (endpoint JSON, the `agy`
  `/usage` exchange, the Cursor summary, the OpenCode store) behind fake
  HTTP, process and file-system layers. No test touches the network, the
  Keychain, or a live SQLite database.
- Cache: unchanged; the slow tier gains the real-process `agy` spawn test.
- Live: `SLASH_USAGE_LIVE=1 bun test test/live` reads the new accounts on a
  logged-in machine. Never in CI.

## 7. Done when

- `slash-usage` shows the person's Muse, Cursor, Antigravity and OpenCode
  accounts with windows, or `Unknown` with the reason from §2 when a login
  carries no subscription.
- Same-account logins across harnesses merge into one row with both sources,
  proven by a fixture test and, where both are logged in, the live test.
- `bun run check:all` passes.
