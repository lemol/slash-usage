import { describe, expect, test } from "bun:test"
import { ConfigProvider, Duration, Effect, type FileSystem, Path, Redacted, Schema } from "effect"
import { Base64Url } from "effect/encoding"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import {
  AntigravityUsage,
  discoverAntigravity,
  readAntigravity,
  resolveAntigravity,
} from "./antigravity.ts"
import { fakeFiles, fakeHttp, fakeSecurity } from "./testing.ts"
import usage152 from "./testing/antigravity-usage-1.5.2.json"
import usage from "./testing/antigravity-usage.json"

const start = "2026-10-04T02:00:00Z"

const jwt = (sub: string, email = "test@example.com"): string =>
  `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify({ sub, email }))}.sig`

type Env =
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner
  | Path.Path
  | FileSystem.FileSystem
const run = <A, E>(
  body: Effect.Effect<A, E, Env>,
  options: {
    readonly http?: ReturnType<typeof fakeHttp>
    readonly proc?: ReturnType<typeof fakeSecurity>
    readonly files?: ReturnType<typeof fakeFiles>
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide((options.http ?? fakeHttp([])).layer),
    Effect.provide((options.proc ?? fakeSecurity("", 1)).layer),
    Effect.provide((options.files ?? fakeFiles({})).layer),
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: "/home/fake" }))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

describe("Antigravity discovery", () => {
  const sub = "google-user-123"
  const tokenFile = { id_token: jwt(sub, "user@gmail.com") }

  test("reads antigravity-oauth-token and resolves identity", async () => {
    const files = fakeFiles({
      "/home/fake/.gemini/antigravity-cli/antigravity-oauth-token": JSON.stringify(tokenFile),
    })

    const discovery = await run(discoverAntigravity(), { files })

    expect(discovery.source).toEqual({ _tag: "antigravity", geminiDir: "/home/fake/.gemini" })
    expect(discovery.sub).toBe(sub)
    expect(discovery.email).toBe("user@gmail.com")
    expect(resolveAntigravity(discovery).id).toBe("google-antigravity:google-user-123")
  })
  test("falls back to oauth_creds.json when antigravity-oauth-token is absent", async () => {
    const creds = { access_token: "cred-tok", id_token: jwt("cred-sub", "cred@gmail.com") }
    const files = fakeFiles({ "/home/fake/.gemini/oauth_creds.json": JSON.stringify(creds) })
    const discovery = await run(discoverAntigravity(), { files })

    expect(discovery.sub).toBe("cred-sub")
    expect(discovery.fallbackToken ? Redacted.value(discovery.fallbackToken) : undefined).toBe(
      "cred-tok",
    )
  })
  test("absent everywhere fails with no-credential", async () => {
    const res = await run(Effect.result(discoverAntigravity()), { files: fakeFiles({}) })

    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
  test("an installed agy without a login file falls back to the gemini directory", async () => {
    const files = fakeFiles({ "/home/fake/.gemini/antigravity-cli/settings.json": "{}" })
    const discovery = await run(discoverAntigravity(), { files })

    expect(discovery.sub).toBeUndefined()
    expect(discovery.fallbackToken).toBeUndefined()
    expect(resolveAntigravity(discovery)).toEqual({
      id: "google-antigravity:/home/fake/.gemini",
      sources: [{ _tag: "antigravity", geminiDir: "/home/fake/.gemini" }],
    })
  })
})

describe("Antigravity CLI execution", () => {
  const sub = "google-user-123"
  const files = fakeFiles({
    "/home/fake/.gemini/antigravity-cli/antigravity-oauth-token": JSON.stringify({
      id_token: jwt(sub),
    }),
  })

  test("spawns agy /usage and maps windows with inverted usedRatio", async () => {
    const proc = fakeSecurity(JSON.stringify(usage))
    const snapshot = await run(readAntigravity(), { proc, files })

    expect(snapshot.account.id).toBe("google-antigravity:google-user-123")
    expect(snapshot.via).toBe("cli")
    expect(snapshot.windows).toHaveLength(4)
    expect(snapshot.windows[0]).toMatchObject({ span: "week", scope: "Gemini Models" })
    expect(snapshot.windows[0]?.usedRatio).toBeCloseTo(1 - 0.9482234120368958, 5)
    expect(snapshot.windows[1]).toMatchObject({ span: "5h", scope: "Gemini Models" })
    expect(snapshot.windows[1]?.usedRatio).toBeCloseTo(1 - 0.9876626133918762, 5)
    expect(proc.commands[0]).toMatchObject({
      command: "agy",
      args: ["-p", "/usage", "--output-format", "json"],
    })
  })
})

describe("Antigravity CLI without a login file (agy 1.5.2)", () => {
  const files = fakeFiles({ "/home/fake/.gemini/antigravity-cli/settings.json": "{}" })

  test("reads every enabled bucket and skips a disabled one", async () => {
    const proc = fakeSecurity(JSON.stringify(usage152))
    const snapshot = await run(readAntigravity(), { proc, files })

    expect(snapshot.account.id).toBe("google-antigravity:/home/fake/.gemini")
    expect(snapshot.via).toBe("cli")
    expect(snapshot.windows.map((window) => [window.span, window.scope])).toEqual([
      ["week", "Gemini Models"],
      ["5h", "Gemini Models"],
      ["week", "Claude and GPT models"],
      ["week", "Gemini 4 Argon"],
    ])
    expect(snapshot.windows[2]?.usedRatio).toBe(1)
    expect(snapshot.windows[3]?.usedRatio).toBeCloseTo(1 - 0.782751202583313, 5)
  })
  test("a failing CLI with no token to fall back on surfaces its failure", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const res = await run(Effect.result(readAntigravity()), { proc, files })

    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "auth-expired" } })
  })
})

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

describe("Antigravity endpoint fallback", () => {
  const creds = { access_token: "cred-tok", id_token: jwt("cred-sub") }
  const files = fakeFiles({ "/home/fake/.gemini/oauth_creds.json": JSON.stringify(creds) })
  const quotaResponse = {
    buckets: [
      {
        modelId: "gemini-1.5-pro",
        remainingFraction: 0.8,
        resetTime: "2026-10-04T07:00:00Z",
      },
    ],
  }

  test("falls back to retrieveUserQuota when CLI fails", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([{ body: quotaResponse }])
    const snapshot = await run(readAntigravity(), { proc, files, http })

    expect(snapshot.via).toBe("endpoint")
    expect(snapshot.account.id).toBe("google-antigravity:cred-sub")
    expect(snapshot.windows).toHaveLength(1)
    expect(snapshot.windows[0]).toMatchObject({ span: "5h", scope: "gemini-1.5-pro" })
    expect(snapshot.windows[0]?.usedRatio).toBeCloseTo(0.2, 5)
    expect(http.requests[0]?.headers.authorization).toBe("Bearer cred-tok")
  })
  test("endpoint 401 maps to auth-expired", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([{ status: 401, body: { error: "unauthenticated" } }])
    const res = await run(Effect.result(readAntigravity()), { proc, files, http })

    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "auth-expired" } })
  })
  test("endpoint 403 maps to unsupported-plan", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([{ status: 403 }])
    const res = await run(Effect.result(readAntigravity()), { proc, files, http })

    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
  })
  test.each([
    ["120", Duration.seconds(120)],
    ["Sat, 04 Oct 2026 02:01:00 GMT", Duration.seconds(60)],
    [undefined, undefined],
  ] as const)("endpoint 429 Retry-After %s", async (header, retryAfter) => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([
      {
        status: 429,
        ...(header !== undefined && { headers: { "retry-after": header } }),
      },
    ])

    const res = await run(Effect.result(readAntigravity()), { proc, files, http })

    expect(res._tag).toBe("Failure")

    if (res._tag !== "Failure") return

    expect(res.failure.reason).toBe("rate-limited")
    expect(res.failure.retryAfter).toEqual(retryAfter)
  })
  test.each([{ buckets: [] }, {}] as const)(
    "empty endpoint quota is unsupported-plan",
    async (body) => {
      const proc = fakeSecurity("authentication failed", 1)
      const http = fakeHttp([{ body }])
      const res = await run(Effect.result(readAntigravity()), { proc, files, http })

      expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
    },
  )
})
