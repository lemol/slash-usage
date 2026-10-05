import { describe, expect, test } from "bun:test"
import {
  ConfigProvider,
  DateTime,
  Effect,
  type FileSystem,
  Layer,
  Path,
  Redacted,
  Schema,
} from "effect"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import type { Account } from "../domain/index.ts"
import { discoverCodex, readCodex, readCodexCli, readCodexFiles } from "./codex.ts"
import { OpenAI, OpenAICredential } from "./openai.ts"
import { type FakeResponse, fakeAppServer, fakeFiles, fakeHttp } from "./testing.ts"
import appServerWeeklyOnly from "./testing/codex-app-server-weekly-only.json"
import appServer from "./testing/codex-app-server.json"
import stored from "./testing/codex-credentials.json"
import { rolloutContent } from "./testing/codex-rollout.ts"
import openaiUsage from "./testing/openai-usage.json"

const raw = JSON.stringify(stored)
const start = "2026-10-03T04:00:00Z"
const source = { _tag: "codex", home: "/home/fake/.codex" } as const
const account: Account = { id: "openai:account-placeholder", sources: [source] }

const run = <A, E>(
  body: Effect.Effect<
    A,
    E,
    OpenAI | ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >,
  options: {
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly appServer?: ReturnType<typeof fakeAppServer>
    readonly env?: Record<string, string>
  } = {},
) => {
  const http = fakeHttp(options.responses ?? [])
  const files = options.files ?? fakeFiles({ "/home/fake/.codex/auth.json": raw })
  const app = options.appServer ?? fakeAppServer({ spawnFailure: true })

  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(app.layer),
    Effect.provide(files.layer),
    Effect.provide(Path.layer),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )
}

describe("Codex discovery", () => {
  test("reads <home>/auth.json and discards the refresh token", async () => {
    const login = await run(discoverCodex())

    expect(login.source).toEqual({ _tag: "codex", home: "/home/fake/.codex" })
    expect(login.credential.accountId).toBe("account-placeholder")
    expect(Redacted.value(login.credential.accessToken)).toBe("REDACTED-access-token")
    expect("refreshToken" in login.credential).toBe(false)
    expect(JSON.stringify(login)).not.toContain("REDACTED-access-token")
    expect(() => Schema.encodeSync(OpenAICredential)(login.credential)).toThrow()
  })

  test("honours CODEX_HOME, then explicit options.home override", async () => {
    for (const explicit of [undefined, "/custom/codex"]) {
      const home = explicit ?? "/env/codex"
      const files = fakeFiles({ [`${home}/auth.json`]: raw })
      const login = await run(discoverCodex(explicit ? { home: explicit } : undefined), {
        files,
        env: { CODEX_HOME: "/env/codex" },
      })

      expect(login.source.home).toBe(home)
      expect(files.reads).toEqual([`${home}/auth.json`])
    }
  })

  test("reports missing credentials when auth.json is absent", async () => {
    const result = await run(Effect.result(discoverCodex()), { files: fakeFiles({}) })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })

  test("distinguishes unreadable credentials from an absent login", async () => {
    const result = await run(Effect.result(discoverCodex()), {
      files: fakeFiles({}, true),
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })

  test.each([
    "not json",
    '{"tokens":{"accessToken":"REDACTED-bad-token"}}',
    '{"tokens":null}',
    '{"tokens":{}}',
  ])("malformed credentials produce safe decode diagnostics", async (text) => {
    const result = await run(Effect.result(discoverCodex()), {
      files: fakeFiles({ "/home/fake/.codex/auth.json": text }),
    })

    expect(result._tag).toBe("Failure")

    if (result._tag === "Failure") {
      expect(["shape-changed", "no-credential"]).toContain(result.failure.reason)
      expect(JSON.stringify(result)).not.toContain("REDACTED-bad-token")
    }
  })
})

describe("Codex CLI path", () => {
  test("reads rate limits via codex app-server JSON-RPC initialize and account/rateLimits/read", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [appServer],
    })

    const snapshot = await run(readCodex(), { appServer: app })

    expect(snapshot.via).toBe("cli")
    expect(snapshot.account).toEqual({
      id: "openai:account-placeholder",
      plan: "plus",
      sources: [{ _tag: "codex", home: "/home/fake/.codex" }],
    })
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.15,
        resetsAt: DateTime.fromEpochSeconds(1791000000),
      },
      {
        span: "week",
        usedRatio: 0.5,
        resetsAt: DateTime.fromEpochSeconds(1791500000),
      },
    ])
    expect(app.requests.map((r) => r.method)).toEqual(["initialize", "account/rateLimits/read"])
    expect(app.commands).toHaveLength(1)
    expect(app.commands[0]).toMatchObject({ command: "codex", args: ["app-server"] })
    expect(app.released.count).toBe(1)
  })

  test("passes CODEX_HOME to the app-server child when options.home is set", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [appServer],
    })

    const snapshot = await run(readCodexCli(account, source, { home: "/custom/codex" }), {
      appServer: app,
    })

    expect(snapshot.via).toBe("cli")
    expect(app.commands).toHaveLength(1)
    expect(app.commands[0]).toMatchObject({
      command: "codex",
      args: ["app-server"],
      options: { env: { CODEX_HOME: "/custom/codex" } },
    })
  })

  test("reads rate limits from top-level rateLimits without rateLimitsByLimitId", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [
        {
          rateLimits: {
            primary: { usedPercent: 15, windowDurationMins: 300, resetsAt: 1791000000 },
            secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: 1791500000 },
            planType: "plus",
          },
        },
      ],
    })

    const snapshot = await run(readCodexCli(account, source), { appServer: app })

    expect(snapshot.via).toBe("cli")
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.15,
        resetsAt: DateTime.fromEpochSeconds(1791000000),
      },
      {
        span: "week",
        usedRatio: 0.5,
        resetsAt: DateTime.fromEpochSeconds(1791500000),
      },
    ])
  })

  test("retries once on an empty answer before succeeding", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [{ rateLimits: {} }, appServer],
    })

    const snapshot = await run(readCodex(), { appServer: app })

    expect(snapshot.via).toBe("cli")
    expect(app.requests.map((r) => r.method)).toEqual([
      "initialize",
      "account/rateLimits/read",
      "account/rateLimits/read",
    ])
    expect(snapshot.windows).toHaveLength(2)
  })

  test("handles weekly-only primary with null secondary via CLI", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [appServerWeeklyOnly],
    })

    const snapshot = await run(readCodex(), { appServer: app })

    expect(snapshot.via).toBe("cli")
    expect(snapshot.account.plan).toBe("pro")
    expect(snapshot.windows).toEqual([
      {
        span: "week",
        usedRatio: 0.4,
        resetsAt: DateTime.fromEpochSeconds(1791500000),
      },
    ])
  })

  test("skips JSON-RPC notifications and matches responses by id", async () => {
    const app = fakeAppServer({
      notifications: [
        { jsonrpc: "2.0", method: "remoteControl/status/changed", params: {} },
        { jsonrpc: "2.0", method: "account/updated", params: {} },
      ],
      rateLimitsResponses: [appServer],
    })

    const snapshot = await run(readCodex(), { appServer: app })

    expect(snapshot.via).toBe("cli")
    expect(snapshot.windows).toHaveLength(2)
  })

  test("fails with unreachable when codex app-server initialize returns an error", async () => {
    const app = fakeAppServer({
      initializeError: { code: -32603, message: "Initialize failed" },
    })

    const result = await run(Effect.result(readCodexCli(account, source)), { appServer: app })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "unreachable" },
    })
  })

  test("fails with unreachable when account/rateLimits/read returns a JSON-RPC error", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [{ error: { code: -32000, message: "Rate limit read failure" } }],
    })

    const result = await run(Effect.result(readCodexCli(account, source)), { appServer: app })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "unreachable" },
    })
  })

  test.each([[{ windowDurationMins: 300 }], [{ windowDurationMins: 300, usedPercent: "50" }]])(
    "rejects malformed CLI window with shape-changed when usedPercent is missing or wrong type",
    async (primary) => {
      const app = fakeAppServer({
        rateLimitsResponses: [
          {
            rateLimitsByLimitId: {
              codex: {
                primary,
              },
            },
          },
        ],
      })

      const result = await run(Effect.result(readCodexCli(account, source)), { appServer: app })

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { reason: "shape-changed" },
      })
    },
  )

  test("does not fall back to non-codex limit_ids like premium", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [
        {
          rateLimitsByLimitId: {
            premium: {
              primary: { usedPercent: 10, windowDurationMins: 300 },
            },
          },
        },
        {
          rateLimitsByLimitId: {
            premium: {
              primary: { usedPercent: 10, windowDurationMins: 300 },
            },
          },
        },
      ],
    })

    const result = await run(Effect.result(readCodexCli(account, source)), { appServer: app })

    expect(result._tag).toBe("Failure")

    if (result._tag === "Failure") {
      expect(result.failure.reason).toBe("shape-changed")
    }
  })
})

describe("Codex Files fallback", () => {
  test("reads newest rollout-*.jsonl token_count event with limit_id codex and sets observedAt to event time", async () => {
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl": rolloutContent,
    })

    // CLI fails, endpoint fails
    const app = fakeAppServer({ spawnFailure: true })
    const snapshot = await run(readCodex(), {
      files,
      appServer: app,
      responses: [{ status: 500 }],
    })

    expect(snapshot.via).toBe("files")
    expect(snapshot.account).toEqual({
      id: "openai:account-placeholder",
      plan: "plus",
      sources: [{ _tag: "codex", home: "/home/fake/.codex" }],
    })
    expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T03:30:00.000Z")
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.25,
        resetsAt: DateTime.fromEpochSeconds(1791005000),
      },
      {
        span: "week",
        usedRatio: 0.6,
        resetsAt: DateTime.fromEpochSeconds(1791505000),
      },
    ])
  })

  test("reads an unwrapped token_count rollout line", async () => {
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl":
        '{"type":"token_count","timestamp":"2026-10-03T03:30:00.000Z","rate_limits":{"limit_id":"codex","plan_type":"plus","primary":{"used_percent":25,"window_minutes":300,"resets_at":1791005000},"secondary":{"used_percent":60,"window_minutes":10080,"resets_at":1791505000}}}',
    })

    const snapshot = await run(readCodexFiles(account, source), { files })

    expect(snapshot.via).toBe("files")
    expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T03:30:00.000Z")
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.25,
        resetsAt: DateTime.fromEpochSeconds(1791005000),
      },
      {
        span: "week",
        usedRatio: 0.6,
        resetsAt: DateTime.fromEpochSeconds(1791505000),
      },
    ])
  })

  test.each([
    '{"type":"event_msg","timestamp":"2026-10-03T03:30:00.000Z","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"window_minutes":300}}}}',
    '{"type":"event_msg","timestamp":"2026-10-03T03:30:00.000Z","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"window_minutes":300,"used_percent":"foo"}}}}',
  ])("rejects malformed rollout window with shape-changed", async (line) => {
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl": line,
    })

    const result = await run(Effect.result(readCodexFiles(account, source)), { files })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "shape-changed" },
    })
  })
})

describe("Codex fall-through order cli -> endpoint -> files", () => {
  test("prefers CLI when CLI succeeds", async () => {
    const app = fakeAppServer({ rateLimitsResponses: [appServer] })
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl": rolloutContent,
    })

    const snapshot = await run(readCodex(), {
      appServer: app,
      files,
      responses: [{ body: openaiUsage }],
    })

    expect(snapshot.via).toBe("cli")
  })

  test("falls through to endpoint when CLI fails or returns empty twice", async () => {
    const app = fakeAppServer({
      rateLimitsResponses: [{ rateLimits: {} }, { rateLimits: {} }],
    })

    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl": rolloutContent,
    })

    const snapshot = await run(readCodex(), {
      appServer: app,
      files,
      responses: [{ body: openaiUsage }],
    })

    expect(snapshot.via).toBe("endpoint")
  })

  test("falls through to files when CLI and endpoint fail", async () => {
    const app = fakeAppServer({ spawnFailure: true })
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
      "/home/fake/.codex/sessions/s1/rollout-1.jsonl": rolloutContent,
    })

    const snapshot = await run(readCodex(), {
      appServer: app,
      files,
      responses: [{ status: 500 }],
    })

    expect(snapshot.via).toBe("files")
  })

  test("fails when CLI, endpoint and files all fail", async () => {
    const app = fakeAppServer({ spawnFailure: true })
    const files = fakeFiles({
      "/home/fake/.codex/auth.json": raw,
    })

    const result = await run(Effect.result(readCodex()), {
      appServer: app,
      files,
      responses: [{ status: 500 }],
    })

    expect(result._tag).toBe("Failure")
  })
})
