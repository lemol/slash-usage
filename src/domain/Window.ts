import { Duration, Number as Num, Schema } from "effect"

/** How long a window lasts: a named span, or the reported duration when it has no name. */
export const Span = Schema.Union([Schema.Literals(["5h", "week", "month"]), Schema.Duration])
export type Span = typeof Span.Type

/** One quota window, normalised. `scope` names a model or model group (`opus`, `sonnet`). */
export const Window = Schema.Struct({
  span: Span,
  scope: Schema.optionalKey(Schema.String),
  usedRatio: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  resetsAt: Schema.optionalKey(Schema.DateTimeUtc),
})
export type Window = typeof Window.Type

const fiveHours = Duration.minutes(300)
const week = Duration.minutes(10080)
const shortestMonth = Duration.days(28)
const longestMonth = Duration.days(31)

/** Names a window from its reported duration, never from the field that reported it. */
export const classifySpan = (duration: Duration.Duration): Span => {
  if (Duration.equals(duration, fiveHours)) return "5h"

  if (Duration.equals(duration, week)) return "week"

  if (Duration.between(duration, { minimum: shortestMonth, maximum: longestMonth })) return "month"

  return duration
}

/** The unit a source reports utilisation in: 0–100 or 0–1. */
export type UsedUnit = "percent" | "fraction"

/** Normalises a reported utilisation to 0..1. Over-limit readings count as fully used. */
export const usedRatio = (value: number, unit: UsedUnit): number =>
  Num.clamp(unit === "percent" ? value / 100 : value, { minimum: 0, maximum: 1 })
