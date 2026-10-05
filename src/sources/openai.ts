import { Context, DateTime, Duration, Effect, Layer, Option, Schema, SchemaIssue } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  type Account,
  classifySpan,
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"

/** Only the fields needed to read usage. Refresh tokens are deliberately absent. */
export const OpenAICredential = Schema.Struct({
  accessToken: Schema.RedactedFromValue(Schema.NonEmptyString, { disallowEncode: true }),
  accountId: Schema.NonEmptyString,
})
export type OpenAICredential = typeof OpenAICredential.Type

const WindowSchema = Schema.Struct({
  used_percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  limit_window_seconds: Schema.Finite.check(Schema.isGreaterThan(0)),
  reset_at: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
})

const RateLimitSchema = Schema.Struct({
  primary_window: Schema.optionalKey(Schema.NullOr(WindowSchema)),
  secondary_window: Schema.optionalKey(Schema.NullOr(WindowSchema)),
})

const AdditionalRateLimitSchema = Schema.Struct({
  limit_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  metered_feature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rate_limit: Schema.optionalKey(Schema.NullOr(RateLimitSchema)),
})

const UsageResponse = Schema.Struct({
  account_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  plan_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rate_limit: Schema.optionalKey(Schema.NullOr(RateLimitSchema)),
  additional_rate_limits: Schema.optionalKey(
    Schema.NullOr(Schema.Array(AdditionalRateLimitSchema)),
  ),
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
  "account_id",
  "plan_type",
  "rate_limit",
  "primary_window",
  "secondary_window",
  "used_percent",
  "limit_window_seconds",
  "reset_at",
  "additional_rate_limits",
  "limit_name",
  "metered_feature",
  "limitId",
  "limitName",
  "planType",
  "primary",
  "secondary",
  "usedPercent",
  "windowDurationMins",
  "resetsAt",
  "rateLimits",
  "rateLimitsByLimitId",
  "codex",
  "window_minutes",
  "resets_at",
  "limit_id",
  "timestamp",
  "token_count",
  "payload",
  "event_msg",
])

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

/** Provider endpoints shared by Codex and pi. No cache or harness writes. */
export class OpenAI extends Context.Service<
  OpenAI,
  {
    readonly resolve: (
      credential: OpenAICredential,
      source: Source,
    ) => Effect.Effect<Account, ReadError>
    readonly read: (
      account: Account,
      credential: OpenAICredential,
    ) => Effect.Effect<Snapshot, ReadError>
  }
>()("@lemol/slash-usage/sources/OpenAI") {
  static readonly layer = Layer.effect(
    OpenAI,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient

      const resolve = (credential: OpenAICredential, source: Source) =>
        Effect.succeed({
          id: makeAccountId("openai", credential.accountId),
          sources: [source],
        } satisfies Account)

      const read = Effect.fnUntraced(
        function* (account: Account, credential: OpenAICredential) {
          const request = HttpClientRequest.get("https://chatgpt.com/backend-api/wham/usage").pipe(
            HttpClientRequest.bearerToken(credential.accessToken),
            HttpClientRequest.setHeader("ChatGPT-Account-Id", credential.accountId),
            HttpClientRequest.acceptJson,
          )

          const response = yield* client.execute(request).pipe(
            Effect.mapError(
              () =>
                new ReadError({
                  reason: "unreachable",
                  detail: "ChatGPT usage request failed",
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
              detail: "ChatGPT usage returned HTTP 429",
              ...(Option.isSome(delay) && { retryAfter: delay.value }),
            })
          }

          if (response.status === 401) {
            return yield* new ReadError({
              reason: "auth-expired",
              detail: "ChatGPT usage rejected the token",
            })
          }

          if (response.status === 403) {
            return yield* new ReadError({
              reason: "unsupported-plan",
              detail: "ChatGPT usage access is forbidden",
            })
          }

          if (response.status < 200 || response.status >= 300) {
            return yield* new ReadError({
              reason: "unreachable",
              detail: `ChatGPT usage returned HTTP ${response.status}`,
            })
          }

          const json = yield* response.json.pipe(
            Effect.mapError(
              () =>
                new ReadError({
                  reason: "shape-changed",
                  detail: "ChatGPT usage did not return readable JSON",
                }),
            ),
          )

          const body = yield* Schema.decodeUnknownEffect(UsageResponse)(json).pipe(
            Effect.mapError((error) => shapeError("ChatGPT usage", error)),
          )

          const windows: Window[] = []

          const addWindow = (w: typeof WindowSchema.Type, scope?: string) => {
            const span = classifySpan(Duration.seconds(w.limit_window_seconds))
            const ratio = usedRatio(w.used_percent, "percent")
            const resetsAt = w.reset_at != null ? DateTime.fromEpochSeconds(w.reset_at) : undefined

            windows.push({
              span,
              usedRatio: ratio,
              ...(scope !== undefined && { scope }),
              ...(resetsAt !== undefined && { resetsAt }),
            })
          }

          if (body.rate_limit) {
            if (body.rate_limit.primary_window) {
              addWindow(body.rate_limit.primary_window)
            }

            if (body.rate_limit.secondary_window) {
              addWindow(body.rate_limit.secondary_window)
            }
          }

          if (body.additional_rate_limits) {
            for (const item of body.additional_rate_limits) {
              const scope = item.metered_feature ?? item.limit_name ?? undefined

              if (item.rate_limit?.primary_window) {
                addWindow(item.rate_limit.primary_window, scope ?? undefined)
              }

              if (item.rate_limit?.secondary_window) {
                addWindow(item.rate_limit.secondary_window, scope ?? undefined)
              }
            }
          }

          if (windows.length === 0) {
            return yield* new ReadError({
              reason: "unsupported-plan",
              detail: "ChatGPT usage reported no quota windows",
            })
          }

          const plan = body.plan_type ?? account.plan

          return {
            _tag: "Snapshot",
            account: {
              ...account,
              ...(plan != null && { plan }),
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
            new ReadError({ reason: "unreachable", detail: "ChatGPT usage request timed out" }),
          ),
        ),
      )

      return OpenAI.of({ resolve, read })
    }),
  )
}
