import { Schema } from "effect"

/**
 * Draft decode of `GET https://cursor.com/api/usage-summary` from the task 13
 * spike, recorded 2026-10-04 against a logged-in machine. The scrubbed
 * response lives in `./testing/cursor-usage-summary.json` (billing dates
 * shifted, no token, email or id in the shape). Task 19 grows this into the
 * full source: discovery, identity, endpoint fetch and window mapping.
 *
 * All fields stay optional: over-limit, team and enterprise accounts omit
 * blocks, and `onDemand.limit`/`remaining` are null when on-demand is off.
 * Percents arrive in percentage units (100 means fully used).
 */
const CursorPlanBreakdown = Schema.Struct({
  included: Schema.optionalKey(Schema.Number),
  bonus: Schema.optionalKey(Schema.Number),
  total: Schema.optionalKey(Schema.Number),
})

const CursorPlanUsage = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  used: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number),
  remaining: Schema.optionalKey(Schema.Number),
  breakdown: Schema.optionalKey(CursorPlanBreakdown),
  autoPercentUsed: Schema.optionalKey(Schema.Number),
  apiPercentUsed: Schema.optionalKey(Schema.Number),
  totalPercentUsed: Schema.optionalKey(Schema.Number),
})

const CursorCappedUsage = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  used: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  remaining: Schema.optionalKey(Schema.NullOr(Schema.Number)),
})

const CursorIndividualUsage = Schema.Struct({
  plan: Schema.optionalKey(CursorPlanUsage),
  onDemand: Schema.optionalKey(CursorCappedUsage),
  overall: Schema.optionalKey(CursorCappedUsage),
})

const CursorTeamUsage = Schema.Struct({
  onDemand: Schema.optionalKey(CursorCappedUsage),
  pooled: Schema.optionalKey(CursorCappedUsage),
})

export const CursorUsageSummary = Schema.Struct({
  billingCycleStart: Schema.optionalKey(Schema.String),
  billingCycleEnd: Schema.optionalKey(Schema.String),
  membershipType: Schema.optionalKey(Schema.String),
  limitType: Schema.optionalKey(Schema.String),
  isUnlimited: Schema.optionalKey(Schema.Boolean),
  autoModelSelectedDisplayMessage: Schema.optionalKey(Schema.String),
  namedModelSelectedDisplayMessage: Schema.optionalKey(Schema.String),
  individualUsage: Schema.optionalKey(CursorIndividualUsage),
  teamUsage: Schema.optionalKey(CursorTeamUsage),
})
export type CursorUsageSummary = typeof CursorUsageSummary.Type

/**
 * Draft decode of `POST https://cursor.com/api/dashboard/get-sand-usage-status`
 * (Grok Bot weekly lane), recorded alongside the summary in the task 13 spike.
 * The scrubbed response lives in `./testing/cursor-sand-usage.json` with the
 * dashboard user id replaced. This account's response carries no reset stamp;
 * `nextResetTimestampUtc` is CodexBar-documented for paid allowances and stays
 * optional. Best effort: a failure never fails the monthly bars.
 */
const CursorSandCta = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) })),
})

const CursorSandRecommendation = Schema.Struct({
  cta: Schema.optionalKey(CursorSandCta),
  supportingText: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
})

export const CursorSandUsage = Schema.Struct({
  currentPeriodStart: Schema.optionalKey(Schema.String),
  usagePercent: Schema.optionalKey(Schema.Number),
  nextResetTimestampUtc: Schema.optionalKey(Schema.String),
  hasAvailableUsage: Schema.optionalKey(Schema.Boolean),
  hasNonZeroIncludedLimit: Schema.optionalKey(Schema.Boolean),
  upgradeRecommendation: Schema.optionalKey(CursorSandRecommendation),
  upgradeRecommendations: Schema.optionalKey(Schema.Array(CursorSandRecommendation)),
  onDemandSettings: Schema.optionalKey(
    Schema.Struct({
      visible: Schema.optionalKey(Schema.Boolean),
      eligible: Schema.optionalKey(Schema.Boolean),
      dashboardUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  grokPlanLabel: Schema.optionalKey(Schema.String),
  cursorPlanName: Schema.optionalKey(Schema.String),
  billingBrand: Schema.optionalKey(Schema.String),
})
export type CursorSandUsage = typeof CursorSandUsage.Type
