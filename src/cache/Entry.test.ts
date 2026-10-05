import { describe, expect, test } from "bun:test"
import { DateTime, Duration } from "effect"
import { makeAccountId, type Snapshot } from "../domain/index.ts"
import { activeBackoff, type Backoff, isFresh, nextBackoff } from "./Entry.ts"

const now = DateTime.makeUnsafe("2026-10-02T12:00:00Z")
const account = { id: makeAccountId("openai", "acct-1"), sources: [] }

const minutes = (n: number) => Duration.minutes(n)
const later = (duration: Duration.Duration) => DateTime.addDuration(now, duration)

describe("isFresh", () => {
  const snapshot: Snapshot = {
    _tag: "Snapshot",
    account,
    windows: [],
    observedAt: now,
    via: "endpoint",
    stale: false,
  }

  test("holds for a snapshot younger than maxAge", () => {
    expect(isFresh(snapshot, later(minutes(4)), minutes(5))).toBe(true)
    expect(isFresh(snapshot, later(minutes(5)), minutes(5))).toBe(false)
  })
})

describe("nextBackoff", () => {
  test("starts at five minutes", () => {
    expect(nextBackoff(undefined, now)).toEqual({ until: later(minutes(5)), delay: minutes(5) })
  })

  test("doubles up to an hour", () => {
    const delays: number[] = []
    let backoff: Backoff | undefined

    for (let i = 0; i < 6; i++) {
      backoff = nextBackoff(backoff, now)
      delays.push(Duration.toMinutes(backoff.delay))
    }

    expect(delays).toEqual([5, 10, 20, 40, 60, 60])
  })

  test("takes the response's retry-after as it is", () => {
    const backoff = nextBackoff(nextBackoff(undefined, now), now, Duration.seconds(30))

    expect(backoff).toEqual({ until: later(Duration.seconds(30)), delay: Duration.seconds(30) })
  })

  test("doubles from a short retry-after no lower than five minutes", () => {
    const afterRetryAfter = nextBackoff(nextBackoff(undefined, now, Duration.seconds(30)), now)

    expect(Duration.toMinutes(afterRetryAfter.delay)).toBe(5)
  })
})

describe("activeBackoff", () => {
  const entry = { account, backoff: nextBackoff(undefined, now) }

  test("is in force until its time", () => {
    expect(activeBackoff(entry, later(minutes(4)))._tag).toBe("Some")
    expect(activeBackoff(entry, later(minutes(5)))._tag).toBe("None")
    expect(activeBackoff({ account }, now)._tag).toBe("None")
  })
})
