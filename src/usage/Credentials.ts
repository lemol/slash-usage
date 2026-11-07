import { Config, DateTime, Duration, Effect, FileSystem, Option, Path } from "effect"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import type { ResolvedConfig } from "../config/index.ts"
import {
  type Account,
  type AccountId,
  makeAccountId,
  type Provider,
  providerOf,
  ReadError,
  type Snapshot,
  type Source,
  sourceKey,
} from "../domain/index.ts"
import { Anthropic, type AnthropicCredential } from "../sources/anthropic.ts"
import {
  discoverAntigravity,
  readAntigravityCli,
  readAntigravityEndpoint,
  resolveAntigravity,
  type AntigravityDiscovery,
} from "../sources/antigravity.ts"
import { discoverClaudeCode, Keychain } from "../sources/claude-code.ts"
import { discoverCodex, readCodexCli, readCodexFiles } from "../sources/codex.ts"
import {
  type CursorDiscovery,
  CursorKeychain,
  defaultCursorUserDir,
  discoverCursor,
  readCursorWith,
  resolveCursor,
} from "../sources/cursor.ts"
import {
  discoverMuse,
  Muse,
  type MuseCredential,
  MuseKeychain,
  museAuthEmail,
} from "../sources/muse.ts"
import { OpenAI, type OpenAICredential } from "../sources/openai.ts"
import { discoverOpenCode, type OpenCodeDiscovery, readOpenCodeGo } from "../sources/opencode.ts"
import { discoverPi, type PiDiscovery } from "../sources/pi.ts"

/** Provider instances captured when the layer is built. */
export interface Providers {
  readonly anthropic: Anthropic["Service"]
  readonly openai: OpenAI["Service"]
  readonly muse: Muse["Service"]
}

export type LiveEnv =
  | FileSystem.FileSystem
  | Path.Path
  | Keychain
  | MuseKeychain
  | CursorKeychain
  | ChildProcessSpawner.ChildProcessSpawner
  | HttpClient.HttpClient

export interface SourceDiagnosis {
  readonly source: Source
  readonly accounts: ReadonlyArray<Account>
  readonly failures: ReadonlyArray<ReadError>
  readonly unsupported: ReadonlyArray<string>
}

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
 * Best-effort source for a default location, so `--sources` can name it even
 * when discovery failed. `(unknown)` means even `$HOME` was unset; the
 * diagnosis carries no accounts then, so it never merges or reads.
 */
export const defaultSource = Effect.fnUntraced(function* <K extends Source["_tag"]>(
  kind: K,
): Effect.fn.Return<Extract<Source, { readonly _tag: K }>, never, Path.Path> {
  const path = yield* Path.Path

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
      return {
        _tag: "claude-code",
        configDir: yield* at("CLAUDE_CONFIG_DIR", ".claude"),
      } as Extract<Source, { readonly _tag: K }>
    case "codex":
      return { _tag: "codex", home: yield* at("CODEX_HOME", ".codex") } as Extract<
        Source,
        { readonly _tag: K }
      >
    case "pi":
      return { _tag: "pi", agentDir: yield* at("PI_CODING_AGENT_DIR", ".pi", "agent") } as Extract<
        Source,
        { readonly _tag: K }
      >
    case "muse": {
      const authPath = yield* env("MUSE_AUTH_PATH")

      if (Option.isSome(authPath)) {
        return { _tag: "muse", configDir: path.dirname(authPath.value) } as Extract<
          Source,
          { readonly _tag: K }
        >
      }

      const xdg = yield* env("XDG_CONFIG_HOME")

      if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
        return { _tag: "muse", configDir: path.join(xdg.value, "muse") } as Extract<
          Source,
          { readonly _tag: K }
        >
      }

      const home = yield* env("HOME")

      if (Option.isSome(home)) {
        return { _tag: "muse", configDir: path.join(home.value, ".config", "muse") } as Extract<
          Source,
          { readonly _tag: K }
        >
      }

      return { _tag: "muse", configDir: "(unknown)" } as Extract<Source, { readonly _tag: K }>
    }
    case "cursor": {
      const home = yield* env("HOME")

      if (Option.isNone(home)) {
        return { _tag: "cursor", userDir: "(unknown)" } as Extract<Source, { readonly _tag: K }>
      }

      return { _tag: "cursor", userDir: defaultCursorUserDir(home.value) } as Extract<
        Source,
        { readonly _tag: K }
      >
    }
    case "antigravity": {
      const home = yield* env("HOME")

      if (Option.isNone(home)) {
        return { _tag: "antigravity", geminiDir: "(unknown)" } as Extract<
          Source,
          { readonly _tag: K }
        >
      }

      return { _tag: "antigravity", geminiDir: path.join(home.value, ".gemini") } as Extract<
        Source,
        { readonly _tag: K }
      >
    }
    case "opencode": {
      const xdg = yield* env("XDG_DATA_HOME")

      if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
        return { _tag: "opencode", dataDir: path.join(xdg.value, "opencode") } as Extract<
          Source,
          { readonly _tag: K }
        >
      }

      const home = yield* env("HOME")

      if (Option.isSome(home)) {
        return {
          _tag: "opencode",
          dataDir: path.join(home.value, ".local", "share", "opencode"),
        } as Extract<Source, { readonly _tag: K }>
      }

      return { _tag: "opencode", dataDir: "(unknown)" } as Extract<Source, { readonly _tag: K }>
    }
    default:
      return { _tag: "claude-code", configDir: "(unknown)" } as Extract<
        Source,
        { readonly _tag: K }
      >
  }
})

interface FileStatInfo {
  readonly size: bigint
  readonly mtimeMs: number
}

interface FileTracker {
  readonly path: string
  readonly stat: Option.Option<FileStatInfo>
}

interface KeychainTracker {
  readonly checkedAt: number
  readonly allowKeychain?: boolean
}

interface CachedSource {
  readonly source: Source
  readonly diagnosis: SourceDiagnosis
  readonly credential?: unknown
  readonly files: ReadonlyArray<FileTracker>
  readonly keychain?: KeychainTracker | undefined
  readonly opencodeEnv?:
    | { readonly authContent: string | undefined; readonly goKey: string | undefined }
    | undefined
}

const defaultCredentialTtl = Duration.toMillis(Duration.minutes(5))

const getFileStat = (
  fs: FileSystem.FileSystem,
  filePath: string,
): Effect.Effect<Option.Option<FileStatInfo>> =>
  fs.stat(filePath).pipe(
    Effect.map((s) =>
      Option.some({
        size: s.size,
        mtimeMs: Option.match(s.mtime, {
          onSome: (date) => date.getTime(),
          onNone: () => 0,
        }),
      }),
    ),
    Effect.orElseSucceed(() => Option.none()),
  )

// OpenCode v1 keeps logins in `auth.json`, v2 in `opencode.db` (WAL mode).
const openCodeStoreFiles = (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  dataDir: string,
): Effect.Effect<ReadonlyArray<FileTracker>> =>
  Effect.forEach(["auth.json", "opencode.db", "opencode.db-wal"], (name) =>
    getFileStat(fs, path.join(dataDir, name)).pipe(
      Effect.map((stat) => ({ path: path.join(dataDir, name), stat })),
    ),
  )

const sameStat = (a: Option.Option<FileStatInfo>, b: Option.Option<FileStatInfo>): boolean => {
  if (Option.isNone(a) && Option.isNone(b)) return true

  if (Option.isSome(a) && Option.isSome(b)) {
    return a.value.size === b.value.size && a.value.mtimeMs === b.value.mtimeMs
  }

  return false
}

const isValid = (
  cached: CachedSource,
  fs: FileSystem.FileSystem,
  now: number,
  ttlMs: number,
  allowKeychain?: boolean,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    for (const file of cached.files) {
      const currentStat = yield* getFileStat(fs, file.path)

      if (!sameStat(currentStat, file.stat)) return false
    }

    if (cached.keychain !== undefined) {
      if (
        allowKeychain !== undefined &&
        cached.keychain.allowKeychain !== undefined &&
        allowKeychain !== cached.keychain.allowKeychain
      ) {
        return false
      }

      if (now - cached.keychain.checkedAt >= ttlMs) {
        return false
      }
    }

    return true
  })

const resolveLogin = (
  resolve: Effect.Effect<Account, ReadError, LiveEnv>,
  provider: Provider,
  source: Source,
  accounts: Account[],
  failures: ReadError[],
): Effect.Effect<void, never, LiveEnv> =>
  Effect.gen(function* () {
    const outcome = yield* Effect.result(resolve)

    if (outcome._tag === "Success") {
      accounts.push(outcome.success)

      return
    }

    failures.push(outcome.failure)
    accounts.push({ id: fallbackAccountId(provider, source), sources: [source] })
  })

export const firstSuccess = <R>(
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

const readOpencodeEnv = Effect.gen(function* () {
  const authContent = yield* Config.option(Config.NonEmptyString("OPENCODE_AUTH_CONTENT")).pipe(
    Effect.orElseSucceed((): Option.Option<string> => Option.none()),
  )

  const goKey = yield* Config.option(Config.NonEmptyString("OPENCODE_GO_API_KEY")).pipe(
    Effect.orElseSucceed((): Option.Option<string> => Option.none()),
  )

  return {
    authContent: Option.getOrUndefined(authContent),
    goKey: Option.getOrUndefined(goKey),
  }
})

const sameOpencodeEnv = (
  a: { readonly authContent: string | undefined; readonly goKey: string | undefined },
  b: { readonly authContent: string | undefined; readonly goKey: string | undefined },
): boolean => a.authContent === b.authContent && a.goKey === b.goKey

export interface Credentials {
  readonly getOrDiagnoseClaudeCode: (
    configDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnoseCodex: (
    home: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnosePi: (
    agentDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnoseMuse: (
    configDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnoseCursor: (
    userDir: string | undefined,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnoseAntigravity: (
    geminiDir: string | undefined,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly getOrDiagnoseOpenCode: (
    dataDir: string | undefined,
    providers: Providers,
  ) => Effect.Effect<SourceDiagnosis, never, LiveEnv>

  readonly readLiveSource: (
    account: Account,
    source: Source,
    config: ResolvedConfig,
    providers: Providers,
  ) => Effect.Effect<Snapshot, ReadError, LiveEnv>

  readonly drop: (source: Source) => Effect.Effect<void>
}

export const makeCredentials = (options?: { readonly ttl?: Duration.Input }): Credentials => {
  const ttlMs =
    options?.ttl !== undefined
      ? Duration.toMillis(Duration.fromInputUnsafe(options.ttl))
      : defaultCredentialTtl

  const cache = new Map<string, CachedSource>()

  const drop = (source: Source): Effect.Effect<void> =>
    Effect.sync(() => {
      cache.delete(sourceKey(source))
    })

  const getOrDiagnoseClaudeCode = (
    configDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        configDir === undefined
          ? yield* defaultSource("claude-code")
          : ({ _tag: "claude-code", configDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs, config.allowKeychain))) {
        return cached.diagnosis
      }

      const credPath = path.join(source.configDir, ".credentials.json")
      const credStat = yield* getFileStat(fs, credPath)
      const skipKeychain = configDir !== undefined && config.extraClaudeCode.includes(configDir)
      const outcome = yield* Effect.result(
        discoverClaudeCode(configDir === undefined ? undefined : { configDir, skipKeychain: true }),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        yield* resolveLogin(
          providers.anthropic.resolve(outcome.success.credential, source),
          "anthropic",
          source,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }
      const credential = outcome._tag === "Success" ? outcome.success.credential : undefined

      cache.set(key, {
        source,
        diagnosis,
        credential,
        files: [{ path: credPath, stat: credStat }],
        keychain: skipKeychain
          ? undefined
          : { checkedAt: now, allowKeychain: config.allowKeychain },
      })

      return diagnosis
    })

  const getOrDiagnoseCodex = (
    home: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        home === undefined ? yield* defaultSource("codex") : ({ _tag: "codex", home } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs))) {
        return cached.diagnosis
      }

      const authPath = path.join(source.home, "auth.json")
      const authStat = yield* getFileStat(fs, authPath)
      const outcome = yield* Effect.result(discoverCodex(home === undefined ? undefined : { home }))

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        yield* resolveLogin(
          providers.openai.resolve(outcome.success.credential, source),
          "openai",
          source,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }
      const credential = outcome._tag === "Success" ? outcome.success.credential : undefined

      cache.set(key, {
        source,
        diagnosis,
        credential,
        files: [{ path: authPath, stat: authStat }],
      })

      return diagnosis
    })

  const getOrDiagnosePi = (
    agentDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        agentDir === undefined ? yield* defaultSource("pi") : ({ _tag: "pi", agentDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs))) {
        return cached.diagnosis
      }

      const authPath = path.join(source.agentDir, "auth.json")
      const authStat = yield* getFileStat(fs, authPath)
      const outcome = yield* Effect.result(
        discoverPi(agentDir === undefined ? undefined : { agentDir }),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
        const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }

        cache.set(key, {
          source,
          diagnosis,
          files: [{ path: authPath, stat: authStat }],
        })

        return diagnosis
      }

      const discovery = outcome.success

      if (discovery.anthropic !== undefined) {
        yield* resolveLogin(
          providers.anthropic.resolve(discovery.anthropic, source),
          "anthropic",
          source,
          accounts,
          failures,
        )
      }

      if (discovery.openai !== undefined) {
        yield* resolveLogin(
          providers.openai.resolve(discovery.openai, source),
          "openai",
          source,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = {
        source,
        accounts,
        failures,
        unsupported: discovery.unsupported,
      }

      cache.set(key, {
        source,
        diagnosis,
        credential: discovery,
        files: [{ path: authPath, stat: authStat }],
      })

      return diagnosis
    })

  const getOrDiagnoseMuse = (
    configDir: string | undefined,
    config: ResolvedConfig,
    providers: Providers,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        configDir === undefined
          ? yield* defaultSource("muse")
          : ({ _tag: "muse", configDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs, config.allowKeychain))) {
        return cached.diagnosis
      }

      const configuredAuthPath = yield* Config.option(Config.NonEmptyString("MUSE_AUTH_PATH")).pipe(
        Effect.orElseSucceed((): Option.Option<string> => Option.none()),
      )

      const authPath =
        configDir === undefined && Option.isSome(configuredAuthPath)
          ? configuredAuthPath.value
          : path.join(source.configDir, "auth.json")

      const authStat = yield* getFileStat(fs, authPath)
      const skipKeychain = configDir !== undefined && config.extraMuse.includes(configDir)
      const outcome = yield* Effect.result(
        discoverMuse(
          configDir === undefined
            ? { allowKeychain: config.allowKeychain }
            : { configDir, skipKeychain: true },
        ),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      // A login that cannot be read now still names its account by the auth
      // file's email, so the row keeps its id and the cache can serve it.
      const byAuthEmail = (failure: ReadError, museSource: typeof source) =>
        Effect.gen(function* () {
          const email = yield* museAuthEmail(configDir === undefined ? undefined : { configDir })

          if (Option.isNone(email)) return yield* failure

          failures.push(failure)

          return { id: makeAccountId("muse", email.value), sources: [museSource] } satisfies Account
        })

      if (outcome._tag === "Failure" && outcome.failure.reason === "needs-approval") {
        yield* resolveLogin(
          byAuthEmail(outcome.failure, source),
          "muse",
          source,
          accounts,
          failures,
        )
      } else if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        const { credential, source: museSource } = outcome.success

        yield* resolveLogin(
          providers.muse.read(credential, museSource).pipe(
            Effect.map((snapshot) => snapshot.account),
            Effect.catch((failure) => byAuthEmail(failure, museSource)),
          ),
          "muse",
          museSource,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }
      const credential = outcome._tag === "Success" ? outcome.success.credential : undefined

      cache.set(key, {
        source,
        diagnosis,
        credential,
        files: [{ path: authPath, stat: authStat }],
        keychain: skipKeychain
          ? undefined
          : { checkedAt: now, allowKeychain: config.allowKeychain },
      })

      return diagnosis
    })

  const getOrDiagnoseCursor = (
    userDir: string | undefined,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        userDir === undefined
          ? yield* defaultSource("cursor")
          : ({ _tag: "cursor", userDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs))) {
        return cached.diagnosis
      }

      const dbPath = path.join(source.userDir, "globalStorage", "state.vscdb")
      const dbStat = yield* getFileStat(fs, dbPath)
      const outcome = yield* Effect.result(
        discoverCursor(userDir === undefined ? undefined : { userDir }),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        const discovery = outcome.success

        if (discovery.editor !== undefined) {
          yield* resolveLogin(
            resolveCursor(discovery.editor, discovery.source),
            "cursor",
            discovery.source,
            accounts,
            failures,
          )
        }

        if (discovery.cli !== undefined) {
          yield* resolveLogin(
            resolveCursor(discovery.cli, discovery.source),
            "cursor",
            discovery.source,
            accounts,
            failures,
          )
        }
      }

      const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }
      const credential = outcome._tag === "Success" ? outcome.success : undefined

      cache.set(key, {
        source,
        diagnosis,
        credential,
        files: [{ path: dbPath, stat: dbStat }],
        keychain: { checkedAt: now },
      })

      return diagnosis
    })

  const getOrDiagnoseAntigravity = (
    geminiDir: string | undefined,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        geminiDir === undefined
          ? yield* defaultSource("antigravity")
          : ({ _tag: "antigravity", geminiDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs))) {
        return cached.diagnosis
      }

      const tokenPath = path.join(source.geminiDir, "antigravity-cli", "antigravity-oauth-token")
      const credsPath = path.join(source.geminiDir, "oauth_creds.json")
      const tokenStat = yield* getFileStat(fs, tokenPath)
      const credsStat = yield* getFileStat(fs, credsPath)
      const outcome = yield* Effect.result(
        discoverAntigravity(geminiDir === undefined ? undefined : { geminiDir }),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
      } else {
        const discovery = outcome.success

        yield* resolveLogin(
          Effect.succeed(resolveAntigravity(discovery)),
          "google-antigravity",
          discovery.source,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }
      const credential = outcome._tag === "Success" ? outcome.success : undefined

      cache.set(key, {
        source,
        diagnosis,
        credential,
        files: [
          { path: tokenPath, stat: tokenStat },
          { path: credsPath, stat: credsStat },
        ],
      })

      return diagnosis
    })

  const getOrDiagnoseOpenCode = (
    dataDir: string | undefined,
    providers: Providers,
  ): Effect.Effect<SourceDiagnosis, never, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source =
        dataDir === undefined
          ? yield* defaultSource("opencode")
          : ({ _tag: "opencode", dataDir } as const)

      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      const cached = cache.get(key)

      if (cached !== undefined && (yield* isValid(cached, fs, now, ttlMs))) {
        const currentEnv = yield* readOpencodeEnv

        if (cached.opencodeEnv !== undefined && sameOpencodeEnv(cached.opencodeEnv, currentEnv)) {
          return cached.diagnosis
        }

        if (
          cached.opencodeEnv === undefined &&
          currentEnv.authContent === undefined &&
          currentEnv.goKey === undefined
        ) {
          return cached.diagnosis
        }
      }

      const storeFiles = yield* openCodeStoreFiles(fs, path, source.dataDir)
      const currentEnv = yield* readOpencodeEnv
      const outcome = yield* Effect.result(
        discoverOpenCode(dataDir === undefined ? undefined : { dataDir }),
      )

      const accounts: Account[] = []
      const failures: ReadError[] = []

      if (outcome._tag === "Failure") {
        failures.push(outcome.failure)
        const diagnosis: SourceDiagnosis = { source, accounts, failures, unsupported: [] }

        cache.set(key, {
          source,
          diagnosis,
          files: storeFiles,
          opencodeEnv: currentEnv,
        })

        return diagnosis
      }

      const discovery = outcome.success

      if (discovery.go !== undefined) {
        const account: Account = {
          id: makeAccountId("opencode", discovery.source.dataDir),
          sources: [discovery.source],
        }

        accounts.push(account)
      }

      if (discovery.anthropic !== undefined) {
        yield* resolveLogin(
          providers.anthropic.resolve(discovery.anthropic, discovery.source),
          "anthropic",
          discovery.source,
          accounts,
          failures,
        )
      }

      if (discovery.openai !== undefined) {
        yield* resolveLogin(
          providers.openai.resolve(discovery.openai, discovery.source),
          "openai",
          discovery.source,
          accounts,
          failures,
        )
      }

      const diagnosis: SourceDiagnosis = {
        source,
        accounts,
        failures,
        unsupported: discovery.unsupported,
      }

      cache.set(key, {
        source,
        diagnosis,
        credential: discovery,
        files: storeFiles,
        opencodeEnv: currentEnv,
      })

      return diagnosis
    })

  const readLiveSource = (
    account: Account,
    source: Source,
    config: ResolvedConfig,
    providers: Providers,
  ): Effect.Effect<Snapshot, ReadError, LiveEnv> =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const key = sourceKey(source)
      const now = DateTime.toEpochMillis(yield* DateTime.now)
      let cached = cache.get(key)

      if (cached !== undefined) {
        const allowKeychain =
          source._tag === "muse" || source._tag === "claude-code" ? config.allowKeychain : undefined

        const valid = yield* isValid(cached, fs, now, ttlMs, allowKeychain)

        if (!valid) {
          cache.delete(key)
          cached = undefined
        } else if (source._tag === "opencode") {
          const currentEnv = yield* readOpencodeEnv
          const kept = cached.opencodeEnv

          const envValid =
            kept !== undefined
              ? sameOpencodeEnv(kept, currentEnv)
              : currentEnv.authContent === undefined && currentEnv.goKey === undefined

          if (!envValid) {
            cache.delete(key)
            cached = undefined
          }
        }
      }

      const attempts: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

      switch (source._tag) {
        case "claude-code": {
          const cred = cached?.credential as AnthropicCredential | undefined

          if (cred !== undefined) {
            attempts.push(
              providers.anthropic
                .read(account, cred)
                .pipe(
                  Effect.tapError((error) =>
                    error.reason === "auth-expired" ? drop(source) : Effect.void,
                  ),
                ),
            )
          } else if (cached?.diagnosis.failures[0] !== undefined) {
            attempts.push(Effect.fail(cached.diagnosis.failures[0]))
          } else {
            attempts.push(
              Effect.gen(function* () {
                const path = yield* Path.Path
                const credPath = path.join(source.configDir, ".credentials.json")
                const credStat = yield* getFileStat(fs, credPath)
                const skipKeychain = config.extraClaudeCode.includes(source.configDir)
                const at = DateTime.toEpochMillis(yield* DateTime.now)
                const outcome = yield* Effect.result(
                  discoverClaudeCode({
                    configDir: source.configDir,
                    skipKeychain,
                  }),
                )

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [{ path: credPath, stat: credStat }],
                    keychain: skipKeychain
                      ? undefined
                      : { checkedAt: at, allowKeychain: config.allowKeychain },
                  })

                  return yield* outcome.failure
                }

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: outcome.success.credential,
                  files: [{ path: credPath, stat: credStat }],
                  keychain: skipKeychain
                    ? undefined
                    : { checkedAt: at, allowKeychain: config.allowKeychain },
                })

                return yield* providers.anthropic.read(account, outcome.success.credential)
              }).pipe(
                Effect.tapError((error) =>
                  error.reason === "auth-expired" ? drop(source) : Effect.void,
                ),
              ),
            )
          }

          break
        }
        case "codex": {
          attempts.push(readCodexCli(account, source, { home: source.home }))

          const cred = cached?.credential as OpenAICredential | undefined

          if (cred !== undefined) {
            attempts.push(
              providers.openai
                .read(account, cred)
                .pipe(
                  Effect.tapError((error) =>
                    error.reason === "auth-expired" ? drop(source) : Effect.void,
                  ),
                ),
            )
          } else if (cached?.diagnosis.failures[0] !== undefined) {
            attempts.push(Effect.fail(cached.diagnosis.failures[0]))
          } else {
            attempts.push(
              Effect.gen(function* () {
                const path = yield* Path.Path
                const authPath = path.join(source.home, "auth.json")
                const authStat = yield* getFileStat(fs, authPath)
                const outcome = yield* Effect.result(discoverCodex({ home: source.home }))

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [{ path: authPath, stat: authStat }],
                  })

                  return yield* outcome.failure
                }

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: outcome.success.credential,
                  files: [{ path: authPath, stat: authStat }],
                })

                return yield* providers.openai.read(account, outcome.success.credential)
              }).pipe(
                Effect.tapError((error) =>
                  error.reason === "auth-expired" ? drop(source) : Effect.void,
                ),
              ),
            )
          }

          attempts.push(readCodexFiles(account, source))
          break
        }
        case "pi": {
          const disc = cached?.credential as PiDiscovery | undefined
          const provider = providerOf(account.id)

          attempts.push(
            Effect.gen(function* () {
              let discovery = disc

              if (discovery === undefined) {
                const path = yield* Path.Path
                const authPath = path.join(source.agentDir, "auth.json")
                const authStat = yield* getFileStat(fs, authPath)
                const outcome = yield* Effect.result(discoverPi({ agentDir: source.agentDir }))

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [{ path: authPath, stat: authStat }],
                  })

                  return yield* outcome.failure
                }

                discovery = outcome.success

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: discovery,
                  files: [{ path: authPath, stat: authStat }],
                })
              }

              const ways: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

              if (provider === "anthropic" && discovery.anthropic !== undefined) {
                ways.push(
                  providers.anthropic
                    .read(account, discovery.anthropic)
                    .pipe(
                      Effect.tapError((error) =>
                        error.reason === "auth-expired" ? drop(source) : Effect.void,
                      ),
                    ),
                )
              }

              if (provider === "openai" && discovery.openai !== undefined) {
                ways.push(
                  providers.openai
                    .read(account, discovery.openai)
                    .pipe(
                      Effect.tapError((error) =>
                        error.reason === "auth-expired" ? drop(source) : Effect.void,
                      ),
                    ),
                )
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
        case "muse": {
          const cred = cached?.credential as MuseCredential | undefined

          if (cred !== undefined) {
            attempts.push(
              providers.muse
                .read(cred, source)
                .pipe(
                  Effect.tapError((error) =>
                    error.reason === "auth-expired" ? drop(source) : Effect.void,
                  ),
                ),
            )
          } else if (cached?.diagnosis.failures[0] !== undefined) {
            attempts.push(Effect.fail(cached.diagnosis.failures[0]))
          } else {
            attempts.push(
              Effect.gen(function* () {
                const path = yield* Path.Path
                const configuredAuthPath = yield* Config.option(
                  Config.NonEmptyString("MUSE_AUTH_PATH"),
                ).pipe(Effect.orElseSucceed((): Option.Option<string> => Option.none()))

                const authPath =
                  Option.isSome(configuredAuthPath) &&
                  path.dirname(configuredAuthPath.value) === source.configDir
                    ? configuredAuthPath.value
                    : path.join(source.configDir, "auth.json")

                const authStat = yield* getFileStat(fs, authPath)
                const skipKeychain = config.extraMuse.includes(source.configDir)
                const at = DateTime.toEpochMillis(yield* DateTime.now)
                const outcome = yield* Effect.result(
                  discoverMuse({
                    configDir: source.configDir,
                    skipKeychain,
                    allowKeychain: config.allowKeychain,
                  }),
                )

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [{ path: authPath, stat: authStat }],
                    keychain: skipKeychain
                      ? undefined
                      : { checkedAt: at, allowKeychain: config.allowKeychain },
                  })

                  return yield* outcome.failure
                }

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: outcome.success.credential,
                  files: [{ path: authPath, stat: authStat }],
                  keychain: skipKeychain
                    ? undefined
                    : { checkedAt: at, allowKeychain: config.allowKeychain },
                })

                return yield* providers.muse.read(
                  outcome.success.credential,
                  outcome.success.source,
                )
              }).pipe(
                Effect.tapError((error) =>
                  error.reason === "auth-expired" ? drop(source) : Effect.void,
                ),
              ),
            )
          }

          break
        }
        case "cursor": {
          const disc = cached?.credential as CursorDiscovery | undefined

          if (disc !== undefined) {
            attempts.push(
              readCursorWith(disc).pipe(
                Effect.tapError((error) =>
                  error.reason === "auth-expired" ? drop(source) : Effect.void,
                ),
              ),
            )
          } else if (cached?.diagnosis.failures[0] !== undefined) {
            attempts.push(Effect.fail(cached.diagnosis.failures[0]))
          } else {
            attempts.push(
              Effect.gen(function* () {
                const path = yield* Path.Path
                const dbPath = path.join(source.userDir, "globalStorage", "state.vscdb")
                const dbStat = yield* getFileStat(fs, dbPath)
                const at = DateTime.toEpochMillis(yield* DateTime.now)
                const outcome = yield* Effect.result(discoverCursor({ userDir: source.userDir }))

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [{ path: dbPath, stat: dbStat }],
                    keychain: { checkedAt: at },
                  })

                  return yield* outcome.failure
                }

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: outcome.success,
                  files: [{ path: dbPath, stat: dbStat }],
                  keychain: { checkedAt: at },
                })

                return yield* readCursorWith(outcome.success)
              }).pipe(
                Effect.tapError((error) =>
                  error.reason === "auth-expired" ? drop(source) : Effect.void,
                ),
              ),
            )
          }

          break
        }
        case "antigravity": {
          const discovery = cached?.credential as AntigravityDiscovery | undefined

          attempts.push(
            Effect.gen(function* () {
              let current = discovery

              if (current === undefined) {
                const path = yield* Path.Path
                const tokenPath = path.join(
                  source.geminiDir,
                  "antigravity-cli",
                  "antigravity-oauth-token",
                )

                const credsPath = path.join(source.geminiDir, "oauth_creds.json")
                const tokenStat = yield* getFileStat(fs, tokenPath)
                const credsStat = yield* getFileStat(fs, credsPath)
                const outcome = yield* Effect.result(
                  discoverAntigravity({ geminiDir: source.geminiDir }),
                )

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: [
                      { path: tokenPath, stat: tokenStat },
                      { path: credsPath, stat: credsStat },
                    ],
                  })

                  return yield* outcome.failure
                }

                current = outcome.success

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: current,
                  files: [
                    { path: tokenPath, stat: tokenStat },
                    { path: credsPath, stat: credsStat },
                  ],
                })
              }

              const cli = yield* Effect.result(readAntigravityCli(current))

              if (cli._tag === "Success") return cli.success

              if (current.fallbackToken !== undefined) {
                return yield* readAntigravityEndpoint(current, current.fallbackToken).pipe(
                  Effect.tapError((error) =>
                    error.reason === "auth-expired" ? drop(source) : Effect.void,
                  ),
                )
              }

              return yield* Effect.fail(cli.failure)
            }).pipe(
              Effect.tapError((error) =>
                error.reason === "auth-expired" ? drop(source) : Effect.void,
              ),
            ),
          )
          break
        }
        case "opencode": {
          const disc = cached?.credential as OpenCodeDiscovery | undefined
          const provider = providerOf(account.id)

          attempts.push(
            Effect.gen(function* () {
              let discovery = disc

              if (discovery === undefined) {
                const path = yield* Path.Path
                const storeFiles = yield* openCodeStoreFiles(fs, path, source.dataDir)
                const env = yield* readOpencodeEnv
                const outcome = yield* Effect.result(discoverOpenCode({ dataDir: source.dataDir }))

                if (outcome._tag === "Failure") {
                  cache.set(key, {
                    source,
                    diagnosis: {
                      source,
                      accounts: [],
                      failures: [outcome.failure],
                      unsupported: [],
                    },
                    files: storeFiles,
                    opencodeEnv: env,
                  })

                  return yield* outcome.failure
                }

                discovery = outcome.success

                cache.set(key, {
                  source,
                  diagnosis: cached?.diagnosis ?? {
                    source,
                    accounts: [],
                    failures: [],
                    unsupported: [],
                  },
                  credential: discovery,
                  files: storeFiles,
                  opencodeEnv: env,
                })
              }

              const ways: Array<Effect.Effect<Snapshot, ReadError, LiveEnv>> = []

              if (provider === "opencode" && discovery.go !== undefined) {
                ways.push(
                  readOpenCodeGo(discovery).pipe(
                    Effect.tapError((error) =>
                      error.reason === "auth-expired" ? drop(source) : Effect.void,
                    ),
                  ),
                )
              }

              if (provider === "anthropic" && discovery.anthropic !== undefined) {
                ways.push(
                  providers.anthropic
                    .read(account, discovery.anthropic)
                    .pipe(
                      Effect.tapError((error) =>
                        error.reason === "auth-expired" ? drop(source) : Effect.void,
                      ),
                    ),
                )
              }

              if (provider === "openai" && discovery.openai !== undefined) {
                ways.push(
                  providers.openai
                    .read(account, discovery.openai)
                    .pipe(
                      Effect.tapError((error) =>
                        error.reason === "auth-expired" ? drop(source) : Effect.void,
                      ),
                    ),
                )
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

  return {
    getOrDiagnoseClaudeCode,
    getOrDiagnoseCodex,
    getOrDiagnosePi,
    getOrDiagnoseMuse,
    getOrDiagnoseCursor,
    getOrDiagnoseAntigravity,
    getOrDiagnoseOpenCode,
    readLiveSource,
    drop,
  }
}
