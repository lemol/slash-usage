import { Context, DateTime, Duration, Effect, Layer, Option, Schema, SchemaIssue } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  type Account,
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"

/** Only the fields needed to read usage. Refresh tokens are deliberately absent. */
export const AnthropicCredential = Schema.Struct({
  accessToken: Schema.RedactedFromValue(Schema.NonEmptyString, { disallowEncode: true }),
  expiresAt: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  subscriptionType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rateLimitTier: Schema.optionalKey(Schema.NullOr(Schema.String)),
  scopes: Schema.Array(Schema.String),
})
export type AnthropicCredential = typeof AnthropicCredential.Type

const Profile = Schema.Struct({ organization: Schema.Struct({ uuid: Schema.NonEmptyString }) })
const Usage = Schema.Record(Schema.String, Schema.Unknown)
const UsageWindow = Schema.Struct({
  utilization: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resets_at: Schema.optionalKey(Schema.NullOr(Schema.DateTimeUtcFromString)),
})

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

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "organization",
  "uuid",
  "utilization",
  "resets_at",
  "claudeAiOauth",
  "accessToken",
  "expiresAt",
  "subscriptionType",
  "rateLimitTier",
  "scopes",
])

/** Include decode locations and issue kinds, never rejected values or arbitrary vendor keys. */
export const shapeError = (where: string, error: Schema.SchemaError): ReadError =>
  new ReadError({
    reason: "shape-changed",
    detail: `${where}: ${formatIssues(error.issue)
      .issues.map(
        (issue) =>
          `${issue.path?.map((key) => (typeof key === "string" && safeFields.has(key) ? key : "?")).join(".") || "response"} (${issue.message})`,
      )
      .join("; ")}`,
  })

const validateCredential = Effect.fnUntraced(function* (credential: AnthropicCredential) {
  if (credential.expiresAt <= DateTime.toEpochMillis(yield* DateTime.now)) {
    return yield* new ReadError({
      reason: "auth-expired",
      detail: "Claude OAuth token has expired",
    })
  }

  if (!credential.scopes.includes("user:profile")) {
    return yield* new ReadError({
      reason: "unsupported-plan",
      detail: "Claude OAuth token lacks user:profile scope",
    })
  }
})

/** Provider endpoints shared by Claude Code and, later, pi. No cache or harness writes. */
export class Anthropic extends Context.Service<
  Anthropic,
  {
    readonly resolve: (
      credential: AnthropicCredential,
      source: Source,
    ) => Effect.Effect<Account, ReadError>
    readonly read: (
      account: Account,
      credential: AnthropicCredential,
    ) => Effect.Effect<Snapshot, ReadError>
  }
>()("@lemol/slash-usage/sources/Anthropic") {
  static readonly layer = Layer.effect(
    Anthropic,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      // Reuse identity for this credential object only; a new login cannot inherit another account.
      const identities = new WeakMap<AnthropicCredential, Account["id"]>()
      const get = Effect.fnUntraced(
        function* (path: "profile" | "usage", credential: AnthropicCredential) {
          yield* validateCredential(credential)
          const request = HttpClientRequest.get(`https://api.anthropic.com/api/oauth/${path}`).pipe(
            HttpClientRequest.bearerToken(credential.accessToken),
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeader("anthropic-beta", "oauth-2025-04-20"),
          )

          const response = yield* client
            .execute(request)
            .pipe(
              Effect.mapError(
                () =>
                  new ReadError({ reason: "unreachable", detail: `Claude ${path} request failed` }),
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
              detail: `Claude ${path} returned HTTP 429`,
              ...(Option.isSome(delay) && { retryAfter: delay.value }),
            })
          }

          if (response.status === 401) {
            return yield* new ReadError({
              reason: "auth-expired",
              detail: `Claude ${path} rejected the OAuth token`,
            })
          }

          if (response.status === 403) {
            return yield* new ReadError({
              reason: "unsupported-plan",
              detail: `Claude ${path} access is forbidden`,
            })
          }

          if (response.status < 200 || response.status >= 300) {
            return yield* new ReadError({
              reason: "unreachable",
              detail: `Claude ${path} returned HTTP ${response.status}`,
            })
          }

          return yield* response.json.pipe(
            Effect.mapError(
              () =>
                new ReadError({
                  reason: "shape-changed",
                  detail: `Claude ${path} did not return readable JSON`,
                }),
            ),
          )
        },
        Effect.timeout("15 seconds"),
        Effect.catchTag("TimeoutError", () =>
          Effect.fail(
            new ReadError({ reason: "unreachable", detail: "Claude OAuth request timed out" }),
          ),
        ),
      )

      const resolve = Effect.fnUntraced(function* (
        credential: AnthropicCredential,
        source: Source,
      ) {
        yield* validateCredential(credential)
        let id = identities.get(credential)

        if (id === undefined) {
          const profile = yield* Schema.decodeUnknownEffect(Profile)(
            yield* get("profile", credential),
          ).pipe(Effect.mapError((error) => shapeError("Claude profile", error)))

          id = makeAccountId("anthropic", profile.organization.uuid)
          identities.set(credential, id)
        }

        const subscription = credential.subscriptionType
        const tier = credential.rateLimitTier
        const isMaxTier = tier === "default_claude_max_5x" || tier === "default_claude_max_20x"
        // Enterprise can report a Max tier; the subscription remains authoritative.
        const plan =
          (subscription === "max" || subscription == null) && isMaxTier
            ? tier.slice("default_claude_".length)
            : (subscription ?? tier ?? undefined)

        return { id, sources: [source], ...(plan !== undefined && { plan }) }
      })

      const read = Effect.fnUntraced(function* (account: Account, credential: AnthropicCredential) {
        const body = yield* Schema.decodeUnknownEffect(Usage)(yield* get("usage", credential)).pipe(
          Effect.mapError((error) => shapeError("Claude usage", error)),
        )

        const windows: Window[] = []

        for (const [key, value] of Object.entries(body)) {
          if (key !== "five_hour" && key !== "seven_day" && !key.startsWith("seven_day_")) continue

          if (key === "seven_day_breakdown" || key.endsWith("_breakdown")) continue

          if (value === null) continue

          const window = yield* Schema.decodeUnknownEffect(UsageWindow)(value).pipe(
            Effect.mapError((error) => shapeError("Claude usage window", error)),
          )

          windows.push({
            span: key === "five_hour" ? "5h" : "week",
            ...(key.startsWith("seven_day_") && { scope: key.slice("seven_day_".length) }),
            usedRatio: usedRatio(window.utilization, "percent"),
            ...(window.resets_at != null && { resetsAt: window.resets_at }),
          })
        }

        if (windows.length === 0) {
          return yield* new ReadError({
            reason: "unsupported-plan",
            detail: "Claude usage reported no quota windows",
          })
        }

        return {
          _tag: "Snapshot",
          account,
          windows,
          observedAt: yield* DateTime.now,
          via: "endpoint",
          stale: false,
        } satisfies Snapshot
      })

      return Anthropic.of({ resolve, read })
    }),
  )
}
