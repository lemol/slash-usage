import { Schema } from "effect"
import { Account } from "./Account.ts"
import { Window } from "./Window.ts"

/** How a snapshot was obtained. */
export const Via = Schema.Literals(["cli", "endpoint", "files", "passive"])
export type Via = typeof Via.Type

/**
 * Why an account could not be read. `needs-approval` means reading would show
 * a system prompt (a macOS Keychain password dialog) the caller has not
 * allowed; asking again with the allowance reads it. `no-windows` means an
 * active subscription reported no quota windows this time: the plan has
 * windows, but none were reported, so nothing about usage is known.
 */
export const UnknownReason = Schema.Literals([
  "no-credential",
  "needs-approval",
  "auth-expired",
  "unsupported-plan",
  "no-windows",
  "rate-limited",
  "shape-changed",
  "unreachable",
])
export type UnknownReason = typeof UnknownReason.Type

/** The failed fetch that made a snapshot stale. */
export const StaleFailure = Schema.Struct({ reason: UnknownReason, detail: Schema.String })
export type StaleFailure = typeof StaleFailure.Type

/**
 * An account's windows as observed at `observedAt`. A stale snapshot keeps its
 * original time and carries the failure that made it stale.
 */
export const Snapshot = Schema.TaggedStruct("Snapshot", {
  account: Account,
  windows: Schema.Array(Window),
  observedAt: Schema.DateTimeUtc,
  via: Via,
  stale: Schema.Boolean,
  failure: Schema.optionalKey(StaleFailure),
})
export type Snapshot = typeof Snapshot.Type

/** An account that could not be read, and why. */
export const Unknown = Schema.TaggedStruct("Unknown", {
  account: Account,
  reason: UnknownReason,
  detail: Schema.String,
})
export type Unknown = typeof Unknown.Type

export const Reading = Schema.Union([Snapshot, Unknown]).pipe(Schema.toTaggedUnion("_tag"))
export type Reading = typeof Reading.Type

/**
 * Why a fetch could not read an account. A `rate-limited` failure carries the
 * response's `retry-after` when it had one.
 */
export class ReadError extends Schema.TaggedError<ReadError>()("ReadError", {
  reason: UnknownReason,
  detail: Schema.String,
  retryAfter: Schema.optionalKey(Schema.Duration),
}) {}
