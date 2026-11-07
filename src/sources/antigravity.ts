import {
  Config,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
} from "effect"
import { Base64Url } from "effect/encoding"
import { HttpClient, HttpClientRequest } from "effect/http"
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
 * Antigravity source: discovery, identity, CLI fetch and window mapping for
 * `agy -p "/usage" --output-format json`, decoded from the task 14 spike
 * recorded 2026-10-04 against a logged-in machine (agy 1.2.16). The
 * scrubbed response lives in `./testing/antigravity-usage.json`.
 *
 * The command starts no agent turn: the recorded run shows `num_turns: 0`,
 * all token counters 0, an empty `conversation_id` and no new conversation
 * record. `/quota` is an alias returning the same `command.name: "usage"`.
 * Buckets give `remaining_fraction` (0..1, inverted to used at the edge) and
 * ISO `reset_time`; `window` is `"5h"` or `"weekly"`. Bucket `description` is
 * absent on untouched buckets, and the response carries no identity: identity
 * is the `sub` claim of the `id_token` in `antigravity-oauth-token` (§0.3).
 * An unauthenticated run answers `status: "ERROR"` with an `error` message.
 *
 * agy 1.5.2 (recorded 2026-11-06, `./testing/antigravity-usage-1.5.2.json`)
 * writes neither credential file, so the account falls back to the gemini
 * directory while `antigravity-cli` exists there. It marks a bucket that does
 * not apply `disabled: true` with `remaining_fraction: 1`; that bucket is not
 * a window.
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
  disabled: Schema.optionalKey(Schema.Boolean),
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
  readonly sub?: string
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
    const installed = yield* fs
      .exists(path.join(geminiDir, "antigravity-cli"))
      .pipe(Effect.orElseSucceed(() => false))

    if (!installed) {
      return yield* new ReadError({
        reason: "no-credential",
        detail: "Antigravity has no valid credential file",
      })
    }
  }

  return {
    source,
    ...(sub !== undefined && { sub }),
    ...(email !== undefined && { email }),
    ...(fallbackToken !== undefined && { fallbackToken }),
  } satisfies AntigravityDiscovery
})

export const resolveAntigravity = (discovery: AntigravityDiscovery): Account => ({
  id: makeAccountId("google-antigravity", discovery.sub ?? discovery.source.geminiDir),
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
        if (bucket.disabled !== true && bucket.remaining_fraction !== undefined) {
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

const QuotaBucket = Schema.Struct({
  modelId: Schema.optionalKey(Schema.String),
  tokenType: Schema.optionalKey(Schema.String),
  remainingFraction: Schema.optionalKey(Schema.Number),
  resetTime: Schema.optionalKey(Schema.String),
})

export const RetrieveUserQuotaResponse = Schema.Struct({
  buckets: Schema.optionalKey(Schema.Array(QuotaBucket)),
})
export type RetrieveUserQuotaResponse = typeof RetrieveUserQuotaResponse.Type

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

export const readAntigravityEndpoint = Effect.fnUntraced(
  function* (discovery: AntigravityDiscovery, token: Redacted.Redacted<string>) {
    const client = yield* HttpClient.HttpClient
    const base = HttpClientRequest.post(
      "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota",
    ).pipe(HttpClientRequest.bearerToken(Redacted.value(token)), HttpClientRequest.acceptJson)

    // Spec §0.3 records `{"project"}` from `:loadCodeAssist`; this fallback is
    // best-effort without that probe, so we post an empty JSON object.
    const request = yield* HttpClientRequest.bodyJson(base, {}).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: "Could not encode request body for Cloud Code Assist retrieveUserQuota",
          }),
      ),
    )

    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        (error) =>
          new ReadError({
            reason: "unreachable",
            detail: `Cloud Code Assist retrieveUserQuota request failed: ${error.message}`,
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
        detail: "Cloud Code Assist retrieveUserQuota returned HTTP 429",
        ...(Option.isSome(delay) && { retryAfter: delay.value }),
      })
    }

    if (response.status === 401) {
      return yield* new ReadError({
        reason: "auth-expired",
        detail: "Cloud Code Assist retrieveUserQuota rejected the token",
      })
    }

    if (response.status === 403) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "Cloud Code Assist retrieveUserQuota access is forbidden",
      })
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* new ReadError({
        reason: "unreachable",
        detail: `Cloud Code Assist retrieveUserQuota returned HTTP ${response.status}`,
      })
    }

    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "shape-changed",
            detail: "Cloud Code Assist retrieveUserQuota did not return readable JSON",
          }),
      ),
    )

    const body = yield* Schema.decodeUnknownEffect(RetrieveUserQuotaResponse)(json).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "shape-changed",
            detail: "Cloud Code Assist retrieveUserQuota returned invalid schema",
          }),
      ),
    )

    const now = yield* DateTime.now
    const windows: Window[] = []

    for (const bucket of body.buckets ?? []) {
      if (bucket.remainingFraction !== undefined) {
        const reset = Option.getOrUndefined(resetInstant(bucket.resetTime))
        let span: Window["span"] = "5h"

        if (reset !== undefined) {
          const diff = DateTime.toEpochMillis(reset) - DateTime.toEpochMillis(now)

          span = diff <= 5 * 3600 * 1000 ? "5h" : "week"
        }

        const scope = bucket.modelId ?? bucket.tokenType

        windows.push({
          span,
          ...(scope !== undefined && { scope }),
          usedRatio: usedRatio(1 - bucket.remainingFraction, "fraction"),
          ...(reset !== undefined && { resetsAt: reset }),
        })
      }
    }

    if (windows.length === 0) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "Cloud Code Assist retrieveUserQuota reported no quota windows",
      })
    }

    const account = resolveAntigravity(discovery)

    return {
      _tag: "Snapshot",
      account,
      windows,
      observedAt: now,
      via: "endpoint",
      stale: false,
    } satisfies Snapshot
  },
  Effect.timeout("15 seconds"),
  Effect.catchTag("TimeoutError", () =>
    Effect.fail(
      new ReadError({
        reason: "unreachable",
        detail: "Cloud Code Assist retrieveUserQuota request timed out",
      }),
    ),
  ),
)

export const readAntigravity = Effect.fnUntraced(function* (options?: AntigravityOptions) {
  const discovery = yield* discoverAntigravity(options)
  const cliResult = yield* Effect.result(readAntigravityCli(discovery, options))

  if (cliResult._tag === "Success") {
    return cliResult.success
  }

  if (discovery.fallbackToken !== undefined) {
    return yield* readAntigravityEndpoint(discovery, discovery.fallbackToken)
  }

  return yield* cliResult.failure
})
