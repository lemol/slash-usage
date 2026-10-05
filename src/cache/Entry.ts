import { DateTime, Duration, Option, Schema } from "effect"
import { Account, Snapshot } from "../domain/index.ts"

/** A recorded back-off: no process fetches the account before `until`. `delay` is what the next one doubles. */
export const Backoff = Schema.Struct({
  until: Schema.DateTimeUtc,
  delay: Schema.Duration,
})
export type Backoff = typeof Backoff.Type

/** What one account's cache file holds: its identity, the last snapshot and any back-off. */
export const Entry = Schema.Struct({
  account: Account,
  snapshot: Schema.optionalKey(Snapshot),
  backoff: Schema.optionalKey(Backoff),
})
export type Entry = typeof Entry.Type

/** The cache file's JSON form. */
export const EntryJson = Schema.toCodecJson(Entry)

export const firstBackoff = Duration.minutes(5)
export const longestBackoff = Duration.hours(1)

/** A snapshot observed less than `maxAge` before `now`. */
export const isFresh = (
  snapshot: Snapshot,
  now: DateTime.Utc,
  maxAge: Duration.Duration,
): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(snapshot.observedAt) <
  Duration.toMillis(maxAge)

/** The back-off in force at `now`, if any. */
export const activeBackoff = (entry: Entry, now: DateTime.Utc): Option.Option<Backoff> =>
  Option.filter(Option.fromUndefinedOr(entry.backoff), (backoff) =>
    DateTime.isLessThan(now, backoff.until),
  )

/**
 * The back-off after a 429: the response's `retry-after` when it had one,
 * else 5 minutes, doubling from the previous back-off up to an hour.
 */
export const nextBackoff = (
  previous: Backoff | undefined,
  now: DateTime.Utc,
  retryAfter?: Duration.Duration,
): Backoff => {
  const delay =
    retryAfter ??
    (previous === undefined
      ? firstBackoff
      : Duration.clamp(Duration.times(previous.delay, 2), {
          minimum: firstBackoff,
          maximum: longestBackoff,
        }))

  return { until: DateTime.addDuration(now, delay), delay }
}
