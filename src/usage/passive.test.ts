import { describe, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import { TestClock } from "effect/testing"
import { type Account, makeAccountId, ReadError } from "../domain/index.ts"
import { fromClaudeRateLimitEvent, fromClaudeStatusline } from "./passive.ts"
import rateLimitEvent from "./testing/claude-rate-limit-event.json"
import statusline from "./testing/claude-statusline.json"

const account: Account = {
  id: makeAccountId("anthropic", "organization-placeholder"),
  plan: "max_5x",
  sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
}

const start = "2026-10-03T04:00:00Z"

const run = <A, E>(body: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise)

describe("fromClaudeRateLimitEvent", () => {
  test("reads unified windows as fractions with epoch resets", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeRateLimitEvent(rateLimitEvent, account)

        expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "passive", stale: false })
        expect(snapshot.account).toEqual(account)
        expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T04:00:00.000Z")
        expect(snapshot.windows).toEqual([
          {
            span: "5h",
            usedRatio: 0.375,
            resetsAt: DateTime.makeUnsafe("2026-09-16T03:30:00.000Z"),
          },
          {
            span: "week",
            usedRatio: 0.62,
            resetsAt: DateTime.makeUnsafe("2026-09-20T12:00:00.000Z"),
          },
        ])
      }),
    ))

  test("accepts a stream-json line", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeRateLimitEvent(JSON.stringify(rateLimitEvent), account)

        expect(snapshot.windows).toHaveLength(2)
      }),
    ))

  test("accepts ISO resetsAt as well as epoch seconds", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeRateLimitEvent(
          {
            rate_limit_info: {
              unifiedWindows: {
                five_hour: { utilization: 0.5, resetsAt: "2026-10-03T09:00:00Z" },
              },
            },
          },
          account,
        )

        expect(snapshot.windows).toEqual([
          {
            span: "5h",
            usedRatio: 0.5,
            resetsAt: DateTime.makeUnsafe("2026-10-03T09:00:00.000Z"),
          },
        ])
      }),
    ))

  test("utilisation is a 0–1 fraction: 37.5 clamps to fully used, not 37.5%", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeRateLimitEvent(
          { rate_limit_info: { unifiedWindows: { five_hour: { utilization: 37.5 } } } },
          account,
        )

        expect(snapshot.windows).toEqual([{ span: "5h", usedRatio: 1 }])
      }),
    ))

  test("a negative epoch reset is shape-changed", () =>
    run(
      Effect.gen(function* () {
        const result = yield* Effect.result(
          fromClaudeRateLimitEvent(
            {
              rate_limit_info: {
                unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: -100 } },
              },
            },
            account,
          ),
        )

        expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
      }),
    ))

  test("an event without windows is shape-changed, without values", () =>
    run(
      Effect.gen(function* () {
        const result = yield* Effect.result(
          fromClaudeRateLimitEvent({ type: "assistant", secret: "REDACTED-value" }, account),
        )

        expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
        expect(JSON.stringify(result)).toContain("rate_limit_info")
        expect(JSON.stringify(result)).not.toContain("REDACTED-value")
        expect(result._tag === "Failure" && result.failure instanceof ReadError).toBe(true)
      }),
    ))
})

describe("fromClaudeStatusline", () => {
  test("reads rate_limits as percentages with epoch resets", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeStatusline(statusline, account)

        expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "passive", stale: false })
        expect(snapshot.account).toEqual(account)
        expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T04:00:00.000Z")
        expect(snapshot.windows).toEqual([
          {
            span: "5h",
            usedRatio: 0.375,
            resetsAt: DateTime.makeUnsafe("2026-09-16T03:30:00.000Z"),
          },
          {
            span: "week",
            usedRatio: 0.62,
            resetsAt: DateTime.makeUnsafe("2026-09-20T12:00:00.000Z"),
          },
        ])
      }),
    ))

  test("accepts stdin text", () =>
    run(
      Effect.gen(function* () {
        const snapshot = yield* fromClaudeStatusline(JSON.stringify(statusline), account)

        expect(snapshot.windows).toHaveLength(2)
      }),
    ))

  test("a negative epoch reset is shape-changed", () =>
    run(
      Effect.gen(function* () {
        const result = yield* Effect.result(
          fromClaudeStatusline(
            { rate_limits: { five_hour: { used_percentage: 50, resets_at: -100 } } },
            account,
          ),
        )

        expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
      }),
    ))

  test("missing rate_limits is shape-changed", () =>
    run(
      Effect.gen(function* () {
        const result = yield* Effect.result(
          fromClaudeStatusline({ hook_event_name: "Statusline" }, account),
        )

        expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
        expect(JSON.stringify(result)).toContain("rate_limits")
      }),
    ))
})
