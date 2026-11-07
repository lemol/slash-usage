# sources

One file per source (`claude-code`, `codex`, `pi`, `muse`, `cursor`, `antigravity`, `opencode`): discover credentials,
resolve each to an `AccountId`, fetch windows in the order cli, endpoint,
files. Endpoint fetchers belong to their provider so any source holding its
credential can use them. Recorded, scrubbed fixtures live in `testing/`.

Imports `domain` only. Never writes a harness credential, never refreshes a
token.

Claude Code discovery, Anthropic provider, Codex source, OpenAI provider,
pi source, Muse source, Cursor source, Antigravity source and OpenCode source are implemented (tasks 04–06, 18–21).

`discoverClaudeCode({ configDir?, skipKeychain? })` returns a source and a redacted credential.
It reads the `Claude Code-credentials` Keychain item first, falling back to
`<configDir>/.credentials.json` when the item is unavailable or has no decodable
Claude login. An expired but decodable login is reported as expired; it is not
silently replaced with a potentially different account. The directory defaults
to `CLAUDE_CONFIG_DIR`, then `$HOME/.claude`. With `skipKeychain` the Keychain
is never consulted and only the directory file is read (extra directories;
the Keychain holds the default login only).

`Keychain.layer` needs Effect's `ChildProcessSpawner`; discovery needs
`FileSystem`, `Path` and `Keychain`. Platform services belong at the composition
root. Non-macOS readers skip the Keychain command. Command access is bounded to
five seconds, uses fixed arguments, discards stderr and never modifies an item.

`Anthropic.layer` needs Effect's `HttpClient`. `resolve(credential, source)` uses
the profile's organisation UUID as the quota identity and reuses it for that
credential object within the layer. New credentials resolve independently.
`read(account, credential)` returns an endpoint snapshot; both operations reject
expired tokens and missing `user:profile` scope before requesting anything.
Requests are bounded to fifteen seconds and are never retried by this module.
The shared cache will own back-off and persistent identity integration.

`readClaudeCode(options?)` composes discovery, identity and usage for a single
uncached read. Failures are domain `ReadError`s; the Usage service will map them
to `Unknown` or stale cache readings. Discovery can fail before a stable account
ID is known, so it does not invent an account identity.

Every non-null `five_hour`, `seven_day` and `seven_day_*` entry is decoded,
except `*_breakdown` telemetry. Null and missing windows stay absent;
`extra_usage` is ignored for milestone 3. Percentages become fractions,
over-limit values clamp to one, invalid fields produce safe decode
diagnostics, and HTTP 429 preserves numeric or IMF-fixdate `Retry-After`.
Subscription type takes precedence over rate-limit tier; a Max subscription with
a known multiplier is named `max_5x` or `max_20x`. When subscription is absent
or null, known multipliers are normalized to `max_5x` or `max_20x`.

Pro usage and profile fixtures in `testing/` are recorded from live endpoints
and scrubbed; Max, enterprise and changed-shape fixtures are synthetic (live
recording of an enterprise account remains outstanding per milestone 1 / task
07). Unit tests use fake HTTP, Keychain, process and file-system layers
exclusively.

`discoverCodex({ home?, codexBinary? })` returns a `codex` source and redacted
`OpenAICredential`. It reads `<home>/auth.json` (defaults to `CODEX_HOME`, then
`$HOME/.codex`). The access token is redacted and refresh tokens are discarded.
The account ID resolves from `tokens.account_id` (or camelCase `tokens.accountId`).

`OpenAI.layer` needs Effect's `HttpClient`. `resolve(credential, source)` constructs
an `Account` with identity `openai:<accountId>`. `read(account, credential)` makes a
`GET` request to `https://chatgpt.com/backend-api/wham/usage` with Bearer auth and
`ChatGPT-Account-Id` header. Windows are classified by duration (`limit_window_seconds`),
never by `primary` or `secondary` field position (e.g. Codex's primary is often weekly).
HTTP 429 parses numeric or IMF-fixdate `Retry-After`.

`readCodex(options?)` implements the fall-through order:
1. **cli:** `codex app-server` JSON-RPC over stdio (`initialize` followed by
   `account/rateLimits/read`), retrying an empty answer once.
2. **endpoint:** `OpenAI.read` against the ChatGPT usage endpoint using the discovered token.
3. **files:** Rollout session JSONL events (`<home>/sessions/**/rollout-*.jsonl`),
   filtering `token_count` events with `rate_limits.limit_id: "codex"`. The newest event's
   timestamp becomes `observedAt`.

Codex fixtures in `testing/` cover CLI responses, rollout session JSONL events,
and endpoint responses. Unit tests run purely in-memory using fake process, HTTP, and file-system
layers. The real process-spawning app-server test is tagged `.slow.test.ts` and runs in the slow tier.

`discoverPi({ agentDir? })` returns a `pi` source, the supported credentials,
and every unsupported store key. It reads `<agentDir>/auth.json` (defaults to
`PI_CODING_AGENT_DIR`, then `$HOME/.pi/agent`). The `anthropic` entry becomes
a Claude credential (the stored entry keeps no scope list, so the login's
known scopes stand in, including `user:profile` which the Anthropic provider
requires; the entry stores no plan or tier, so plan stays unknown and the
endpoint reports windows only) and the `openai-codex` entry a
ChatGPT credential whose `accountId` is both the identity and the
`ChatGPT-Account-Id` header. Other non-null keys are listed in `unsupported` for
`slash-usage --sources` and otherwise ignored (null entries count as absent).
Refresh tokens are discarded;
tokens are used read-only and pi refreshes under its own lock.

`readPiAnthropic(discovery)` and `readPiOpenAI(discovery)` read one login
through the Anthropic and OpenAI endpoint fetchers; `readPi(options?)` reads
every supported login and returns each snapshot. A failing login does not hide
the others; with no successful read the first failure is reported, or
`no-credential` when the store holds no supported login.

`discoverCursor({ userDir? })` returns a `cursor` source with the editor
session and the CLI agent token. The editor login is read from
`<userDir>/globalStorage/state.vscdb` (`cursorAuth/accessToken`) through a
read-only `sqlite3` subprocess (`file:…?mode=ro`, never the refresh token);
the CLI login is the `cursor-access-token` Keychain item. `userDir` defaults
to the platform Cursor `User` directory and there is no environment override.
Identity is the locally decoded JWT `sub` in both legs, so both resolve to one
account and merge; a malformed leg is skipped, and no expiry is checked
locally. Discovery needs `Config`, `CursorKeychain` and the Effect process
spawner; no file-system access and no live database in tests.

`resolveCursor(credential, source)` builds the `cursor:<sub>` account without
a network probe. `readCursor(options?)` fetches `GET
https://cursor.com/api/usage-summary` with cookie
`WorkosCursorSessionToken=<userId>%3A%3A<JWT>` (the `sub` after its last `|`)
and an `Origin` header, trying the editor session first and falling through to
the CLI token only on `auth-expired`. Monthly pools are `month` windows
resetting at the billing-cycle end (`cursor-models`, `other-models`, an
unscoped fallback, and the `on-demand` dollar cap); a missing pool stays
absent and zero windows is `unsupported-plan`. The Grok Bot lane (`POST
…/get-sand-usage-status`) is best effort and never fails the monthly bars.
HTTP 429 preserves numeric or IMF-fixdate `Retry-After`.

`discoverMuse({ configDir?, skipKeychain? })` reads `<configDir>/auth.json` (`MUSE_AUTH_PATH`, else an absolute `$XDG_CONFIG_HOME/muse/auth.json`, else `$HOME/.config/muse/auth.json`). `MUSE_AUTH_PATH` is the file; the source records its directory. A token-less file then reads Keychain item `ai.meta.dev.credentials`, unless `skipKeychain`, and only with `allowKeychain`: that read shows a macOS password dialog. Without it, `MuseKeychain.exists` checks the item by its attributes (no dialog) and a present item is `ReadError` `needs-approval`; `museAuthEmail` gives the auth file's `user_email` so Usage keeps the account id. `MuseKeychain.read` waits two minutes and shares its outcome for a minute. The access token is redacted and refresh tokens are discarded. An API-key login is `ReadError` `unsupported-plan`. `Muse.read` POSTs `https://api.meta.ai/muse-code/key` with `{"onboard":false}`, `x-api-version: 1.0.0`, and the bearer token; redirects are refused; the bound is 15 seconds. Identity is `user_email`. `subs_usage.window` is rolling and `subs_usage.weekly` is weekly. An active subscription that reports no windows — `subs_usage` withheld while a window is spent or while no window is open — is `ReadError` `no-windows`, with no back-off recorded. `readMuse` composes the two. Failures stay `ReadError` until Usage maps them.

`discoverAntigravity({ geminiDir?, agyBinary? })` returns an `antigravity` source
with identity derived from the `sub` claim of the `id_token` in
`<geminiDir>/antigravity-cli/antigravity-oauth-token`, falling back to
`<geminiDir>/oauth_creds.json`. `geminiDir` defaults to `$HOME/.gemini`.

`resolveAntigravity(discovery)` builds the `google-antigravity:<sub>` account.
`readAntigravity(options?)` executes CLI first: spawning `agy -p "/usage"
--output-format json`, mapping groups and buckets with inverted `usedRatio`
(`1 - remaining`), falling through to the Cloud Code Assist
`retrieveUserQuota` endpoint fallback when `agy` execution fails.

`discoverOpenCode({ dataDir? })` resolves the store directory (explicit `dataDir`, else absolute `$XDG_DATA_HOME/opencode`, else `$HOME/.local/share/opencode`). Store content is read from `OPENCODE_AUTH_CONTENT` when set to a non-empty value (an empty value counts as unset and the file is read), otherwise `<dataDir>/auth.json`. When `auth.json` is absent (OpenCode v2), the active rows of the `credential` table in `<dataDir>/opencode.db` are read through a read-only `sqlite3` subprocess (`file:…?mode=ro`, newest row per integration): a `{"type":"key","key":…}` value under `opencode-go` or `opencode` is the Go key, and every other integration is reported in `unsupported`, since its v2 value shape is unrecorded. No database, no `sqlite3` or unreadable output counts as an empty store. The `account` tables are never read. The Go API key prefers `OPENCODE_GO_API_KEY`, falling back to `opencode-go`, then `opencode`. The env Go key is independent of the store file: with it set, an unreadable, corrupt, or partly malformed store still discovers the Go account (provider logins that decode are kept; the bad store/login stays diagnosable through a discovery without the env key, which keeps failing `unreachable`/`shape-changed`). Routed provider logins extract `anthropic` OAuth (with standard Claude Code scopes) and `openai` OAuth (with `metadata.accountID`). Other non-null keys (e.g. `openai-codex`, `openrouter`) are reported in `unsupported`. `readOpenCodeGo` fetches `GET https://opencode.ai/zen/go/v1/usage` with the Bearer key and maps the three account-level percent windows (`rolling` to `5h`, `weekly` to `week`, `monthly` to `month`); the endpoint carries no dollar amounts. `readOpenCodeAnthropic` and `readOpenCodeOpenAI` route logins through the Anthropic and OpenAI provider fetchers. `readOpenCode` composes them; a failing read does not hide snapshots from other logins.
