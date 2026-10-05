import { Config, Effect, FileSystem, Option, Path, Redacted, Schema, SchemaIssue } from "effect"
import { ReadError, type Snapshot, type Source } from "../domain/index.ts"
import { Anthropic, type AnthropicCredential } from "./anthropic.ts"
import { OpenAI, type OpenAICredential } from "./openai.ts"

export interface PiOptions {
  readonly agentDir?: string
}

export interface PiDiscovery {
  readonly source: Extract<Source, { readonly _tag: "pi" }>
  readonly anthropic?: AnthropicCredential
  readonly openai?: OpenAICredential
  /** Store keys with no reader yet (`github-copilot`, `google-*`, …): reported, otherwise ignored. */
  readonly unsupported: string[]
}

/** pi keeps one entry per provider: `anthropic` and `openai-codex` hold subscription logins. */
const PiAnthropicEntry = Schema.Struct({
  access: Schema.NonEmptyString,
  /** Epoch milliseconds (`Date.now() + expires_in * 1000` at login time). */
  expires: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
})

const PiOpenAICodexEntry = Schema.Struct({
  access: Schema.NonEmptyString,
  /** The identity and the `ChatGPT-Account-Id` header. */
  accountId: Schema.NonEmptyString,
})

const PiStore = Schema.Record(Schema.String, Schema.Unknown)

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "anthropic",
  "openai-codex",
  "type",
  "access",
  "refresh",
  "expires",
  "accountId",
])

/** Include decode locations and issue kinds, never rejected values or arbitrary vendor keys. */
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

/**
 * Scopes pi requests for its Anthropic OAuth login. The stored entry keeps no
 * scope list, so the login's known scopes stand in (they include
 * `user:profile`, which the Anthropic provider requires).
 */
const piAnthropicScopes = [
  "org:create_api_key",
  "user:profile",
  "user:inference",
  "user:sessions:claude_code",
  "user:mcp_servers",
  "user:file_upload",
]

/**
 * Resolves `<agentDir>/auth.json`. Reads the store only: refresh tokens are
 * discarded and pi refreshes under its own lock. A file with no supported
 * login succeeds, so `--sources` can report what it found; `readPi` fails
 * `no-credential` then. A malformed supported login fails the whole store
 * (`shape-changed`), even beside a valid login.
 */
export const discoverPi = Effect.fnUntraced(function* (options?: PiOptions) {
  const path = yield* Path.Path

  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Pi agent directory could not be determined",
    })

  const configured =
    options?.agentDir === undefined
      ? yield* Config.option(Config.NonEmptyString("PI_CODING_AGENT_DIR")).pipe(
          Effect.mapError(configError),
        )
      : Option.some(options.agentDir)

  const agentDir = Option.isSome(configured)
    ? configured.value
    : path.join(
        yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError)),
        ".pi",
        "agent",
      )

  const source = { _tag: "pi", agentDir } as const

  const fs = yield* FileSystem.FileSystem
  const raw = yield* fs.readFileString(path.join(agentDir, "auth.json")).pipe(
    Effect.mapError((error) => {
      if (error.reason._tag === "NotFound") {
        return new ReadError({
          reason: "no-credential",
          detail: "Pi auth.json is absent",
        })
      }

      return new ReadError({
        reason: "unreachable",
        detail: "Pi auth.json could not be read",
      })
    }),
  )

  const store = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PiStore))(raw).pipe(
    Effect.mapError((error) => shapeError("Pi credential store", error)),
  )

  let anthropic: AnthropicCredential | undefined
  const rawAnthropic = store.anthropic

  if (rawAnthropic != null) {
    const entry = yield* Schema.decodeUnknownEffect(PiAnthropicEntry)(rawAnthropic).pipe(
      Effect.mapError((error) => shapeError("Pi anthropic login", error)),
    )

    anthropic = {
      accessToken: Redacted.make(entry.access),
      expiresAt: entry.expires,
      scopes: [...piAnthropicScopes],
    }
  }

  let openai: OpenAICredential | undefined
  const rawOpenAI = store["openai-codex"]

  if (rawOpenAI != null) {
    const entry = yield* Schema.decodeUnknownEffect(PiOpenAICodexEntry)(rawOpenAI).pipe(
      Effect.mapError((error) => shapeError("Pi openai-codex login", error)),
    )

    openai = {
      accessToken: Redacted.make(entry.access),
      accountId: entry.accountId,
    }
  }

  const unsupported = Object.keys(store).filter(
    (key) => key !== "anthropic" && key !== "openai-codex" && store[key] != null,
  )

  return {
    source,
    ...(anthropic !== undefined && { anthropic }),
    ...(openai !== undefined && { openai }),
    unsupported,
  } satisfies PiDiscovery
})

/** One pi login through the Anthropic endpoint fetcher. */
export const readPiAnthropic = Effect.fnUntraced(function* (discovery: PiDiscovery) {
  if (discovery.anthropic === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Pi store has no Anthropic login",
    })
  }

  const provider = yield* Anthropic
  const account = yield* provider.resolve(discovery.anthropic, discovery.source)

  return yield* provider.read(account, discovery.anthropic)
})

/** One pi login through the OpenAI endpoint fetcher. */
export const readPiOpenAI = Effect.fnUntraced(function* (discovery: PiDiscovery) {
  if (discovery.openai === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Pi store has no ChatGPT login",
    })
  }

  const provider = yield* OpenAI
  const account = yield* provider.resolve(discovery.openai, discovery.source)

  return yield* provider.read(account, discovery.openai)
})

/**
 * Reads every supported pi login through its provider's endpoint fetcher.
 * pi has no quota command, so there is no cli or files path. A login that
 * fails does not hide the others; with no successful read the first failure
 * is reported, or `no-credential` when the store holds no supported login.
 */
export const readPi = Effect.fnUntraced(function* (options?: PiOptions) {
  const discovery = yield* discoverPi(options)
  const snapshots: Snapshot[] = []
  const failures: ReadError[] = []

  if (discovery.anthropic !== undefined) {
    const result = yield* Effect.result(readPiAnthropic(discovery))

    if (result._tag === "Success") snapshots.push(result.success)
    else failures.push(result.failure)
  }

  if (discovery.openai !== undefined) {
    const result = yield* Effect.result(readPiOpenAI(discovery))

    if (result._tag === "Success") snapshots.push(result.success)
    else failures.push(result.failure)
  }

  const firstFailure = failures[0]

  if (snapshots.length === 0 && firstFailure !== undefined) return yield* firstFailure

  if (snapshots.length === 0) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Pi store has no supported subscription login",
    })
  }

  return snapshots
})
