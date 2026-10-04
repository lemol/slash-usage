import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { MuseKeyResponse } from "./muse.ts"
import key from "./testing/muse-key.json"

describe("muse key response", () => {
  test("decodes the recorded quota shape", () => {
    const body = Schema.decodeUnknownSync(MuseKeyResponse)(key)
    expect(body.is_subs_active).toBe(true)
    expect(body.user_email).toBe("user@example.com")
    expect(body.subs_tier_name).toBe("Recorded Tier")
    expect(body.subs_usage?.window).toEqual({
      used_percent: 10,
      window_duration_mins: 300,
      resets_at: 1791094254,
    })
    expect(body.subs_usage?.weekly).toEqual({ used_percent: 73, resets_at: 1791158400 })
  })
})
