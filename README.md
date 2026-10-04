# slash-usage

How much of each coding-agent subscription is left: every account on the
machine, each quota window's used share and when it resets. What `/usage` and
`/status` show inside one harness, across all of them, as a library and a CLI.

It counts accounts, not harnesses: pi logged into your ChatGPT subscription
and Codex CLI on the same one are a single account.

## Usage

Run it from this checkout with `bun ./src/cli/bin.ts` (or `bun run slash-usage`).

```
$ slash-usage
account               plan    window       used  resets-in  via       age
anthropic:org-example pro     5h           1%    4h 58m     endpoint  1s
anthropic:org-example pro     week         96%   10h 58m    endpoint  1s
openai:acct-example   -       5h           0%    4h 59m     cli       0s
openai:acct-example   -       week         19%   6d 2h      cli       0s
```

- `slash-usage [account]` shows one row per window: the account (your
  configured name when it has one), plan, window, used share, time until
  reset, how the snapshot was read, and how old it is. An `Unknown` row shows
  its reason where the window would be; a stale row marks its `via` and keeps
  the snapshot's age. With `[account]`, only accounts whose id or name
  contains the text are shown. A filter that matches no account prints
  `No accounts match "...".` (`[]` with `--json`). Exit 0 whenever the
  command ran, even if every account is unknown.
- `slash-usage --json` prints the same readings as `Reading[]`.
- `slash-usage --refresh` ignores cached snapshots and fetches again
  (a recorded rate-limit back-off is still honoured).
- `slash-usage --sources` lists every source location, what it found, and why
  not — including pi store keys with no reader yet. A location whose login
  would not resolve (expired, missing scope) lists its failure without `ok`;
  only a resolved login reads `ok`. With `[account]`, only sources whose tag,
  location, or account id or name contains the text are shown. With `--json`,
  the diagnoses print as JSON instead (failures carry `reason` and `detail`).
  A filter that matches no source prints `No sources match "...".`
  (`[]` with `--json`).
- `slash-usage --allow-keychain` also reads logins kept behind a macOS
  Keychain password dialog (Muse keeps its token in the `ai.meta.dev.credentials`
  item). Without it nothing prompts: such a login is `unknown: needs-approval`
  under its usual account id, and a hint under the table says how to read it.
  macOS then asks for your login password on every such run (with "Allow",
  macOS itself shows the dialog twice for the one read); "Always Allow" stops
  it asking. `"allowKeychain": true` in the config file does the same for
  every run. A caller such as a web UI can show the `needs-approval` row with a
  button that re-runs `slash-usage --json --allow-keychain <account>`, so the
  dialog only appears when someone asked for it.
- `slash-usage observe --from claude-statusline` reads Claude Code's
  statusline JSON from stdin, records it as a passive snapshot, and prints
  nothing. `--from` only accepts `claude-statusline`; anything else — or
  running with a TTY stdin instead of a pipe — exits 1 with a usage error.
  With several Claude accounts it records for the first Anthropic
  account in discovery order — a fallback id when the login would not
  resolve, so enterprise tokens without windows still record. Needs
  bash/zsh for the process substitution in the snippet below.

Snapshots cache for 5 minutes; the first run may take seconds while Codex's
app-server starts.

### Feeding the passive cache from Claude Code's statusline

Some Claude plans report no windows through the endpoint; for them the
statusline input is the only signal. Tee it into `observe` from your
statusline command in `~/.claude/settings.json` (replace
`your-statusline-command` with your renderer — `observe` prints nothing, so
the pipe passes the input through untouched):

```json
{
  "statusLine": {
    "type": "command",
    "command": "tee >(slash-usage observe --from claude-statusline) | your-statusline-command"
  }
}
```

### Checking live accounts

`SLASH_USAGE_LIVE=1 bun test test/live` reads this machine's real accounts
and prints what it found. It is read-only toward harnesses — it never writes
a credential store or refreshes a token — but it does touch the network, the
Keychain and real harness processes, so it never runs in CI and stays out of
`bun run check:all`.

> Status: designing milestone 1 (Claude and Codex, through Claude Code, Codex
> CLI and pi). See [docs/architecture.md](docs/architecture.md) and
> [todo/TODO.md](todo/TODO.md).
