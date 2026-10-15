# Milestone 1: core, Claude and Codex

Decided with the person on 2026-10-02. This spec refines the
[architecture](../architecture.md) and must not contradict it.

At the end of this milestone, `slash-usage` lists every Claude and ChatGPT
subscription account on the machine with its windows, `--json` gives the same
as `Reading`s, and other programs can import the Usage service. An account
logged in through both pi and its own harness is listed once.

## 1. The package

One Bun + Effect 4 package, `@lemol/slash-usage`, with subpath exports
`./domain`, `./usage` and `./cli`. `effect` is an exact peer dependency at
4.0.0. Lint,
typecheck and tests run with `bun run check`; suites that start real
processes or take locks across processes are the slow tier, `bun run
check:all`. `test/boundaries.test.ts` enforces the module graph.

## 2. Domain

The model in the architecture, plus two pure functions:

- **Window classification.** A reported duration maps to a span: 300 min →
  `5h`, 10080 min → `week`, a calendar month or 28–31 days → `month`, anything
  else stays a `Duration`. Utilisation is normalised to `usedRatio` 0..1 per
  source, because sources disagree on units (Claude's endpoint sends 0–100,
  its stream 0–1); each source asserts its unit in a test.
- **Account merge.** Credentials with the same `AccountId` become one account
  whose `sources` lists each one. The account's `plan` is the first known.

## 3. Sources

### `claude-code`

- **Discovery:** the macOS Keychain item `Claude Code-credentials`, then
  `<configDir>/.credentials.json`; `configDir` is `~/.claude` or
  `CLAUDE_CONFIG_DIR`. Read `claudeAiOauth.{accessToken, expiresAt,
subscriptionType, rateLimitTier, scopes}`. Never the refresh token.
- **Identity:** `GET https://api.anthropic.com/api/oauth/profile`, cached
  with the account (identity rarely changes).
- **Endpoint:** `GET https://api.anthropic.com/api/oauth/usage` with
  `Authorization: Bearer`, `anthropic-beta: oauth-2025-04-20`. Windows
  `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet` and any other
  `seven_day_*`, each `{utilization 0–100, resets_at}`. `extra_usage` is left
  for milestone 3.
- **No windows:** a token without `user:profile`, or a plan whose response
  carries no windows (enterprise has been reported), is
  `Unknown{unsupported-plan}`, and passive observation (§5) is the way in.
- `claude -p /usage` is not a source: in print mode it returns a behaviour
  breakdown without windows (checked on Claude Code 2.1.281).

### `codex`

- **Discovery:** `<home>/auth.json`, `home` being `~/.codex` or `CODEX_HOME`;
  its `tokens.account_id` is the identity.
- **CLI:** `codex app-server` over stdio JSON-RPC: `initialize`, then
  `account/rateLimits/read`, giving `primary`/`secondary` `{usedPercent,
windowDurationMins, resetsAt}`, `planType` and `rateLimitsByLimitId`.
  Startup takes seconds and an early call can come back empty, so an empty
  answer is retried once before falling through.
- **Endpoint:** `GET https://chatgpt.com/backend-api/wham/usage` with the
  bearer token and `ChatGPT-Account-Id` (without it the percentage reads
  inflated). Lives with the `openai` provider so pi can use it.
- **Files:** the newest `<home>/sessions/**/rollout-*.jsonl` `token_count`
  event with `rate_limits.limit_id: "codex"`; per-model buckets are skipped.
  `observedAt` is the event's time, not the read time.

### `pi`

- **Discovery:** `<agentDir>/auth.json`, `agentDir` being `~/.pi/agent` or
  `PI_CODING_AGENT_DIR`. The `anthropic` entry is a Claude credential and the
  `openai-codex` entry a ChatGPT one (its `accountId` is the identity and the
  `ChatGPT-Account-Id`). Other keys are listed by `slash-usage --sources` as
  not yet supported and otherwise ignored.
- **Fetch:** pi has no quota command, so its credentials go through the
  provider endpoints above. pi refreshes tokens under its own lock, so they
  are used read-only.

## 4. Cache and the Usage service

As the architecture describes. Specifics:

- Default `maxAge` 5 min; `refresh: true` bypasses it but still honours a
  recorded back-off.
- The lock is a per-account lock file with the holder's pid and start time;
  a dead holder's lock is taken over.
- Back-off after a 429: the response's `retry-after`, else 5 min doubling to
  1 h, reset by the next success.
- A stale snapshot keeps its original `observedAt` and carries the failure
  that made it stale.

## 5. Passive observation

- `observe(snapshot)` as in the architecture.
- Two parsers ship in `./usage`, so callers don't decode vendor shapes
  themselves:
  - `fromClaudeRateLimitEvent(event, account)`: Claude Code's stream-json
    `rate_limit_event`, `rate_limit_info.unifiedWindows.{five_hour,
seven_day}.{utilization 0–1, resetsAt}`.
  - `fromClaudeStatusline(input)`: Claude Code's statusline stdin,
    `rate_limits.{five_hour, seven_day}.{used_percentage, resets_at}`.
- `slash-usage observe --from claude-statusline` reads that stdin, records
  it, and prints nothing, so a statusline script can tee into it.

## 6. The CLI

```
slash-usage [account]         a table: account, plan, window, used, resets in, via, age
slash-usage --json            Reading[] as JSON
slash-usage --refresh         ignore maxAge
slash-usage --sources         every source, what it found, and why not
slash-usage observe --from claude-statusline
```

An `Unknown` row shows its reason; a stale row says so with the failure's reason
(`endpoint (stale: unsupported-plan)`) and its age; a window whose `resetsAt`
is at or before now shows `-` for used and `reset` for resets-in, because its
usage is unknown once the reset is reached — neither 0% nor the snapshot's old
value. `--json` carries the reason and detail and keeps the snapshot as observed
(`resetsAt` lets the consumer judge), so the cache stays a record of observations. Exit 0
whenever the command ran, even if every account is unknown.

## 7. Testing

- Domain: pure unit tests for classification, normalisation and merge.
- Sources: recorded fixtures with secrets scrubbed (endpoint JSON, an
  app-server exchange, rollout JSONL, a `rate_limit_event`, a statusline
  input) behind fake HTTP, process and file-system layers. No test touches the
  network or the Keychain.
- Cache: a two-process lock test (slow tier).
- Live: `SLASH_USAGE_LIVE=1 bun test test/live` reads this machine's real
  accounts. Never in CI.

## 8. Done when

- `slash-usage` shows the person's Claude account (from the endpoint, or from
  a statusline observation when the endpoint gives nothing) and any ChatGPT
  account.
- A pi `openai-codex` login and Codex CLI on the same account give one row
  with both sources, proven by a fixture test and, where both are logged in,
  the live test.
- `bun run check:all` passes.

It is checked live on two machines: one with a Claude enterprise account
(the `unsupported-plan` and passive paths), and one with a non-enterprise
Claude subscription plus Codex and pi logged in (the endpoint, CLI and merge
paths). Fixtures are recorded on the second, scrubbed.
