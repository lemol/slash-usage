import { Schema } from "effect"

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
