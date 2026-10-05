import { describe, expect, test } from "bun:test"
import { DateTime, Duration, Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import type { Account, ReadError } from "../domain/index.ts"
import { OpenAI, OpenAICredential } from "./openai.ts"
import { type FakeResponse, fakeHttp } from "./testing.ts"
import changed from "./testing/openai-changed.json"
import usage from "./testing/openai-usage.json"
import weeklyOnly from "./testing/openai-weekly-only.json"

const credential = Schema.decodeUnknownSync(OpenAICredential)({
  accessToken: "REDACTED-access-token",
  accountId: "account-placeholder",
})

const source = { _tag: "codex", home: "/fake" } as const
const account: Account = { id: "openai:account-placeholder", sources: [source] }

const run = <A, E>(body: Effect.Effect<A, E, OpenAI>, responses: ReadonlyArray<FakeResponse>) => {
  const http = fakeHttp(responses)
  const result = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-10-03T04:00:00Z"))

    return yield* body
  }).pipe(
    Effect.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

  return { result, requests: http.requests }
}

const read = Effect.flatMap(OpenAI, (provider) => provider.read(account, credential))
const resolve = Effect.flatMap(OpenAI, (provider) => provider.resolve(credential, source))

const failure = async (response: FakeResponse): Promise<ReadError> => {
  const result = await run(Effect.result(read), [response]).result

  expect(result._tag).toBe("Failure")

  if (result._tag !== "Failure") throw new Error("Expected a failed read")

  return result.failure
}

describe("OpenAI endpoints", () => {
  test("uses authenticated GET at chatgpt.com with bearer and ChatGPT-Account-Id header", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        const provider = yield* OpenAI
        const resolved = yield* provider.resolve(credential, source)

        return yield* provider.read(resolved, credential)
      }),
      [{ body: usage }],
    )

    const snapshot = await result

    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "https://chatgpt.com/backend-api/wham/usage"],
    ])
    const req = requests[0]

    expect(req).toBeDefined()
    expect(req?.headers.authorization).toBe("Bearer REDACTED-access-token")
    expect(req?.headers["chatgpt-account-id"]).toBe("account-placeholder")
    expect(req?.headers.accept).toBe("application/json")
    expect(snapshot.account).toEqual({
      id: "openai:account-placeholder",
      plan: "plus",
      sources: [source],
    })
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.125,
        resetsAt: DateTime.fromEpochSeconds(1791000000),
      },
      {
        span: "week",
        usedRatio: 0.45,
        resetsAt: DateTime.fromEpochSeconds(1791500000),
      },
    ])
    expect(snapshot.via).toBe("endpoint")
  })

  test("resolves account identity from tokens.account_id without network requests", async () => {
    const { result, requests } = run(resolve, [])
    const resolved = await result

    expect(resolved).toEqual({
      id: "openai:account-placeholder",
      sources: [source],
    })
    expect(requests).toHaveLength(0)
  })

  test("parses a weekly-only primary window with null secondary", async () => {
    const { result } = run(read, [{ body: weeklyOnly }])
    const snapshot = await result

    expect(snapshot.account.plan).toBe("pro")
    expect(snapshot.windows).toEqual([
      {
        span: "week",
        usedRatio: 0.8,
        resetsAt: DateTime.fromEpochSeconds(1791500000),
      },
    ])
  })

  test.each([
    [401, "auth-expired"],
    [403, "unsupported-plan"],
    [429, "rate-limited"],
    [500, "unreachable"],
  ] as const)("maps status %s to %s without echoing private bodies", async (status, reason) => {
    const err = await failure({ status, body: { token: "REDACTED-private-token" } })

    expect(err.reason).toBe(reason)
    expect(JSON.stringify(err)).not.toContain("REDACTED-private-token")
  })

  test.each([
    ["90", 90],
    ["Sat, 03 Oct 2026 04:02:00 GMT", 120],
    ["Sat, 03 Oct 2026 03:00:00 GMT", 0],
    ["garbage", undefined],
    ["-1", undefined],
    [undefined, undefined],
  ] as const)("honours Retry-After %s on 429", async (header, expected) => {
    const err = await failure({
      status: 429,
      ...(header !== undefined && { headers: { "retry-after": header } }),
    })

    expect(err.retryAfter === undefined ? undefined : Duration.toSeconds(err.retryAfter)).toBe(
      expected,
    )
  })

  test("clamps over-limit utilization >100 to 1", async () => {
    const { result } = run(read, [
      {
        body: {
          rate_limit: {
            primary_window: {
              used_percent: 125,
              limit_window_seconds: 18000,
            },
          },
        },
      },
    ])

    const snapshot = await result

    expect(snapshot.windows[0]?.usedRatio).toBe(1)
  })

  test("parses additional_rate_limits with scoped windows", async () => {
    const { result } = run(read, [
      {
        body: {
          rate_limit: {
            primary_window: {
              used_percent: 15,
              limit_window_seconds: 18000,
            },
          },
          additional_rate_limits: [
            {
              metered_feature: "codex-spark",
              rate_limit: {
                primary_window: {
                  used_percent: 40,
                  limit_window_seconds: 18000,
                  reset_at: 1791000000,
                },
              },
            },
          ],
        },
      },
    ])

    const snapshot = await result

    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.15,
      },
      {
        span: "5h",
        usedRatio: 0.4,
        scope: "codex-spark",
        resetsAt: DateTime.fromEpochSeconds(1791000000),
      },
    ])
  })

  test("rejects malformed response with shape-changed", async () => {
    const err = await failure({ body: changed })

    expect(err.reason).toBe("shape-changed")
    expect(JSON.stringify(err)).not.toContain("REDACTED-invalid-percent")
  })

  test.each([{ body: {} }, { body: { rate_limit: null } }, { body: { rate_limit: {} } }])(
    "reports unsupported-plan when no windows are present",
    async (body) => {
      const err = await failure({ body: body.body })

      expect(err.reason).toBe("unsupported-plan")
    },
  )
})
