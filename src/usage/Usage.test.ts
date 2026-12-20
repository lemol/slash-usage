import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import {
  ConfigProvider,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Sink,
  Stream,
} from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { ChildProcessSpawner } from "effect/process"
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
import { Muse } from "../sources/muse.ts"
import { OpenAI } from "../sources/openai.ts"
import {
  fakeAppServer,
  fakeCursorKeychain,
  fakeHttp,
  fakeKeychain,
  fakeMuseKeychain,
} from "../sources/testing.ts"
import stored from "../sources/testing/claude-credentials.json"
import enterprise from "../sources/testing/claude-enterprise.json"
import max from "../sources/testing/claude-max.json"
import profile from "../sources/testing/claude-profile.json"
import weeklyOnly from "../sources/testing/codex-app-server-weekly-only.json"
import codexCredentials from "../sources/testing/codex-credentials.json"
import museKey from "../sources/testing/muse-key.json"
import openaiUsage from "../sources/testing/openai-usage.json"
import piAuth from "../sources/testing/pi-auth.json"
import { fromClaudeStatusline } from "./passive.ts"
import { testLayer, type UsageFakes } from "./testing.ts"
import statusline from "./testing/claude-statusline.json"
import { applyConfig, fallbackAccountId, Usage } from "./Usage.ts"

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

const sources = () =>
  Effect.gen(function* () {
    return yield* (yield* Usage).sources()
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

  test("a stale cache with a succeeding fetch returns the fresh snapshot", () =>
    run(
      Effect.gen(function* () {
        yield* snapshot(claudeAccount)
        yield* TestClock.adjust("10 minutes")
        const reading = yield* snapshot(claudeAccount)

        expect(reading).toMatchObject({ _tag: "Snapshot", stale: false })
        expect(used(reading)).toBe(0.7)
        expect(reading._tag === "Snapshot" && DateTime.formatIso(reading.observedAt)).toBe(
          "2026-10-03T04:10:00.000Z",
        )
      }),
      {
        accounts: [claudeAccount],
        read: (() => {
          let calls = 0

          return () => {
            calls++

            return Effect.succeed(
              snapshotAt(
                claudeAccount,
                DateTime.makeUnsafe(calls === 1 ? start : "2026-10-03T04:10:00Z"),
                calls === 1 ? 0.3 : 0.7,
              ),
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

describe("sources", () => {
  const codexAccount: Account = {
    id: makeAccountId("openai", "acct-1"),
    plan: "pro",
    sources: [{ _tag: "codex", home: "/home/fake/.codex" }],
  }

  test("reports one diagnosis per source location", () =>
    run(
      Effect.gen(function* () {
        const diagnoses = yield* sources()

        expect(diagnoses).toHaveLength(2)
        const [first, second] = diagnoses

        expect(first?.source).toEqual({ _tag: "claude-code", configDir: "/home/fake/.claude" })
        expect(first?.accounts).toEqual([claudeAccount])
        expect(first?.failures).toEqual([])
        expect(second?.source).toEqual({ _tag: "codex", home: "/home/fake/.codex" })
        expect(second?.accounts).toEqual([codexAccount])
      }),
      { accounts: [claudeAccount, codexAccount], read: counter().read },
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
  /** A live `Usage` over a temp HOME with the given files, Keychain and HTTP. */
  const live = (options: {
    readonly files?: (home: string) => Record<string, string>
    readonly keychain?: string
    readonly anthropic: Layer.Layer<HttpClient.HttpClient>
    readonly openai: Layer.Layer<HttpClient.HttpClient>
    readonly muse?: Layer.Layer<HttpClient.HttpClient>
    readonly museKeychain?: string
    readonly cursorKeychain?: string
    readonly http?: Layer.Layer<HttpClient.HttpClient>
    readonly config?: (home: string) => unknown
    readonly home?: string
    readonly cache?: string
  }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = options.home ?? (yield* fs.makeTempDirectoryScoped())
      const cache = options.cache ?? (yield* fs.makeTempDirectoryScoped())

      for (const [rel, raw] of Object.entries(options.files?.(home) ?? {})) {
        const full = `${home}/${rel}`

        yield* fs.makeDirectory(full.slice(0, full.lastIndexOf("/")), { recursive: true })
        yield* fs.writeFileString(full, raw)
      }

      let configPath: string | undefined

      if (options.config !== undefined) {
        configPath = `${home}/slash-usage.json`
        yield* fs.writeFileString(configPath, JSON.stringify(options.config(home)))
      }

      const provider = ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))
      const usage = Usage.layer(configPath === undefined ? undefined : { configPath }).pipe(
        Layer.provide(Cache.layer({ directory: cache })),
        Layer.provide(Anthropic.layer.pipe(Layer.provide(options.anthropic))),
        Layer.provide(OpenAI.layer.pipe(Layer.provide(options.openai))),
        Layer.provide(Muse.layer.pipe(Layer.provide(options.muse ?? fakeHttp([]).layer))),
        Layer.provide(fakeKeychain(options.keychain).layer),
        Layer.provide(fakeMuseKeychain(options.museKeychain).layer),
        Layer.provide(fakeCursorKeychain(options.cursorKeychain).layer),
        Layer.provide(options.http ?? fakeHttp([]).layer),
        Layer.provide(fakeProcesses(100)),
        Layer.provide(Path.layer),
        Layer.provide(provider),
        Layer.provide(BunServices.layer),
      )

      return { home, cache, usage, provider }
    })

  const sourcesLive = () => Effect.flatMap(Usage, (service) => service.sources())

  const snapshotLive = (account: Account) =>
    Effect.flatMap(Usage, (service) => service.snapshot(account))

  const allLive = () => Effect.flatMap(Usage, (service) => service.all({ refresh: true }))

  describe("new source discovery", () => {
    test("diagnoses default locations and configured extras", () =>
      Effect.gen(function* () {
        const { usage, provider, home } = yield* live({
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          config: (root) => ({
            sources: {
              muse: [{ configDir: `${root}/muse-extra` }],
              cursor: [{ userDir: `${root}/cursor-extra` }],
              antigravity: [{ geminiDir: `${root}/agy-extra` }],
              opencode: [{ dataDir: `${root}/opencode-extra` }],
            },
          }),
        })

        const diagnoses = yield* sourcesLive().pipe(Effect.provide(usage), Effect.provide(provider))

        for (const tag of ["muse", "cursor", "antigravity", "opencode"] as const) {
          expect(diagnoses.some((d) => d.source._tag === tag)).toBe(true)
        }

        expect(diagnoses.map((d) => d.source)).toContainEqual({
          _tag: "muse",
          configDir: `${home}/muse-extra`,
        })
        expect(diagnoses.map((d) => d.source)).toContainEqual({
          _tag: "cursor",
          userDir: `${home}/cursor-extra`,
        })
        expect(diagnoses.map((d) => d.source)).toContainEqual({
          _tag: "antigravity",
          geminiDir: `${home}/agy-extra`,
        })
        expect(diagnoses.map((d) => d.source)).toContainEqual({
          _tag: "opencode",
          dataDir: `${home}/opencode-extra`,
        })
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })

  describe("muse Keychain approval", () => {
    const museAuth = () => ({
      ".config/muse/auth.json": JSON.stringify({
        providers: {
          meta: { mechanism: "oauth", storage: "keychain", user_email: "user@example.com" },
        },
      }),
    })

    const museKeychain = JSON.stringify({ access_token: "keychain-access-token" })
    const museId = makeAccountId("muse", "user@example.com")

    const museReadings = (options?: { readonly allowKeychain?: boolean }) =>
      Effect.flatMap(Usage, (service) => service.all({ refresh: true, ...options })).pipe(
        Effect.map((readings) =>
          readings.filter((reading) => reading.account.id.startsWith("muse:")),
        ),
      )

    test("a Keychain login is Unknown needs-approval under its email, and nothing prompts", () =>
      Effect.gen(function* () {
        const muse = fakeHttp([])
        const { usage, provider, home } = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: muse.layer,
          museKeychain,
        })

        const readings = yield* museReadings().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toEqual([
          {
            _tag: "Unknown",
            account: { id: museId, sources: [{ _tag: "muse", configDir: `${home}/.config/muse` }] },
            reason: "needs-approval",
            detail: "Muse token is in the macOS Keychain; reading it shows a password prompt",
          },
        ])
        expect(muse.requests).toHaveLength(0)
        const diagnoses = yield* sourcesLive().pipe(Effect.provide(usage), Effect.provide(provider))
        const diagnosis = diagnoses.find(
          (candidate) =>
            candidate.source._tag === "muse" &&
            candidate.source.configDir === `${home}/.config/muse`,
        )

        expect(diagnosis?.accounts.map((account) => account.id)).toEqual([museId])
        expect(diagnosis?.failures.map((failure) => failure.reason)).toEqual(["needs-approval"])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("allowKeychain on the call reads it under the same id", () =>
      Effect.gen(function* () {
        const muse = fakeHttp([{ body: museKey }, { body: museKey }])
        const { usage, provider } = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: muse.layer,
          museKeychain,
        })

        const readings = yield* museReadings({ allowKeychain: true }).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(readings).toMatchObject([{ _tag: "Snapshot", account: { id: museId } }])
        expect(muse.requests.length).toBeGreaterThan(0)
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("allowKeychain in the config file reads it on every call", () =>
      Effect.gen(function* () {
        const muse = fakeHttp([{ body: museKey }, { body: museKey }])
        const { usage, provider } = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: muse.layer,
          museKeychain,
          config: () => ({ allowKeychain: true }),
        })

        const readings = yield* museReadings().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toMatchObject([{ _tag: "Snapshot", account: { id: museId } }])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("without an email in the auth file the row keeps a fallback id", () =>
      Effect.gen(function* () {
        const { usage, provider, home } = yield* live({
          files: () => ({
            ".config/muse/auth.json": JSON.stringify({
              providers: { meta: { mechanism: "oauth", storage: "keychain" } },
            }),
          }),
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          museKeychain,
        })

        const readings = yield* museReadings().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toMatchObject([
          {
            _tag: "Unknown",
            account: { id: `muse:muse:${home}/.config/muse` },
            reason: "needs-approval",
          },
        ])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("dropping allowKeychain stops reusing the Keychain credential", () =>
      Effect.gen(function* () {
        // Three responses: a leaked Keychain read on the second call would
        // find one and come back fresh; without the leak it stays stale.
        const muse = fakeHttp([{ body: museKey }, { body: museKey }, { body: museKey }])
        const { usage, provider } = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: muse.layer,
          museKeychain,
        })

        yield* Effect.gen(function* () {
          const service = yield* Usage

          const allowed = yield* service.all({ refresh: true, allowKeychain: true })

          expect(allowed.filter((reading) => reading.account.id.startsWith("muse:"))).toMatchObject(
            [{ _tag: "Snapshot", account: { id: museId } }],
          )
          // One request diagnoses the Keychain login, one reads it.
          expect(muse.requests).toHaveLength(2)

          const readings = yield* service.all({ refresh: true })

          // The live read without allowKeychain fails needs-approval, so the
          // cache serves the previous snapshot as stale instead of re-reading.
          expect(
            readings.filter((reading) => reading.account.id.startsWith("muse:")),
          ).toMatchObject([{ _tag: "Snapshot", stale: true }])
          expect(muse.requests).toHaveLength(2)
        }).pipe(Effect.provide(usage), Effect.provide(provider))
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a failed read keeps the auth file's email, so the row is Unknown under it", () =>
      Effect.gen(function* () {
        const { subs_usage: _, ...withoutUsage } = museKey
        const muse = fakeHttp([
          { body: withoutUsage },
          { body: withoutUsage },
          { body: withoutUsage },
        ])

        const { usage, provider, home } = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: muse.layer,
          museKeychain,
        })

        const readings = yield* museReadings({ allowKeychain: true }).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(readings).toEqual([
          {
            _tag: "Unknown",
            account: { id: museId, sources: [{ _tag: "muse", configDir: `${home}/.config/muse` }] },
            reason: "no-windows",
            detail: "Muse reported no quota windows",
          },
        ])
        const diagnoses = yield* Effect.flatMap(Usage, (service) =>
          service.sources({ allowKeychain: true }),
        ).pipe(Effect.provide(usage), Effect.provide(provider))

        const diagnosis = diagnoses.find(
          (candidate) =>
            candidate.source._tag === "muse" &&
            candidate.source.configDir === `${home}/.config/muse`,
        )

        expect(diagnosis?.accounts.map((account) => account.id)).toEqual([museId])
        expect(diagnosis?.failures.map((failure) => failure.reason)).toEqual(["no-windows"])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a key response without subs_usage serves the last snapshot as stale", () =>
      Effect.gen(function* () {
        // Muse's key endpoint omits subs_usage when a window is spent or no
        // window is open. A new process must still name the account, so the
        // cache serves the last observed windows instead of a row under a
        // fallback id.
        const { subs_usage: _, ...withoutUsage } = museKey
        const first = yield* live({
          files: museAuth,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: fakeHttp([{ body: museKey }, { body: museKey }]).layer,
          museKeychain,
        })

        const fresh = yield* museReadings({ allowKeychain: true }).pipe(
          Effect.provide(first.usage),
          Effect.provide(first.provider),
        )

        expect(fresh).toMatchObject([{ _tag: "Snapshot", account: { id: museId }, stale: false }])
        const second = yield* live({
          home: first.home,
          cache: first.cache,
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
          muse: fakeHttp([{ body: withoutUsage }, { body: withoutUsage }]).layer,
          museKeychain,
        })

        const readings = yield* museReadings({ allowKeychain: true }).pipe(
          Effect.provide(second.usage),
          Effect.provide(second.provider),
        )

        expect(readings).toMatchObject([
          {
            _tag: "Snapshot",
            account: { id: museId },
            stale: true,
            failure: { reason: "no-windows", detail: "Muse reported no quota windows" },
            windows: [{ span: "5h" }, { span: "week" }],
          },
        ])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })

  describe("pi provider isolation", () => {
    test("an anthropic account never reads a pi dir holding only an openai login", () =>
      Effect.gen(function* () {
        const anthropic = fakeHttp([])
        const openai = fakeHttp([{ body: openaiUsage }])
        const { home, usage, provider } = yield* live({
          files: () => ({
            "pi-openai/auth.json": JSON.stringify({ "openai-codex": piAuth["openai-codex"] }),
          }),
          anthropic: anthropic.layer,
          openai: openai.layer,
        })

        const account: Account = {
          id: makeAccountId("anthropic", "org-1"),
          sources: [{ _tag: "pi", agentDir: `${home}/pi-openai` }],
        }

        const reading = yield* snapshotLive(account).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(reading).toEqual({
          _tag: "Unknown",
          account,
          reason: "no-credential",
          detail: "Pi store has no supported subscription login",
        })
        expect(anthropic.requests).toHaveLength(0)
        expect(openai.requests).toHaveLength(0)
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("an openai account never reads a pi dir holding only an anthropic login", () =>
      Effect.gen(function* () {
        const anthropic = fakeHttp([{ body: max }])
        const openai = fakeHttp([])
        const { home, usage, provider } = yield* live({
          files: () => ({
            "pi-anthropic/auth.json": JSON.stringify({ anthropic: piAuth.anthropic }),
          }),
          anthropic: anthropic.layer,
          openai: openai.layer,
        })

        const account: Account = {
          id: makeAccountId("openai", "acct-9"),
          sources: [{ _tag: "pi", agentDir: `${home}/pi-anthropic` }],
        }

        const reading = yield* snapshotLive(account).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(reading).toEqual({
          _tag: "Unknown",
          account,
          reason: "no-credential",
          detail: "Pi store has no supported subscription login",
        })
        expect(anthropic.requests).toHaveLength(0)
        expect(openai.requests).toHaveLength(0)
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("with both logins, an anthropic enterprise failure never falls through to openai", () =>
      Effect.gen(function* () {
        const anthropic = fakeHttp([{ body: enterprise }])
        const openai = fakeHttp([{ body: openaiUsage }])
        const { home, usage, provider } = yield* live({
          files: () => ({ "pi-both/auth.json": JSON.stringify(piAuth) }),
          anthropic: anthropic.layer,
          openai: openai.layer,
        })

        const account: Account = {
          id: makeAccountId("anthropic", "org-1"),
          sources: [{ _tag: "pi", agentDir: `${home}/pi-both` }],
        }

        const reading = yield* snapshotLive(account).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(reading).toEqual({
          _tag: "Unknown",
          account,
          reason: "unsupported-plan",
          detail: "Claude usage reported no quota windows",
        })
        expect(anthropic.requests).toHaveLength(1)
        expect(openai.requests).toHaveLength(0)
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })

  describe("extra claude-code directories", () => {
    test("an expired Keychain plus a valid extra file surfaces the extra account", () =>
      Effect.gen(function* () {
        const http = fakeHttp([{ body: { organization: { uuid: "org-extra" } } }, { body: max }])
        const { home, usage, provider } = yield* live({
          files: () => ({
            "extra-claude/.credentials.json": JSON.stringify(stored),
          }),
          keychain: JSON.stringify({
            claudeAiOauth: { ...stored.claudeAiOauth, expiresAt: 0 },
          }),
          anthropic: http.layer,
          openai: fakeHttp([]).layer,
          config: (dir) => ({
            sources: { "claude-code": [{ configDir: `${dir}/extra-claude` }] },
          }),
        })

        const readings = yield* allLive().pipe(Effect.provide(usage), Effect.provide(provider))

        // The expired default login stays visible as Unknown; the valid extra
        // account still reads.
        expect(readings).toHaveLength(2)
        const [expired, reading] = readings

        expect(expired).toEqual({
          _tag: "Unknown",
          account: {
            id: `anthropic:claude-code:${home}/.claude`,
            sources: [{ _tag: "claude-code", configDir: `${home}/.claude` }],
          },
          reason: "auth-expired",
          detail: "Claude OAuth token has expired",
        })
        expect(reading).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })

        if (reading?._tag !== "Snapshot") return

        expect(reading.account.id).toBe("anthropic:org-extra")
        expect(reading.account.sources).toEqual([
          { _tag: "claude-code", configDir: `${home}/extra-claude` },
        ])
        expect(reading.windows).toHaveLength(4)
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a valid Keychain plus a valid extra file surfaces two accounts", () =>
      Effect.gen(function* () {
        // Identity comes from the profile endpoint, so dispatch by bearer
        // token: the Keychain token is org-default, the extra file token is
        // org-extra. A Keychain-first extra discovery would merge both
        // sources into org-default instead.
        const http = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify(
                    request.url.endsWith("/oauth/profile")
                      ? {
                          organization: {
                            uuid:
                              request.headers.authorization === "Bearer REDACTED-access-token"
                                ? "org-default"
                                : "org-extra",
                          },
                        }
                      : max,
                  ),
                  { status: 200 },
                ),
              ),
            ),
          ),
        )

        const { home, usage, provider } = yield* live({
          files: () => ({
            "extra-claude/.credentials.json": JSON.stringify({
              claudeAiOauth: { ...stored.claudeAiOauth, accessToken: "REDACTED-extra-token" },
            }),
          }),
          keychain: JSON.stringify(stored),
          anthropic: http,
          openai: fakeHttp([]).layer,
          config: (dir) => ({
            sources: { "claude-code": [{ configDir: `${dir}/extra-claude` }] },
          }),
        })

        const readings = yield* allLive().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toHaveLength(2)
        const [first, second] = readings

        expect(first).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
        expect(second).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })

        if (first?._tag !== "Snapshot" || second?._tag !== "Snapshot") return

        expect(first.account).toEqual({
          id: "anthropic:org-default",
          plan: "max_5x",
          sources: [{ _tag: "claude-code", configDir: `${home}/.claude` }],
        })
        expect(second.account).toEqual({
          id: "anthropic:org-extra",
          plan: "max_5x",
          sources: [{ _tag: "claude-code", configDir: `${home}/extra-claude` }],
        })
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })
  test("a pi openai-codex login and Codex CLI on one account read as one row", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped()
      const cache = yield* fs.makeTempDirectoryScoped()

      yield* fs.makeDirectory(`${home}/.codex`, { recursive: true })
      yield* fs.writeFileString(`${home}/.codex/auth.json`, JSON.stringify(codexCredentials))
      yield* fs.makeDirectory(`${home}/extra-pi`, { recursive: true })
      yield* fs.writeFileString(
        `${home}/extra-pi/auth.json`,
        JSON.stringify({ "openai-codex": piAuth["openai-codex"] }),
      )
      yield* fs.writeFileString(
        `${home}/slash-usage.json`,
        JSON.stringify({ sources: { pi: [{ agentDir: `${home}/extra-pi` }] } }),
      )
      const spawner = fakeAppServer({ rateLimitsResponses: [weeklyOnly] })
      const usage = Usage.layer({ configPath: `${home}/slash-usage.json` }).pipe(
        Layer.provide(Cache.layer({ directory: cache })),
        Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(OpenAI.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(fakeKeychain().layer),
        Layer.provide(fakeMuseKeychain().layer),
        Layer.provide(fakeCursorKeychain().layer),
        Layer.provide(fakeHttp([]).layer),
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
        Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
        Layer.provide(keychain.layer),
        Layer.provide(fakeMuseKeychain().layer),
        Layer.provide(fakeCursorKeychain().layer),
        Layer.provide(fakeHttp([]).layer),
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
      // Discovered credential is kept and reused for the fetch.
      expect(keychain.calls.count).toBe(1)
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

  describe("logins that do not resolve", () => {
    test("an expired login still surfaces as Unknown with the resolve reason", () =>
      Effect.gen(function* () {
        const { home, usage, provider } = yield* live({
          keychain: JSON.stringify({
            claudeAiOauth: { ...stored.claudeAiOauth, expiresAt: 0 },
          }),
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
        })

        const readings = yield* allLive().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toHaveLength(1)
        expect(readings[0]).toEqual({
          _tag: "Unknown",
          account: {
            id: `anthropic:claude-code:${home}/.claude`,
            sources: [{ _tag: "claude-code", configDir: `${home}/.claude` }],
          },
          reason: "auth-expired",
          detail: "Claude OAuth token has expired",
        })
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a login without the profile scope surfaces as Unknown{unsupported-plan}", () =>
      Effect.gen(function* () {
        const { home, usage, provider } = yield* live({
          keychain: JSON.stringify({
            claudeAiOauth: { ...stored.claudeAiOauth, scopes: ["user:inference"] },
          }),
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
        })

        const readings = yield* allLive().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toHaveLength(1)
        expect(readings[0]).toMatchObject({
          _tag: "Unknown",
          reason: "unsupported-plan",
          account: {
            id: `anthropic:claude-code:${home}/.claude`,
            sources: [{ _tag: "claude-code", configDir: `${home}/.claude` }],
          },
        })
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("locations without a login are reported by sources but add no account", () =>
      Effect.gen(function* () {
        const { usage, provider } = yield* live({
          anthropic: fakeHttp([]).layer,
          openai: fakeHttp([]).layer,
        })

        const readings = yield* allLive().pipe(Effect.provide(usage), Effect.provide(provider))

        expect(readings).toEqual([])
        const diagnoses = yield* Effect.flatMap(Usage, (service) => service.sources()).pipe(
          Effect.provide(usage),
          Effect.provide(provider),
        )

        expect(diagnoses).toHaveLength(7)

        for (const diagnosis of diagnoses) {
          expect(diagnosis.accounts).toEqual([])
          expect(diagnosis.failures).toHaveLength(1)
          expect(diagnosis.failures[0]?.reason).toBe("no-credential")
        }

        expect(diagnoses.map((diagnosis) => diagnosis.source._tag)).toEqual([
          "claude-code",
          "codex",
          "pi",
          "muse",
          "cursor",
          "antigravity",
          "opencode",
        ])
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })

  describe("credential reuse", () => {
    const makeCountingSpawner = (keychainItems: Record<string, string>) => {
      const securityCalls: Array<{ service: string; writeToken: boolean }> = []
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag === "StandardCommand" && command.command === "/usr/bin/security") {
          const serviceIndex = command.args.indexOf("-s")
          const named = serviceIndex >= 0 ? command.args[serviceIndex + 1] : undefined
          const service = typeof named === "string" ? named : ""
          const writeToken = command.args.includes("-w")

          securityCalls.push({ service, writeToken })
          const val = keychainItems[service]

          if (val !== undefined) {
            const stdout = writeToken
              ? Stream.fromIterable([new TextEncoder().encode(val)])
              : Stream.empty

            return Effect.succeed(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                exitStatus: Effect.succeed({
                  _tag: "Exited",
                  code: ChildProcessSpawner.ExitCode(0),
                }),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                stdin: Sink.drain,
                stdout,
                stderr: Stream.empty,
                all: stdout,
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
                unref: Effect.succeed(Effect.void),
              }),
            )
          }

          return Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(1),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(44)),
              exitStatus: Effect.succeed({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(44),
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              unref: Effect.succeed(Effect.void),
            }),
          )
        }

        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(1) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        )
      })

      return {
        securityCalls,
        layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      }
    }

    test("two all() calls within the bound spawn security once per Keychain-backed source", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()

        yield* fs.makeDirectory(`${home}/.config/muse`, { recursive: true })
        yield* fs.writeFileString(
          `${home}/.config/muse/auth.json`,
          JSON.stringify({
            providers: {
              meta: { mechanism: "oauth", storage: "keychain", user_email: "muse@example.com" },
            },
          }),
        )
        const { securityCalls, layer: spawnerLayer } = makeCountingSpawner({
          "Claude Code-credentials": JSON.stringify(stored),
          "cursor-access-token": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjdXJzb3ItdXNlci0xMjMifQ.sig",
          "ai.meta.dev.credentials": JSON.stringify({ access_token: "muse-token" }),
        })

        const http = fakeHttp([{ body: profile }, { body: max }, { body: profile }, { body: max }])

        const usage = Usage.live().pipe(
          Layer.provide(Cache.layer({ directory: cache }).pipe(Layer.provide(fakeProcesses(100)))),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(spawnerLayer),
          Layer.provide(http.layer),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          // First call
          yield* service.all()

          const firstClaudeCalls = securityCalls.filter(
            (c) => c.service === "Claude Code-credentials",
          ).length

          const firstCursorCalls = securityCalls.filter(
            (c) => c.service === "cursor-access-token",
          ).length

          const firstMuseCalls = securityCalls.filter(
            (c) => c.service === "ai.meta.dev.credentials",
          ).length

          expect(firstClaudeCalls).toBe(1)
          expect(firstCursorCalls).toBe(1)
          expect(firstMuseCalls).toBe(1)

          // Second call within bound
          yield* service.all()

          const secondClaudeCalls = securityCalls.filter(
            (c) => c.service === "Claude Code-credentials",
          ).length

          const secondCursorCalls = securityCalls.filter(
            (c) => c.service === "cursor-access-token",
          ).length

          const secondMuseCalls = securityCalls.filter(
            (c) => c.service === "ai.meta.dev.credentials",
          ).length

          expect(secondClaudeCalls).toBe(1)
          expect(secondCursorCalls).toBe(1)
          expect(secondMuseCalls).toBe(1)
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("two all() calls with allowKeychain reuse the claude-code Keychain credential", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const { securityCalls, layer: spawnerLayer } = makeCountingSpawner({
          "Claude Code-credentials": JSON.stringify(stored),
        })

        const http = fakeHttp([{ body: profile }, { body: max }, { body: profile }, { body: max }])

        const usage = Usage.live().pipe(
          Layer.provide(Cache.layer({ directory: cache }).pipe(Layer.provide(fakeProcesses(100)))),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(spawnerLayer),
          Layer.provide(http.layer),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          yield* service.all({ allowKeychain: true })

          expect(securityCalls.filter((c) => c.service === "Claude Code-credentials").length).toBe(
            1,
          )

          yield* service.all({ allowKeychain: true })

          expect(securityCalls.filter((c) => c.service === "Claude Code-credentials").length).toBe(
            1,
          )
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a 401 on a reading drops that source's credential, and the next all() rediscovers it", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const keychain = fakeKeychain(JSON.stringify(stored))
        const http = fakeHttp([
          { body: profile },
          { status: 401 },
          { body: profile },
          { body: max },
        ])

        const usage = Usage.layer().pipe(
          Layer.provide(Cache.layer({ directory: cache })),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(keychain.layer),
          Layer.provide(fakeMuseKeychain().layer),
          Layer.provide(fakeCursorKeychain().layer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(fakeProcesses(100)),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          const firstReadings = yield* service.all({ refresh: true })

          expect(firstReadings[0]).toMatchObject({ _tag: "Unknown", reason: "auth-expired" })
          const initialCount = keychain.calls.count

          // Next all() should rediscover because 401 dropped the kept credential
          const secondReadings = yield* service.all({ refresh: true })

          expect(keychain.calls.count).toBeGreaterThan(initialCount)
          expect(secondReadings[0]).toMatchObject({ _tag: "Snapshot", via: "endpoint" })
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a successful reading reuses the credential and does not re-read Keychain on the next all()", () =>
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
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(keychain.layer),
          Layer.provide(fakeMuseKeychain().layer),
          Layer.provide(fakeCursorKeychain().layer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(fakeProcesses(100)),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          const firstReadings = yield* service.all()

          expect(firstReadings[0]).toMatchObject({ _tag: "Snapshot", via: "endpoint" })
          expect(keychain.calls.count).toBe(1)

          // Second call should reuse discovered credential, count stays 1
          const secondReadings = yield* service.all()

          expect(keychain.calls.count).toBe(1)
          expect(secondReadings[0]).toMatchObject({ _tag: "Snapshot", via: "endpoint" })
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("a source that found no credential is remembered for the bound", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const { securityCalls, layer: spawnerLayer } = makeCountingSpawner({})
        const usage = Usage.live().pipe(
          Layer.provide(Cache.layer({ directory: cache }).pipe(Layer.provide(fakeProcesses(100)))),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(spawnerLayer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          yield* service.all()
          const callsAfterFirst = securityCalls.length

          expect(callsAfterFirst).toBeGreaterThan(0)

          // Second call should reuse the missing credential diagnosis, no new security calls
          yield* service.all()
          expect(securityCalls.length).toBe(callsAfterFirst)
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("editing Antigravity credential files updates the next all() account", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const gemini = `${home}/.gemini`

        yield* fs.makeDirectory(`${gemini}/antigravity-cli`, { recursive: true })
        const jwt = (sub: string) =>
          `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.sig`

        const tokenPath = `${gemini}/antigravity-cli/antigravity-oauth-token`

        yield* fs.writeFileString(tokenPath, JSON.stringify({ id_token: jwt("sub-one") }))

        const usage = Usage.layer().pipe(
          Layer.provide(Cache.layer({ directory: cache })),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(fakeKeychain().layer),
          Layer.provide(fakeMuseKeychain().layer),
          Layer.provide(fakeCursorKeychain().layer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(fakeProcesses(100)),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(makeCountingSpawner({}).layer),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage
          const first = yield* service.all()

          expect(first.some((reading) => reading.account.id === "google-antigravity:sub-one")).toBe(
            true,
          )
          yield* fs.writeFileString(tokenPath, JSON.stringify({ id_token: jwt("sub-two-longer") }))
          const second = yield* service.all()

          expect(
            second.some((reading) => reading.account.id === "google-antigravity:sub-two-longer"),
          ).toBe(true)
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("editing a credential file is seen on the next all()", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const codexDir = `${home}/.codex`
        const authFile = `${codexDir}/auth.json`

        yield* fs.makeDirectory(codexDir, { recursive: true })
        yield* fs.writeFileString(
          authFile,
          JSON.stringify({
            tokens: {
              access_token: "token-1",
              account_id: "org-first",
            },
          }),
        )

        const usage = Usage.layer().pipe(
          Layer.provide(Cache.layer({ directory: cache })),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(
            OpenAI.layer.pipe(
              Layer.provide(fakeHttp([{ body: openaiUsage }, { body: openaiUsage }]).layer),
            ),
          ),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(fakeKeychain().layer),
          Layer.provide(fakeMuseKeychain().layer),
          Layer.provide(fakeCursorKeychain().layer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(fakeProcesses(100)),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage

          const first = yield* service.all()
          const codexReading1 = first.find((r) => r.account.id.startsWith("openai:"))

          expect(codexReading1?.account.id).toBe("openai:org-first")

          // Edit the file with a different token/account
          yield* fs.writeFileString(
            authFile,
            JSON.stringify({
              tokens: {
                access_token: "token-2",
                account_id: "org-second",
              },
            }),
          )

          const second = yield* service.all()
          const codexReading2 = second.find((r) => r.account.id.startsWith("openai:"))

          expect(codexReading2?.account.id).toBe("openai:org-second")
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))

    test("snapshot with refresh uses current credentials after a file edit", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped()
        const cache = yield* fs.makeTempDirectoryScoped()
        const codexDir = `${home}/.codex`
        const authFile = `${codexDir}/auth.json`

        yield* fs.makeDirectory(codexDir, { recursive: true })
        yield* fs.writeFileString(
          authFile,
          JSON.stringify({
            tokens: {
              access_token: "token-1",
              account_id: "org-first",
            },
          }),
        )

        const openai = fakeHttp([{ body: openaiUsage }, { body: openaiUsage }])

        const usage = Usage.layer().pipe(
          Layer.provide(Cache.layer({ directory: cache })),
          Layer.provide(Anthropic.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(OpenAI.layer.pipe(Layer.provide(openai.layer))),
          Layer.provide(Muse.layer.pipe(Layer.provide(fakeHttp([]).layer))),
          Layer.provide(fakeKeychain().layer),
          Layer.provide(fakeMuseKeychain().layer),
          Layer.provide(fakeCursorKeychain().layer),
          Layer.provide(fakeHttp([]).layer),
          Layer.provide(fakeProcesses(100)),
          Layer.provide(Path.layer),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
          Layer.provide(BunServices.layer),
        )

        yield* Effect.gen(function* () {
          const service = yield* Usage
          const account: Account = {
            id: makeAccountId("openai", "org-first"),
            sources: [{ _tag: "codex", home: codexDir }],
          }

          yield* service.snapshot(account)
          expect(openai.requests[0]?.headers["chatgpt-account-id"]).toBe("org-first")

          yield* fs.writeFileString(
            authFile,
            JSON.stringify({
              tokens: {
                access_token: "token-2-much-longer",
                account_id: "org-second",
              },
            }),
          )

          yield* service.snapshot(account, { refresh: true })
          expect(openai.requests[1]?.headers["chatgpt-account-id"]).toBe("org-second")
        }).pipe(
          Effect.provide(usage),
          Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
        )
      }).pipe(Effect.provide(BunServices.layer), Effect.scoped, Effect.runPromise))
  })
})

describe("fallbackAccountId", () => {
  test("names the login location per new source", () => {
    expect(fallbackAccountId("muse", { _tag: "muse", configDir: "/c" })).toBe("muse:muse:/c")
    expect(fallbackAccountId("cursor", { _tag: "cursor", userDir: "/u" })).toBe("cursor:cursor:/u")
    expect(fallbackAccountId("google-antigravity", { _tag: "antigravity", geminiDir: "/g" })).toBe(
      "google-antigravity:antigravity:/g",
    )
    expect(fallbackAccountId("opencode", { _tag: "opencode", dataDir: "/d" })).toBe(
      "opencode:opencode:/d",
    )
  })
})
