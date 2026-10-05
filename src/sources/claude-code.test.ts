import { describe, expect, test } from "bun:test"
import {
  ConfigProvider,
  DateTime,
  Effect,
  type FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Schema,
} from "effect"
import { TestClock } from "effect/testing"
import { Anthropic, AnthropicCredential } from "./anthropic.ts"
import { discoverClaudeCode, Keychain, readClaudeCode } from "./claude-code.ts"
import { type FakeResponse, fakeFiles, fakeHttp, fakeKeychain, fakeSecurity } from "./testing.ts"
import changed from "./testing/claude-changed.json"
import stored from "./testing/claude-credentials.json"
import enterprise from "./testing/claude-enterprise.json"
import max from "./testing/claude-max.json"
import pro from "./testing/claude-pro.json"
import profile from "./testing/claude-profile.json"

const raw = JSON.stringify(stored)
const start = "2026-10-03T04:00:00Z"

const run = <A, E>(
  body: Effect.Effect<A, E, Anthropic | Keychain | FileSystem.FileSystem | Path.Path>,
  options: {
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly keychain?: ReturnType<typeof fakeKeychain>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
  } = {},
) => {
  const http = fakeHttp(options.responses ?? [])
  const keychain = options.keychain ?? fakeKeychain(raw)
  const files = options.files ?? fakeFiles({})

  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(keychain.layer),
    Effect.provide(files.layer),
    Effect.provide(Path.layer),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )
}

describe("Claude Code discovery", () => {
  test("prefers Keychain and discards the refresh token", async () => {
    const files = fakeFiles({ "/home/fake/.claude/.credentials.json": "invalid" })
    const login = await run(discoverClaudeCode(), { files })

    expect(login.source).toEqual({ _tag: "claude-code", configDir: "/home/fake/.claude" })
    expect(Redacted.value(login.credential.accessToken)).toBe("REDACTED-access-token")
    expect("refreshToken" in login.credential).toBe(false)
    expect(JSON.stringify(login)).not.toContain("REDACTED-access-token")
    expect(() => Schema.encodeSync(AnthropicCredential)(login.credential)).toThrow()
    expect(files.reads).toEqual([])
  })

  test.each([
    fakeKeychain(),
    fakeKeychain(undefined, true),
    fakeKeychain('{"mcpOAuth":{}}'),
    fakeKeychain("invalid"),
  ])("falls back to the file when Keychain has no usable login", async (keychain) => {
    const files = fakeFiles({ "/home/fake/.claude/.credentials.json": raw })
    const login = await run(discoverClaudeCode(), { keychain, files })

    expect(login.credential.subscriptionType).toBe("max")
    expect(files.reads).toEqual(["/home/fake/.claude/.credentials.json"])
  })

  test("honours CLAUDE_CONFIG_DIR, then an explicit override", async () => {
    for (const explicit of [undefined, "/custom/profile"]) {
      const directory = explicit ?? "/env/profile"
      const files = fakeFiles({ [`${directory}/.credentials.json`]: raw })
      const login = await run(
        discoverClaudeCode(explicit === undefined ? undefined : { configDir: explicit }),
        { keychain: fakeKeychain(), files, env: { CLAUDE_CONFIG_DIR: "/env/profile" } },
      )

      expect(login.source.configDir).toBe(directory)
      expect(files.reads).toEqual([`${directory}/.credentials.json`])
    }
  })

  test("reports missing credentials", async () => {
    const result = await run(Effect.result(discoverClaudeCode()), { keychain: fakeKeychain() })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })

  test("distinguishes unreadable credentials from an absent login", async () => {
    const result = await run(Effect.result(discoverClaudeCode()), {
      keychain: fakeKeychain(),
      files: fakeFiles({}, true),
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })

  test.each(["not json", '{"claudeAiOauth":{"accessToken":"REDACTED-bad-token"}}'])(
    "malformed credentials produce safe decode diagnostics",
    async (text) => {
      const result = await run(Effect.result(discoverClaudeCode()), {
        keychain: fakeKeychain(),
        files: fakeFiles({ "/home/fake/.claude/.credentials.json": text }),
      })

      expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
      expect(JSON.stringify(result)).not.toContain("REDACTED-bad-token")
    },
  )

  test("does not need HOME when a directory is supplied", async () => {
    const login = await run(discoverClaudeCode({ configDir: "/explicit" }), { env: {} })

    expect(login.source.configDir).toBe("/explicit")
    const result = await run(Effect.result(discoverClaudeCode()), { env: {} })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })

  test("skipKeychain reads the directory file without consulting the Keychain", async () => {
    const extra = JSON.stringify({
      claudeAiOauth: { ...stored.claudeAiOauth, accessToken: "REDACTED-extra-token" },
    })

    const keychain = fakeKeychain(raw)
    const files = fakeFiles({ "/extra/.credentials.json": extra })
    const login = await run(discoverClaudeCode({ configDir: "/extra", skipKeychain: true }), {
      keychain,
      files,
    })

    expect(login.source.configDir).toBe("/extra")
    expect(Redacted.value(login.credential.accessToken)).toBe("REDACTED-extra-token")
    expect(keychain.calls.count).toBe(0)
  })

  test("skipKeychain with an absent file reports the file, not the Keychain", async () => {
    const keychain = fakeKeychain(raw)
    const result = await run(
      Effect.result(discoverClaudeCode({ configDir: "/extra", skipKeychain: true })),
      { keychain, files: fakeFiles({}) },
    )

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "no-credential", detail: "Claude credential file is absent" },
    })
    expect(keychain.calls.count).toBe(0)
  })
})

describe("Keychain adapter", () => {
  test("uses a fixed read-only security command and closes its process scope", async () => {
    const security = fakeSecurity(raw)
    const value = await Effect.flatMap(Keychain, (keychain) => keychain.read).pipe(
      Effect.provide(Keychain.layer.pipe(Layer.provide(security.layer))),
      Effect.runPromise,
    )

    if (process.platform !== "darwin") {
      expect(Option.isNone(value)).toBe(true)
      expect(security.commands).toEqual([])

      return
    }

    expect(Option.getOrUndefined(value)).toBe(raw)
    expect(security.commands).toHaveLength(1)
    expect(security.commands[0]).toMatchObject({
      command: "/usr/bin/security",
      args: ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
      options: { stderr: "ignore" },
    })
    expect(security.released.count).toBe(1)
  })

  const macTest = process.platform === "darwin" ? test : test.skip

  macTest.each([44, 1])("treats Keychain exit %s as absence or failure", async (exit) => {
    const security = fakeSecurity("REDACTED-output", exit)
    const result = await Effect.flatMap(Keychain, (keychain) => Effect.result(keychain.read)).pipe(
      Effect.provide(Keychain.layer.pipe(Layer.provide(security.layer))),
      Effect.runPromise,
    )

    if (exit === 44) {
      expect(result._tag).toBe("Success")

      if (result._tag === "Success") expect(Option.isNone(result.success)).toBe(true)
    } else expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })

    expect(JSON.stringify(result)).not.toContain("REDACTED-output")
    expect(security.released.count).toBe(1)
  })
})

describe("Claude Code source", () => {
  test.each([
    { tier: "default_claude_max_5x", plan: "max_5x" },
    { tier: "default_claude_max_20x", plan: "max_20x" },
  ])(
    "reads a Max account with normalized ($plan), scoped and absent windows",
    async ({ tier, plan }) => {
      const maxCreds = JSON.stringify({
        claudeAiOauth: { ...stored.claudeAiOauth, rateLimitTier: tier },
      })

      const snapshot = await run(readClaudeCode(), {
        keychain: fakeKeychain(maxCreds),
        responses: [{ body: profile }, { body: max }],
      })

      expect(snapshot.account).toEqual({
        id: "anthropic:organization-placeholder",
        plan,
        sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
      })
      expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
      expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T04:00:00.000Z")
      expect(snapshot.windows).toEqual([
        { span: "5h", usedRatio: 0.375, resetsAt: DateTime.makeUnsafe("2026-10-03T09:00:00Z") },
        { span: "week", usedRatio: 0.62, resetsAt: DateTime.makeUnsafe("2026-10-09T04:00:00Z") },
        { span: "week", scope: "opus", usedRatio: 0 },
        { span: "week", scope: "oauth_apps", usedRatio: 0.125 },
      ])
      expect(JSON.stringify(snapshot)).not.toContain("REDACTED-access-token")
      expect(JSON.stringify(snapshot)).not.toContain("REDACTED@example.invalid")
    },
  )

  test.each([
    { tier: "default_claude_max_5x", plan: "max_5x" },
    { tier: "default_claude_max_20x", plan: "max_20x" },
  ])("normalizes tier-only login without subscription to $plan", async ({ tier, plan }) => {
    const tierOnlyCreds = JSON.stringify({
      claudeAiOauth: {
        ...stored.claudeAiOauth,
        subscriptionType: null,
        rateLimitTier: tier,
      },
    })

    const account = await run(
      Effect.gen(function* () {
        const login = yield* discoverClaudeCode()

        return yield* (yield* Anthropic).resolve(login.credential, login.source)
      }),
      { keychain: fakeKeychain(tierOnlyCreds), responses: [{ body: profile }] },
    )

    expect(account.plan).toBe(plan)
  })

  test("reads a Pro account from recorded live fixture with active windows and ignored breakdown", async () => {
    const proCreds = JSON.stringify({
      claudeAiOauth: {
        ...stored.claudeAiOauth,
        subscriptionType: "pro",
        rateLimitTier: "default_claude_ai",
      },
    })

    const snapshot = await run(readClaudeCode(), {
      keychain: fakeKeychain(proCreds),
      responses: [{ body: profile }, { body: pro }],
    })

    expect(snapshot.account).toEqual({
      id: "anthropic:organization-placeholder",
      plan: "pro",
      sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
    })
    expect(snapshot.windows).toEqual([
      {
        span: "5h",
        usedRatio: 0.36,
        resetsAt: DateTime.makeUnsafe("2026-10-03T08:30:00.000000+00:00"),
      },
      {
        span: "week",
        usedRatio: 0.89,
        resetsAt: DateTime.makeUnsafe("2026-10-04T12:00:00.000000+00:00"),
      },
    ])
    expect(JSON.stringify(snapshot)).not.toContain("REDACTED-access-token")
    expect(JSON.stringify(snapshot)).not.toContain("REDACTED@example.invalid")
  })

  test("enterprise with a Max tier and no windows is unsupported", async () => {
    const credential = JSON.stringify({
      claudeAiOauth: { ...stored.claudeAiOauth, subscriptionType: "enterprise" },
    })

    const result = await run(Effect.result(readClaudeCode()), {
      keychain: fakeKeychain(credential),
      responses: [{ body: profile }, { body: enterprise }],
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
    const account = await run(
      Effect.gen(function* () {
        const login = yield* discoverClaudeCode()

        return yield* (yield* Anthropic).resolve(login.credential, login.source)
      }),
      { keychain: fakeKeychain(credential), responses: [{ body: profile }] },
    )

    expect(account.plan).toBe("enterprise")
  })

  test.each([
    { patch: { expiresAt: Date.parse(start) }, reason: "auth-expired" },
    { patch: { scopes: ["user:inference"] }, reason: "unsupported-plan" },
  ])("rejects $reason before any HTTP request", async ({ patch, reason }) => {
    const http = fakeHttp([])
    const login = Schema.decodeUnknownSync(AnthropicCredential)({
      ...stored.claudeAiOauth,
      ...patch,
    })

    const source = { _tag: "claude-code", configDir: "/fake" } as const
    const result = await run(
      Effect.gen(function* () {
        const provider = yield* Anthropic

        return yield* Effect.result(provider.resolve(login, source))
      }).pipe(Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer)))),
    )

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason } })
    expect(http.requests).toEqual([])
  })

  test("changed usage shape is a decode failure without rejected values", async () => {
    const result = await run(Effect.result(readClaudeCode()), {
      responses: [{ body: profile }, { body: changed }],
    })

    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(result)).toContain("utilization")
    expect(JSON.stringify(result)).not.toContain("REDACTED-unexpected-value")
  })
})
