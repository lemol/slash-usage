import { describe, expect, test } from "bun:test"
import { DateTime, Duration, Schema } from "effect"
import { classifySpan, usedRatio, Window } from "./Window.ts"

describe("classifySpan", () => {
  test("names the five-hour and weekly windows", () => {
    expect(classifySpan(Duration.minutes(300))).toBe("5h")
    expect(classifySpan(Duration.minutes(10080))).toBe("week")
  })

  test("goes by the duration, not by which field reported it", () => {
    // Codex's "primary" window is often the weekly one.
    const primary = { windowDurationMins: 10080 }

    expect(classifySpan(Duration.minutes(primary.windowDurationMins))).toBe("week")
  })

  test("takes 28 to 31 days as a month", () => {
    for (const days of [28, 29, 30, 31]) expect(classifySpan(Duration.days(days))).toBe("month")
  })

  test("keeps any other duration as it is", () => {
    for (const duration of [Duration.minutes(60), Duration.days(1), Duration.days(27)]) {
      const span = classifySpan(duration)

      expect(Duration.isDuration(span)).toBe(true)
      expect(Duration.equals(span as Duration.Duration, duration)).toBe(true)
    }

    expect(Duration.isDuration(classifySpan(Duration.days(32)))).toBe(true)
  })
})

describe("usedRatio", () => {
  test("reads a percentage", () => {
    expect(usedRatio(0, "percent")).toBe(0)
    expect(usedRatio(42, "percent")).toBe(0.42)
    expect(usedRatio(100, "percent")).toBe(1)
  })

  test("reads a fraction", () => {
    expect(usedRatio(0, "fraction")).toBe(0)
    expect(usedRatio(0.42, "fraction")).toBe(0.42)
    expect(usedRatio(1, "fraction")).toBe(1)
  })

  test("keeps the result within 0..1", () => {
    expect(usedRatio(130, "percent")).toBe(1)
    expect(usedRatio(1.2, "fraction")).toBe(1)
    expect(usedRatio(-3, "percent")).toBe(0)
  })
})

describe("Window", () => {
  const codec = Schema.toCodecJson(Window)

  test("round-trips through JSON with a named or a free span", () => {
    const resetsAt = DateTime.makeUnsafe("2026-10-02T15:00:00Z")

    for (const window of [
      { span: "week" as const, scope: "opus", usedRatio: 0.5, resetsAt },
      { span: Duration.minutes(90), usedRatio: 0.1 },
    ]) {
      const json = JSON.parse(JSON.stringify(Schema.encodeSync(codec)(window)))
      const decoded = Schema.decodeUnknownSync(codec)(json)

      expect(Schema.encodeSync(codec)(decoded)).toEqual(Schema.encodeSync(codec)(window))
    }
  })

  test("rejects a used ratio outside 0..1", () => {
    expect(() => Schema.decodeUnknownSync(Window)({ span: "5h", usedRatio: 42 })).toThrow()
  })
})
