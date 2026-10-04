import { Schema } from "effect"

/**
 * Draft decode of `POST https://api.meta.ai/muse-code/key` from the task 12
 * spike, recorded 2026-10-04 against a logged-in machine. The scrubbed
 * response lives in `./testing/muse-key.json`. Task 18 grows this into the
 * full source: discovery, identity, endpoint fetch and window mapping.
 */
const MuseUsageWindow = Schema.Struct({
  used_percent: Schema.Number,
  window_duration_mins: Schema.optionalKey(Schema.Number),
  resets_at: Schema.optionalKey(Schema.Number),
})

export const MuseKeyResponse = Schema.Struct({
  api_key: Schema.optionalKey(Schema.String),
  base_url: Schema.optionalKey(Schema.String),
  has_payment_method: Schema.optionalKey(Schema.Boolean),
  require_payment: Schema.optionalKey(Schema.Boolean),
  is_subs_active: Schema.optionalKey(Schema.Boolean),
  can_subscribe: Schema.optionalKey(Schema.Boolean),
  show_subs_upsell: Schema.optionalKey(Schema.Boolean),
  user_full_name: Schema.optionalKey(Schema.String),
  user_email: Schema.optionalKey(Schema.String),
  user_avatar_url: Schema.optionalKey(Schema.String),
  payment_method: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  action_url: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  subs_tier_id: Schema.optionalKey(Schema.String),
  subs_tier_name: Schema.optionalKey(Schema.String),
  is_subs_upgrade_available: Schema.optionalKey(Schema.Boolean),
  subs_usage: Schema.optionalKey(
    Schema.Struct({
      window: Schema.optionalKey(MuseUsageWindow),
      weekly: Schema.optionalKey(MuseUsageWindow),
      tier: Schema.optionalKey(Schema.String),
    }),
  ),
})
export type MuseKeyResponse = typeof MuseKeyResponse.Type
