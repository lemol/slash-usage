import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Path, Schema } from "effect"
import { Base64Url } from "effect/encoding"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import {
  CursorKeychain,
  CursorSandUsage,
  CursorUsageSummary,
  defaultCursorUserDir,
  discoverCursor,
  resolveCursor,
} from "./cursor.ts"
import sand from "./testing/cursor-sand-usage.json"
import summary from "./testing/cursor-usage-summary.json"
import { fakeCursorKeychain, fakeHttp, fakeSecurity } from "./testing.ts"

const start = "2026-10-03T04:00:00Z"
const jwt = (sub: string): string =>
  `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(`{"sub":"${sub}"}`)}.sig`
type Env = HttpClient.HttpClient | CursorKeychain | ChildProcessSpawner.ChildProcessSpawner | Path.Path
const run = <A, E>(body: Effect.Effect<A, E, Env>, options: {
  readonly http?: ReturnType<typeof fakeHttp>
  readonly keychain?: ReturnType<typeof fakeCursorKeychain>
  readonly sqlite?: ReturnType<typeof fakeSecurity>
  readonly env?: Record<string, string>
} = {}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))
    return yield* body
  }).pipe(
    Effect.provide((options.http ?? fakeHttp([])).layer),
    Effect.provide((options.keychain ?? fakeCursorKeychain()).layer),
    Effect.provide((options.sqlite ?? fakeSecurity("", 1)).layer),
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" }))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

describe("Cursor discovery", () => {
  const sub = "auth0|user1"
  test("editor session and CLI token merge to one account", async () => {
    const out = await run(Effect.gen(function* () {
      const d = yield* discoverCursor({ userDir: "/u" })
      if (d.editor === undefined || d.cli === undefined) throw new Error("both legs expected")
      return [d.source, (yield* resolveCursor(d.editor, d.source)).id, (yield* resolveCursor(d.cli, d.source)).id] as const
    }), { sqlite: fakeSecurity(JSON.stringify(jwt(sub))), keychain: fakeCursorKeychain(jwt(sub)) })
    expect(out[0]).toEqual({ _tag: "cursor", userDir: "/u" })
    expect(out.slice(1)).toEqual(["cursor:auth0|user1", "cursor:auth0|user1"])
  })
  test("queries state.vscdb read-only, never the refresh token", async () => {
    const sqlite = fakeSecurity(JSON.stringify(jwt(sub)))
    await run(discoverCursor({ userDir: "/u" }), { sqlite })
    expect(sqlite.commands).toHaveLength(1)
    expect(sqlite.commands[0]).toMatchObject({ command: "sqlite3",
      args: ["file:/u/globalStorage/state.vscdb?mode=ro", "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken';"],
      options: { stderr: "ignore" } })
    expect(JSON.stringify(sqlite.commands)).not.toContain("refreshToken")
  })
  test("defaults userDir per platform", () => {
    expect(defaultCursorUserDir("/h", "darwin")).toBe("/h/Library/Application Support/Cursor/User")
    expect(defaultCursorUserDir("/h", "linux")).toBe("/h/.config/Cursor/User")
    expect(defaultCursorUserDir("/h", "win32")).toBe("/h/AppData/Roaming/Cursor/User")
  })
  test("legs fall back; absent everywhere is no-credential", async () => {
    const cliOnly = await run(discoverCursor({ userDir: "/u" }),
      { sqlite: fakeSecurity("", 1), keychain: fakeCursorKeychain(jwt(sub)) })
    expect(cliOnly.editor).toBeUndefined()
    expect(cliOnly.cli?.sub).toBe(sub)
    const none = await run(Effect.result(discoverCursor({ userDir: "/u" })),
      { sqlite: fakeSecurity("", 1), keychain: fakeCursorKeychain() })
    expect(none).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
  test("a malformed editor value skips its leg", async () => {
    const d = await run(discoverCursor({ userDir: "/u" }),
      { sqlite: fakeSecurity("not json"), keychain: fakeCursorKeychain(jwt(sub)) })
    expect(d.editor).toBeUndefined()
    expect(d.cli?.sub).toBe(sub)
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
