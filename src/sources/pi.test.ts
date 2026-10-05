import { describe, expect, test } from "bun:test"
import { ConfigProvider, DateTime, Effect, type FileSystem, Layer, Path, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { mergeAccounts } from "../domain/index.ts"
import { Anthropic } from "./anthropic.ts"
import { discoverCodex } from "./codex.ts"
import { OpenAI } from "./openai.ts"
import { discoverPi, readPi, readPiAnthropic, readPiOpenAI } from "./pi.ts"
import { type FakeResponse, fakeFiles, fakeHttp } from "./testing.ts"
import max from "./testing/claude-max.json"
import profile from "./testing/claude-profile.json"
import stored from "./testing/codex-credentials.json"
import openaiUsage from "./testing/openai-usage.json"
import piStored from "./testing/pi-auth.json"

const piRaw = JSON.stringify(piStored)
const codexRaw = JSON.stringify(stored)
const start = "2026-10-03T04:00:00Z"

const run = <A, E>(
  body: Effect.Effect<A, E, Anthropic | OpenAI | FileSystem.FileSystem | Path.Path>,
  options: {
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
  } = {},
) => {
  const http = fakeHttp(options.responses ?? [])
  const files =
    options.files ??
    fakeFiles({
      "/home/fake/.pi/agent/auth.json": piRaw,
      "/home/fake/.codex/auth.json": codexRaw,
    })

  const result = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(files.layer),
    Effect.provide(Path.layer),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

  return { result, requests: http.requests, files }
}

describe("pi discovery", () => {
  test("reads <agentDir>/auth.json as provider credentials and lists unsupported keys", async () => {
    const { result } = run(discoverPi())
    const discovery = await result

    expect(discovery.source).toEqual({ _tag: "pi", agentDir: "/home/fake/.pi/agent" })
    expect(discovery.unsupported).toEqual(["github-copilot", "google-gemini"])

    expect(discovery.anthropic).toBeDefined()

    if (discovery.anthropic !== undefined) {
      expect(Redacted.value(discovery.anthropic.accessToken)).toBe("REDACTED-access-token")
      expect(discovery.anthropic.expiresAt).toBe(1893456000000)
      expect(discovery.anthropic.scopes).toContain("user:profile")
      expect("refreshToken" in discovery.anthropic).toBe(false)
    }

    expect(discovery.openai).toBeDefined()

    if (discovery.openai !== undefined) {
      expect(discovery.openai.accountId).toBe("account-placeholder")
      expect(Redacted.value(discovery.openai.accessToken)).toBe("REDACTED-access-token")
      expect("refreshToken" in discovery.openai).toBe(false)
    }

    expect(JSON.stringify(discovery)).not.toContain("REDACTED-access-token")
    expect(JSON.stringify(discovery)).not.toContain("REDACTED-refresh-token")
  })

  test("honours PI_CODING_AGENT_DIR, then an explicit override", async () => {
    for (const explicit of [undefined, "/custom/agent"]) {
      const agentDir = explicit ?? "/env/agent"
      const files = fakeFiles({ [`${agentDir}/auth.json`]: piRaw })
      const { result } = run(discoverPi(explicit ? { agentDir: explicit } : undefined), {
        files,
        env: { PI_CODING_AGENT_DIR: "/env/agent" },
      })

      const discovery = await result

      expect(discovery.source.agentDir).toBe(agentDir)
      expect(files.reads).toEqual([`${agentDir}/auth.json`])
    }
  })

  test("reports missing credentials when auth.json is absent", async () => {
    const { result } = run(Effect.result(discoverPi()), { files: fakeFiles({}) })

    expect(await result).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })

  test("distinguishes unreadable credentials from an absent login", async () => {
    const { result } = run(Effect.result(discoverPi()), { files: fakeFiles({}, true) })

    expect(await result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })

  test.each(["not json", '{"openai-codex":{"access":"REDACTED-bad-token"}}'])(
    "malformed stores and supported entries produce safe decode diagnostics",
    async (text) => {
      const { result } = run(Effect.result(discoverPi()), {
        files: fakeFiles({ "/home/fake/.pi/agent/auth.json": text }),
      })

      const outcome = await result

      expect(outcome._tag).toBe("Failure")

      if (outcome._tag === "Failure") {
        expect(outcome.failure.reason).toBe("shape-changed")
        expect(JSON.stringify(outcome)).not.toContain("REDACTED-bad-token")
      }
    },
  )

  test("a malformed supported login fails the whole store even beside a valid login", async () => {
    const { result } = run(Effect.result(discoverPi()), {
      files: fakeFiles({
        "/home/fake/.pi/agent/auth.json": JSON.stringify({
          anthropic: { access: "" },
          "openai-codex": piStored["openai-codex"],
        }),
      }),
    })

    const outcome = await result

    expect(outcome._tag).toBe("Failure")

    if (outcome._tag === "Failure") {
      expect(outcome.failure.reason).toBe("shape-changed")
      expect(JSON.stringify(outcome)).not.toContain("REDACTED-access-token")
    }
  })

  test("treats null entries as absent logins", async () => {
    const { result } = run(discoverPi(), {
      files: fakeFiles({
        "/home/fake/.pi/agent/auth.json": JSON.stringify({
          anthropic: null,
          "openai-codex": null,
          "github-copilot": { type: "oauth" },
        }),
      }),
    })

    const discovery = await result

    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.unsupported).toEqual(["github-copilot"])
  })

  test("does not report nulled unsupported keys", async () => {
    const { result } = run(discoverPi(), {
      files: fakeFiles({
        "/home/fake/.pi/agent/auth.json": JSON.stringify({
          anthropic: null,
          "openai-codex": null,
          "github-copilot": null,
          "google-gemini": { type: "oauth" },
        }),
      }),
    })

    const discovery = await result

    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.unsupported).toEqual(["google-gemini"])
  })

  test("does not need HOME when a directory is supplied", async () => {
    const files = fakeFiles({ "/explicit/auth.json": piRaw })
    const { result } = run(discoverPi({ agentDir: "/explicit" }), { files, env: {} })

    expect((await result).source.agentDir).toBe("/explicit")
    const { result: missing } = run(Effect.result(discoverPi()), { env: {} })

    expect(await missing).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })
})

describe("pi endpoint reads", () => {
  test("reads a pi openai-codex login through the ChatGPT endpoint with a pi source", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        const discovery = yield* discoverPi()

        return yield* readPiOpenAI(discovery)
      }),
      { responses: [{ body: openaiUsage }] },
    )

    const snapshot = await result

    expect(snapshot.via).toBe("endpoint")
    expect(snapshot.account).toEqual({
      id: "openai:account-placeholder",
      plan: "plus",
      sources: [{ _tag: "pi", agentDir: "/home/fake/.pi/agent" }],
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
    expect(requests.map((request) => [request.method, request.url])).toEqual([
      ["GET", "https://chatgpt.com/backend-api/wham/usage"],
    ])
    expect(requests[0]?.headers["chatgpt-account-id"]).toBe("account-placeholder")
    expect(JSON.stringify(snapshot)).not.toContain("REDACTED-access-token")
  })

  test("reads a pi anthropic login through the Claude endpoint with a pi source", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        const discovery = yield* discoverPi()

        return yield* readPiAnthropic(discovery)
      }),
      { responses: [{ body: profile }, { body: max }] },
    )

    const snapshot = await result

    expect(snapshot.via).toBe("endpoint")
    expect(snapshot.account).toEqual({
      id: "anthropic:organization-placeholder",
      sources: [{ _tag: "pi", agentDir: "/home/fake/.pi/agent" }],
    })
    expect(snapshot.windows).toEqual([
      { span: "5h", usedRatio: 0.375, resetsAt: DateTime.makeUnsafe("2026-10-03T09:00:00Z") },
      { span: "week", usedRatio: 0.62, resetsAt: DateTime.makeUnsafe("2026-10-09T04:00:00Z") },
      { span: "week", scope: "opus", usedRatio: 0 },
      { span: "week", scope: "oauth_apps", usedRatio: 0.125 },
    ])
    expect(requests.map((request) => [request.method, request.url])).toEqual([
      ["GET", "https://api.anthropic.com/api/oauth/profile"],
      ["GET", "https://api.anthropic.com/api/oauth/usage"],
    ])
    expect(JSON.stringify(snapshot)).not.toContain("REDACTED-access-token")
  })

  test("reads every supported login at once, ignoring unsupported keys", async () => {
    const { result } = run(readPi(), {
      responses: [{ body: profile }, { body: max }, { body: openaiUsage }],
    })

    const snapshots = await result

    expect(snapshots.map((snapshot) => [snapshot.account.id, snapshot.via])).toEqual([
      ["anthropic:organization-placeholder", "endpoint"],
      ["openai:account-placeholder", "endpoint"],
    ])

    for (const snapshot of snapshots) {
      expect(snapshot.account.sources).toEqual([{ _tag: "pi", agentDir: "/home/fake/.pi/agent" }])
    }
  })

  test("rejects an expired pi anthropic token before any HTTP request", async () => {
    const expired = JSON.stringify({
      ...piStored,
      anthropic: { ...piStored.anthropic, expires: Date.parse(start) },
    })

    const { result, requests } = run(
      Effect.gen(function* () {
        const discovery = yield* discoverPi()

        return yield* Effect.result(readPiAnthropic(discovery))
      }),
      { files: fakeFiles({ "/home/fake/.pi/agent/auth.json": expired }) },
    )

    expect(await result).toMatchObject({ _tag: "Failure", failure: { reason: "auth-expired" } })
    expect(requests).toEqual([])
  })

  test("fails with no-credential when the store holds no supported login", async () => {
    const { result } = run(Effect.result(readPi()), {
      files: fakeFiles({
        "/home/fake/.pi/agent/auth.json": JSON.stringify({ "github-copilot": { type: "oauth" } }),
      }),
      responses: [],
    })

    expect(await result).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
})

describe("pi and codex on one ChatGPT account", () => {
  test("a pi openai-codex login and a codex login with the same account id read as one account with both sources", async () => {
    const { result } = run(
      Effect.gen(function* () {
        const provider = yield* OpenAI
        const pi = yield* discoverPi()
        const codex = yield* discoverCodex()

        if (pi.openai === undefined) throw new Error("pi fixture must hold an openai-codex login")

        const fromPi = yield* provider.resolve(pi.openai, pi.source)
        const fromCodex = yield* provider.resolve(codex.credential, codex.source)
        const piSource = fromPi.sources[0]
        const codexSource = fromCodex.sources[0]

        if (piSource === undefined || codexSource === undefined) {
          throw new Error("resolve must yield one source per login")
        }

        return mergeAccounts([
          {
            id: fromPi.id,
            source: piSource,
            ...(fromPi.plan !== undefined && { plan: fromPi.plan }),
          },
          {
            id: fromCodex.id,
            source: codexSource,
            ...(fromCodex.plan !== undefined && { plan: fromCodex.plan }),
          },
        ])
      }),
    )

    expect(await result).toEqual([
      {
        id: "openai:account-placeholder",
        sources: [
          { _tag: "pi", agentDir: "/home/fake/.pi/agent" },
          { _tag: "codex", home: "/home/fake/.codex" },
        ],
      },
    ])
  })
})
