import {
  Config,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type Account,
  classifySpan,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"
import { OpenAI, type OpenAICredential, shapeError } from "./openai.ts"

export interface CodexOptions {
  readonly home?: string
  readonly codexBinary?: string
}

export interface CodexLogin {
  readonly source: Extract<Source, { readonly _tag: "codex" }>
  readonly credential: OpenAICredential
}

const TokenStore = Schema.Struct({
  tokens: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        access_token: Schema.optionalKey(Schema.NullOr(Schema.String)),
        accessToken: Schema.optionalKey(Schema.NullOr(Schema.String)),
        account_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
        accountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
})

const decodeStore = Effect.fnUntraced(function* (raw: string) {
  const store = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TokenStore))(raw).pipe(
    Effect.mapError((error) => shapeError("Codex credential store", error)),
  )
  const tokens = store.tokens
  if (tokens == null) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Codex store has no subscription login",
    })
  }
  const accessToken = tokens.access_token ?? tokens.accessToken
  const accountId = tokens.account_id ?? tokens.accountId
  if (!accessToken || !accountId) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Codex store has no subscription login",
    })
  }
  return {
    accessToken: Redacted.make(accessToken),
    accountId,
  } satisfies OpenAICredential
})

/** Resolves <home>/auth.json. Never writes the store or refreshes tokens. */
export const discoverCodex = Effect.fnUntraced(function* (options?: CodexOptions) {
  const path = yield* Path.Path
  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Codex home directory could not be determined",
    })
  const configured =
    options?.home === undefined
      ? yield* Config.option(Config.NonEmptyString("CODEX_HOME")).pipe(Effect.mapError(configError))
      : Option.some(options.home)
  const home = Option.isSome(configured)
    ? configured.value
    : path.join(yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError)), ".codex")
  const source = { _tag: "codex", home } as const

  const fs = yield* FileSystem.FileSystem
  const authFile = path.join(home, "auth.json")
  const raw = yield* fs.readFileString(authFile).pipe(
    Effect.mapError((error) => {
      if (error.reason._tag === "NotFound") {
        return new ReadError({
          reason: "no-credential",
          detail: "Codex auth.json is absent",
        })
      }
      return new ReadError({
        reason: "unreachable",
        detail: "Codex auth.json could not be read",
      })
    }),
  )
  const credential = yield* decodeStore(raw)
  return { source, credential } satisfies CodexLogin
})

interface RateLimitWindow {
  readonly usedPercent?: number
  readonly windowDurationMins?: number
  readonly resetsAt?: number | null
}

interface RateLimitsBucket {
  readonly primary?: RateLimitWindow | null
  readonly secondary?: RateLimitWindow | null
  readonly planType?: string | null
}

interface RateLimitsResult {
  readonly planType?: string | null
  readonly rateLimits?: RateLimitsBucket | null
  readonly rateLimitsByLimitId?: Record<string, RateLimitsBucket> | null
}

interface JsonRpcResponse {
  readonly id?: number
  readonly result?: RateLimitsResult | null
  readonly error?: unknown
}

export const readCodexCli = Effect.fnUntraced(function* (
  account: Account,
  _source: Extract<Source, { readonly _tag: "codex" }>,
  options?: CodexOptions,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const binary = options?.codexBinary ?? "codex"
  const command = ChildProcess.make(binary, ["app-server"], {
    env: { ...(options?.home ? { CODEX_HOME: options.home } : {}) },
    extendEnv: true,
  })

  return yield* Effect.gen(function* () {
    const handle = yield* spawner.spawn(command).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: "Failed to spawn codex app-server",
          }),
      ),
    )

    const stdinQueue = yield* Queue.unbounded<Uint8Array>()
    yield* Stream.fromQueue(stdinQueue).pipe(Stream.run(handle.stdin), Effect.forkScoped)

    const stdoutQueue = yield* Queue.unbounded<string>()
    yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => Queue.offer(stdoutQueue, line)),
      Effect.forkScoped,
    )

    const encoder = new TextEncoder()
    const writeMessage = (msg: unknown) =>
      Queue.offer(stdinQueue, encoder.encode(`${JSON.stringify(msg)}\n`))

    const readMessage = Effect.gen(function* () {
      while (true) {
        const line = yield* Queue.take(stdoutQueue).pipe(
          Effect.timeout("5 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              new ReadError({
                reason: "unreachable",
                detail: "codex app-server response timed out",
              }),
            ),
          ),
        )
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          return JSON.parse(trimmed) as JsonRpcResponse
        } catch {
          // ignore non-json line
        }
      }
    })

    yield* writeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "slash-usage", version: "0.1.0" } },
    })
    const initReply = yield* readMessage
    if (initReply.error) {
      return yield* new ReadError({
        reason: "unreachable",
        detail: "codex app-server initialize failed",
      })
    }

    const extractRateLimits = (reply: JsonRpcResponse) => {
      if (!reply?.result) return null
      const res = reply.result
      const byId = res.rateLimitsByLimitId
      const target =
        byId?.codex ??
        (byId && typeof byId === "object" ? Object.values(byId)[0] : undefined) ??
        res.rateLimits
      if (!target) return null
      const hasPrimary = target.primary != null && target.primary.windowDurationMins != null
      const hasSecondary = target.secondary != null && target.secondary.windowDurationMins != null
      if (!hasPrimary && !hasSecondary) return null
      return { target, planType: target.planType ?? res.planType }
    }

    yield* writeMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "account/rateLimits/read",
      params: null,
    })
    let reply = yield* readMessage
    let extracted = extractRateLimits(reply)

    if (!extracted) {
      yield* writeMessage({
        jsonrpc: "2.0",
        id: 3,
        method: "account/rateLimits/read",
        params: null,
      })
      reply = yield* readMessage
      extracted = extractRateLimits(reply)
    }

    if (!extracted) {
      return yield* new ReadError({
        reason: "shape-changed",
        detail: "Codex app-server returned empty rate limits",
      })
    }

    const { target, planType } = extracted
    const windows: Window[] = []

    if (target.primary?.windowDurationMins != null && target.primary.usedPercent != null) {
      windows.push({
        span: classifySpan(Duration.minutes(target.primary.windowDurationMins)),
        usedRatio: usedRatio(target.primary.usedPercent, "percent"),
        ...(target.primary.resetsAt != null && {
          resetsAt: DateTime.fromEpochSeconds(target.primary.resetsAt),
        }),
      })
    }

    if (target.secondary?.windowDurationMins != null && target.secondary.usedPercent != null) {
      windows.push({
        span: classifySpan(Duration.minutes(target.secondary.windowDurationMins)),
        usedRatio: usedRatio(target.secondary.usedPercent, "percent"),
        ...(target.secondary.resetsAt != null && {
          resetsAt: DateTime.fromEpochSeconds(target.secondary.resetsAt),
        }),
      })
    }

    if (windows.length === 0) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "Codex app-server reported no quota windows",
      })
    }

    const plan = planType ?? account.plan
    return {
      _tag: "Snapshot",
      account: {
        ...account,
        ...(plan != null && { plan }),
      },
      windows,
      observedAt: yield* DateTime.now,
      via: "cli",
      stale: false,
    } satisfies Snapshot
  }).pipe(Effect.scoped)
})

interface RolloutWindow {
  readonly used_percent?: number
  readonly window_minutes?: number
  readonly resets_at?: number | null
}

interface RolloutRateLimits {
  readonly limit_id?: string
  readonly plan_type?: string | null
  readonly primary?: RolloutWindow | null
  readonly secondary?: RolloutWindow | null
}

export const readCodexFiles = Effect.fnUntraced(function* (
  account: Account,
  source: Extract<Source, { readonly _tag: "codex" }>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sessionsDir = path.join(source.home, "sessions")

  const files = yield* fs.readDirectory(sessionsDir, { recursive: true }).pipe(
    Effect.mapError(
      () =>
        new ReadError({
          reason: "no-credential",
          detail: "Codex sessions directory not found",
        }),
    ),
  )

  const rolloutFiles = files.filter((f) => {
    const base = path.basename(f)
    return base.startsWith("rollout-") && base.endsWith(".jsonl")
  })

  let newestEvent: {
    timestamp: string
    timeMs: number
    rate_limits: RolloutRateLimits
  } | null = null

  for (const file of rolloutFiles) {
    const filePath = path.join(sessionsDir, file)
    const content = yield* fs.readFileString(filePath).pipe(Effect.catch(() => Effect.succeed("")))
    const lines = content.split("\n")
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as {
          type?: string
          timestamp?: string
          rate_limits?: RolloutRateLimits
          payload?: {
            type?: string
            timestamp?: string
            rate_limits?: RolloutRateLimits
          }
        }
        const payload = parsed.payload ?? parsed
        if (payload.type !== "token_count") continue
        const rateLimits = payload.rate_limits
        if (rateLimits?.limit_id !== "codex") continue
        const timestamp = parsed.timestamp ?? payload.timestamp
        if (!timestamp) continue
        const timeMs = DateTime.toEpochMillis(DateTime.makeUnsafe(timestamp))
        if (!newestEvent || timeMs > newestEvent.timeMs) {
          newestEvent = { timestamp, timeMs, rate_limits: rateLimits }
        }
      } catch {
        // ignore line decode error
      }
    }
  }

  if (!newestEvent) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "No Codex rollout token_count events found",
    })
  }

  const { rate_limits, timestamp } = newestEvent
  const windows: Window[] = []

  if (rate_limits.primary?.window_minutes != null && rate_limits.primary.used_percent != null) {
    windows.push({
      span: classifySpan(Duration.minutes(rate_limits.primary.window_minutes)),
      usedRatio: usedRatio(rate_limits.primary.used_percent, "percent"),
      ...(rate_limits.primary.resets_at != null && {
        resetsAt: DateTime.fromEpochSeconds(rate_limits.primary.resets_at),
      }),
    })
  }

  if (rate_limits.secondary?.window_minutes != null && rate_limits.secondary.used_percent != null) {
    windows.push({
      span: classifySpan(Duration.minutes(rate_limits.secondary.window_minutes)),
      usedRatio: usedRatio(rate_limits.secondary.used_percent, "percent"),
      ...(rate_limits.secondary.resets_at != null && {
        resetsAt: DateTime.fromEpochSeconds(rate_limits.secondary.resets_at),
      }),
    })
  }

  if (windows.length === 0) {
    return yield* new ReadError({
      reason: "unsupported-plan",
      detail: "Codex rollout event reported no quota windows",
    })
  }

  const plan = rate_limits.plan_type ?? account.plan
  return {
    _tag: "Snapshot",
    account: {
      ...account,
      ...(plan != null && { plan }),
    },
    windows,
    observedAt: DateTime.makeUnsafe(timestamp),
    via: "files",
    stale: false,
  } satisfies Snapshot
})

/**
 * Reads Codex subscription usage.
 * Follows the fall-through order: cli -> endpoint -> files.
 */
export const readCodex = Effect.fnUntraced(function* (options?: CodexOptions) {
  const login = yield* discoverCodex(options)
  const provider = yield* OpenAI
  const account = yield* provider.resolve(login.credential, login.source)

  // 1. Try CLI
  const cliResult = yield* Effect.result(readCodexCli(account, login.source, options))
  if (cliResult._tag === "Success") {
    return cliResult.success
  }

  // 2. Try Endpoint
  const endpointResult = yield* Effect.result(provider.read(account, login.credential))
  if (endpointResult._tag === "Success") {
    return endpointResult.success
  }

  // 3. Try Files
  const filesResult = yield* Effect.result(readCodexFiles(account, login.source))
  if (filesResult._tag === "Success") {
    return filesResult.success
  }

  return yield* endpointResult.failure
})
