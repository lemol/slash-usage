import { Console, DateTime, Effect, Option } from "effect"
import { Argument, CliError, Command, Flag } from "effect/cli"
import { providerOf } from "../domain/index.ts"
import { fromClaudeStatusline, type SourceDiagnosis, Usage } from "../usage/index.ts"
import { approvalHint, formatSources, formatTable, locationOf, readingsJson } from "./format.ts"

export interface ReportOptions {
  readonly account?: string | undefined
  readonly allowKeychain?: boolean | undefined
  readonly json?: boolean | undefined
  readonly refresh?: boolean | undefined
  readonly sources?: boolean | undefined
}

const matches = (
  needle: string | undefined,
  haystacks: ReadonlyArray<string | undefined>,
): boolean => {
  if (needle === undefined) return true

  const query = needle.toLowerCase()

  return haystacks.some((haystack) => haystack?.toLowerCase().includes(query) ?? false)
}

/** `slash-usage` mode for `--sources --json`: diagnoses as plain JSON. */
const sourcesJson = (diagnoses: ReadonlyArray<SourceDiagnosis>): string =>
  JSON.stringify(
    diagnoses.map((diagnosis) => ({
      source: diagnosis.source,
      accounts: diagnosis.accounts,
      // Failures report `reason` and `detail` only; a rate-limit `retryAfter`
      // stays a cache concern and is not part of the `--sources` report.
      failures: diagnosis.failures.map((failure) => ({
        reason: failure.reason,
        detail: failure.detail,
      })),
      unsupported: [...diagnosis.unsupported],
    })),
    null,
    2,
  )

/**
 * Renders the report for `slash-usage [account] [--json] [--refresh]
 * [--sources] [--allow-keychain]`. Exit 0 covers every rendered report, even all-`Unknown` ones;
 * failures are unreadable config or cache, not unknown accounts. The
 * `[account]` filter matches a source's tag, location, or account id or name;
 * with `--json` a filter that matches nothing prints `[]` so the output
 * stays parseable, otherwise a `No ... match` message.
 */
export const report = Effect.fnUntraced(function* (options: ReportOptions) {
  const service = yield* Usage
  const allowKeychain = options.allowKeychain === true ? { allowKeychain: true } : {}

  if (options.sources === true) {
    const diagnoses = yield* service.sources(allowKeychain)
    const filtered = diagnoses.filter((diagnosis) =>
      matches(options.account, [
        diagnosis.source._tag,
        locationOf(diagnosis.source),
        ...diagnosis.accounts.flatMap((account) => [account.id, account.name]),
      ]),
    )

    if (filtered.length === 0 && options.account !== undefined && options.json !== true) {
      return `No sources match "${options.account}".`
    }

    return options.json === true ? sourcesJson(filtered) : formatSources(filtered)
  }

  const readings = yield* service.all({
    ...(options.refresh === true && { refresh: true }),
    ...allowKeychain,
  })

  const filtered = readings.filter((reading) =>
    matches(options.account, [reading.account.id, reading.account.name]),
  )

  if (filtered.length === 0 && options.account !== undefined && options.json !== true) {
    return `No accounts match "${options.account}".`
  }

  if (options.json === true) return readingsJson(filtered)

  const text = formatTable(filtered, yield* DateTime.now)
  const awaiting = filtered.some(
    (reading) => reading._tag === "Unknown" && reading.reason === "needs-approval",
  )

  return awaiting ? `${text}\n\n${approvalHint}` : text
})

/**
 * `slash-usage observe --from claude-statusline`: records statusline stdin as
 * a passive snapshot and prints nothing. The account is the first Anthropic
 * one in discovery order — a fallback id when the login would not resolve —
 * so enterprise tokens without windows still record.
 */
export const observeStatusline = Effect.fnUntraced(function* (input: string) {
  const service = yield* Usage
  const diagnoses = yield* service.sources()
  const account = diagnoses
    .flatMap((diagnosis) => diagnosis.accounts)
    .find((candidate) => providerOf(candidate.id) === "anthropic")

  if (account === undefined) {
    return yield* Effect.fail("slash-usage: no Claude account found, nothing was recorded")
  }

  const snapshot = yield* fromClaudeStatusline(input, account).pipe(
    Effect.mapError(
      (error) => `slash-usage: not a Claude statusline input (${error.detail})` as const,
    ),
  )

  yield* service.observe(snapshot)
})

/** Handler failures render as the command's error on stderr, without a stack dump. */
const userError = (error: unknown): CliError.UserError =>
  new CliError.UserError({
    cause: error,
    ...(typeof error === "string" && { userMessage: error }),
  })

const root = Command.make(
  "slash-usage",
  {
    account: Argument.String("account").pipe(
      Argument.withDescription("Only show the account whose id or name contains this text"),
      Argument.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the report as JSON"),
      Flag.withDefault(false),
    ),
    refresh: Flag.Boolean("refresh").pipe(
      Flag.withDescription("Ignore cached snapshots and fetch again"),
      Flag.withDefault(false),
    ),
    sources: Flag.Boolean("sources").pipe(
      Flag.withDescription("Show every source, what it found, and why not"),
      Flag.withDefault(false),
    ),
    allowKeychain: Flag.Boolean("allow-keychain").pipe(
      Flag.withDescription(
        "Read logins kept in the macOS Keychain (Muse); macOS may ask for your password",
      ),
      Flag.withDefault(false),
    ),
  },
  (config) =>
    Effect.flatMap(
      report({
        account: Option.getOrUndefined(config.account),
        allowKeychain: config.allowKeychain,
        json: config.json,
        refresh: config.refresh,
        sources: config.sources,
      }),
      (text) => Console.log(text),
    ).pipe(Effect.mapError(userError)),
).pipe(Command.withDescription("Subscription quota windows per account for coding agents"))

const observe = Command.make(
  "observe",
  {
    from: Flag.String("from").pipe(
      Flag.withDescription("Statusline input format to record (claude-statusline)"),
    ),
  },
  (config) =>
    Effect.gen(function* () {
      if (config.from !== "claude-statusline") {
        return yield* Effect.fail(
          `slash-usage: unsupported observe source "${config.from}"` as const,
        )
      }

      if (process.stdin.isTTY === true) {
        return yield* userError("slash-usage: observe reads Claude statusline JSON from stdin")
      }

      yield* observeStatusline(yield* Effect.promise(() => Bun.stdin.text()))
    }).pipe(Effect.mapError(userError)),
).pipe(
  Command.withDescription("Record a passively observed snapshot; prints nothing"),
  Command.withExamples([
    {
      command: "slash-usage observe --from claude-statusline < statusline.json",
      description: "Record a Claude Code statusline input",
    },
  ]),
)

/** Keep in sync with the `version` in package.json. */
export const version = "0.1.0"

export const cli = root.pipe(Command.withSubcommands([observe]))
