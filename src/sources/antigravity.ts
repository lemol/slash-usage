import { Schema } from "effect"

/**
 * Draft decode of `agy -p "/usage" --output-format json` from the task 14
 * spike, recorded 2026-10-04 against a logged-in machine (agy 1.2.16). The
 * scrubbed response lives in `./testing/antigravity-usage.json`. Task 20 grows
 * this into the full source: discovery, identity, CLI fetch and window mapping.
 *
 * The command starts no agent turn: the recorded run shows `num_turns: 0`,
 * all token counters 0, an empty `conversation_id` and no new conversation
 * record. `/quota` is an alias returning the same `command.name: "usage"`.
 * Buckets give `remaining_fraction` (0..1, inverted to used at the edge) and
 * ISO `reset_time`; `window` is `"5h"` or `"weekly"`. Bucket `description` is
 * absent on untouched buckets, and the response carries no identity: identity
 * is the `sub` claim of the `id_token` in `antigravity-oauth-token` (§0.3).
 * An unauthenticated run answers `status: "ERROR"` with an `error` message.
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
