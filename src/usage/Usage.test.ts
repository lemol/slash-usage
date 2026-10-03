import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, DateTime, Duration, Effect, FileSystem, Layer, Path } from "effect"
import { TestClock } from "effect/testing"
import { Cache, type ReadOptions } from "../cache/index.ts"
import { fakeProcesses } from "../cache/testing.ts"
import { resolveConfig } from "../config/index.ts"
import {
  type Account,
  makeAccountId,
  ReadError,
  type Reading,
  type Snapshot,
} from "../domain/index.ts"
import { Anthropic } from "../sources/anthropic.ts"
import { OpenAI } from "../sources/openai.ts"
import stored from "../sources/testing/claude-credentials.json"
import max from "../sources/testing/claude-max.json"
import profile from "../sources/testing/claude-profile.json"
import weeklyOnly from "../sources/testing/codex-app-server-weekly-only.json"
import codexCredentials from "../sources/testing/codex-credentials.json"
import piAuth from "../sources/testing/pi-auth.json"
import { fakeAppServer, fakeHttp, fakeKeychain } from "../sources/testing.ts"
import { fromClaudeStatusline } from "./passive.ts"
import statusline from "./testing/claude-statusline.json"
import { testLayer, type UsageFakes } from "./testing.ts"
import { applyConfig, Usage } from "./Usage.ts"

const start = "2026-10-03T04:00:00Z"

const claudeAccount: Account = {
  id: makeAccountId("anthropic", "org-1"),
  plan: "max_5x",
  sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
}

const enterpriseAccount: Account = {
  id: makeAccountId("anthropic", "org-ent"),
  plan: "enterprise",
  sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
}

const snapshotAt = (account: Account, observedAt: DateTime.Utc, usedRatio: number): Snapshot => ({
  _tag: "Snapshot",
  account,
  windows: [{ span: "5h", usedRatio }],
  observedAt,
  via: "endpoint",
  stale: false,
})

/** Reads that count calls and observe the account at the current time. */
const counter = (usedRatio = 0.5, account: Account = claudeAccount) => {
  const calls = { count: 0 }
  const read = () =>
    Effect.gen(function* () {
      calls.count++
      return snapshotAt(account, yield* DateTime.now, usedRatio)
    })
  return { calls, read }
}

const failing = (error: ReadError) => {
  const calls = { count: 0 }
  const read = () =>
    Effect.suspend(() => {
      calls.count++
      return Effect.fail(error)
    })
  return { calls, read }
}

const unsupportedPlan = () =>
  new ReadError({ reason: "unsupported-plan", detail: "Claude usage reported no quota windows" })

const run = <A, E>(
  body: Effect.Effect<A, E, Usage | Cache | FileSystem.FileSystem | Path.Path>,
  fakes: UsageFakes,
) =>
  Effect.gen(function* () {
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
    const cache = Cache.layer({
      directory,
      lock: { timeout: "100 millis", retryEvery: "5 millis" },
    }).pipe(Layer.provide(fakeProcesses(100)))
    yield* TestClock.setTime(Date.parse(start))
    return yield* body.pipe(Effect.provide(testLayer(fakes)), Effect.provide(cache))
  }).pipe(
    Effect.provide(TestClock.layer()),
    Effect.provide(BunServices.layer),
    Effect.scoped,
    Effect.runPromise,
  )

const all = (options?: ReadOptions) =>
  Effect.gen(function* () {
    return yield* (yield* Usage).all(options)
  })

const snapshot = (account: Account, options?: ReadOptions) =>
  Effect.gen(function* () {
    return yield* (yield* Usage).snapshot(account, options)
  })

const observe = (snapshot: Snapshot) =>
  Effect.gen(function* () {
    yield* (yield* Usage).observe(snapshot)
  })

const used = (reading: Reading) =>
  reading._tag === "Snapshot" ? reading.windows[0]?.usedRatio : reading.reason

describe("read path", () => {
  test("all discovers every account and caches it", () =>
    run(
      Effect.gen(function* () {
        const [only] = yield* all()
        expect(only).toMatchObject({ _tag: "Snapshot", stale: false })
        yield* all()
      }),
      {
        accounts: [claudeAccount],
        read: (() => {
          let calls = 0
          return () =>
            Effect.gen(function* () {
              calls++
              expect(calls).toBe(1)
              return snapshotAt(claudeAccount, yield* DateTime.now, 0.5)
            })
        })(),
      },
    ))

  test("a stale failure gives the last snapshot with its original time", () =>
    run(
      Effect.gen(function* () {
        yield* snapshot(claudeAccount)
        yield* TestClock.adjust("10 minutes")
        const reading = yield* snapshot(claudeAccount)
        expect(reading).toMatchObject({ _tag: "Snapshot", stale: true })
        expect(used(reading)).toBe(0.3)
        expect(reading._tag === "Snapshot" && DateTime.formatIso(reading.observedAt)).toBe(
          "2026-10-03T04:00:00.000Z",
        )
      }),
      {
        accounts: [claudeAccount],
        read: (() => {
          let calls = 0
          return () => {
            calls++
            return calls === 1
              ? Effect.succeed(snapshotAt(claudeAccount, DateTime.makeUnsafe(start), 0.3))
              : Effect.fail(new ReadError({ reason: "unreachable", detail: "ECONNREFUSED" }))
          }
        })(),
      },
    ))

  test("with nothing cached a failure is Unknown with the fetch reason", () =>
    run(
      Effect.gen(function* () {
        const reading = yield* snapshot(claudeAccount)
        expect(reading).toEqual({
          _tag: "Unknown",
          account: claudeAccount,
          reason: "auth-expired",
          detail: "token expired",
        })
      }),
      {
        accounts: [claudeAccount],
        read: () =>
          failing(new ReadError({ reason: "auth-expired", detail: "token expired" })).read(),
      },
    ))

  test("refresh fetches a fresh snapshot anyway", () =>
    run(
      Effect.gen(function* () {
        yield* snapshot(claudeAccount)
        const reading = yield* snapshot(claudeAccount, { refresh: true })
        expect(used(reading)).toBe(0.2)
      }),
      {
        accounts: [claudeAccount],
        read: (() => {
          let calls = 0
          return () => {
            calls++
            return Effect.succeed(
              snapshotAt(claudeAccount, DateTime.makeUnsafe(start), calls === 1 ? 0.1 : 0.2),
            )
          }
        })(),
      },
    ))
})

describe("observe", () => {
  test("keeps a newer passive snapshot, ignores an older one", () => {
    const { calls, read } = counter(0.1)
    return run(
      Effect.gen(function* () {
        yield* snapshot(claudeAccount)
        yield* TestClock.adjust("1 minute")
        const now = yield* DateTime.now
        yield* observe({ ...snapshotAt(claudeAccount, now, 0.4), via: "passive" })
        const fresh = yield* snapshot(claudeAccount)
        expect(calls.count).toBe(1)
        expect(fresh).toMatchObject({ via: "passive", stale: false })
        expect(used(fresh)).toBe(0.4)
        yield* observe(snapshotAt(claudeAccount, DateTime.makeUnsafe("2026-10-03T03:00:00Z"), 0.9))
        expect(used(yield* snapshot(claudeAccount))).toBe(0.4)
      }),
      { accounts: [claudeAccount], read },
    )
  })

  test("an enterprise account with no endpoint windows lives on passive snapshots", () =>
    run(
      Effect.gen(function* () {
        expect(yield* snapshot(enterpriseAccount)).toMatchObject({
          _tag: "Unknown",
          reason: "unsupported-plan",
        })
        yield* TestClock.adjust("1 minute")
        const passive = yield* fromClaudeStatusline(statusline, enterpriseAccount)
        yield* observe(passive)
        const fresh = yield* snapshot(enterpriseAccount)
        expect(fresh).toMatchObject({ _tag: "Snapshot", via: "passive", stale: false })
        expect(used(fresh)).toBe(0.375)
        yield* TestClock.adjust(Duration.minutes(10))
        const stale = yield* snapshot(enterpriseAccount)
        expect(stale).toMatchObject({ _tag: "Snapshot", via: "passive", stale: true })
      }),
      {
        accounts: [enterpriseAccount],
        read: () => failing(unsupportedPlan()).read(),
      },
    ))
})

describe("config", () => {
  test("applyConfig names accounts and hides them", () => {
    const other: Account = {
      id: makeAccountId("openai", "acct-1"),
      sources: [{ _tag: "codex", home: "/home/fake/.codex" }],
    }
    const config = resolveConfig({
      accounts: {
        "anthropic:org-1": { name: "work", hidden: true },
        "openai:acct-1": { name: "personal" },
      },
    })
    expect(applyConfig([claudeAccount, other], config)).toEqual([{ ...other, name: "personal" }])
  })

  test("all applies names and hides, snapshot still reads a hidden account", () =>
    run(
      Effect.gen(function* () {
        const readings = yield* all()
        expect(readings).toHaveLength(0)
        const reading = yield* snapshot(claudeAccount)
        expect(reading).toMatchObject({ _tag: "Snapshot", stale: false })
      }),
      {
        accounts: [claudeAccount],
        read: counter().read,
        config: resolveConfig({ accounts: { "anthropic:org-1": { hidden: true } } }),
      },
    ))
})

describe("live wiring", () => {
  test("a pi openai-codex login and Codex CLI on one account read as one row", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped()
      const cache = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(`${home}/.codex`, { recursive: true })
      yield* fs.writeFileString(`${home}/.codex/auth.json`, JSON.stringify(codexCredentials))
      yield* fs.makeDirectory(`${home}/extra-pi`, { recursive: true })
      yield* fs.writeFileString(`${home}/extra-pi/auth.json`, JSON.stringify(piAuth))
      yield* fs.writeFileString(
        `${home}/slash-usage.json`,
        JSON.stringify({ sources: { pi: [{ agentDir: `${home}/extra-pi` }] } }),
      )
      const spawner = fakeAppServer({ rateLimitsResponses: [weeklyOnly] })
      const usage = Usage.layer({ configPath: `${home}/slash-usage.json` }).pipe(
        Layer.provide(Cache.layer({ directory: cache })),
        Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(OpenAI.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(fakeKeychain().layer),
        Layer.provide(spawner.layer),
        Layer.provide(fakeProcesses(100)),
        Layer.provide(Path.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        Layer.provide(BunServices.layer),
      )
      const readings = yield* Usage.pipe(
        Effect.flatMap((service) => service.all({ refresh: true })),
        Effect.provide(usage),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
      )
      expect(readings).toHaveLength(1)
      const [reading] = readings
      expect(reading?._tag).toBe("Snapshot")
      if (reading?._tag !== "Snapshot") return
      expect(reading.account.id).toBe("openai:account-placeholder")
      expect(reading.account.sources).toEqual([
        { _tag: "codex", home: `${home}/.codex` },
        { _tag: "pi", agentDir: `${home}/extra-pi` },
      ])
      expect(reading).toMatchObject({ via: "cli", stale: false })
      expect(reading.windows).toEqual([
        { span: "week", usedRatio: 0.4, resetsAt: DateTime.makeUnsafe("2026-10-08T22:53:20.000Z") },
      ])
    }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

  test("a Claude Max login reads the endpoint through the service", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped()
      const cache = yield* fs.makeTempDirectoryScoped()
      const keychain = fakeKeychain(JSON.stringify(stored))
      const http = fakeHttp([{ body: profile }, { body: max }])
      const usage = Usage.layer().pipe(
        Layer.provide(Cache.layer({ directory: cache })),
        Layer.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
        Layer.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
        Layer.provide(keychain.layer),
        Layer.provide(fakeProcesses(100)),
        Layer.provide(Path.layer),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        Layer.provide(BunServices.layer),
      )
      const readings = yield* Usage.pipe(
        Effect.flatMap((service) => service.all({ refresh: true })),
        Effect.provide(usage),
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
      )
      expect(http.requests).toHaveLength(2)
      // Discovery reads the Keychain once, and the fetch re-discovers the credential.
      expect(keychain.calls.count).toBe(2)
      expect(readings).toHaveLength(1)
      const [reading] = readings
      expect(reading).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
      if (reading?._tag !== "Snapshot") return
      expect(reading.account).toEqual({
        id: "anthropic:organization-placeholder",
        plan: "max_5x",
        sources: [{ _tag: "claude-code", configDir: `${home}/.claude` }],
      })
      expect(reading.windows).toHaveLength(4)
    }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
})
