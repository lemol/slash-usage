import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { CursorSandUsage, CursorUsageSummary } from "./cursor.ts"
import sand from "./testing/cursor-sand-usage.json"
import summary from "./testing/cursor-usage-summary.json"

describe("cursor usage summary", () => {
  test("decodes the recorded quota shape", () => {
    const body = Schema.decodeUnknownSync(CursorUsageSummary)(summary)
    expect(body.billingCycleStart).toBe("2026-01-16T01:12:56.000Z")
    expect(body.billingCycleEnd).toBe("2026-02-16T01:12:56.000Z")
    expect(body.membershipType).toBe("pro")
    expect(body.individualUsage?.plan?.totalPercentUsed).toBe(100)
    expect(body.individualUsage?.plan?.breakdown).toEqual({
      included: 2000,
      bonus: 45393,
      total: 47393,
    })
    expect(body.individualUsage?.onDemand).toEqual({
      enabled: false,
      used: 0,
      limit: null,
      remaining: null,
    })
    expect(body.teamUsage).toEqual({})
  })
})

describe("cursor sand usage", () => {
  test("decodes the recorded Grok lane shape", () => {
    const body = Schema.decodeUnknownSync(CursorSandUsage)(sand)
    expect(body.usagePercent).toBe(0)
    expect(body.hasAvailableUsage).toBe(true)
    expect(body.nextResetTimestampUtc).toBeUndefined()
    expect(body.onDemandSettings?.dashboardUrl).toBe(
      "https://cursor.com/dashboard/spending?for=github%7Cuser_RECORDED",
    )
    expect(body.upgradeRecommendations).toHaveLength(1)
  })
})
