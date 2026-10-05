import { Config, Effect, FileSystem, Option, Path, Schema, SchemaIssue } from "effect"
import { AccountId } from "../domain/index.ts"

/** Per-account display: a person-given name, and whether `Usage.all` hides it. */
export const AccountConfig = Schema.Struct({
  name: Schema.optionalKey(Schema.NonEmptyString),
  hidden: Schema.optionalKey(Schema.Boolean),
})
export type AccountConfig = typeof AccountConfig.Type

const ExtraClaudeCode = Schema.Struct({ configDir: Schema.NonEmptyString })
const ExtraCodex = Schema.Struct({ home: Schema.NonEmptyString })
const ExtraPi = Schema.Struct({ agentDir: Schema.NonEmptyString })
const ExtraMuse = Schema.Struct({ configDir: Schema.NonEmptyString })
const ExtraCursor = Schema.Struct({ userDir: Schema.NonEmptyString })
const ExtraAntigravity = Schema.Struct({ geminiDir: Schema.NonEmptyString })
const ExtraOpencode = Schema.Struct({ dataDir: Schema.NonEmptyString })

/**
 * The optional config file. Keys under `sources` match the source tags
 * `slash-usage --sources` reports. Absent file means defaults everywhere.
 */
export const ConfigFile = Schema.Struct({
  // Keys are validated against `AccountId` in `loadConfig`: `Schema.Record`
  // with a patterned key silently drops non-matching keys instead of failing.
  accounts: Schema.optionalKey(Schema.Record(Schema.String, AccountConfig)),
  /** Read credentials kept behind a Keychain password dialog (Muse's). Default false. */
  allowKeychain: Schema.optionalKey(Schema.Boolean),
  sources: Schema.optionalKey(
    Schema.Struct({
      "claude-code": Schema.optionalKey(Schema.Array(ExtraClaudeCode)),
      codex: Schema.optionalKey(Schema.Array(ExtraCodex)),
      pi: Schema.optionalKey(Schema.Array(ExtraPi)),
      muse: Schema.optionalKey(Schema.Array(ExtraMuse)),
      cursor: Schema.optionalKey(Schema.Array(ExtraCursor)),
      antigravity: Schema.optionalKey(Schema.Array(ExtraAntigravity)),
      opencode: Schema.optionalKey(Schema.Array(ExtraOpencode)),
    }),
  ),
})
export type ConfigFile = typeof ConfigFile.Type

/** A decoded config file, ready for `usage` to apply. */
export interface ResolvedConfig {
  readonly names: ReadonlyMap<AccountId, string>
  readonly hidden: ReadonlySet<AccountId>
  /**
   * Whether a read may show a Keychain password dialog. Off, a login kept
   * behind one is `Unknown{needs-approval}`.
   */
  readonly allowKeychain: boolean
  /** Additional source locations beyond each harness's default. */
  readonly extraClaudeCode: ReadonlyArray<string>
  readonly extraCodex: ReadonlyArray<string>
  readonly extraPi: ReadonlyArray<string>
  readonly extraMuse: ReadonlyArray<string>
  readonly extraCursor: ReadonlyArray<string>
  readonly extraAntigravity: ReadonlyArray<string>
  readonly extraOpencode: ReadonlyArray<string>
}

export const emptyConfig: ResolvedConfig = {
  names: new Map(),
  hidden: new Set(),
  allowKeychain: false,
  extraClaudeCode: [],
  extraCodex: [],
  extraPi: [],
  extraMuse: [],
  extraCursor: [],
  extraAntigravity: [],
  extraOpencode: [],
}

/** Names and hidden flags by account, extra source locations as plain lists. */
export const resolveConfig = (file: ConfigFile): ResolvedConfig => {
  const names = new Map<AccountId, string>()
  const hidden = new Set<AccountId>()

  for (const [id, entry] of Object.entries(file.accounts ?? {})) {
    const accountId = id as AccountId

    if (entry.name !== undefined) names.set(accountId, entry.name)

    if (entry.hidden === true) hidden.add(accountId)
  }

  const sources = file.sources

  return {
    names,
    hidden,
    allowKeychain: file.allowKeychain ?? false,
    extraClaudeCode: sources?.["claude-code"]?.map(({ configDir }) => configDir) ?? [],
    extraCodex: sources?.codex?.map(({ home }) => home) ?? [],
    extraPi: sources?.pi?.map(({ agentDir }) => agentDir) ?? [],
    extraMuse: sources?.muse?.map(({ configDir }) => configDir) ?? [],
    extraCursor: sources?.cursor?.map(({ userDir }) => userDir) ?? [],
    extraAntigravity: sources?.antigravity?.map(({ geminiDir }) => geminiDir) ?? [],
    extraOpencode: sources?.opencode?.map(({ dataDir }) => dataDir) ?? [],
  }
}

/** The config file could not be read or decoded. Never carries file contents. */
export class ConfigError extends Schema.TaggedError<ConfigError>()("ConfigError", {
  path: Schema.String,
  detail: Schema.String,
}) {}

/** `$XDG_CONFIG_HOME/slash-usage/config.json`, else `$HOME/.config/slash-usage/config.json`. */
export const defaultConfigPath = Effect.gen(function* () {
  const path = yield* Path.Path
  const xdg = yield* Config.option(Config.NonEmptyString("XDG_CONFIG_HOME"))

  // XDG asks to ignore a relative path.
  if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
    return path.join(xdg.value, "slash-usage", "config.json")
  }

  return path.join(yield* Config.NonEmptyString("HOME"), ".config", "slash-usage", "config.json")
})

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const decodeError = (path: string, error: Schema.SchemaError): ConfigError =>
  new ConfigError({
    path,
    detail: `config file is not valid: ${formatIssues(error.issue)
      .issues.map((issue) => `${issue.path?.join(".") || "config"} (${issue.message})`)
      .join("; ")}`,
  })

/**
 * Reads the config file at `path` (default `defaultConfigPath`). A missing
 * file is an empty config; anything present must decode.
 */
export const loadConfig = Effect.fnUntraced(function* (options?: { readonly path?: string }) {
  const fs = yield* FileSystem.FileSystem
  const path =
    options?.path ??
    (yield* defaultConfigPath.pipe(
      Effect.mapError(
        () =>
          new ConfigError({
            path: "$XDG_CONFIG_HOME/slash-usage/config.json",
            detail: "config home directory could not be determined",
          }),
      ),
    ))

  const raw = yield* fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone,
    ),
    Effect.mapError(() => new ConfigError({ path, detail: "config file could not be read" })),
  )

  if (Option.isNone(raw)) return emptyConfig

  const parsed: unknown = yield* Effect.try({
    try: () => JSON.parse(raw.value) as unknown,
    catch: () => new ConfigError({ path, detail: "config file is not valid JSON" }),
  })

  const file = yield* Schema.decodeUnknownEffect(ConfigFile)(parsed).pipe(
    Effect.mapError((error) => decodeError(path, error)),
  )

  const isAccountId = Schema.decodeUnknownOption(AccountId)

  for (const id of Object.keys(file.accounts ?? {})) {
    if (Option.isNone(isAccountId(id))) {
      return yield* new ConfigError({ path, detail: `config file names an unknown account: ${id}` })
    }
  }

  return resolveConfig(file)
})
