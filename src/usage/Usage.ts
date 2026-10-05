import { Config, Context, Effect, FileSystem, Layer, Option, Path } from "effect"
import { HttpClient } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { Cache, type CacheError, Processes, type ReadOptions } from "../cache/index.ts"
import { type ConfigError, loadConfig, type ResolvedConfig } from "../config/index.ts"
import {
  type Account,
  type AccountId,
  makeAccountId,
  mergeAccounts,
  type Provider,
  providerOf,
  ReadError,
  type Reading,
  type Sighting,
  type Snapshot,
  type Source,
} from "../domain/index.ts"
import { Anthropic } from "../sources/anthropic.ts"
import { discoverAntigravity, readAntigravity, resolveAntigravity } from "../sources/antigravity.ts"
import { discoverClaudeCode, Keychain } from "../sources/claude-code.ts"
import { discoverCodex, readCodexCli, readCodexFiles } from "../sources/codex.ts"
import {
  CursorKeychain,
  defaultCursorUserDir,
  discoverCursor,
  readCursor,
  resolveCursor,
} from "../sources/cursor.ts"
import { discoverMuse, Muse, MuseKeychain, museAuthEmail } from "../sources/muse.ts"
import { OpenAI } from "../sources/openai.ts"
import { discoverOpenCode, readOpenCodeGo } from "../sources/opencode.ts"
import { discoverPi } from "../sources/pi.ts"

/** Options for one `Usage` call. */
export interface UsageReadOptions extends ReadOptions {
  /**
   * Read credentials kept behind a Keychain password dialog for this call, as
   * `allowKeychain` in the config file does for every call. Without either,
   * such a login is `Unknown{needs-approval}` and nothing prompts.
   */
  readonly allowKeychain?: boolean
}

/** The config as one call sees it: the call's `allowKeychain` turns it on, never off. */
const forCall = (
  config: ResolvedConfig,
  options?: { readonly allowKeychain?: boolean },
): ResolvedConfig =>
  options?.allowKeychain === true && !config.allowKeychain
    ? { ...config, allowKeychain: true }
    : config

export interface UsageOptions {
  /** Config file path. Default `$XDG_CONFIG_HOME/slash-usage/config.json`, else `~/.config`. */
  readonly configPath?: string
}

/** Overrides an account's person-given name when the config names it. */
export const nameAccount = (account: Account, config: ResolvedConfig): Account => {
  const name = config.names.get(account.id)

  return name === undefined || name === account.name ? account : { ...account, name }
}

/** Names every account from the config and drops hidden ones. `snapshot` still reads those. */
export const applyConfig = (accounts: ReadonlyArray<Account>, config: ResolvedConfig): Account[] =>
  accounts
    .map((account) => nameAccount(account, config))
    .filter((account) => !config.hidden.has(account.id))

/** Services the live reads need, captured when the layer is built and provided to every call. */
const ambientEffect = Effect.gen(function* () {
  return {
    keychain: yield* Keychain,
    museKeychain: yield* MuseKeychain,
    cursorKeychain: yield* CursorKeychain,
    fs: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    httpClient: yield* HttpClient.HttpClient,
  }
})

type Ambient = Effect.Success<typeof ambientEffect>

const withAmbient = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  ambient: Ambient,
): Effect.Effect<A, E, never> =>
  effect.pipe(
    Effect.provideService(Keychain, ambient.keychain),
    Effect.provideService(MuseKeychain, ambient.museKeychain),
    Effect.provideService(CursorKeychain, ambient.cursorKeychain),
    Effect.provideService(FileSystem.FileSystem, ambient.fs),
    Effect.provideService(Path.Path, ambient.path),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, ambient.spawner),
    Effect.provideService(HttpClient.HttpClient, ambient.httpClient),
    // Sound: every raw live effect needs at most `LiveEnv`, all provided above.
    (inner) => inner as Effect.Effect<A, E, never>,
  )

/** Where `Usage` gets accounts and reads: the live source wiring, or fakes in `testing.ts`. */
export interface UsageDeps {
  readonly discoverAccounts: (config: ResolvedConfig) => Effect.Effect<ReadonlyArray<Account>>
  readonly diagnoseSources: (
    config: ResolvedConfig,
  ) => Effect.Effect<ReadonlyArray<SourceDiagnosis>>
  readonly readAccount: (
    account: Account,
    config: ResolvedConfig,
  ) => Effect.Effect<Snapshot, ReadError>
  readonly loadResolved: Effect.Effect<ResolvedConfig, ConfigError>
}

/**
 * What one source location holds: the accounts resolved there, why a login
 * there did not resolve, and pi store keys with no reader yet.
 */
export interface SourceDiagnosis {
  readonly source: Source
  /**
   * Accounts resolved here: one, two for a pi store with both providers'
   * logins, or a stable fallback account when a login would not resolve (so
   * the CLI still shows the row as `Unknown` with the resolve reason).
   */
  readonly accounts: ReadonlyArray<Account>
  /** Discovery and resolve failures at this location. */
  readonly failures: ReadonlyArray<ReadError>
  /** Store keys with no reader yet (`github-copilot`, …): reported, otherwise ignored. */
  readonly unsupported: ReadonlyArray<string>
}

/**
 * A stable id for a login that would not resolve (expired, forbidden): the
 * provider plus where the login lives. In practice it never collides with a
 * resolved id (an organisation or account id is a UUID or hex string, not a
 * `tag:location` path), and it lets the CLI show the login as `Unknown` with
 * the resolve reason instead of dropping it.
 */
export const fallbackAccountId = (provider: Provider, source: Source): AccountId => {
  switch (source._tag) {
    case "claude-code":
      return `${provider}:${source._tag}:${source.configDir}`
    case "codex":
      return `${provider}:${source._tag}:${source.home}`
    case "pi":
      return `${provider}:${source._tag}:${source.agentDir}`
    case "muse":
      return `${provider}:${source._tag}:${source.configDir}`
    case "cursor":
      return `${provider}:${source._tag}:${source.userDir}`
    case "antigravity":
      return `${provider}:${source._tag}:${source.geminiDir}`
    case "opencode":
      return `${provider}:${source._tag}:${source.dataDir}`
  }
}

/**
 * The Usage service: the library users import. `all` discovers accounts and
 * returns a `Reading` for each; `snapshot` reads one account through the
 * shared cache; `observe` records a passively observed snapshot.
 */
export class Usage extends Context.Service<
  Usage,
  {
    readonly all: (
      options?: UsageReadOptions,
    ) => Effect.Effect<ReadonlyArray<Reading>, CacheError | ConfigError>
    readonly snapshot: (
      account: Account,
      options?: UsageReadOptions,
    ) => Effect.Effect<Reading, CacheError | ConfigError>
    readonly observe: (snapshot: Snapshot) => Effect.Effect<void, CacheError>
    /**
     * Every source location, what it found, and why not: the default and
     * configured locations of each harness. Names from the config apply;
     * hidden accounts are still listed, so the report stays complete.
     */
    readonly sources: (options?: {
      readonly allowKeychain?: boolean
    }) => Effect.Effect<ReadonlyArray<SourceDiagnosis>, ConfigError>
  }
>()("@lemol/slash-usage/usage/Usage") {
  /**
   * Requires `Cache` (e.g. `Cache.layer`), the provider services
   * (`Anthropic`, `OpenAI`, `Muse`), `Keychain`, `MuseKeychain`,
   * `CursorKeychain`, and Effect's `FileSystem`, `Path`,
   * `ChildProcessSpawner` and `HttpClient` — the composition root (the CLI)
   * provides those once; calls then need only `Usage` in context. Discovery
   * reads its environment (`HOME`, `CLAUDE_CONFIG_DIR`, …) from the caller's
   * `ConfigProvider`, defaulting to the process environment.
   */
  static readonly layer = (
    options?: UsageOptions,
  ): Layer.Layer<
    Usage,
    never,
    | Cache
    | Anthropic
    | OpenAI
    | Muse
    | Keychain
    | MuseKeychain
    | CursorKeychain
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | HttpClient.HttpClient
  > =>
    Layer.effect(
      Usage,
      Effect.gen(function* () {
        const cache = yield* Cache
        const anthropic = yield* Anthropic
        const openai = yield* OpenAI
        const muse = yield* Muse
        const ambient: Ambient = yield* ambientEffect

        return makeUsage(liveDeps(options?.configPath, { anthropic, openai, muse }, ambient), cache)
      }),
    )

  /**
   * The live service with its `Cache`, providers, `Keychain`, `MuseKeychain`,
   * `CursorKeychain` and `Processes` wired in. The composition root (the CLI)
   * provides only the platform services — `FileSystem`, `Path`,
   * `ChildProcessSpawner` and `HttpClient` — once; calls then need only
   * `Usage` in context. Building it reads the default cache directory from
   * the environment, hence `Config.ConfigError`.
   */
  static readonly live = (
    options?: UsageOptions,
  ): Layer.Layer<
    Usage,
    Config.ConfigError,
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
    | HttpClient.HttpClient
  > =>
    Usage.layer(options).pipe(
      Layer.provide(Cache.layer().pipe(Layer.provide(Processes.layer))),
      Layer.provide(Anthropic.layer),
      Layer.provide(OpenAI.layer),
      Layer.provide(Muse.layer),
      Layer.provide(Keychain.layer),
      Layer.provide(MuseKeychain.layer),
      Layer.provide(CursorKeychain.layer),
    )
}

/** Builds the service from `deps` over `cache`. Shared by the live layer and `testing.ts`. */
export const makeUsage = (deps: UsageDeps, cache: Cache["Service"]) =>
  Usage.of({
    all: (options) =>
      Effect.gen(function* () {
        const config = forCall(yield* deps.loadResolved, options)
        const discovered = yield* deps.discoverAccounts(config)
        const accounts = applyConfig(discovered, config)

        return yield* Effect.forEach(accounts, (account) =>
          cache.read(nameAccount(account, config), deps.readAccount(account, config), options),
        )
      }),
    snapshot: (account, options) =>
      Effect.gen(function* () {
        const config = forCall(yield* deps.loadResolved, options)
        const named = nameAccount(account, config)

        return yield* cache.read(named, deps.readAccount(named, config), options)
      }),
    observe: (snapshot) => cache.record(snapshot),
    sources: (options) =>
      Effect.gen(function* () {
        const config = forCall(yield* deps.loadResolved, options)
        const diagnoses = yield* deps.diagnoseSources(config)

        return diagnoses.map((diagnosis) => ({
          ...diagnosis,
          accounts: diagnosis.accounts.map((account) => nameAccount(account, config)),
        }))
      }),
  })

/** Provider instances captured when the layer is built; discovery stays per call. */
interface Providers {
  readonly anthropic: Anthropic["Service"]
  readonly openai: OpenAI["Service"]
  readonly muse: Muse["Service"]
}

/** What the live discovery and reads need: provided from the captured instances per call. */
type LiveEnv =
  | FileSystem.FileSystem
  | Path.Path
  | Keychain
  | MuseKeychain
  | CursorKeychain
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient

/**
 * Best-effort source for a default location, so `--sources` can name it even
 * when discovery failed. `(unknown)` means even `$HOME` was unset; the
 * diagnosis carries no accounts then, so it never merges or reads.
 */
const defaultSource = Effect.fnUntraced(function* (
  kind: "claude-code" | "codex" | "pi" | "muse" | "cursor" | "antigravity" | "opencode",
): Effect.fn.Return<Source, never, Path.Path> {
  const path = yield* Path.Path

  // Best effort only: an unreadable environment reads as unset.
  const env = (name: string): Effect.Effect<Option.Option<string>, never> =>
    Config.option(Config.NonEmptyString(name)).pipe(
      Effect.orElseSucceed((): Option.Option<string> => Option.none()),
    )

  const at = Effect.fnUntraced(function* (
    overrideName: string,
    ...rest: ReadonlyArray<string>
  ): Effect.fn.Return<string, never, never> {
    const override = yield* env(overrideName)

    if (Option.isSome(override)) return override.value

    const home = yield* env("HOME")

    if (Option.isSome(home)) return path.join(home.value, ...rest)

    return "(unknown)"
  })

  switch (kind) {
    case "claude-code":
      return { _tag: "claude-code", configDir: yield* at("CLAUDE_CONFIG_DIR", ".claude") }
    case "codex":
      return { _tag: "codex", home: yield* at("CODEX_HOME", ".codex") }
    case "pi":
      return { _tag: "pi", agentDir: yield* at("PI_CODING_AGENT_DIR", ".pi", "agent") }
    case "muse": {
      // `MUSE_AUTH_PATH` names the auth file itself, so the source location
      // is its directory; otherwise the XDG config home or `~/.config/muse`.
      const authPath = yield* env("MUSE_AUTH_PATH")

      if (Option.isSome(authPath)) return { _tag: "muse", configDir: path.dirname(authPath.value) }

      const xdg = yield* env("XDG_CONFIG_HOME")

      if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
        return { _tag: "muse", configDir: path.join(xdg.value, "muse") }
      }

      const home = yield* env("HOME")

      if (Option.isSome(home)) {
        return { _tag: "muse", configDir: path.join(home.value, ".config", "muse") }
      }

      return { _tag: "muse", configDir: "(unknown)" }
    }
    case "cursor": {
      // No environment override found (§0.2): the platform Cursor `User` directory.
      const home = yield* env("HOME")

      if (Option.isNone(home)) return { _tag: "cursor", userDir: "(unknown)" }

      return { _tag: "cursor", userDir: defaultCursorUserDir(home.value) }
    }
    case "antigravity": {
      // No environment override found (§0.3): `geminiDir` defaults to `~/.gemini`.
      const home = yield* env("HOME")

      if (Option.isNone(home)) return { _tag: "antigravity", geminiDir: "(unknown)" }

      return { _tag: "antigravity", geminiDir: path.join(home.value, ".gemini") }
    }
    case "opencode": {
      const xdg = yield* env("XDG_DATA_HOME")

      if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
        return { _tag: "opencode", dataDir: path.join(xdg.value, "opencode") }
      }

      const home = yield* env("HOME")

      if (Option.isSome(home)) {
        return { _tag: "opencode", dataDir: path.join(home.value, ".local", "share", "opencode") }
      }

      return { _tag: "opencode", dataDir: "(unknown)" }
    }
  }
})

interface Diagnosed {
  readonly diagnoses: SourceDiagnosis[]
  readonly sightings: Sighting[]
}

/**
 * Diagnoses every source location: each harness's default plus the config's
 * extras. A login that would not resolve (expired, forbidden) still yields a
 * fallback account, so discovery surfaces it as `Unknown` with the resolve
 * reason instead of dropping it; a failed read then confirms the reason.
 */
const diagnoseAll = (
  config: ResolvedConfig,
  providers: Providers,
): Effect.Effect<Diagnosed, never, LiveEnv> =>
  Effect.gen(function* () {
    const { anthropic, openai, muse } = providers
    const diagnoses: SourceDiagnosis[] = []
    const sightings: Sighting[] = []

    // Resolves one login to a sighting. A login that would not resolve keeps
    // a fallback account, so the row survives as `Unknown` with the reason.
    const resolveLogin = Effect.fnUntraced(function* (
      resolve: Effect.Effect<Account, ReadError, LiveEnv>,
      provider: Provider,
      source: Source,
      accounts: Account[],
      failures: ReadError[],
    ) {
      const outcome = yield* Effect.result(resolve)

      if (outcome._tag === "Success") {
        const account = outcome.success
        accounts.push(account)
        sightings.push({
          id: account.id,
          source,
          ...(account.plan !== undefined && { plan: account.plan }),
        })

        return
      }

      failures.push(outcome.failure)
      const fallback: Account = { id: fallbackAccountId(provider, source), sources: [source] }
      accounts.push(fallback)
      sightings.push({ id: fallback.id, source })
    })

    for (const configDir of [undefined, ...config.extraClaudeCode]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverClaudeCode(configDir === undefined ? undefined : { configDir, skipKeychain: true }),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : configDir === undefined
            ? yield* defaultSource("claude-code")
            : { _tag: "claude-code", configDir }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        yield* resolveLogin(
          anthropic.resolve(outcome.success.credential, source),
          "anthropic",
          source,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: [] })
    }

    for (const home of [undefined, ...config.extraCodex]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(discoverCodex(home === undefined ? undefined : { home }))
      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : home === undefined
            ? yield* defaultSource("codex")
            : { _tag: "codex", home }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        yield* resolveLogin(
          openai.resolve(outcome.success.credential, source),
          "openai",
          source,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: [] })
    }

    for (const agentDir of [undefined, ...config.extraPi]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverPi(agentDir === undefined ? undefined : { agentDir }),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : agentDir === undefined
            ? yield* defaultSource("pi")
            : { _tag: "pi", agentDir }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
        diagnoses.push({ source, accounts, failures, unsupported: [] })
        continue
      }

      const discovery = outcome.success

      if (discovery.anthropic !== undefined) {
        const credential = discovery.anthropic
        yield* resolveLogin(
          anthropic.resolve(credential, source),
          "anthropic",
          source,
          accounts,
          failures,
        )
      }

      if (discovery.openai !== undefined) {
        const credential = discovery.openai
        yield* resolveLogin(
          openai.resolve(credential, source),
          "openai",
          source,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: discovery.unsupported })
    }

    for (const configDir of [undefined, ...config.extraMuse]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverMuse(
          configDir === undefined
            ? { allowKeychain: config.allowKeychain }
            : { configDir, skipKeychain: true },
        ),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : configDir === undefined
            ? yield* defaultSource("muse")
            : { _tag: "muse", configDir }

      if (outcome._tag === "Failure" && outcome.failure.reason === "needs-approval") {
        // The token is there but reading it would prompt: the account still
        // shows, as `Unknown`, under the email the auth file records, so the
        // row keeps its id (and cached snapshot) once the read is allowed.
        const failure = outcome.failure
        const email = yield* museAuthEmail(configDir === undefined ? undefined : { configDir })

        if (Option.isSome(email)) failures.push(failure)

        yield* resolveLogin(
          Option.match(email, {
            onSome: (value) =>
              Effect.succeed<Account>({ id: makeAccountId("muse", value), sources: [source] }),
            onNone: () => Effect.fail(failure),
          }),
          "muse",
          source,
          accounts,
          failures,
        )
      } else if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        // The key endpoint carries identity and windows together, so resolving
        // is a read whose account survives; the fetch re-reads through the cache.
        const { credential, source: museSource } = outcome.success
        yield* resolveLogin(
          Effect.map(muse.read(credential, museSource), (snapshot) => snapshot.account),
          "muse",
          museSource,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: [] })
    }

    for (const userDir of [undefined, ...config.extraCursor]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverCursor(userDir === undefined ? undefined : { userDir }),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : userDir === undefined
            ? yield* defaultSource("cursor")
            : { _tag: "cursor", userDir }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        // Both legs resolve locally to the same account and merge; an expired
        // leg surfaces at fetch, which tries the editor first.
        const discovery = outcome.success

        if (discovery.editor !== undefined) {
          const credential = discovery.editor
          yield* resolveLogin(
            resolveCursor(credential, discovery.source),
            "cursor",
            discovery.source,
            accounts,
            failures,
          )
        }

        if (discovery.cli !== undefined) {
          const credential = discovery.cli
          yield* resolveLogin(
            resolveCursor(credential, discovery.source),
            "cursor",
            discovery.source,
            accounts,
            failures,
          )
        }
      }

      diagnoses.push({ source, accounts, failures, unsupported: [] })
    }

    for (const geminiDir of [undefined, ...config.extraAntigravity]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverAntigravity(geminiDir === undefined ? undefined : { geminiDir }),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : geminiDir === undefined
            ? yield* defaultSource("antigravity")
            : { _tag: "antigravity", geminiDir }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        // Identity is the locally decoded `sub`; the fetch runs the CLI first.
        const discovery = outcome.success
        yield* resolveLogin(
          Effect.succeed(resolveAntigravity(discovery)),
          "google-antigravity",
          discovery.source,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: [] })
    }

    for (const dataDir of [undefined, ...config.extraOpencode]) {
      const accounts: Account[] = []
      const failures: ReadError[] = []
      const outcome = yield* Effect.result(
        discoverOpenCode(dataDir === undefined ? undefined : { dataDir }),
      )

      const source: Source =
        outcome._tag === "Success"
          ? outcome.success.source
          : dataDir === undefined
            ? yield* defaultSource("opencode")
            : { _tag: "opencode", dataDir }

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
        diagnoses.push({ source, accounts, failures, unsupported: [] })
        continue
      }

      const discovery = outcome.success

      if (discovery.go !== undefined) {
        // The Go endpoint returns no identity, so the account id is the
        // store-location fallback (§0.4); both keys merge into one row.
        const account: Account = {
          id: makeAccountId("opencode", discovery.source.dataDir),
          sources: [discovery.source],
        }

        accounts.push(account)
        sightings.push({ id: account.id, source: discovery.source })
      }

      if (discovery.anthropic !== undefined) {
        const credential = discovery.anthropic
        yield* resolveLogin(
          anthropic.resolve(credential, discovery.source),
          "anthropic",
          discovery.source,
          accounts,
          failures,
        )
      }

      if (discovery.openai !== undefined) {
        const credential = discovery.openai
        yield* resolveLogin(
          openai.resolve(credential, discovery.source),
          "openai",
          discovery.source,
          accounts,
          failures,
        )
      }

      diagnoses.push({ source, accounts, failures, unsupported: discovery.unsupported })
    }

    return { diagnoses, sightings }
  })

/**
 * Reads one account: each of its sources is tried in discovery order, and a
 * source tries its ways cli → endpoint → files (`readCodex` falls through
 * internally). The first success wins; when every way fails, the most
 * informative failure wins — a missing binary (`unreachable`) never masks an
 * expired token.
 */
const readLive = (
  account: Account,
  config: ResolvedConfig,
  providers: Providers,
): Effect.Effect<Snapshot, ReadError, LiveEnv> =>
  Effect.gen(function* () {
    const { anthropic, openai, muse } = providers
    const attempts: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

    for (const source of account.sources) {
      switch (source._tag) {
        case "claude-code":
          attempts.push(
            Effect.flatMap(
              discoverClaudeCode({
                configDir: source.configDir,
                skipKeychain: config.extraClaudeCode.includes(source.configDir),
              }),
              ({ credential }) => anthropic.read(account, credential),
            ),
          )
          break
        case "codex":
          attempts.push(readCodexCli(account, source, { home: source.home }))
          attempts.push(
            Effect.flatMap(discoverCodex({ home: source.home }), ({ credential }) =>
              openai.read(account, credential),
            ),
          )
          attempts.push(readCodexFiles(account, source))
          break
        case "pi":
          attempts.push(
            Effect.gen(function* () {
              const discovery = yield* discoverPi({ agentDir: source.agentDir })
              // A pi store can hold both providers' logins, but this account
              // is one provider's quota: the other provider's login must never
              // read as this account.
              const provider = providerOf(account.id)
              const ways: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

              if (provider === "anthropic" && discovery.anthropic !== undefined) {
                const credential = discovery.anthropic
                ways.push(anthropic.read(account, credential))
              }

              if (provider === "openai" && discovery.openai !== undefined) {
                const credential = discovery.openai
                ways.push(openai.read(account, credential))
              }

              if (ways.length === 0) {
                return yield* new ReadError({
                  reason: "no-credential",
                  detail: "Pi store has no supported subscription login",
                })
              }

              return yield* firstSuccess(ways)
            }),
          )
          break
        case "muse":
          attempts.push(
            Effect.flatMap(
              discoverMuse({
                configDir: source.configDir,
                skipKeychain: config.extraMuse.includes(source.configDir),
                allowKeychain: config.allowKeychain,
              }),
              ({ credential, source: museSource }) => muse.read(credential, museSource),
            ),
          )
          break
        case "cursor":
          attempts.push(readCursor({ userDir: source.userDir }))
          break
        case "antigravity":
          attempts.push(readAntigravity({ geminiDir: source.geminiDir }))
          break
        case "opencode":
          attempts.push(
            Effect.gen(function* () {
              const discovery = yield* discoverOpenCode({ dataDir: source.dataDir })
              // An OpenCode store can hold the Go key and both providers'
              // logins, but this account is one provider's quota: any other
              // login must never read as this account.
              const provider = providerOf(account.id)
              const ways: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

              if (provider === "opencode" && discovery.go !== undefined) {
                ways.push(readOpenCodeGo(discovery))
              }

              if (provider === "anthropic" && discovery.anthropic !== undefined) {
                const credential = discovery.anthropic
                ways.push(anthropic.read(account, credential))
              }

              if (provider === "openai" && discovery.openai !== undefined) {
                const credential = discovery.openai
                ways.push(openai.read(account, credential))
              }

              if (ways.length === 0) {
                return yield* new ReadError({
                  reason: "no-credential",
                  detail: "OpenCode store has no supported subscription login",
                })
              }

              return yield* firstSuccess(ways)
            }),
          )
          break
      }
    }

    return yield* firstSuccess(attempts)
  })

const firstSuccess = <R>(
  attempts: ReadonlyArray<Effect.Effect<Snapshot, ReadError, R>>,
): Effect.Effect<Snapshot, ReadError, R> =>
  Effect.gen(function* () {
    const failures: ReadError[] = []

    for (const attempt of attempts) {
      const outcome = yield* Effect.result(attempt)

      if (outcome._tag === "Success") return outcome.success

      failures.push(outcome.failure)
    }

    return yield* (
      failures.find((failure) => failure.reason !== "unreachable") ??
        failures[0] ??
        new ReadError({ reason: "no-credential", detail: "Account has no source to read" })
    )
  })

const liveDeps = (
  configPath: string | undefined,
  providers: Providers,
  ambient: Ambient,
): UsageDeps => ({
  discoverAccounts: (config) =>
    withAmbient(
      Effect.gen(function* () {
        return mergeAccounts((yield* diagnoseAll(config, providers)).sightings)
      }),
      ambient,
    ),
  diagnoseSources: (config) =>
    withAmbient(
      Effect.gen(function* () {
        return (yield* diagnoseAll(config, providers)).diagnoses
      }),
      ambient,
    ),
  readAccount: (account, config) => withAmbient(readLive(account, config, providers), ambient),
  loadResolved: withAmbient(
    configPath === undefined ? loadConfig() : loadConfig({ path: configPath }),
    ambient,
  ),
})
