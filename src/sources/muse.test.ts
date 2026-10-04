import { describe, expect, test } from "bun:test"
import type { FileSystem } from "effect"
import { ConfigProvider, Effect, Fiber, Layer, Option, Path, Redacted, Schema } from "effect"
import { TestClock } from "effect/testing"
import { discoverMuse, MuseCredential, MuseKeychain, MuseKeyResponse } from "./muse.ts"
import key from "./testing/muse-key.json"
import { fakeFiles, fakeMuseKeychain, fakeSecurity } from "./testing.ts"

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
  body: Effect.Effect<A, E, MuseKeychain | FileSystem.FileSystem | Path.Path>,
  options: {
    readonly keychain?: ReturnType<typeof fakeMuseKeychain>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
  } = {},
) => {
  const keychain = options.keychain ?? fakeMuseKeychain()
  const files = options.files ?? fakeFiles({})
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-10-03T04:00:00Z"))
    return yield* body
  }).pipe(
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
  const login = await run(discoverMuse(), {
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
  const result = await run(Effect.result(discoverMuse()), {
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
macTest("stops waiting five seconds after the Keychain prompt", async () => {
  const security = fakeSecurity("", 0, true)
  const result = await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      Effect.flatMap(MuseKeychain, (kc) => Effect.result(kc.read)),
    )
    yield* TestClock.adjust("5 seconds")
    return yield* Fiber.join(fiber)
  }).pipe(
    Effect.provide(MuseKeychain.layer.pipe(Layer.provide(security.layer))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )
  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unreachable", detail: "Muse Keychain item could not be read" },
  })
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
  const result = await run(Effect.result(discoverMuse()), {
    files: fakeFiles(tokenLess),
    keychain: fakeMuseKeychain(undefined, true),
    env: { HOME: home },
  })
  expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
})

test("an empty Keychain after a token-less file is no-credential", async () => {
  const result = await run(Effect.result(discoverMuse()), {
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
