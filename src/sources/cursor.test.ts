import { describe, expect, test } from "bun:test"
import { ConfigProvider, DateTime, Duration, Effect, Path, Schema } from "effect"
import { Base64Url } from "effect/encoding"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import {
  type CursorKeychain,
  CursorSandUsage,
  CursorUsageSummary,
  defaultCursorUserDir,
  discoverCursor,
  readCursor,
  resolveCursor,
} from "./cursor.ts"
import { fakeCursorKeychain, fakeHttp, fakeSecurity } from "./testing.ts"
import sand from "./testing/cursor-sand-usage.json"
import summary from "./testing/cursor-usage-summary.json"

const start = "2026-10-03T04:00:00Z"

const jwt = (sub: string): string =>
  `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(`{"sub":"${sub}"}`)}.sig`

type Env =
  | HttpClient.HttpClient
  | CursorKeychain
  | ChildProcessSpawner.ChildProcessSpawner
  | Path.Path
const run = <A, E>(
  body: Effect.Effect<A, E, Env>,
  options: {
    readonly http?: ReturnType<typeof fakeHttp>
    readonly keychain?: ReturnType<typeof fakeCursorKeychain>
    readonly sqlite?: ReturnType<typeof fakeSecurity>
    readonly env?: Record<string, string>
  } = {},
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide((options.http ?? fakeHttp([])).layer),
    Effect.provide((options.keychain ?? fakeCursorKeychain()).layer),
    Effect.provide((options.sqlite ?? fakeSecurity("", 1)).layer),
    Effect.provide(Path.layer),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

describe("Cursor discovery", () => {
  const sub = "auth0|user1"

  test("editor session and CLI token merge to one account", async () => {
    const out = await run(
      Effect.gen(function* () {
        const d = yield* discoverCursor({ userDir: "/u" })

        if (d.editor === undefined || d.cli === undefined) throw new Error("both legs expected")

        return [
          d.source,
          (yield* resolveCursor(d.editor, d.source)).id,
          (yield* resolveCursor(d.cli, d.source)).id,
        ] as const
      }),
      { sqlite: fakeSecurity(JSON.stringify(jwt(sub))), keychain: fakeCursorKeychain(jwt(sub)) },
    )

    expect(out[0]).toEqual({ _tag: "cursor", userDir: "/u" })
    expect(out.slice(1)).toEqual(["cursor:auth0|user1", "cursor:auth0|user1"])
  })
  test("queries state.vscdb read-only, never the refresh token", async () => {
    const sqlite = fakeSecurity(JSON.stringify(jwt(sub)))

    await run(discoverCursor({ userDir: "/u" }), { sqlite })
    expect(sqlite.commands).toHaveLength(1)
    expect(sqlite.commands[0]).toMatchObject({
      command: "sqlite3",
      args: [
        "file:/u/globalStorage/state.vscdb?mode=ro",
        "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken';",
      ],
      options: { stderr: "ignore" },
    })
    expect(JSON.stringify(sqlite.commands)).not.toContain("refreshToken")
  })
  test("defaults userDir per platform", () => {
    expect(defaultCursorUserDir("/h", "darwin")).toBe("/h/Library/Application Support/Cursor/User")
    expect(defaultCursorUserDir("/h", "linux")).toBe("/h/.config/Cursor/User")
    expect(defaultCursorUserDir("/h", "win32")).toBe("/h/AppData/Roaming/Cursor/User")
  })
  test("legs fall back; absent everywhere is no-credential", async () => {
    const cliOnly = await run(discoverCursor({ userDir: "/u" }), {
      sqlite: fakeSecurity("", 1),
      keychain: fakeCursorKeychain(jwt(sub)),
    })

    expect(cliOnly.editor).toBeUndefined()
    expect(cliOnly.cli?.sub).toBe(sub)
    const none = await run(Effect.result(discoverCursor({ userDir: "/u" })), {
      sqlite: fakeSecurity("", 1),
      keychain: fakeCursorKeychain(),
    })

    expect(none).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
  test("a malformed editor value skips its leg", async () => {
    const d = await run(discoverCursor({ userDir: "/u" }), {
      sqlite: fakeSecurity("not json"),
      keychain: fakeCursorKeychain(jwt(sub)),
    })

    expect(d.editor).toBeUndefined()
    expect(d.cli?.sub).toBe(sub)
  })
  test("accepts a raw unquoted JWT editor value", async () => {
    const d = await run(discoverCursor({ userDir: "/u" }), {
      sqlite: fakeSecurity(jwt(sub)),
      keychain: fakeCursorKeychain(),
    })

    expect(d.editor?.sub).toBe(sub)
    expect(d.cli).toBeUndefined()
  })
})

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

describe("Cursor endpoint", () => {
  const sub = "auth0|user1"
  const token = jwt(sub)
  const cookie = `WorkosCursorSessionToken=user1%3A%3A${token}`
  const reset = DateTime.makeUnsafe("2026-02-16T01:12:56.000Z")

  test("reads monthly pools with the cycle-end reset", async () => {
    const http = fakeHttp([{ body: summary }, { body: sand }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
      keychain: fakeCursorKeychain(token),
    })

    expect(snapshot.account).toEqual({
      id: "cursor:auth0|user1",
      plan: "pro",
      sources: [{ _tag: "cursor", userDir: "/u" }],
    })
    expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
    expect(snapshot.windows).toEqual([
      { span: "month", scope: "cursor-models", usedRatio: 1, resetsAt: reset },
      { span: "month", scope: "other-models", usedRatio: 1, resetsAt: reset },
      { span: "week", scope: "grok-bot", usedRatio: 0 },
    ])
    expect(http.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "https://cursor.com/api/usage-summary"],
      ["POST", "https://cursor.com/api/dashboard/get-sand-usage-status"],
    ])
    expect(http.requests[0]?.headers.cookie).toBe(cookie)
    expect(http.requests[0]?.headers.origin).toBe("https://cursor.com")
  })
  test("maps enabled on-demand to a dollar-cap window", async () => {
    const body = {
      ...summary,
      individualUsage: {
        plan: summary.individualUsage.plan,
        onDemand: { enabled: true, used: 500, limit: 2000, remaining: 1500 },
      },
    }

    const http = fakeHttp([{ body }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(snapshot.windows).toContainEqual({
      span: "month",
      scope: "on-demand",
      usedRatio: 0.25,
      resetsAt: reset,
    })
  })
  test("an unparseable cycle end and zeroed on-demand degrade gracefully", async () => {
    const body = {
      ...summary,
      billingCycleEnd: "not-a-date",
      individualUsage: {
        ...summary.individualUsage,
        onDemand: { enabled: true, used: 1, limit: 0, remaining: -1 },
      },
    }

    const http = fakeHttp([{ body }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(snapshot.windows).toHaveLength(2)
    expect(snapshot.windows.every((w) => w.resetsAt === undefined && w.scope !== "on-demand")).toBe(
      true,
    )
  })
  test("a failed Grok lane never fails the monthly bars", async () => {
    const http = fakeHttp([{ body: summary }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(snapshot.windows).toHaveLength(2)
    expect(snapshot.windows.every((w) => w.span === "month")).toBe(true)
  })
  test("an expired editor token falls back to the CLI token", async () => {
    const cli = jwt("auth0|user2")
    const http = fakeHttp([
      { status: 401, body: { error: "not_authenticated" } },
      { body: summary },
      { body: sand },
    ])

    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
      keychain: fakeCursorKeychain(cli),
    })

    expect(snapshot.account.id).toBe("cursor:auth0|user2")
    expect(http.requests[1]?.headers.cookie).toBe(`WorkosCursorSessionToken=user2%3A%3A${cli}`)
    expect(snapshot.windows).toHaveLength(3)
  })
  test("a summary with no pools is unsupported-plan", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })), {
      http: fakeHttp([{ body: { ...summary, individualUsage: {}, teamUsage: {} } }]),
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
  })
  test("a moved shape fails closed without secrets", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })), {
      http: fakeHttp([
        { body: { ...summary, individualUsage: { plan: { autoPercentUsed: "lots" } } } },
      ]),
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(result)).not.toContain(token)
  })
  test("a 429 preserves retry-after for the shared back-off", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })), {
      http: fakeHttp([{ status: 429, headers: { "retry-after": "30" } }]),
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "rate-limited", retryAfter: Duration.seconds(30) },
    })
  })
  test("falls back to an unscoped month window from totalPercentUsed", async () => {
    const body = {
      ...summary,
      individualUsage: {
        plan: { totalPercentUsed: 42 },
        onDemand: summary.individualUsage.onDemand,
      },
    }

    const http = fakeHttp([{ body }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(snapshot.windows).toEqual([{ span: "month", usedRatio: 0.42, resetsAt: reset }])
  })
  test("a forbidden summary is unsupported-plan", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })), {
      http: fakeHttp([{ status: 403 }]),
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
  })
  test("an IMF retry-after becomes the back-off delay", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })), {
      http: fakeHttp([
        { status: 429, headers: { "retry-after": "Sat, 03 Oct 2026 04:01:00 GMT" } },
      ]),
      sqlite: fakeSecurity(JSON.stringify(token)),
    })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "rate-limited", retryAfter: Duration.seconds(60) },
    })
  })
  test("two valid tokens read as the editor account", async () => {
    const cli = jwt("auth0|user2")
    const http = fakeHttp([{ body: summary }, { body: sand }])
    const snapshot = await run(readCursor({ userDir: "/u" }), {
      http,
      sqlite: fakeSecurity(JSON.stringify(token)),
      keychain: fakeCursorKeychain(cli),
    })

    expect(snapshot.account.id).toBe("cursor:auth0|user1")
    expect(http.requests).toHaveLength(2)
    expect(http.requests[0]?.headers.cookie).toBe(cookie)
  })
})
