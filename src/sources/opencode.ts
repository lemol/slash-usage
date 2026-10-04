import {
  Config,
  Effect,
  FileSystem,
  Option,
  Path,
  Predicate,
  Redacted,
  Schema,
  SchemaIssue,
} from "effect"
import { ReadError, type Source } from "../domain/index.ts"
import type { AnthropicCredential } from "./anthropic.ts"
import type { OpenAICredential } from "./openai.ts"

/**
 * Draft decode of `GET https://opencode.ai/zen/go/v1/usage` from the task 15
 * spike, recorded 2026-10-04 against a logged-in machine. The scrubbed
 * response lives in `./testing/opencode-go-usage.json`. Task 21 grows this
 * into the full source: discovery, identity, endpoint fetch and window mapping.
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
  percent: Schema.optionalKey(Schema.Number),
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

const OpenCodeGoApiKeyEntry = Schema.Struct({
  type: Schema.Literal("api"),
  key: Schema.NonEmptyString,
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
])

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
  const authPath = path.join(dataDir, "auth.json")
  let raw: string
  let authAbsent = false

  if (Option.isSome(authContent)) {
    raw = authContent.value
  } else {
    const fs = yield* FileSystem.FileSystem
    const readResult = yield* Effect.result(fs.readFileString(authPath))
    if (readResult._tag === "Failure") {
      const error = readResult.failure
      if (error.reason._tag === "NotFound") {
        authAbsent = true
        raw = "{}"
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

  const store = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(OpenCodeStore))(raw).pipe(
    Effect.mapError((error) => shapeError("OpenCode credential store", error)),
  )

  const envGoKey = yield* Config.option(Config.NonEmptyString("OPENCODE_GO_API_KEY")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  )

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

  if ((authAbsent || Object.keys(store).length === 0) && go === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "OpenCode auth.json is absent",
    })
  }

  let anthropic: AnthropicCredential | undefined
  const rawAnthropic = store.anthropic
  if (rawAnthropic != null) {
    if (Predicate.hasProperty(rawAnthropic, "type") && rawAnthropic.type === "api") {
      // Ignored
    } else {
      const entry = yield* Schema.decodeUnknownEffect(OpenCodeAnthropicOAuthEntry)(
        rawAnthropic,
      ).pipe(Effect.mapError((error) => shapeError("OpenCode anthropic login", error)))
      anthropic = {
        accessToken: Redacted.make(entry.access),
        expiresAt: entry.expires,
        scopes: [...piAnthropicScopes],
      }
    }
  }

  let openai: OpenAICredential | undefined
  const rawOpenAI = store.openai
  if (rawOpenAI != null) {
    if (Predicate.hasProperty(rawOpenAI, "type") && rawOpenAI.type === "api") {
      // Ignored
    } else {
      const entry = yield* Schema.decodeUnknownEffect(OpenCodeOpenAIOAuthEntry)(rawOpenAI).pipe(
        Effect.mapError((error) => shapeError("OpenCode openai login", error)),
      )
      openai = {
        accessToken: Redacted.make(entry.access),
        accountId: entry.metadata.accountID,
      }
    }
  }

  const handledKeys = new Set(["opencode", "opencode-go", "anthropic", "openai"])
  const unsupported = Object.keys(store).filter(
    (key) => !handledKeys.has(key) && store[key] != null,
  )

  return {
    source,
    ...(go !== undefined && { go }),
    ...(anthropic !== undefined && { anthropic }),
    ...(openai !== undefined && { openai }),
    unsupported,
  } satisfies OpenCodeDiscovery
})
