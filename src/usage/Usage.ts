import { Context, Effect, FileSystem, Layer, Path } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { Cache, type CacheError, type ReadOptions } from "../cache/index.ts"
import { type ConfigError, loadConfig, type ResolvedConfig } from "../config/index.ts"
import {
  type Account,
  mergeAccounts,
  providerOf,
  ReadError,
  type Reading,
  type Sighting,
  type Snapshot,
  type Source,
} from "../domain/index.ts"
import { Anthropic, type AnthropicCredential } from "../sources/anthropic.ts"
import { discoverClaudeCode, Keychain } from "../sources/claude-code.ts"
import { discoverCodex, readCodexCli, readCodexFiles } from "../sources/codex.ts"
import { OpenAI, type OpenAICredential } from "../sources/openai.ts"
import { discoverPi, type PiDiscovery } from "../sources/pi.ts"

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
    fs: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
  }
})
type Ambient = Effect.Success<typeof ambientEffect>

const withAmbient = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  ambient: Ambient,
): Effect.Effect<A, E, never> =>
  effect.pipe(
    Effect.provideService(Keychain, ambient.keychain),
    Effect.provideService(FileSystem.FileSystem, ambient.fs),
    Effect.provideService(Path.Path, ambient.path),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, ambient.spawner),
    // Sound: every raw live effect needs at most `LiveEnv`, all provided above.
    (inner) => inner as Effect.Effect<A, E, never>,
  )

/** Where `Usage` gets accounts and reads: the live source wiring, or fakes in `testing.ts`. */
export interface UsageDeps {
  readonly discoverAccounts: (config: ResolvedConfig) => Effect.Effect<ReadonlyArray<Account>>
  readonly readAccount: (
    account: Account,
    config: ResolvedConfig,
  ) => Effect.Effect<Snapshot, ReadError>
  readonly loadResolved: Effect.Effect<ResolvedConfig, ConfigError>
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
      options?: ReadOptions,
    ) => Effect.Effect<ReadonlyArray<Reading>, CacheError | ConfigError>
    readonly snapshot: (
      account: Account,
      options?: ReadOptions,
    ) => Effect.Effect<Reading, CacheError | ConfigError>
    readonly observe: (snapshot: Snapshot) => Effect.Effect<void, CacheError>
  }
>()("@lemol/slash-usage/usage/Usage") {
  /**
   * Requires `Cache` (e.g. `Cache.layer`), the provider services
   * (`Anthropic`, `OpenAI`), `Keychain`, and Effect's `FileSystem`, `Path`
   * and `ChildProcessSpawner` — the composition root (the CLI) provides those
   * once; calls then need only `Usage` in context. Discovery reads its
   * environment (`HOME`, `CLAUDE_CONFIG_DIR`, …) from the caller's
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
    | Keychain
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
  > =>
    Layer.effect(
      Usage,
      Effect.gen(function* () {
        const cache = yield* Cache
        const anthropic = yield* Anthropic
        const openai = yield* OpenAI
        const ambient: Ambient = yield* ambientEffect
        return makeUsage(liveDeps(options?.configPath, { anthropic, openai }, ambient), cache)
      }),
    )
}

/** Builds the service from `deps` over `cache`. Shared by the live layer and `testing.ts`. */
export const makeUsage = (deps: UsageDeps, cache: Cache["Service"]) =>
  Usage.of({
    all: (options) =>
      Effect.gen(function* () {
        const config = yield* deps.loadResolved
        const discovered = yield* deps.discoverAccounts(config)
        const accounts = applyConfig(discovered, config)
        return yield* Effect.forEach(accounts, (account) =>
          cache.read(nameAccount(account, config), deps.readAccount(account, config), options),
        )
      }),
    snapshot: (account, options) =>
      Effect.gen(function* () {
        const config = yield* deps.loadResolved
        const named = nameAccount(account, config)
        return yield* cache.read(named, deps.readAccount(named, config), options)
      }),
    observe: (snapshot) => cache.record(snapshot),
  })

/** A located login: enough to resolve its account and, later, read it. */
type Located =
  | {
      readonly _tag: "claude"
      readonly source: Extract<Source, { readonly _tag: "claude-code" }>
      readonly credential: AnthropicCredential
    }
  | {
      readonly _tag: "codex"
      readonly source: Extract<Source, { readonly _tag: "codex" }>
      readonly credential: OpenAICredential
    }
  | { readonly _tag: "pi"; readonly discovery: PiDiscovery }

/** Provider instances captured when the layer is built; discovery stays per call. */
interface Providers {
  readonly anthropic: Anthropic["Service"]
  readonly openai: OpenAI["Service"]
}

/** What the live discovery and reads need: provided from the captured instances per call. */
type LiveEnv =
  | FileSystem.FileSystem
  | Path.Path
  | Keychain
  | ChildProcessSpawner.ChildProcessSpawner

/**
 * Finds every login: each harness's default location plus the config's extra
 * ones. Sources without a usable login are skipped here; `slash-usage
 * --sources` (task 08) is what reports them.
 */
const locateAll = (config: ResolvedConfig): Effect.Effect<Located[], never, LiveEnv> =>
  Effect.gen(function* () {
    const located: Located[] = []
    const keep = <R>(result: Effect.Effect<Located, ReadError, R>): Effect.Effect<void, never, R> =>
      Effect.result(result).pipe(
        Effect.map((outcome) => {
          if (outcome._tag === "Success") located.push(outcome.success)
          return outcome
        }),
      )
    for (const configDir of [undefined, ...config.extraClaudeCode]) {
      yield* keep(
        discoverClaudeCode(
          configDir === undefined ? undefined : { configDir, skipKeychain: true },
        ).pipe(
          Effect.map(({ source, credential }) => ({ _tag: "claude", source, credential }) as const),
        ),
      )
    }
    for (const home of [undefined, ...config.extraCodex]) {
      yield* keep(
        discoverCodex(home === undefined ? undefined : { home }).pipe(
          Effect.map(({ source, credential }) => ({ _tag: "codex", source, credential }) as const),
        ),
      )
    }
    for (const agentDir of [undefined, ...config.extraPi]) {
      yield* keep(
        discoverPi(agentDir === undefined ? undefined : { agentDir }).pipe(
          Effect.map((discovery) => ({ _tag: "pi", discovery }) as const),
        ),
      )
    }
    return located
  })

/** Resolves every located login to sightings. Logins that do not resolve (expired, forbidden) are skipped. */
const resolveAll = (
  located: ReadonlyArray<Located>,
  providers: Providers,
): Effect.Effect<Sighting[], never, LiveEnv> =>
  Effect.gen(function* () {
    const { anthropic, openai } = providers
    const sightings: Sighting[] = []
    const keep = <R>(
      effect: Effect.Effect<Sighting, ReadError, R>,
    ): Effect.Effect<void, never, R> =>
      Effect.result(effect).pipe(
        Effect.map((outcome) => {
          if (outcome._tag === "Success") sightings.push(outcome.success)
          return outcome
        }),
      )
    for (const item of located) {
      switch (item._tag) {
        case "claude":
          yield* keep(
            anthropic.resolve(item.credential, item.source).pipe(
              Effect.map(
                (account) =>
                  ({
                    id: account.id,
                    source: item.source,
                    ...(account.plan !== undefined && { plan: account.plan }),
                  }) satisfies Sighting,
              ),
            ),
          )
          break
        case "codex":
          yield* keep(
            openai.resolve(item.credential, item.source).pipe(
              Effect.map(
                (account) =>
                  ({
                    id: account.id,
                    source: item.source,
                    ...(account.plan !== undefined && { plan: account.plan }),
                  }) satisfies Sighting,
              ),
            ),
          )
          break
        case "pi": {
          if (item.discovery.anthropic !== undefined) {
            const credential = item.discovery.anthropic
            const source = item.discovery.source
            yield* keep(
              anthropic.resolve(credential, source).pipe(
                Effect.map(
                  (account) =>
                    ({
                      id: account.id,
                      source,
                      ...(account.plan !== undefined && { plan: account.plan }),
                    }) satisfies Sighting,
                ),
              ),
            )
          }
          if (item.discovery.openai !== undefined) {
            const credential = item.discovery.openai
            const source = item.discovery.source
            yield* keep(
              openai.resolve(credential, source).pipe(
                Effect.map(
                  (account) =>
                    ({
                      id: account.id,
                      source,
                      ...(account.plan !== undefined && { plan: account.plan }),
                    }) satisfies Sighting,
                ),
              ),
            )
          }
          break
        }
      }
    }
    return sightings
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
    const { anthropic, openai } = providers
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
    return yield* failures.find((failure) => failure.reason !== "unreachable") ??
      failures[0] ??
      new ReadError({ reason: "no-credential", detail: "Account has no source to read" })
  })

const liveDeps = (
  configPath: string | undefined,
  providers: Providers,
  ambient: Ambient,
): UsageDeps => ({
  discoverAccounts: (config) =>
    withAmbient(
      Effect.gen(function* () {
        return mergeAccounts(yield* resolveAll(yield* locateAll(config), providers))
      }),
      ambient,
    ),
  readAccount: (account, config) => withAmbient(readLive(account, config, providers), ambient),
  loadResolved: withAmbient(
    configPath === undefined ? loadConfig() : loadConfig({ path: configPath }),
    ambient,
  ),
})
