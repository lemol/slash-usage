import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { AntigravityUsage } from "./antigravity.ts"
import usage from "./testing/antigravity-usage.json"

describe("antigravity usage response", () => {
  test("decodes the recorded quota shape", () => {
    const body = Schema.decodeUnknownSync(AntigravityUsage)(usage)
    expect(body.status).toBe("SUCCESS")
    expect(body.num_turns).toBe(0)
    expect(body.usage?.total_tokens).toBe(0)
    expect(body.command?.name).toBe("usage")
    const groups = body.command?.data?.groups ?? []
    expect(groups.map((group) => group.name)).toEqual(["Gemini Models", "Claude and GPT models"])
    expect(groups[0]?.buckets?.[0]).toEqual({
      id: "gemini-weekly",
      name: "Weekly Limit Remaining",
      description: "You have used some of your weekly limit, it will fully refresh in 6 days.",
      window: "weekly",
      remaining_fraction: 0.9482234120368958,
      reset_time: "2026-10-10T05:49:21Z",
    })
    expect(groups[1]?.buckets?.[1]).toEqual({
      id: "3p-5h",
      name: "Five Hour Limit Remaining",
      window: "5h",
      remaining_fraction: 1,
      reset_time: "2026-10-04T10:02:30Z",
    })
  })
})
