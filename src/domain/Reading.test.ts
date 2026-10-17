import { describe, expect, test } from "bun:test"
import { DateTime, Schema } from "effect"
import { makeAccountId } from "./Account.ts"
import { Reading } from "./Reading.ts"

describe("Reading", () => {
  const account = {
    id: makeAccountId("anthropic", "org-1"),
    plan: "max_5x",
    sources: [{ _tag: "claude-code" as const, configDir: "/home/me/.claude" }],
  }

  const codec = Schema.toCodecJson(Reading)

  const roundTrip = (reading: Reading) =>
    Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(reading))))

  test("a snapshot survives JSON", () => {
    const snapshot: Reading = {
      _tag: "Snapshot",
      account,
      windows: [
        { span: "5h", usedRatio: 0.25, resetsAt: DateTime.makeUnsafe("2026-10-02T15:00:00Z") },
      ],
      observedAt: DateTime.makeUnsafe("2026-10-02T12:00:00Z"),
      via: "endpoint",
      stale: false,
    }

    const decoded = roundTrip(snapshot)

    expect(decoded._tag).toBe("Snapshot")
    expect(Schema.encodeSync(codec)(decoded)).toEqual(Schema.encodeSync(codec)(snapshot))
  })

  test("an unknown account carries its reason", () => {
    const unknown: Reading = {
      _tag: "Unknown",
      account,
      reason: "unsupported-plan",
      detail: "the endpoint returned no windows",
    }

    expect(roundTrip(unknown)).toEqual(unknown)
  })

  test("a no-windows unknown survives JSON", () => {
    const unknown: Reading = {
      _tag: "Unknown",
      account,
      reason: "no-windows",
      detail: "the endpoint reported no quota windows",
    }

    expect(roundTrip(unknown)).toEqual(unknown)
  })

  test("rejects a reason outside the list", () => {
    expect(() =>
      Schema.decodeUnknownSync(Reading)({ _tag: "Unknown", account, reason: "boom", detail: "" }),
    ).toThrow()
  })
})
