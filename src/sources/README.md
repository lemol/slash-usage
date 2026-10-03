# sources

One file per source (`claude-code`, `codex`, `pi`): discover credentials,
resolve each to an `AccountId`, fetch windows in the order cli, endpoint,
files. Endpoint fetchers belong to their provider so any source holding its
credential can use them. Recorded, scrubbed fixtures live in `testing/`.

Imports `domain` only. Never writes a harness credential, never refreshes a
token.

Claude Code discovery and the Anthropic provider are implemented (task 04).
Codex and pi remain for tasks 05–06.

`discoverClaudeCode({ configDir? })` returns a source and a redacted credential.
It reads the `Claude Code-credentials` Keychain item first, falling back to
`<configDir>/.credentials.json` when the item is unavailable or has no decodable
Claude login. An expired but decodable login is reported as expired; it is not
silently replaced with a potentially different account. The directory defaults
to `CLAUDE_CONFIG_DIR`, then `$HOME/.claude`.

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
