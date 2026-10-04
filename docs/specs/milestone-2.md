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
2. **cursor.** Find the CLI agent token path and confirm whether it shares the
   editor login; confirm the macOS `state.vscdb` location; confirm
   `GET https://cursor.com/api/usage-summary` with the
   `WorkosCursorSessionToken` cookie and an `Origin` header returns the
   monthly pools and billing-cycle bounds; note any rate limiting.
3. **antigravity.** Confirm `agy -p "/usage" --output-format json` returns
   `command.data.groups[].buckets[]` with `remaining_fraction` and
   `reset_time` without starting an agent turn; find the agy configuration
   directory, multi-account behaviour and environment override; confirm the
   Cloud Code Assist `retrieveUserQuota` fallback via
   `~/.gemini/oauth_creds.json`.
4. **opencode.** Find the OpenCode authentication file; confirm
   `GET https://opencode.ai/zen/go/v1/usage` returns the three dollar windows;
   map the provider-login keys in the store onto the existing providers.

## 1. Domain

- **Provider** gains `opencode`, `google-antigravity`, `cursor` and `muse`.
- **Source** gains one tag per harness: `muse`, `cursor`, `antigravity` and
  `opencode`. Each carries its single location field, following the existing
  `configDir` / `home` / `agentDir` pattern; the spikes in §0 fix the exact
  field per source. `sourceKey`, `fallbackAccountId` and the merge in
  `mergeAccounts` extend mechanically.
- Window classification and `usedRatio` are unchanged. A Cursor calendar month
  classifies as `month`; OpenCode dollar percentages normalise to `usedRatio`
  like any percent; Antigravity `remaining_fraction` inverts to
  `1 - remaining` at the edge, so the domain never sees a remaining value.

## 2. Sources

### `muse`

- **Discovery:** `<configDir>/auth.json`, `configDir` being
  `~/.config/muse`, `XDG_CONFIG_HOME` or `MUSE_AUTH_PATH`; then the
  `ai.meta.dev.credentials` Keychain item when the login keeps the token out
  of the file. Reads are read-only with a bounded prompt deadline, as with
  the Claude Code Keychain item. Never the refresh token.
- **Identity:** `user_email` in the key response (§0.1).
- **Endpoint:** `POST https://api.meta.ai/muse-code/key` as above, Bearer
  login, redirects refused so the token only reaches that host.
  `subs_usage.window` is the rolling window and `subs_usage.weekly` the
  weekly one; resets arrive as epoch seconds; `subs_tier_name` is the plan.
- **No windows:** an inactive subscription (`is_subs_active` false) or an
  API-key login carries no subscription and is `Unknown{unsupported-plan}`.
- There is no machine-readable quota command (the TUI `/usage` shows session
  cost only) and no files path.

### `cursor`

- **Discovery:** the editor session first (`state.vscdb`
  `cursorAuth/accessToken` or `glass.lastSignedInAuthId`, Keychain item
  `cursor-access-token`), then the CLI agent token (§0.2). Both resolve to
  the same account and merge.
- **Identity:** the JWT `sub`, decoded locally without a network probe.
- **Endpoint:** `GET https://cursor.com/api/usage-summary` with the session
  cookie and an `Origin` header. Cursor bills monthly: the reset is the
  billing-cycle end, and the windows are the per-pool used/limit pairs with
  `scope` naming the pool (Cursor models, other models). On-demand
  spend/limit is a separate dollar cap on the same cycle. A Grok Bot weekly
  lane, when present, is best effort and never fails the monthly bars.
- No CLI quota command and no files path are expected; the spike confirms.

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
  the spike fixes the configuration directory and environment override.
- **Identity:** the Google user identifier in the quota response (§0.3).
- There is no files path: conversation databases hold no usage.

### `opencode`

OpenCode is two things: the Go subscription quota, and OpenCode's provider
logins as a source. One `opencode` source discovers both.

- **Go discovery:** `OPENCODE_GO_API_KEY` first, then the OpenCode
  authentication file (§0.4).
- **Go endpoint:** `GET https://opencode.ai/zen/go/v1/usage` with the Bearer
  key. The response carries the three dollar windows ($12 per 5 hours, $30
  per week, $60 per month); percent yields `usedRatio`, and dollar remaining
  derives as `limit * (100 - percent) / 100`. A `403 EntitlementError` means
  no Go subscription and is `Unknown{unsupported-plan}`.
- **Go identity:** the stable user identifier in the usage response (§0.4).
- **Provider logins:** the authentication store is read like pi's: the
  `anthropic` and `openai-codex` entries route through the existing
  endpoint fetchers, other keys are listed by `slash-usage --sources` as
  not yet supported and otherwise ignored. Local request-count estimates
  are not vendor truth: missing stays absent.
- There is no CLI quota command and no files path.

## 3. Config

Extra locations per new source, following the existing pattern, plus each
harness's documented environment override:

| source       | extra field | environment                                |
| ------------ | ----------- | ------------------------------------------ |
| `muse`       | `configDir` | `MUSE_AUTH_PATH`, `XDG_CONFIG_HOME`        |
| `cursor`     | (spike §0.2)| (spike §0.2)                               |
| `antigravity`| (spike §0.3)| (spike §0.3)                               |
| `opencode`   | (spike §0.4)| `OPENCODE_GO_API_KEY`                      |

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
