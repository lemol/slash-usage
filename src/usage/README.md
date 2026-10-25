# @lemol/slash-usage/usage

The Usage service (`all`, `snapshot`, `observe`) and the passive-observation
parsers. The only module that wires `sources`, `cache` and `config` together.

- `Usage.ts`: the `Usage` service. `Usage.layer({ configPath })` needs
  `Cache`, the `Anthropic`/`OpenAI` providers, `Keychain`, and Effect's
  `FileSystem`, `Path` and `ChildProcessSpawner`; calls then need only
  `Usage` in context (the caller's `ConfigProvider` supplies discovery
  environment, defaulting to the process environment). `all` discovers
  accounts (default locations plus the config's extras), merges them by
  `AccountId`, applies config names and hidden flags, and reads each through
  the cache. `snapshot` reuses kept credentials while valid (file stat or
  bounded Keychain TTL), otherwise re-discovers the account's own sources,
  read-only. `observe` records a passive
  snapshot. A source without a usable login is skipped here;
  `slash-usage --sources` (task 08) reports those.
- `passive.ts`: `fromClaudeRateLimitEvent` (stream-json, utilisation 0–1)
  and `fromClaudeStatusline` (`used_percentage` 0–100). Both accept a parsed
  object or raw JSON text; reset times accept epoch seconds (as recorded
  live) or ISO strings. Either is the way in for accounts whose endpoint
  reports no windows (Claude enterprise plans).
- `testing.ts`: `testLayer` with fake accounts and reads over a real `Cache`.

Fetch order per source is cli → endpoint → files; the first success wins.
When every way fails, the most informative failure wins — a missing binary
(`unreachable`) never masks an expired token — and the cache turns it into a
stale snapshot or `Unknown`.

Fixtures in `testing/`: `claude-rate-limit-event.json` is a recorded
stream-json event with secrets replaced (its `resetsAt` values are epoch
seconds, read off a corpus of recorded Claude Code stream-json runs that held
one real `rate_limit_event`); `claude-statusline.json` is constructed per the spec —
no recorded statusline payload exists in that corpus.
