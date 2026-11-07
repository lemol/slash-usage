import {
  Config,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Redacted,
  Schema,
  SchemaIssue,
  Stream,
} from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"
import { Anthropic, type AnthropicCredential } from "./anthropic.ts"
import { OpenAI, type OpenAICredential } from "./openai.ts"

/**
 * Draft decode of `GET https://opencode.ai/zen/go/v1/usage` from the task 15
 * spike, recorded 2026-10-04 against a logged-in machine. The scrubbed
 * response lives in `./testing/opencode-go-usage.json`. The full source adds
 * discovery, identity, endpoint fetch and window mapping below.
 *
 * The response carries only the three percent windows: `rolling` (5h),
 * `weekly` (calendar week, Monday 00:00Z) and `monthly` (30-day cycle, not a
 * calendar month). Each window gives `status` (`"ok"` observed), `percent` in
 * percentage units and an ISO `resetsAt`. There is no identity, plan or
 * dollar amount in the shape: dollar caps are per-model per-plan in the Go
 * docs, and both the `opencode` and `opencode-go` keys return the identical
 * pool, so both merge into one account. A bogus key answers 401
 * `{"type":"error","error":{"type":"AuthError","message":"Unauthorized"}}`.
 */
const OpenCodeGoWindow = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  percent: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  resetsAt: Schema.optionalKey(Schema.String),
})

export const OpenCodeGoUsage = Schema.Struct({
  usage: Schema.optionalKey(
    Schema.Struct({
      rolling: Schema.optionalKey(OpenCodeGoWindow),
      weekly: Schema.optionalKey(OpenCodeGoWindow),
      monthly: Schema.optionalKey(OpenCodeGoWindow),
    }),
  ),
})
export type OpenCodeGoUsage = typeof OpenCodeGoUsage.Type

/**
 * Draft decode of the OpenCode auth store (`<dataDir>/auth.json`, task 15
 * spike). The scrubbed sample lives in `./testing/opencode-auth.json`.
 *
 * Entries are keyed by provider id. An `oauth` entry holds `access`,
 * `refresh` and `expires` (ChatGPT logins add `methodID` and
 * `metadata.accountID` per the binary's OAuth builder); an `api` entry holds
 * `key`. Neither an `openai` nor an `anthropic` login was present on the
 * recorded machine, so task 21 decodes both defensively.
 */
const OpenCodeOAuthEntry = Schema.Struct({
  type: Schema.Literal("oauth"),
  access: Schema.String,
  refresh: Schema.optionalKey(Schema.String),
  expires: Schema.optionalKey(Schema.Number),
  methodID: Schema.optionalKey(Schema.String),
  metadata: Schema.optionalKey(Schema.Unknown),
})

const OpenCodeApiEntry = Schema.Struct({
  type: Schema.Literal("api"),
  key: Schema.String,
})

export const OpenCodeAuthStore = Schema.Record(
  Schema.String,
  Schema.Union([OpenCodeOAuthEntry, OpenCodeApiEntry]),
)
export type OpenCodeAuthStore = typeof OpenCodeAuthStore.Type

export interface OpenCodeOptions {
  readonly dataDir?: string
}

export interface OpenCodeDiscovery {
  readonly source: Extract<Source, { readonly _tag: "opencode" }>
  readonly go?: Redacted.Redacted
  readonly anthropic?: AnthropicCredential
  readonly openai?: OpenAICredential
  readonly unsupported: string[]
}

const OpenCodeAnthropicOAuthEntry = Schema.Struct({
  type: Schema.Literal("oauth"),
  access: Schema.NonEmptyString,
  expires: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
})

const OpenCodeOpenAIOAuthEntry = Schema.Struct({
  type: Schema.Literal("oauth"),
  access: Schema.NonEmptyString,
  metadata: Schema.Struct({
    accountID: Schema.NonEmptyString,
  }),
})

// `api` in the v1 `auth.json`, `key` in the v2 `credential` table.
const OpenCodeGoApiKeyEntry = Schema.Struct({
  type: Schema.Literals(["api", "key"]),
  key: Schema.NonEmptyString,
})

/**
 * One active row of the OpenCode v2 `credential` table in
 * `<dataDir>/opencode.db`, as `sqlite3 -json` prints it. `value` is the
 * login's JSON; a Go login is `{"type":"key","key":…}`. The scrubbed sample
 * lives in `./testing/opencode-credential.json`.
 */
export const OpenCodeCredentialRows = Schema.Array(
  Schema.Struct({
    integration_id: Schema.String,
    value: Schema.String,
  }),
)

const credentialQuery =
  "SELECT integration_id, value FROM credential WHERE active = 1 AND integration_id IS NOT NULL ORDER BY time_updated DESC;"

const goIntegrations = new Set(["opencode", "opencode-go"])

const decodeCredentialRows = Schema.decodeUnknownOption(
  Schema.fromJsonString(OpenCodeCredentialRows),
)

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/**
 * Reads OpenCode v2 logins from `opencode.db` through a read-only `sqlite3`
 * subprocess. Only Go keys are kept as store entries: other integrations'
 * v2 value shapes are unrecorded, so they are only named. No database, no
 * `sqlite3` or unreadable output is `None`.
 */
const readCredentialTable = Effect.fnUntraced(function* (dataDir: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const uri = `file:${dataDir.replace(/[%?#]/g, encodeURIComponent)}/opencode.db?mode=ro`

  const output = yield* Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make("sqlite3", ["-json", uri, credentialQuery], { stderr: "ignore" }),
    )

    const text = yield* Stream.mkString(Stream.decodeText(handle.stdout))
    const exit = yield* handle.exitCode

    return exit === 0 ? Option.some(text.trim()) : Option.none<string>()
  }).pipe(
    Effect.scoped,
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => Option.none<string>()),
  )

  if (Option.isNone(output)) return Option.none()

  const rows = output.value === "" ? Option.some([]) : decodeCredentialRows(output.value)

  if (Option.isNone(rows)) return Option.none()

  const store: Record<string, unknown> = {}
  const others: string[] = []

  for (const row of rows.value) {
    if (goIntegrations.has(row.integration_id)) {
      if (!(row.integration_id in store)) {
        store[row.integration_id] = Option.getOrNull(decodeJson(row.value))
      }
    } else if (!others.includes(row.integration_id)) {
      others.push(row.integration_id)
    }
  }

  return Option.some({ store, others })
})

const OpenCodeStore = Schema.Record(Schema.String, Schema.Unknown)

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "anthropic",
  "openai",
  "opencode",
  "opencode-go",
  "type",
  "access",
  "key",
  "expires",
  "metadata",
  "accountID",
  "usage",
  "rolling",
  "weekly",
  "monthly",
  "status",
  "percent",
  "resetsAt",
])

const seconds = Schema.decodeUnknownOption(
  Schema.NumberFromString.pipe(Schema.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
)

const instant = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)
const httpDate = Schema.decodeUnknownOption(
  Schema.String.check(
    Schema.isPattern(
      /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
    ),
  ),
)

const shapeError = (where: string, error: Schema.SchemaError): ReadError =>
  new ReadError({
    reason: "shape-changed",
    detail: `${where}: ${formatIssues(error.issue)
      .issues.map(
        (issue) =>
          `${issue.path?.map((key) => (typeof key === "string" && safeFields.has(key) ? key : "?")).join(".") || "response"} (${issue.message})`,
      )
      .join("; ")}`,
  })

const piAnthropicScopes = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload",
]

export const discoverOpenCode = Effect.fnUntraced(function* (options?: OpenCodeOptions) {
  const path = yield* Path.Path

  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "OpenCode data directory could not be determined",
    })

  let dataDir: string

  if (options?.dataDir !== undefined) {
    dataDir = options.dataDir
  } else {
    const xdg = yield* Config.option(Config.NonEmptyString("XDG_DATA_HOME")).pipe(
      Effect.mapError(configError),
    )

    if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
      dataDir = path.join(xdg.value, "opencode")
    } else {
      const home = yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError))

      dataDir = path.join(home, ".local", "share", "opencode")
    }
  }

  const source = { _tag: "opencode", dataDir } as const

  const authContent = yield* Config.option(Config.NonEmptyString("OPENCODE_AUTH_CONTENT")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  )

  const envGoKey = yield* Config.option(Config.NonEmptyString("OPENCODE_GO_API_KEY")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  )

  // Env-first Go discovery: the env key is an independent credential. When it
  // is set, a broken store (unreadable, corrupt, or one malformed provider
  // login) still yields the Go account; the bad store/login stays diagnosable
  // through a discovery without the env key, which keeps failing. Without the
  // env key every failure below stays coupled so provider errors are not
  // silently skipped.
  const goOnly = (go: Redacted.Redacted): OpenCodeDiscovery => ({
    source,
    go,
    unsupported: [],
  })

  const authPath = path.join(dataDir, "auth.json")
  let raw: string
  let authAbsent = false
  let tableOthers: ReadonlyArray<string> = []

  if (Option.isSome(authContent)) {
    raw = authContent.value
  } else {
    const fs = yield* FileSystem.FileSystem
    const readResult = yield* Effect.result(fs.readFileString(authPath))

    if (readResult._tag === "Failure") {
      const error = readResult.failure

      if (error.reason._tag === "NotFound") {
        // OpenCode v2 keeps its logins in `opencode.db` instead.
        const table = yield* readCredentialTable(dataDir)

        if (Option.isSome(table)) {
          raw = JSON.stringify(table.value.store)
          tableOthers = table.value.others
          authAbsent = Object.keys(table.value.store).length === 0 && tableOthers.length === 0
        } else {
          authAbsent = true
          raw = "{}"
        }
      } else if (Option.isSome(envGoKey)) {
        return goOnly(Redacted.make(envGoKey.value))
      } else {
        return yield* new ReadError({
          reason: "unreachable",
          detail: "OpenCode auth.json could not be read",
        })
      }
    } else {
      raw = readResult.success
    }
  }

  const storeResult = yield* Effect.result(
    Schema.decodeUnknownEffect(Schema.fromJsonString(OpenCodeStore))(raw),
  )

  if (storeResult._tag === "Failure") {
    if (Option.isSome(envGoKey)) {
      return goOnly(Redacted.make(envGoKey.value))
    }

    return yield* shapeError("OpenCode credential store", storeResult.failure)
  }

  const store = storeResult.success

  let go: Redacted.Redacted | undefined

  if (Option.isSome(envGoKey)) {
    go = Redacted.make(envGoKey.value)
  } else {
    const goEntry = Schema.decodeUnknownOption(OpenCodeGoApiKeyEntry)(store["opencode-go"])

    if (Option.isSome(goEntry)) {
      go = Redacted.make(goEntry.value.key)
    } else {
      const zenEntry = Schema.decodeUnknownOption(OpenCodeGoApiKeyEntry)(store.opencode)

      if (Option.isSome(zenEntry)) {
        go = Redacted.make(zenEntry.value.key)
      }
    }
  }

  if (
    (authAbsent || (Object.keys(store).length === 0 && tableOthers.length === 0)) &&
    go === undefined
  ) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "OpenCode has no login in auth.json or opencode.db",
    })
  }

  let anthropic: AnthropicCredential | undefined
  const rawAnthropic = store.anthropic

  if (rawAnthropic != null) {
    if (Predicate.hasProperty(rawAnthropic, "type") && rawAnthropic.type === "api") {
      // Ignored
    } else {
      const entryResult = yield* Effect.result(
        Schema.decodeUnknownEffect(OpenCodeAnthropicOAuthEntry)(rawAnthropic),
      )

      if (entryResult._tag === "Failure") {
        if (Option.isNone(envGoKey)) {
          return yield* shapeError("OpenCode anthropic login", entryResult.failure)
        }
      } else {
        const entry = entryResult.success

        anthropic = {
          accessToken: Redacted.make(entry.access),
          expiresAt: entry.expires,
          scopes: [...piAnthropicScopes],
        }
      }
    }
  }

  let openai: OpenAICredential | undefined
  const rawOpenAI = store.openai

  if (rawOpenAI != null) {
    if (Predicate.hasProperty(rawOpenAI, "type") && rawOpenAI.type === "api") {
      // Ignored
    } else {
      const entryResult = yield* Effect.result(
        Schema.decodeUnknownEffect(OpenCodeOpenAIOAuthEntry)(rawOpenAI),
      )

      if (entryResult._tag === "Failure") {
        if (Option.isNone(envGoKey)) {
          return yield* shapeError("OpenCode openai login", entryResult.failure)
        }
      } else {
        const entry = entryResult.success

        openai = {
          accessToken: Redacted.make(entry.access),
          accountId: entry.metadata.accountID,
        }
      }
    }
  }

  const handledKeys = new Set(["opencode", "opencode-go", "anthropic", "openai"])
  const unsupported = [
    ...Object.keys(store).filter((key) => !handledKeys.has(key) && store[key] != null),
    ...tableOthers,
  ]

  return {
    source,
    ...(go !== undefined && { go }),
    ...(anthropic !== undefined && { anthropic }),
    ...(openai !== undefined && { openai }),
    unsupported,
  } satisfies OpenCodeDiscovery
})

/** One OpenCode Go quota pool read via Bearer GET. */
export const readOpenCodeGo = Effect.fnUntraced(
  function* (discovery: OpenCodeDiscovery) {
    if (discovery.go === undefined) {
      return yield* new ReadError({
        reason: "no-credential",
        detail: "OpenCode discovery has no Go key",
      })
    }

    const client = yield* HttpClient.HttpClient
    const request = HttpClientRequest.get("https://opencode.ai/zen/go/v1/usage").pipe(
      HttpClientRequest.bearerToken(discovery.go),
      HttpClientRequest.acceptJson,
    )

    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: "OpenCode Go usage request failed",
          }),
      ),
    )

    if (response.status === 429) {
      const raw = response.headers["retry-after"]?.trim()
      const now = yield* DateTime.now
      const delay =
        raw === undefined
          ? Option.none<Duration.Duration>()
          : Option.match(seconds(raw), {
              onSome: (value) => Option.some(Duration.seconds(value)),
              onNone: () =>
                Option.map(Option.flatMap(httpDate(raw), instant), (at) =>
                  Duration.millis(
                    Math.max(0, DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now)),
                  ),
                ),
            })

      return yield* new ReadError({
        reason: "rate-limited",
        detail: "OpenCode Go usage returned HTTP 429",
        ...(Option.isSome(delay) && { retryAfter: delay.value }),
      })
    }

    if (response.status === 401) {
      return yield* new ReadError({
        reason: "auth-expired",
        detail: "OpenCode Go usage rejected the token",
      })
    }

    if (response.status === 403) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "OpenCode Go usage access is forbidden",
      })
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* new ReadError({
        reason: "unreachable",
        detail: `OpenCode Go usage returned HTTP ${response.status}`,
      })
    }

    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "shape-changed",
            detail: "OpenCode Go usage did not return readable JSON",
          }),
      ),
    )

    const body = yield* Schema.decodeUnknownEffect(OpenCodeGoUsage)(json).pipe(
      Effect.mapError((error) => shapeError("OpenCode Go usage", error)),
    )

    const windows: Window[] = []
    const usageData = body.usage

    if (usageData) {
      const spans: ReadonlyArray<readonly [keyof typeof usageData, Window["span"]]> = [
        ["rolling", "5h"],
        ["weekly", "week"],
        ["monthly", "month"],
      ]

      for (const [key, span] of spans) {
        const w = usageData[key]

        if (w && w.percent !== undefined) {
          const ratio = usedRatio(w.percent, "percent")
          let resetsAt: DateTime.Utc | undefined

          if (w.resetsAt !== undefined) {
            resetsAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
              w.resetsAt,
            ).pipe(Effect.mapError((error) => shapeError("OpenCode Go usage resetsAt", error)))
          }

          windows.push({
            span,
            usedRatio: ratio,
            ...(resetsAt !== undefined && { resetsAt }),
          })
        }
      }
    }

    if (windows.length === 0) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "OpenCode Go reported no quota windows",
      })
    }

    return {
      _tag: "Snapshot",
      account: {
        id: makeAccountId("opencode", discovery.source.dataDir),
        sources: [discovery.source],
      },
      windows,
      observedAt: yield* DateTime.now,
      via: "endpoint",
      stale: false,
    } satisfies Snapshot
  },
  Effect.timeout("15 seconds"),
  Effect.catchTag("TimeoutError", () =>
    Effect.fail(
      new ReadError({
        reason: "unreachable",
        detail: "OpenCode Go usage request timed out",
      }),
    ),
  ),
)

/** One OpenCode login through the Anthropic endpoint fetcher. */
export const readOpenCodeAnthropic = Effect.fnUntraced(function* (discovery: OpenCodeDiscovery) {
  if (discovery.anthropic === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "OpenCode store has no Anthropic login",
    })
  }

  const provider = yield* Anthropic
  const account = yield* provider.resolve(discovery.anthropic, discovery.source)

  return yield* provider.read(account, discovery.anthropic)
})

/** One OpenCode login through the OpenAI endpoint fetcher. */
export const readOpenCodeOpenAI = Effect.fnUntraced(function* (discovery: OpenCodeDiscovery) {
  if (discovery.openai === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "OpenCode store has no ChatGPT login",
    })
  }

  const provider = yield* OpenAI
  const account = yield* provider.resolve(discovery.openai, discovery.source)

  return yield* provider.read(account, discovery.openai)
})

/**
 * Reads OpenCode Go usage and every routed provider login.
 * A failing login does not hide the others; with no successful read the first
 * failure is reported, or `no-credential` when the store holds no supported login.
 */
export const readOpenCode = Effect.fnUntraced(function* (options?: OpenCodeOptions) {
  const discovery = yield* discoverOpenCode(options)
  const snapshots: Snapshot[] = []
  const failures: ReadError[] = []

  if (discovery.go !== undefined) {
    const result = yield* Effect.result(readOpenCodeGo(discovery))

    if (result._tag === "Success") snapshots.push(result.success)
    else failures.push(result.failure)
  }

  if (discovery.anthropic !== undefined) {
    const result = yield* Effect.result(readOpenCodeAnthropic(discovery))

    if (result._tag === "Success") snapshots.push(result.success)
    else failures.push(result.failure)
  }

  if (discovery.openai !== undefined) {
    const result = yield* Effect.result(readOpenCodeOpenAI(discovery))

    if (result._tag === "Success") snapshots.push(result.success)
    else failures.push(result.failure)
  }

  const firstFailure = failures[0]

  if (snapshots.length === 0 && firstFailure !== undefined) return yield* firstFailure

  if (snapshots.length === 0) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "OpenCode store has no supported subscription login",
    })
  }

  return snapshots
})
