# slash-usage architecture

slash-usage reports how much of each coding-agent subscription is left: per
account, each quota window's used share and its reset time. It answers what
`/usage` in Claude Code and `/status` in Codex answer, for every account on
the machine at once, as a library and a CLI.

It ships as one Bun + Effect 4 package, `@lemol/slash-usage`, with a subpath
export per module: agent orchestrators can route work by what is left,
dashboards can show it, and a person can just run `slash-usage`.

## Principles

1. **Accounts, not harnesses.** A quota belongs to an account at a provider.
   A harness is only one place a login to that account lives. pi logged into a
   ChatGPT subscription and Codex CLI logged into the same one are one account
   with two sources, and are reported once.
2. **Unknown is a value.** Data a source did not give is absent, never 0%. An
   account that cannot be read is `Unknown` with a reason, so a caller decides
   what unknown means.
3. **Read-only toward harnesses.** slash-usage never writes a harness's
   credential store and never refreshes its tokens. Harnesses refresh on their
   own schedule and under their own locks; racing them can log the person out.
   An expired token is `Unknown{auth-expired}`. Nor does a read show a system
   prompt the caller did not ask for: a credential behind a Keychain password
   dialog is `Unknown{needs-approval}` until the caller allows it.
4. **Gentle on undocumented endpoints.** Most quota endpoints are
   undocumented and rate-limited. Every process shares one on-disk cache and
   one fetch per account at a time; a 429 backs off.
5. **The official CLI first, when it reports windows.** A harness's own
   machine-readable command is preferred over reading its credential, but
   only when it actually returns the windows (`claude -p /usage` returns a
   behaviour breakdown, not windows; `codex app-server` returns windows).
6. **Parse once at the edge.** Every vendor response is decoded with
   `Schema` into the domain types below. A response that no longer decodes is
   `Unknown{shape-changed}` with the decode error: the early warning that a
   vendor moved.

## Domain model

`domain` is pure: it imports only `effect`. Time arrives as an argument.

- **Provider.** Who owns a quota: `anthropic`, `openai` (ChatGPT/Codex),
  `opencode`, `google-antigravity`, `cursor`, `muse`.
- **Account.** One quota pool at a provider.
  `AccountId = <provider>:<stable id>`: the Claude profile/organisation id,
  the ChatGPT `account_id`. It carries an optional person-given `name`, the
  `plan` when a source knows it (`max_5x`, `pro`, `enterprise`, …), and the
  sources that saw it. Two logins to different accounts of one provider are
  two accounts.
- **Source.** One place a credential or a signal lives:
  `claude-code(configDir)`, `codex(home)`, `pi(agentDir)`,
  `muse(configDir)`, `cursor(userDir)`, `antigravity(geminiDir)`,
  `opencode(dataDir)`. A source
  *discovers* credentials; each resolves to an `AccountId`; credentials that
  resolve to the same id merge into one account.
- **Window.** One quota window, normalised:
  `{ span: "5h" | "week" | "month" | Duration, scope?: string, usedRatio:
  0..1, resetsAt?: Instant }`. `scope` names a model or model group
  (`opus`, `sonnet`). The span is classified from the reported duration,
  never from a field's position: Codex's "primary" window is often weekly.
- **Snapshot.** `{ account, windows, observedAt, via: "cli" | "endpoint" |
  "files" | "passive", stale: boolean, failure?: { reason, detail } }`.
  `failure` is present exactly when `stale` is true, with the same `reason`
  values as `Unknown`.
- **Reading.** `Snapshot | Unknown{ reason, detail }`, with `reason` one of
  `no-credential`, `needs-approval`, `auth-expired`, `unsupported-plan`,
  `no-windows`, `rate-limited`, `shape-changed`, `unreachable`.
  `needs-approval` means the read would show a system prompt the caller has
  not allowed. `no-windows` means an active subscription reported no quota
  windows this time: the plan has windows, but none were reported, so
  nothing about usage is known and no back-off is recorded.

## Modules

```
src/
  domain/    the model above, window classification, account merge (pure)
  sources/   one file per source: discover credentials, resolve identity,
             fetch windows; recorded fixtures in testing/
  cache/     the shared on-disk store and per-account lock
  config/    optional config file → Schema
  usage/     the Usage service: wires sources, cache and config
  cli/       `slash-usage`: a composition root
```

`sources`, `cache` and `config` import `domain`, never each other. `usage` is
the only place they are wired together, and only `cli` and library users use
`usage`. `effect` is an exact peer dependency.

### Sources and fetch order

A source offers up to three ways to read an account, tried in this order:

1. **cli:** the harness's own machine-readable command
   (`codex app-server`, JSON-RPC `account/rateLimits/read`).
2. **endpoint:** the provider's quota endpoint, called with the source's
   stored token, read-only (`GET api.anthropic.com/api/oauth/usage`,
   `GET chatgpt.com/backend-api/wham/usage`). Endpoint fetchers belong to the
   provider, so any source holding a credential for it can use them: pi's
   `openai-codex` login reads ChatGPT windows without Codex installed.
3. **files:** what the harness wrote locally (Codex's rollout JSONL
   `token_count` events, `limit_id: "codex"` only).

### The Usage service

- `all(options)` discovers accounts and returns a `Reading` for each.
- `snapshot(account, { maxAge, refresh })` returns one account's reading.
- `observe(snapshot)` records a passive snapshot a caller saw for free
  (Claude Code's stream-json `rate_limit_event`, Claude Code's statusline input). It is
  kept when it is newer than the cached one. For accounts whose endpoint
  returns no windows (Claude enterprise plans), it is the only source.

Reading an account: a cached snapshot younger than `maxAge` (default 5 min)
is returned at once. Otherwise the account's lock is taken, the cache is
re-read (another process may just have fetched), and the fetch order above
runs. A failed fetch returns the last snapshot marked `stale`, carrying the
failure's `reason` and `detail`, or `Unknown` when there is none; the next
success clears it. A 429 records a back-off (`retryAfter`, or doubling) that
every process honours.

### Cache

One directory under the XDG cache home (`~/.cache/slash-usage/`), one file
per account plus its lock and back-off. It holds observations, not truth: it
can be deleted at any time.

### Config

Optional. It names accounts, adds sources (a second Claude config dir, a
non-default pi agent dir), and hides accounts. Without it, discovery uses
each harness's default locations and its documented environment overrides
(`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PI_CODING_AGENT_DIR`).

## Milestones

1. **Core, Claude and Codex.** The model, the cache, the Usage service,
   passive observation and the CLI; the `claude-code`, `codex` and `pi`
   sources. Done when pi's Codex login and Codex CLI read as one account.
   [Spec](specs/milestone-1.md).
2. **The rest of the harnesses.** OpenCode (the Go subscription's three
    account-level percent windows — 5h/week/month `usedRatio`s with resets
    and no dollar amounts — and OpenCode's provider logins as a source),
   Antigravity (`agy -p /usage --output-format json`, the cloudcode quota
   summary), Cursor (`cursor.com/api/usage-summary`, a monthly cycle), and
   muse, which starts with a spike: nothing yet says where muse exposes its
   window. GitHub Copilot fits the same shape and waits until someone uses it.
3. **API spend.** Pay-as-you-go accounts (Anthropic and OpenAI API keys,
   OpenRouter, OpenCode Zen's balance): spend and balance instead of windows,
   with optional budgets. A `Reading` gains a `balance` alongside `windows`
   rather than replacing them.
4. **History.** A time series of snapshots: burn rate per window, and when a
   window is expected to run out. The cache stays an observation store; the
   series is an append-only log beside it.

## References

[CodexBar](https://github.com/steipete/CodexBar)'s `docs/<provider>.md` is the
best map of vendor endpoints and their quirks. slash-usage reads it; it does
not depend on it.
