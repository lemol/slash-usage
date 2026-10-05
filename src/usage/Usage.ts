import { Config, Context, Effect, FileSystem, Layer, Path } from "effect"
import { HttpClient } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
import { Cache, type CacheError, Processes, type ReadOptions } from "../cache/index.ts"
import { type ConfigError, loadConfig, type ResolvedConfig } from "../config/index.ts"
import {
  type Account,
  mergeAccounts,
  type ReadError,
  type Reading,
  type Sighting,
  type Snapshot,
} from "../domain/index.ts"
import { Anthropic } from "../sources/anthropic.ts"
import { Keychain } from "../sources/claude-code.ts"
import { CursorKeychain } from "../sources/cursor.ts"
import { Muse, MuseKeychain } from "../sources/muse.ts"
import { OpenAI } from "../sources/openai.ts"
import {
  type Credentials,
  firstSuccess,
  type LiveEnv,
  makeCredentials,
  type Providers,
  type SourceDiagnosis,
} from "./Credentials.ts"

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

export { fallbackAccountId, type SourceDiagnosis } from "./Credentials.ts"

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

interface Diagnosed {
  readonly diagnoses: SourceDiagnosis[]
  readonly sightings: Sighting[]
}

/**
 * Diagnoses every source location: each harness's default plus the config's
 * extras. Discovered credentials and diagnoses are kept while valid, avoiding
 * repeated Keychain access and file decoding across calls.
 */
const diagnoseAll = (
  config: ResolvedConfig,
  providers: Providers,
  credentials: Credentials,
): Effect.Effect<Diagnosed, never, LiveEnv> =>
  Effect.gen(function* () {
    const diagnoses: SourceDiagnosis[] = []
    const sightings: Sighting[] = []

    const addDiagnosis = (diagnosis: SourceDiagnosis) => {
      diagnoses.push(diagnosis)

      for (const account of diagnosis.accounts) {
        sightings.push({
          id: account.id,
          source: diagnosis.source,
          ...(account.plan !== undefined && { plan: account.plan }),
        })
      }
    }

    for (const configDir of [undefined, ...config.extraClaudeCode]) {
      addDiagnosis(yield* credentials.getOrDiagnoseClaudeCode(configDir, config, providers))
    }

    for (const home of [undefined, ...config.extraCodex]) {
      addDiagnosis(yield* credentials.getOrDiagnoseCodex(home, config, providers))
    }

    for (const agentDir of [undefined, ...config.extraPi]) {
      addDiagnosis(yield* credentials.getOrDiagnosePi(agentDir, config, providers))
    }

    for (const configDir of [undefined, ...config.extraMuse]) {
      addDiagnosis(yield* credentials.getOrDiagnoseMuse(configDir, config, providers))
    }

    for (const userDir of [undefined, ...config.extraCursor]) {
      addDiagnosis(yield* credentials.getOrDiagnoseCursor(userDir))
    }

    for (const geminiDir of [undefined, ...config.extraAntigravity]) {
      addDiagnosis(yield* credentials.getOrDiagnoseAntigravity(geminiDir))
    }

    for (const dataDir of [undefined, ...config.extraOpencode]) {
      addDiagnosis(yield* credentials.getOrDiagnoseOpenCode(dataDir, providers))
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
  credentials: Credentials,
): Effect.Effect<Snapshot, ReadError, LiveEnv> => {
  const attempts = account.sources.map((source) =>
    credentials.readLiveSource(account, source, config, providers),
  )

  return firstSuccess(attempts)
}

const liveDeps = (
  configPath: string | undefined,
  providers: Providers,
  ambient: Ambient,
): UsageDeps => {
  const credentials = makeCredentials()

  return {
    discoverAccounts: (config) =>
      withAmbient(
        Effect.gen(function* () {
          return mergeAccounts((yield* diagnoseAll(config, providers, credentials)).sightings)
        }),
        ambient,
      ),
    diagnoseSources: (config) =>
      withAmbient(
        Effect.gen(function* () {
          return (yield* diagnoseAll(config, providers, credentials)).diagnoses
        }),
        ambient,
      ),
    readAccount: (account, config) =>
      withAmbient(readLive(account, config, providers, credentials), ambient),
    loadResolved: withAmbient(
      configPath === undefined ? loadConfig() : loadConfig({ path: configPath }),
      ambient,
    ),
  }
}
