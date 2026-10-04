import {
  Config,
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
} from "effect"
import { Base64Url } from "effect/encoding"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type Account,
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"

/**
 * Draft decode of `agy -p "/usage" --output-format json` from the task 14
 * spike, recorded 2026-10-04 against a logged-in machine (agy 1.2.16). The
 * scrubbed response lives in `./testing/antigravity-usage.json`. Task 20 grows
 * this into the full source: discovery, identity, CLI fetch and window mapping.
 *
 * The command starts no agent turn: the recorded run shows `num_turns: 0`,
 * all token counters 0, an empty `conversation_id` and no new conversation
 * record. `/quota` is an alias returning the same `command.name: "usage"`.
 * Buckets give `remaining_fraction` (0..1, inverted to used at the edge) and
 * ISO `reset_time`; `window` is `"5h"` or `"weekly"`. Bucket `description` is
 * absent on untouched buckets, and the response carries no identity: identity
 * is the `sub` claim of the `id_token` in `antigravity-oauth-token` (§0.3).
 * An unauthenticated run answers `status: "ERROR"` with an `error` message.
 */
const AntigravityUsageCounters = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.optionalKey(Schema.Number),
  thinking_tokens: Schema.optionalKey(Schema.Number),
  cache_read_tokens: Schema.optionalKey(Schema.Number),
  total_tokens: Schema.optionalKey(Schema.Number),
})

const AntigravityBucket = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  window: Schema.optionalKey(Schema.String),
  remaining_fraction: Schema.optionalKey(Schema.Number),
  reset_time: Schema.optionalKey(Schema.String),
})

const AntigravityGroup = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  buckets: Schema.optionalKey(Schema.Array(AntigravityBucket)),
})

export const AntigravityUsage = Schema.Struct({
  conversation_id: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  response: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  duration_seconds: Schema.optionalKey(Schema.Number),
  num_turns: Schema.optionalKey(Schema.Number),
  usage: Schema.optionalKey(AntigravityUsageCounters),
  command: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      data: Schema.optionalKey(
        Schema.Struct({
          description: Schema.optionalKey(Schema.String),
          groups: Schema.optionalKey(Schema.Array(AntigravityGroup)),
        }),
      ),
    }),
  ),
})
export type AntigravityUsage = typeof AntigravityUsage.Type

export interface AntigravityOptions {
  readonly geminiDir?: string
  readonly agyBinary?: string
}

export interface AntigravityDiscovery {
  readonly source: Extract<Source, { readonly _tag: "antigravity" }>
  readonly sub: string
  readonly email?: string
  readonly fallbackToken?: Redacted.Redacted<string>
}

const JwtPayload = Schema.Struct({
  sub: Schema.NonEmptyString,
  email: Schema.optionalKey(Schema.String),
})

const decodeJwt = (
  token: string,
): Option.Option<{ readonly sub: string; readonly email?: string }> => {
  const trimmed = token.trim()
  if (trimmed === "") return Option.none()
  const payload = trimmed.split(".")[1]
  if (payload === undefined) return Option.none()
  const text = Base64Url.decodeString(payload)
  if (text._tag === "Failure") return Option.none()
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(JwtPayload))(text.success)
  if (Option.isNone(decoded)) return Option.none()
  return Option.some({
    sub: decoded.value.sub,
    ...(decoded.value.email !== undefined && { email: decoded.value.email }),
  })
}

const AntigravityOAuthTokenFile = Schema.Struct({
  id_token: Schema.optionalKey(Schema.String),
})

const OAuthCredsFile = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  id_token: Schema.optionalKey(Schema.String),
})

const resetInstant = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)

export const discoverAntigravity = Effect.fnUntraced(function* (options?: AntigravityOptions) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Antigravity config directory could not be determined",
    })
  const geminiDir =
    options?.geminiDir ??
    path.join(yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError)), ".gemini")
  const source = { _tag: "antigravity", geminiDir } as const

  const tokenPath = path.join(geminiDir, "antigravity-cli", "antigravity-oauth-token")
  const credsPath = path.join(geminiDir, "oauth_creds.json")

  const tokenContent = yield* fs.readFileString(tokenPath).pipe(Effect.option)
  const credsContent = yield* fs.readFileString(credsPath).pipe(Effect.option)

  let sub: string | undefined
  let email: string | undefined
  let fallbackToken: Redacted.Redacted<string> | undefined

  if (Option.isSome(tokenContent)) {
    const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(AntigravityOAuthTokenFile))(
      tokenContent.value,
    )
    if (Option.isSome(parsed) && parsed.value.id_token !== undefined) {
      const claims = decodeJwt(parsed.value.id_token)
      if (Option.isSome(claims)) {
        sub = claims.value.sub
        email = claims.value.email
      }
    }
  }

  if (Option.isSome(credsContent)) {
    const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(OAuthCredsFile))(
      credsContent.value,
    )
    if (Option.isSome(parsed)) {
      if (parsed.value.access_token !== undefined) {
        fallbackToken = Redacted.make(parsed.value.access_token)
      }
      if (sub === undefined && parsed.value.id_token !== undefined) {
        const claims = decodeJwt(parsed.value.id_token)
        if (Option.isSome(claims)) {
          sub = claims.value.sub
          email = claims.value.email
        }
      }
    }
  }

  if (sub === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Antigravity has no valid credential file",
    })
  }

  return {
    source,
    sub,
    ...(email !== undefined && { email }),
    ...(fallbackToken !== undefined && { fallbackToken }),
  } satisfies AntigravityDiscovery
})

export const resolveAntigravity = (discovery: AntigravityDiscovery): Account => ({
  id: makeAccountId("google-antigravity", discovery.sub),
  ...(discovery.email !== undefined && { name: discovery.email }),
  sources: [discovery.source],
})

export const readAntigravityCli = Effect.fnUntraced(
  function* (discovery: AntigravityDiscovery, options?: AntigravityOptions) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const binary = options?.agyBinary ?? "agy"
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(binary, ["-p", "/usage", "--output-format", "json"], {
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new ReadError({
              reason: "unreachable",
              detail: `Failed to spawn ${binary}: ${error.message}`,
            }),
        ),
      )

    const output = yield* Stream.mkString(Stream.decodeText(handle.stdout)).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: `Failed to read stdout from ${binary}`,
          }),
      ),
    )
    const exit = yield* handle.exitCode.pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: `Failed to get exit code from ${binary}`,
          }),
      ),
    )

    if (exit !== 0) {
      const isAuth =
        output.toLowerCase().includes("authentication failed") ||
        output.toLowerCase().includes("unauthenticated")
      return yield* new ReadError({
        reason: isAuth ? "auth-expired" : "unreachable",
        detail: `agy exited with code ${exit}: ${output.trim()}`,
      })
    }

    const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AntigravityUsage))(
      output,
    ).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "shape-changed",
            detail: "Antigravity CLI did not return readable JSON",
          }),
      ),
    )

    if (json.status !== "SUCCESS") {
      const isAuth =
        (json.error ?? "").toLowerCase().includes("authentication failed") ||
        (json.error ?? "").toLowerCase().includes("unauthenticated")
      return yield* new ReadError({
        reason: isAuth ? "auth-expired" : "unreachable",
        detail: json.error ?? `agy returned status ${json.status}`,
      })
    }

    const groups = json.command?.data?.groups ?? []
    const windows: Window[] = []
    for (const group of groups) {
      for (const bucket of group.buckets ?? []) {
        if (bucket.remaining_fraction !== undefined) {
          const reset = Option.getOrUndefined(resetInstant(bucket.reset_time))
          const scope = group.name ?? bucket.id
          windows.push({
            span: bucket.window === "5h" ? "5h" : "week",
            ...(scope !== undefined && { scope }),
            usedRatio: usedRatio(1 - bucket.remaining_fraction, "fraction"),
            ...(reset !== undefined && { resetsAt: reset }),
          })
        }
      }
    }

    if (windows.length === 0) {
      return yield* new ReadError({
        reason: "shape-changed",
        detail: "Antigravity CLI reported no quota windows",
      })
    }

    const account = resolveAntigravity(discovery)
    return {
      _tag: "Snapshot",
      account,
      windows,
      observedAt: yield* DateTime.now,
      via: "cli",
      stale: false,
    } satisfies Snapshot
  },
  Effect.scoped,
  Effect.timeout("15 seconds"),
  Effect.catchTag("TimeoutError", () =>
    Effect.fail(
      new ReadError({
        reason: "unreachable",
        detail: "Antigravity CLI timed out",
      }),
    ),
  ),
)

export const readAntigravity = Effect.fnUntraced(function* (options?: AntigravityOptions) {
  const discovery = yield* discoverAntigravity(options)
  return yield* readAntigravityCli(discovery, options)
})
