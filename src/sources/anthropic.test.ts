import { describe, expect, test } from "bun:test"
import { DateTime, Duration, Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import type { Account, ReadError } from "../domain/index.ts"
import { Anthropic, AnthropicCredential } from "./anthropic.ts"
import { type FakeResponse, fakeHttp } from "./testing.ts"
import stored from "./testing/claude-credentials.json"
import profile from "./testing/claude-profile.json"

const credential = Schema.decodeUnknownSync(AnthropicCredential)(stored.claudeAiOauth)
const source = { _tag: "claude-code", configDir: "/fake" } as const
const account: Account = { id: "anthropic:organization-placeholder", sources: [source] }

const run = <A, E>(
  body: Effect.Effect<A, E, Anthropic>,
  responses: ReadonlyArray<FakeResponse>,
) => {
  const http = fakeHttp(responses)
  const result = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-10-03T04:00:00Z"))

    return yield* body
  }).pipe(
    Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

  return { result, requests: http.requests }
}

const read = Effect.flatMap(Anthropic, (provider) => provider.read(account, credential))
const resolve = Effect.flatMap(Anthropic, (provider) => provider.resolve(credential, source))

const failure = async (
  response: FakeResponse,
  path: "usage" | "profile" = "usage",
): Promise<ReadError> => {
  const operation: Effect.Effect<unknown, ReadError, Anthropic> = path === "usage" ? read : resolve
  const result = await run(Effect.result(operation), [response]).result

  expect(result._tag).toBe("Failure")

  if (result._tag !== "Failure") throw new Error("Expected a failed read")

  return result.failure
}

describe("Anthropic endpoints", () => {
  test("uses authenticated GETs at the provider, with the OAuth beta header", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        const provider = yield* Anthropic
        const resolved = yield* provider.resolve(credential, source)

        return yield* provider.read(resolved, credential)
      }),
      [{ body: profile }, { body: { five_hour: { utilization: 50 } } }],
    )

    await result
    expect(requests.map((request) => [request.method, request.url])).toEqual([
      ["GET", "https://api.anthropic.com/api/oauth/profile"],
      ["GET", "https://api.anthropic.com/api/oauth/usage"],
    ])

    for (const request of requests) {
      expect(request.headers.authorization).toBe("Bearer REDACTED-access-token")
      expect(request.headers["anthropic-beta"]).toBe("oauth-2025-04-20")
      expect(request.headers.accept).toBe("application/json")
    }
  })

  test("reuses identity for one login, while a new credential resolves independently", async () => {
    const second = Schema.decodeUnknownSync(AnthropicCredential)({
      ...stored.claudeAiOauth,
      accessToken: "REDACTED-other-token",
    })

    const { result, requests } = run(
      Effect.gen(function* () {
        const provider = yield* Anthropic
        const first = yield* provider.resolve(credential, source)
        const same = yield* provider.resolve(credential, { _tag: "pi", agentDir: "/fake/pi" })
        const other = yield* provider.resolve(second, source)

        expect(first.id).toBe(same.id)
        expect(same.sources).toEqual([{ _tag: "pi", agentDir: "/fake/pi" }])
        expect(other.id).toBe("anthropic:other-organization")
      }),
      [{ body: profile }, { body: { organization: { uuid: "other-organization" } } }],
    )

    await result
    expect(requests).toHaveLength(2)
  })

  test("revalidates expiry before reusing a resolved identity", async () => {
    const expiring = Schema.decodeUnknownSync(AnthropicCredential)({
      ...stored.claudeAiOauth,
      expiresAt: Date.parse("2026-10-03T04:01:00Z"),
    })

    const { result, requests } = run(
      Effect.gen(function* () {
        const provider = yield* Anthropic
        const resolved = yield* provider.resolve(expiring, source)

        yield* TestClock.adjust("1 minute")
        expect(yield* Effect.result(provider.resolve(expiring, source))).toMatchObject({
          _tag: "Failure",
          failure: { reason: "auth-expired" },
        })
        expect(yield* Effect.result(provider.read(resolved, expiring))).toMatchObject({
          _tag: "Failure",
          failure: { reason: "auth-expired" },
        })
      }),
      [{ body: profile }],
    )

    await result
    expect(requests).toHaveLength(1)
  })

  test.each([
    { subscriptionType: "max", rateLimitTier: "default_claude_max_5x", plan: "max_5x" },
    { subscriptionType: "max", rateLimitTier: "default_claude_max_20x", plan: "max_20x" },
    { subscriptionType: undefined, rateLimitTier: "default_claude_max_5x", plan: "max_5x" },
    { subscriptionType: null, rateLimitTier: "default_claude_max_20x", plan: "max_20x" },
    { subscriptionType: "enterprise", rateLimitTier: "default_claude_max_5x", plan: "enterprise" },
    { subscriptionType: "pro", rateLimitTier: "default_claude_ai", plan: "pro" },
    { subscriptionType: "max", rateLimitTier: null, plan: "max" },
    { subscriptionType: undefined, rateLimitTier: undefined, plan: undefined },
  ])(
    "resolves plan from subscription and tier ($subscriptionType, $rateLimitTier -> $plan)",
    async ({ subscriptionType, rateLimitTier, plan }) => {
      const { subscriptionType: _s, rateLimitTier: _r, ...base } = stored.claudeAiOauth
      const cred = Schema.decodeUnknownSync(AnthropicCredential)({
        ...base,
        accessToken: "REDACTED-plan-token",
        ...(subscriptionType !== undefined && { subscriptionType }),
        ...(rateLimitTier !== undefined && { rateLimitTier }),
      })

      const resolved = await run(
        Effect.gen(function* () {
          const provider = yield* Anthropic

          return yield* provider.resolve(cred, source)
        }),
        [{ body: profile }],
      ).result

      expect(resolved.plan).toBe(plan)
    },
  )

  test.each(["usage", "profile"] as const)(
    "maps status and transport failures on %s without echoing response bodies",
    async (path) => {
      for (const [status, reason] of [
        [401, "auth-expired"],
        [403, "unsupported-plan"],
        [429, "rate-limited"],
        [500, "unreachable"],
        [302, "unreachable"],
      ] as const) {
        const error = await failure({ status, body: { token: "REDACTED-private-response" } }, path)

        expect(error.reason).toBe(reason)
        expect(JSON.stringify(error)).not.toContain("REDACTED-private-response")
      }

      expect((await failure({ transportFailure: true }, path)).reason).toBe("unreachable")
      expect((await failure({ text: "REDACTED-invalid-json" }, path)).reason).toBe("shape-changed")
    },
  )

  test.each([
    ["90", 90],
    ["Sat, 03 Oct 2026 04:02:00 GMT", 120],
    ["Sat, 03 Oct 2026 03:00:00 GMT", 0],
    ["garbage", undefined],
    ["-1", undefined],
  ] as const)("honours Retry-After %s", async (header, expected) => {
    const error = await failure({ status: 429, headers: { "retry-after": header } })

    expect(error.retryAfter === undefined ? undefined : Duration.toSeconds(error.retryAfter)).toBe(
      expected,
    )
  })

  test("an unrecognizable profile is shape-changed", async () => {
    const error = await failure(
      { body: { organization: { uuid: null }, email: "REDACTED@example.invalid" } },
      "profile",
    )

    expect(error.reason).toBe("shape-changed")
    expect(error.detail).toContain("organization.uuid")
    expect(JSON.stringify(error)).not.toContain("REDACTED@example.invalid")
  })

  test.each([{ body: null }, { body: [] }, { body: "unexpected" }])(
    "rejects non-object usage",
    async ({ body }) => {
      expect((await failure({ body })).reason).toBe("shape-changed")
    },
  )

  test.each([{}, { five_hour: null }, { extra_usage: { utilization: 20 } }])(
    "an object without quota windows is unsupported",
    async (body) => {
      expect((await failure({ body })).reason).toBe("unsupported-plan")
    },
  )

  test.each([
    { five_hour: { utilization: -1 } },
    { five_hour: { utilization: 1, resets_at: "REDACTED-invalid-date" } },
    { seven_day_future: { utilization: "REDACTED-invalid-percent" } },
    { five_hour: {} },
  ])("rejects malformed reported windows without leaking values", async (body) => {
    const error = await failure({ body })

    expect(error.reason).toBe("shape-changed")
    expect(error.detail).not.toContain("REDACTED")
  })

  test("keeps weekly-only windows, clamps over-limit utilization, and parses reset instants", async () => {
    const snapshot = await run(read, [
      { body: { seven_day_future: { utilization: 125, resets_at: "2026-10-09T04:00:00Z" } } },
    ]).result

    expect(snapshot.windows).toEqual([
      {
        span: "week",
        scope: "future",
        usedRatio: 1,
        resetsAt: DateTime.makeUnsafe("2026-10-09T04:00:00Z"),
      },
    ])
  })

  test("ignores seven_day_breakdown telemetry when parsing windows", async () => {
    const snapshot = await run(read, [
      {
        body: {
          five_hour: { utilization: 36, resets_at: "2026-10-03T08:30:00Z" },
          seven_day: { utilization: 89, resets_at: "2026-10-04T12:00:00Z" },
          seven_day_breakdown: {
            as_of: "2026-10-03T05:52:38Z",
            window_started_at: "2026-09-27T12:00:00Z",
            rows: [{ key: "claude_code", percent: 97 }],
          },
        },
      },
    ]).result

    expect(snapshot.windows).toEqual([
      { span: "5h", usedRatio: 0.36, resetsAt: DateTime.makeUnsafe("2026-10-03T08:30:00Z") },
      { span: "week", usedRatio: 0.89, resetsAt: DateTime.makeUnsafe("2026-10-04T12:00:00Z") },
    ])
  })
})
