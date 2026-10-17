import { describe, expect, test } from "bun:test"
import type { FileSystem } from "effect"
import {
  ConfigProvider,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Path,
  Redacted,
  Schema,
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http"
import { TestClock } from "effect/testing"
import {
  discoverMuse,
  Muse,
  MuseCredential,
  MuseKeychain,
  MuseKeyResponse,
  museAuthEmail,
  readMuse,
} from "./muse.ts"
import {
  type FakeResponse,
  fakeFiles,
  fakeHttp,
  fakeMuseKeychain,
  fakeSecurity,
} from "./testing.ts"
import key from "./testing/muse-key.json"

describe("muse key response", () => {
  test("decodes the recorded quota shape", () => {
    const body = Schema.decodeUnknownSync(MuseKeyResponse)(key)

    expect(body.is_subs_active).toBe(true)
    expect(body.user_email).toBe("user@example.com")
    expect(body.subs_tier_name).toBe("Recorded Tier")
    expect(body.subs_usage?.window).toEqual({
      used_percent: 10,
      window_duration_mins: 300,
      resets_at: 1791094254,
    })
    expect(body.subs_usage?.weekly).toEqual({ used_percent: 73, resets_at: 1791158400 })
  })
})

const token = "muse-access-token"
const home = "/home/fake"

const run = <A, E>(
  body: Effect.Effect<A, E, Muse | MuseKeychain | FileSystem.FileSystem | Path.Path>,
  options: {
    readonly keychain?: ReturnType<typeof fakeMuseKeychain>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly http?: {
      requests: HttpClientRequest.HttpClientRequest[]
      layer: Layer.Layer<HttpClient.HttpClient>
    }
  } = {},
) => {
  const keychain = options.keychain ?? fakeMuseKeychain()
  const files = options.files ?? fakeFiles({})

  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-10-03T04:00:00Z"))

    return yield* body
  }).pipe(
    Effect.provide(
      Muse.layer.pipe(Layer.provide((options.http ?? fakeHttp(options.responses ?? [])).layer)),
    ),
    Effect.provide(keychain.layer),
    Effect.provide(files.layer),
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: home }))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )
}

const oauthFile = JSON.stringify({
  providers: {
    meta: { access_token: token, mechanism: "oauth", refresh_token: "REDACTED-refresh" },
  },
})

const keychainSecret = JSON.stringify({
  secret_schema_version: 1,
  api_key: "api-key-placeholder",
  access_token: "keychain-access-token",
})

test("reads the oauth file and drops the refresh token", async () => {
  const files = fakeFiles({ [`${home}/.config/muse/auth.json`]: oauthFile })
  const keychain = fakeMuseKeychain(keychainSecret)
  const login = await run(discoverMuse(), { files, keychain, env: { HOME: home } })

  expect(login.source).toEqual({ _tag: "muse", configDir: `${home}/.config/muse` })
  expect(Redacted.value(login.credential.accessToken)).toBe(token)
  expect(JSON.stringify(login)).not.toContain(token)
  expect(JSON.stringify(login)).not.toContain("REDACTED-refresh")
  expect(() => Schema.encodeSync(MuseCredential)(login.credential)).toThrow()
  expect(keychain.calls.count).toBe(0)
  expect(files.reads).toEqual([`${home}/.config/muse/auth.json`])
})

test.each([
  [{ HOME: home, MUSE_AUTH_PATH: "/override/auth.json" }, "/override/auth.json", "/override"],
  [{ HOME: home, XDG_CONFIG_HOME: "/xdg" }, "/xdg/muse/auth.json", "/xdg/muse"],
  [
    { HOME: home, XDG_CONFIG_HOME: "relative" },
    `${home}/.config/muse/auth.json`,
    `${home}/.config/muse`,
  ],
] as const)("resolves auth path %j", async (env, file, dir) => {
  const files = fakeFiles({ [file]: oauthFile })
  const login = await run(discoverMuse(), { files, keychain: fakeMuseKeychain(), env })

  expect(login.source.configDir).toBe(dir)
  expect(files.reads).toEqual([file])
})

test("an explicit configDir beats MUSE_AUTH_PATH", async () => {
  const files = fakeFiles({ "/explicit/auth.json": oauthFile })
  const login = await run(discoverMuse({ configDir: "/explicit" }), {
    files,
    env: { MUSE_AUTH_PATH: "/override/auth.json" },
  })

  expect(login.source).toEqual({ _tag: "muse", configDir: "/explicit" })
  expect(files.reads).toEqual(["/explicit/auth.json"])
})

test("an absent file does not open the Keychain", async () => {
  const keychain = fakeMuseKeychain(keychainSecret)
  const result = await run(Effect.result(discoverMuse()), {
    keychain,
    env: { HOME: home },
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-credential", detail: "Muse auth file is absent" },
  })
  expect(keychain.calls.count).toBe(0)
})

test("an unreadable file is unreachable and does not open the Keychain", async () => {
  const keychain = fakeMuseKeychain(keychainSecret)
  const result = await run(Effect.result(discoverMuse()), {
    keychain,
    files: fakeFiles({}, true),
    env: { HOME: home },
  })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  expect(keychain.calls.count).toBe(0)
})

test("a non-oauth mechanism is an API-key login", async () => {
  const files = fakeFiles({
    [`${home}/.config/muse/auth.json`]: JSON.stringify({
      providers: { meta: { access_token: token, mechanism: "api_key" } },
    }),
  })

  const keychain = fakeMuseKeychain(keychainSecret)
  const result = await run(Effect.result(discoverMuse()), { files, keychain, env: { HOME: home } })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unsupported-plan", detail: "Muse API-key login has no subscription" },
  })
  expect(keychain.calls.count).toBe(0)
  expect(JSON.stringify(result)).not.toContain(token)
})

test("a file without a token reads the Keychain access token", async () => {
  const files = fakeFiles({
    [`${home}/.config/muse/auth.json`]: JSON.stringify({
      providers: { meta: { mechanism: "oauth", storage: "keychain" } },
    }),
  })

  const login = await run(discoverMuse({ allowKeychain: true }), {
    files,
    keychain: fakeMuseKeychain(keychainSecret),
    env: { HOME: home },
  })

  expect(Redacted.value(login.credential.accessToken)).toBe("keychain-access-token")
  expect(JSON.stringify(login)).not.toContain("api-key-placeholder")
  expect(JSON.stringify(login)).not.toContain("keychain-access-token")
})

test("a Keychain item with only an API key is unsupported-plan", async () => {
  const files = fakeFiles({
    [`${home}/.config/muse/auth.json`]: JSON.stringify({
      providers: { meta: { storage: "keychain" } },
    }),
  })

  const result = await run(Effect.result(discoverMuse({ allowKeychain: true })), {
    files,
    keychain: fakeMuseKeychain(JSON.stringify({ api_key: "api-key-placeholder" })),
    env: { HOME: home },
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unsupported-plan", detail: "Muse API-key login has no subscription" },
  })
  expect(JSON.stringify(result)).not.toContain("api-key-placeholder")
})

test("skipKeychain does not read the default item", async () => {
  const keychain = fakeMuseKeychain(keychainSecret)
  const files = fakeFiles({
    "/extra/auth.json": JSON.stringify({ providers: { meta: { storage: "keychain" } } }),
  })

  const result = await run(
    Effect.result(discoverMuse({ configDir: "/extra", skipKeychain: true })),
    { files, keychain },
  )

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-credential", detail: "Muse auth file has no access token" },
  })
  expect(keychain.calls.count).toBe(0)
})

test("uses a fixed read-only security command", async () => {
  const security = fakeSecurity(keychainSecret)
  const value = await Effect.flatMap(MuseKeychain, (kc) => kc.read).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.runPromise,
  )

  if (process.platform !== "darwin") {
    expect(Option.isNone(value)).toBe(true)
    expect(security.commands).toEqual([])

    return
  }

  expect(Option.getOrUndefined(value)).toBe(keychainSecret)
  expect(security.commands[0]).toMatchObject({
    command: "/usr/bin/security",
    args: ["find-generic-password", "-s", "ai.meta.dev.credentials", "-w"],
    options: { stderr: "ignore" },
  })
  expect(security.released.count).toBe(1)
})

const macTest = process.platform === "darwin" ? test : test.skip

macTest("waits two minutes for a person to answer the Keychain prompt", async () => {
  const security = fakeSecurity("", 0, true)
  const result = await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      Effect.flatMap(MuseKeychain, (kc) => Effect.result(kc.read)),
    )

    yield* TestClock.adjust("1 minute")
    const early = fiber.pollUnsafe()

    yield* TestClock.adjust("1 minute")

    return { early, outcome: yield* Fiber.join(fiber) }
  }).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

  expect(result.early).toBeUndefined()
  expect(result.outcome).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unreachable", detail: "Muse Keychain item could not be read" },
  })
})

macTest("shares one Keychain read, so a run reads the item once", async () => {
  const security = fakeSecurity(keychainSecret)

  await Effect.gen(function* () {
    const kc = yield* MuseKeychain

    yield* kc.read
    yield* kc.read
  }).pipe(Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))), Effect.runPromise)
  expect(security.commands).toHaveLength(1)
})

macTest("looks the item up by its attributes only, which never prompts", async () => {
  const security = fakeSecurity("REDACTED-attributes")
  const present = await Effect.flatMap(MuseKeychain, (kc) => kc.exists).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.runPromise,
  )

  expect(present).toBe(true)
  expect(security.commands[0]).toMatchObject({
    command: "/usr/bin/security",
    args: ["find-generic-password", "-s", "ai.meta.dev.credentials"],
    options: { stdout: "ignore", stderr: "ignore" },
  })
})

macTest("an absent item does not exist", async () => {
  const security = fakeSecurity("", 44)
  const present = await Effect.flatMap(MuseKeychain, (kc) => kc.exists).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.runPromise,
  )

  expect(present).toBe(false)
})

test("a Keychain login needs approval and nothing prompts", async () => {
  const keychain = fakeMuseKeychain(keychainSecret)
  const result = await run(Effect.result(discoverMuse()), {
    files: fakeFiles({
      [`${home}/.config/muse/auth.json`]: JSON.stringify({
        providers: { meta: { mechanism: "oauth", storage: "keychain" } },
      }),
    }),
    keychain,
    env: { HOME: home },
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: {
      reason: "needs-approval",
      detail: "Muse token is in the macOS Keychain; reading it shows a password prompt",
    },
  })
  expect(keychain.calls).toEqual({ count: 0, exists: 1 })
})

test("without approval, a token-less file and no Keychain item is no-credential", async () => {
  const keychain = fakeMuseKeychain()
  const result = await run(Effect.result(discoverMuse()), {
    files: fakeFiles({
      [`${home}/.config/muse/auth.json`]: JSON.stringify({
        providers: { meta: { mechanism: "oauth", storage: "keychain" } },
      }),
    }),
    keychain,
    env: { HOME: home },
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-credential", detail: "Muse auth file has no access token" },
  })
  expect(keychain.calls.count).toBe(0)
})

test("the auth file's email names a login awaiting approval", async () => {
  const files = fakeFiles({
    [`${home}/.config/muse/auth.json`]: JSON.stringify({
      providers: { meta: { mechanism: "oauth", user_email: "user@example.com" } },
    }),
    "/blank/auth.json": JSON.stringify({ providers: { meta: { user_email: " " } } }),
  })

  expect(await run(museAuthEmail(), { files })).toEqual(Option.some("user@example.com"))
  expect(await run(museAuthEmail({ configDir: "/blank" }), { files })).toEqual(Option.none())
  expect(await run(museAuthEmail({ configDir: "/absent" }), { files })).toEqual(Option.none())
})

const tokenLess = {
  [`${home}/.config/muse/auth.json`]: JSON.stringify({
    providers: { meta: { storage: "keychain" } },
  }),
}

test("missing HOME with no override is unreachable", async () => {
  const result = await run(Effect.result(discoverMuse()), { env: {} })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: {
      reason: "unreachable",
      detail: "Muse config directory could not be determined",
    },
  })
})

test("malformed auth JSON is shape-changed", async () => {
  const files = fakeFiles({ [`${home}/.config/muse/auth.json`]: "not json REDACTED-bad" })
  const result = await run(Effect.result(discoverMuse()), { files, env: { HOME: home } })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  expect(JSON.stringify(result)).not.toContain("REDACTED-bad")
})

test("an access token without mechanism is shape-changed", async () => {
  const files = fakeFiles({
    [`${home}/.config/muse/auth.json`]: JSON.stringify({
      providers: { meta: { access_token: "REDACTED-bad" } },
    }),
  })

  const keychain = fakeMuseKeychain(keychainSecret)
  const result = await run(Effect.result(discoverMuse()), { files, keychain, env: { HOME: home } })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  expect(keychain.calls.count).toBe(0)
  expect(JSON.stringify(result)).not.toContain("REDACTED-bad")
})

test("a Keychain failure surfaces unreachable", async () => {
  const result = await run(Effect.result(discoverMuse({ allowKeychain: true })), {
    files: fakeFiles(tokenLess),
    keychain: fakeMuseKeychain(undefined, true),
    env: { HOME: home },
  })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
})

test("an empty Keychain after a token-less file is no-credential", async () => {
  const result = await run(Effect.result(discoverMuse({ allowKeychain: true })), {
    files: fakeFiles(tokenLess),
    keychain: fakeMuseKeychain(),
    env: { HOME: home },
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-credential", detail: "Muse auth file has no access token" },
  })
})

macTest.each([44, 1])("Keychain exit %s", async (exit) => {
  const security = fakeSecurity("REDACTED-output", exit)
  const result = await Effect.flatMap(MuseKeychain, (kc) => Effect.result(kc.read)).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.runPromise,
  )

  if (exit === 44) {
    expect(result._tag).toBe("Success")

    if (result._tag === "Success") expect(Option.isNone(result.success)).toBe(true)
  } else {
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  }

  expect(JSON.stringify(result)).not.toContain("REDACTED-output")
  expect(security.released.count).toBe(1)
})

test("reads rolling and weekly windows from the recorded fixture", async () => {
  const http = fakeHttp([{ body: key }])
  const files = fakeFiles({ "/m/auth.json": oauthFile })
  const snapshot = await run(readMuse({ configDir: "/m" }), {
    http,
    files,
    keychain: fakeMuseKeychain(),
  })

  const req = http.requests[0]

  expect([req?.method, req?.url]).toEqual(["POST", "https://api.meta.ai/muse-code/key"])
  expect(req?.headers.authorization).toBe(`Bearer ${token}`)
  expect(req?.headers["x-api-version"]).toBe("1.0.0")
  expect(req?.body._tag).toBe("Uint8Array")

  if (req?.body._tag === "Uint8Array") {
    expect(new TextDecoder().decode(req.body.body)).toBe('{"onboard":false}')
  }

  expect(snapshot.account).toEqual({
    id: "muse:user@example.com",
    plan: "Recorded Tier",
    sources: [{ _tag: "muse", configDir: "/m" }],
  })
  expect(snapshot.windows).toEqual([
    { span: "5h", usedRatio: 0.1, resetsAt: DateTime.fromEpochSeconds(1791094254) },
    { span: "week", usedRatio: 0.73, resetsAt: DateTime.fromEpochSeconds(1791158400) },
  ])
  expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
  expect(DateTime.formatIso(snapshot.observedAt)).toBe("2026-10-03T04:00:00.000Z")
  expect(JSON.stringify(snapshot)).not.toContain(token)
  expect(JSON.stringify(snapshot)).not.toContain("api-key-placeholder")
})

test("refuses redirects", async () => {
  let redirect: string | undefined
  const client = HttpClient.make((request, _url, _signal, fiber) => {
    redirect = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit)?.redirect

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response(JSON.stringify(key), { status: 200 })),
    )
  })

  await run(readMuse({ configDir: "/m" }), {
    http: { requests: [], layer: Layer.succeed(HttpClient.HttpClient, client) },
    files: fakeFiles({ "/m/auth.json": oauthFile }),
  })
  expect(redirect).toBe("error")
})

test("a 302 is unreachable and is not followed", async () => {
  const http = fakeHttp([{ status: 302, headers: { location: "https://evil.example/key" } }])
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    http,
    files: fakeFiles({ "/m/auth.json": oauthFile }),
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unreachable", detail: "Muse key refused a redirect" },
  })
  expect(http.requests).toHaveLength(1)
})

test("an inactive subscription is unsupported-plan", async () => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [{ body: { ...key, is_subs_active: false } }],
    files: fakeFiles({ "/m/auth.json": oauthFile }),
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unsupported-plan", detail: "Muse subscription is inactive" },
  })
})

test("a missing weekly window stays absent", async () => {
  const snapshot = await run(readMuse({ configDir: "/m" }), {
    responses: [{ body: { ...key, subs_usage: { window: key.subs_usage.window } } }],
    files: fakeFiles({ "/m/auth.json": oauthFile }),
  })

  expect(snapshot.windows.map((window) => window.span)).toEqual(["5h"])
})

test("an API-key login makes no HTTP request", async () => {
  const http = fakeHttp([])
  const files = fakeFiles({
    "/m/auth.json": JSON.stringify({
      providers: { meta: { access_token: token, mechanism: "api_key" } },
    }),
  })

  const result = await run(Effect.result(readMuse({ configDir: "/m" })), { http, files })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
  expect(http.requests).toEqual([])
})

const museFile = { files: fakeFiles({ "/m/auth.json": oauthFile }) }

test("classifies the rolling window from its duration", async () => {
  const read = (window: Record<string, unknown>) =>
    run(readMuse({ configDir: "/m" }), {
      responses: [{ body: { ...key, subs_usage: { window } } }],
      ...museFile,
    })

  const over = await read({ used_percent: 150, window_duration_mins: 300 })

  expect(over.windows[0]?.usedRatio).toBe(1)
  const asWeek = await read({ used_percent: 10, window_duration_mins: 10080 })

  expect(asWeek.windows[0]?.span).toBe("week")
  expect(await read({ used_percent: 10 })).toMatchObject({
    windows: [{ span: "5h", usedRatio: 0.1 }],
  })
})

test("an active subscription with no windows is no-windows", async () => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [{ body: { ...key, subs_usage: {} } }],
    ...museFile,
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-windows", detail: "Muse reported no quota windows" },
  })
})

test("an active subscription with no subs_usage is no-windows", async () => {
  const body: Record<string, unknown> = { ...key }

  delete body.subs_usage
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [{ body }],
    ...museFile,
  })

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "no-windows", detail: "Muse reported no quota windows" },
  })
})

test.each(["is_subs_active", "user_email"] as const)(
  "missing %s is shape-changed",
  async (field) => {
    const body: Record<string, unknown> = { ...key, leaked: "REDACTED-bad" }

    delete body[field]
    const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
      responses: [{ body }],
      ...museFile,
    })

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { reason: "shape-changed", detail: `Muse key: ${field} is absent` },
    })
    expect(JSON.stringify(result)).not.toContain("REDACTED-bad")
  },
)

test("a bad window field is shape-changed without the rejected value", async () => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [
      {
        body: { ...key, subs_usage: { window: { used_percent: "REDACTED-bad" } } },
      },
    ],
    ...museFile,
  })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  expect(JSON.stringify(result)).toContain("used_percent")
  expect(JSON.stringify(result)).not.toContain("REDACTED-bad")
})

test.each([
  [{ status: 401 }, "auth-expired"],
  [{ status: 403 }, "unsupported-plan"],
  [{ status: 500 }, "unreachable"],
  [{ transportFailure: true }, "unreachable"],
] as const)("maps %j to %s", async (response, reason) => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [response],
    ...museFile,
  })

  expect(result).toMatchObject({ _tag: "Failure", failure: { reason } })
  expect(JSON.stringify(result)).not.toContain(token)
})

test.each([
  ["30", 30],
  ["Sat, 03 Oct 2026 04:02:00 GMT", 120],
  [undefined, undefined],
] as const)("Retry-After %s", async (header, seconds) => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [
      {
        status: 429,
        ...(header !== undefined && { headers: { "retry-after": header } }),
      },
    ],
    ...museFile,
  })

  expect(result._tag).toBe("Failure")

  if (result._tag !== "Failure") return

  expect(result.failure.reason).toBe("rate-limited")
  const actual = result.failure.retryAfter

  expect(actual === undefined ? undefined : Duration.toSeconds(actual)).toBe(seconds)
})

test("bounds the key request to 15 seconds", async () => {
  const http = {
    requests: [] as HttpClientRequest.HttpClientRequest[],
    layer: Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.never),
    ),
  }

  const result = await run(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(Effect.result(readMuse({ configDir: "/m" })))

      yield* TestClock.adjust("15 seconds")

      return yield* Fiber.join(fiber)
    }),
    { http, ...museFile },
  )

  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unreachable", detail: "Muse key request timed out" },
  })
})
