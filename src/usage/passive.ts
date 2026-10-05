import { DateTime, Effect, Schema, SchemaIssue } from "effect"
import { type Account, ReadError, type Snapshot, usedRatio, type Window } from "../domain/index.ts"

// A reset time is epoch seconds on the wire (as recorded live) but ISO
// strings are accepted too, so one vendor change does not break observation.
// Epochs before 1970 are rejected: no legitimate reset predates the epoch.
const Instant = Schema.Union([
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  Schema.DateTimeUtcFromString,
])

const toInstant = (value: typeof Instant.Type): DateTime.Utc =>
  typeof value === "number" ? DateTime.fromEpochSeconds(value) : value

const EventWindow = Schema.Struct({
  utilization: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resetsAt: Schema.optionalKey(Schema.NullOr(Instant)),
})

const RateLimitEvent = Schema.Struct({
  rate_limit_info: Schema.Struct({
    unifiedWindows: Schema.Struct({
      five_hour: Schema.optionalKey(Schema.NullOr(EventWindow)),
      seven_day: Schema.optionalKey(Schema.NullOr(EventWindow)),
    }),
  }),
})

const StatuslineWindow = Schema.Struct({
  used_percentage: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resets_at: Schema.optionalKey(Schema.NullOr(Instant)),
})

const StatuslineInput = Schema.Struct({
  rate_limits: Schema.Struct({
    five_hour: Schema.optionalKey(Schema.NullOr(StatuslineWindow)),
    seven_day: Schema.optionalKey(Schema.NullOr(StatuslineWindow)),
  }),
})

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "rate_limit_info",
  "unifiedWindows",
  "rate_limits",
  "five_hour",
  "seven_day",
  "utilization",
  "used_percentage",
  "resetsAt",
  "resets_at",
])

/** Decode locations and issue kinds, never the observed values. */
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

/** stream-json lines arrive as text; parsed objects decode directly. */
const asJson = (where: string, input: unknown): Effect.Effect<unknown, ReadError> => {
  if (typeof input !== "string") return Effect.succeed(input)

  return Effect.try({
    try: () => JSON.parse(input) as unknown,
    catch: () => new ReadError({ reason: "shape-changed", detail: `${where}: not JSON` }),
  })
}

/**
 * A `rate_limit_event` from Claude Code's stream-json output. Utilisation is
 * 0–1 (the stream's unit, unlike the endpoint's 0–100); over-limit readings
 * count as fully used. `observedAt` is when the event was seen.
 */
export const fromClaudeRateLimitEvent = Effect.fnUntraced(function* (
  event: unknown,
  account: Account,
) {
  const decoded = yield* Schema.decodeUnknownEffect(RateLimitEvent)(
    yield* asJson("Claude rate_limit_event", event),
  ).pipe(Effect.mapError((error) => shapeError("Claude rate_limit_event", error)))

  const unified = decoded.rate_limit_info.unifiedWindows
  const windows: Window[] = []

  if (unified.five_hour) {
    windows.push({
      span: "5h",
      usedRatio: usedRatio(unified.five_hour.utilization, "fraction"),
      ...(unified.five_hour.resetsAt != null && {
        resetsAt: toInstant(unified.five_hour.resetsAt),
      }),
    })
  }

  if (unified.seven_day) {
    windows.push({
      span: "week",
      usedRatio: usedRatio(unified.seven_day.utilization, "fraction"),
      ...(unified.seven_day.resetsAt != null && {
        resetsAt: toInstant(unified.seven_day.resetsAt),
      }),
    })
  }

  if (windows.length === 0) {
    return yield* new ReadError({
      reason: "shape-changed",
      detail: "Claude rate_limit_event: unifiedWindows (no quota windows)",
    })
  }

  return {
    _tag: "Snapshot",
    account,
    windows,
    observedAt: yield* DateTime.now,
    via: "passive",
    stale: false,
  } satisfies Snapshot
})

/**
 * Claude Code's statusline stdin. `used_percentage` is 0–100 (the endpoint's
 * unit, unlike the stream's 0–1). `observedAt` is when the input was seen.
 */
export const fromClaudeStatusline = Effect.fnUntraced(function* (input: unknown, account: Account) {
  const decoded = yield* Schema.decodeUnknownEffect(StatuslineInput)(
    yield* asJson("Claude statusline", input),
  ).pipe(Effect.mapError((error) => shapeError("Claude statusline", error)))

  const limits = decoded.rate_limits
  const windows: Window[] = []

  if (limits.five_hour) {
    windows.push({
      span: "5h",
      usedRatio: usedRatio(limits.five_hour.used_percentage, "percent"),
      ...(limits.five_hour.resets_at != null && {
        resetsAt: toInstant(limits.five_hour.resets_at),
      }),
    })
  }

  if (limits.seven_day) {
    windows.push({
      span: "week",
      usedRatio: usedRatio(limits.seven_day.used_percentage, "percent"),
      ...(limits.seven_day.resets_at != null && {
        resetsAt: toInstant(limits.seven_day.resets_at),
      }),
    })
  }

  if (windows.length === 0) {
    return yield* new ReadError({
      reason: "shape-changed",
      detail: "Claude statusline: rate_limits (no quota windows)",
    })
  }

  return {
    _tag: "Snapshot",
    account,
    windows,
    observedAt: yield* DateTime.now,
    via: "passive",
    stale: false,
  } satisfies Snapshot
})
