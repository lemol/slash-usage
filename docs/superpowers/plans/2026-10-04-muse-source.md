# Muse source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Muse login reads its rolling and weekly subscription windows from the key endpoint, and an API-key or inactive login fails with `unsupported-plan`.

**Architecture:** `discoverMuse` reads `<configDir>/auth.json`, then the `ai.meta.dev.credentials` Keychain item when that file exists and has no access token. `Muse.read` POSTs the key endpoint once; `user_email` in the body is the account id. Failures stay `ReadError`. Usage (task 22) maps the reason to `Unknown`.

**Tech Stack:** Bun, Effect 4.0.0, `bun:test`, existing `fakeHttp` / `fakeFiles` / `fakeSecurity`.

**Spec:** [docs/specs/milestone-2.md](../../specs/milestone-2.md) §0.1 and §2 `muse`.

## Global Constraints

- `sources` imports `domain` and `effect` only. `effect` peer is `4.0.0`. Library functions are `Effect.fnUntraced`.
- Reads are read-only. The auth schema has no refresh field. Tokens are `Schema.Redacted`, `disallowEncode: true`.
- A window the body omits is absent. `usedRatio(..., "percent")` clamps to 0..1.
- Keychain: `/usr/bin/security`, fixed args, `stderr: "ignore"`, five-second bound. Non-darwin returns `Option.none` and spawns nothing.
- POST bound is 15 seconds. Fetch `redirect` is `"error"` on that request only.
- Tests use fakes. No test touches the network or the real Keychain.
- `do` runs `bun run lint` and `bun run typecheck` separately, plus the focused tests below. `do` does not run `bun run check`.

## Review Focus

- A redirect would send the Bearer token off `api.meta.ai`. Expect `redirect: "error"` on the request fiber, and HTTP 302 as `unreachable` with one request.
- A `refresh_token` or response `api_key` stored on the login or snapshot would leak. Stringify of either excludes both secrets.
- An absent auth file that still reads the Keychain would attach the default login to a missing install. Expect `no-credential` and zero Keychain calls.
- `is_subs_active: false` with windows present would still show quota. Expect `unsupported-plan`.
- A missing `weekly` object reported as 0% would invent usage. Expect a one-element window list.

## Task Shape

Discovery and the key POST are separate review slices, and each route into a refused login needs its own pasted test.

## Out of scope

Config-file extras (task 17) and Usage wiring (task 22). No CLI quota command and no files fallback (spec §2). Do not change Claude's `Keychain` service.

## Decisions

Probed at `f69302a` unless marked unobserved.

- `ReadError.reason` is `UnknownReason` (`rg -n "class ReadError|reason: UnknownReason" src/domain/Reading.ts` → lines 44–45). Claude's reader documents that Usage translates it (`src/sources/claude-code.ts:140`). This source returns `ReadError`, same as `readClaudeCode`.
- Keychain is a new `MuseKeychain` service. Claude's `Keychain.read` is hardcoded to `Claude Code-credentials` (`rg` → `src/sources/claude-code.ts:22`, timeout at line 37).
- `skipKeychain` matches Usage: extras pass it (`rg -n skipKeychain src/usage/Usage.ts` → lines 330 and 439). The Muse item is the default login only.
- `MUSE_AUTH_PATH` is the auth file. `Path.dirname("/override/auth.json")` is `/override` (probed). Relative `XDG_CONFIG_HOME` is ignored, same rule as `src/config/Config.ts:80` (`path.isAbsolute("relative")` is false, probed).
- Identity is `user_email` from the POST body. `Schema.decodeUnknownSync(AccountId)("muse:user@example.com")` succeeds (probed). No second identity request.
- `new Request("https://api.meta.ai/muse-code/key").redirect` is `follow` (probed). `HttpClient.followRedirects` is opt-in and still follows. Provide `FetchHttpClient.RequestInit` `{ redirect: "error" }` on `client.execute` via `Effect.provideService`. Probed: the client fiber then sees `redirect=error`. Without it, the fiber sees `unset` and the check exits 1 (`fail: redirect was not error`).
- Rolling span is `classifySpan(Duration.minutes(window_duration_mins))` when the duration is present (`300` → `5h`, probed; treating it as `"week"` exits 1: `known-bad fail: expected week, got 5h`). Absent duration is `"5h"` because spec §2 names that object the rolling window and the recording has no other span. Weekly span is `"week"`.
- `is_subs_active === false` → `unsupported-plan` even when windows are present. Flag absent → `shape-changed`. Active subscription with neither window → `unsupported-plan` (same refusal as Claude when usage lists no windows). One window present → snapshot of that window.
- `mechanism` other than `"oauth"` → `unsupported-plan`, Keychain not called. A blank `access_token` counts as absent. Keychain JSON with `api_key` and no `access_token` → the same reason. Keychain JSON with `access_token` uses that token and ignores `api_key`. Exit 44 is absence; any other non-zero exit is `unreachable` (same as `Keychain.layer`).
- Routes that do not open the Keychain: file `NotFound`, unreadable file, auth-file decode failure, non-oauth mechanism, oauth token present, `skipKeychain`. The Keychain opens only when the file decoded, it has no access token, mechanism is `"oauth"` or absent, and `skipKeychain` is not set. A missing file is `no-credential`, not a Keychain read (spec: the item is for a login the file kept the token out of).
- HTTP: 401 `auth-expired`, 403 `unsupported-plan`, 429 `rate-limited` with the Anthropic `Retry-After` parser duplicated locally, 3xx `unreachable` detail `Muse key refused a redirect`, other non-2xx `unreachable`, transport `unreachable` detail `Muse key request failed` with the cause dropped. Timeout → `Muse key request timed out`.
- `DateTime.formatIso` after `TestClock.setTime(Date.parse("2026-10-03T04:00:00Z"))` is `2026-10-03T04:00:00.000Z` (probed). `bodyJsonUnsafe({ onboard: false })` bytes are `{"onboard":false}` (probed). `Effect.fork` and `Fiber.poll` are absent in this Effect; `Effect.forkChild` plus `TestClock.adjust("5 seconds")` plus `Fiber.join` yields `Failure TimeoutError` (probed). The Muse wrappers around that pattern are unobserved.
- Commit commands below are unobserved.

## File map

- Modify: `src/sources/muse.ts` (schema, `MuseKeychain`, `discoverMuse`, `Muse`, `readMuse`)
- Modify: `src/sources/muse.test.ts` (keep the recorded-shape test)
- Modify: `src/sources/testing.ts` (`fakeMuseKeychain`; `fakeSecurity` gains `hang`)
- Modify: `src/sources/index.ts`, `src/sources/README.md`

### Task 1: Discover a Muse login

**Files:** `src/sources/muse.ts`, `src/sources/muse.test.ts`, `src/sources/testing.ts`, `src/sources/index.ts`

**Interfaces:**
- Consumes: `fakeFiles`, `fakeSecurity`, `Keychain.layer` shape in `src/sources/claude-code.ts`.
- Produces:
  - `MuseKeychain.read: Effect.Effect<Option.Option<string>, ReadError>`
  - `MuseCredential = Schema.Struct({ accessToken: Schema.RedactedFromValue(Schema.NonEmptyString, { disallowEncode: true }) })`
  - `MuseOptions = { configDir?: string, skipKeychain?: boolean }`
  - `MuseLogin = { source: Extract<Source, { _tag: "muse" }>, credential: MuseCredential }`
  - `discoverMuse(options?: MuseOptions): Effect<MuseLogin, ReadError, MuseKeychain | FileSystem | Path>`
  - `fakeMuseKeychain(raw?: string, failure = false)` same shape as `fakeKeychain`, tag `MuseKeychain`
  - `fakeSecurity(output: string, exit = 0, hang = false)` — `hang` uses `Effect.flatMap(Effect.never, () => Effect.succeed(ExitCode(0)))` as `exitCode`

- [ ] **Step 1: Write the failing tests**

Add `fakeMuseKeychain` and the `hang` flag. Keep the decode test. Add imports `ConfigProvider`, `Effect`, `Fiber`, `Layer`, `Option`, `Path`, `Redacted`, `Schema` from `effect`, `TestClock` from `effect/testing`, `type { FileSystem }` from `effect`, and `discoverMuse`, `MuseCredential`, `MuseKeychain`, `fakeFiles`, `fakeMuseKeychain`, `fakeSecurity`.

```ts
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
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: home })),
    ),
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
```

```ts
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
```

These discovery failure tests and the exit-code test are unobserved until pasted. On non-darwin, `macTest` skips the exit-code test the same way Claude's adapter test does.

- [ ] **Step 2: Run the tests**

Run: `bun test src/sources/muse.test.ts`

At `f69302a` this file is `1 pass` / `0 fail` (probed). After the paste, expect FAIL. That paste failure is unobserved. Observed stand-in: `bun -e` import of `./src/sources/muse.ts` prints `missing discoverMuse readMuse MuseKeychain` and exits 1.

- [ ] **Step 3: Implement discovery**

`MuseKeychain.layer` copies `Keychain.layer` with service `ai.meta.dev.credentials` and detail `Muse Keychain item could not be read`.

`MuseAuthFile` decodes `providers.meta.access_token`, `mechanism`, and optional `storage` (`Schema.Unknown`). `MuseKeychainSecret` decodes optional `secret_schema_version`, `api_key`, `access_token`. Local `shapeError(where, error)` copies the Anthropic formatter; allow those fields plus `user_email`, `is_subs_active`, `subs_usage`, `window`, `weekly`, `used_percent`, `window_duration_mins`, `resets_at`, `subs_tier_name`.

Path when `configDir` is omitted: `MUSE_AUTH_PATH`, else absolute `XDG_CONFIG_HOME/muse/auth.json`, else `$HOME/.config/muse/auth.json`. Source `configDir` is `dirname` of `MUSE_AUTH_PATH`, otherwise the muse directory. Explicit `configDir` joins `auth.json` and ignores env.

Apply the route table in Decisions. Export `discoverMuse`, `MuseKeychain`, `MuseCredential`, and the option/login types from `src/sources/index.ts`.

- [ ] **Step 4: Run the tests**

Run: `bun test src/sources/muse.test.ts`

Expect PASS. Unobserved until this implementation exists. Known-bad already watched: classifying 300 minutes as `"week"` exits 1.

- [ ] **Step 5: Commit**

`feat(sources): discover Muse logins from the auth file and Keychain`

### Task 2: Read Muse windows

**Files:** `src/sources/muse.ts`, `src/sources/muse.test.ts`, `src/sources/index.ts`, `src/sources/README.md`

**Interfaces:**
- Consumes: `discoverMuse`, `MuseCredential`, `MuseLogin`, Task 1 `run`.
- Produces:
  - `Muse.read(credential, source): Effect<Snapshot, ReadError, HttpClient>`
  - `readMuse(options?: MuseOptions): Effect<Snapshot, ReadError, Muse | MuseKeychain | FileSystem | Path>`
  - Tighten `MuseUsageWindow` numbers to `Schema.Finite`. Keep `MuseKeyResponse` exported.

- [ ] **Step 1: Extend `run` and write the failing tests**

The clock is already set in `run`. `key` is already imported. Widen `run`'s requirement to `Muse | MuseKeychain | FileSystem.FileSystem | Path.Path`. Add `responses?: ReadonlyArray<FakeResponse>` and `http?: { requests: HttpClientRequest.HttpClientRequest[]; layer: Layer.Layer<HttpClient.HttpClient> }` to options. Insert this provide ahead of the keychain provide:

```ts
Effect.provide(
  Muse.layer.pipe(Layer.provide((options.http ?? fakeHttp(options.responses ?? [])).layer)),
),
```

Imports to add: `Context`, `DateTime`, `Duration` from `effect`; `FetchHttpClient`, `HttpClient`, `HttpClientRequest`, `HttpClientResponse` from `effect/http`; `Muse`, `readMuse`; `type { FakeResponse }`, `fakeHttp`.

```ts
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
```

```ts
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

test("an active subscription with no windows is unsupported-plan", async () => {
  const result = await run(Effect.result(readMuse({ configDir: "/m" })), {
    responses: [{ body: { ...key, subs_usage: {} } }],
    ...museFile,
  })
  expect(result).toMatchObject({
    _tag: "Failure",
    failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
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
    responses: [{
      body: { ...key, subs_usage: { window: { used_percent: "REDACTED-bad" } } },
    }],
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
    responses: [{
      status: 429,
      ...(header !== undefined && { headers: { "retry-after": header } }),
    }],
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
    layer: Layer.succeed(HttpClient.HttpClient, HttpClient.make(() => Effect.never)),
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
```

The 120-second IMF row matches `src/sources/openai.test.ts` at clock `2026-10-03T04:00:00Z`. That row against Muse is unobserved. The 15-second hang is unobserved; `forkChild` plus `TestClock.adjust("5 seconds")` already yielded `Failure TimeoutError`. Blank `user_email` takes the same absent detail (`!user_email`). Step 3 uses that condition.

- [ ] **Step 2: Run the tests**

Run: `bun test src/sources/muse.test.ts`

Expect FAIL on `readMuse` / `Muse` missing. Unobserved after the paste. Base export probe already exited 1 with `missing discoverMuse readMuse MuseKeychain`.

- [ ] **Step 3: Implement `Muse.read` and `readMuse`**

```ts
export class Muse extends Context.Service<Muse, {
  readonly read: (
    credential: MuseCredential,
    source: Extract<Source, { readonly _tag: "muse" }>,
  ) => Effect.Effect<Snapshot, ReadError>
}>()("@lemol/slash-usage/sources/Muse")
```

Request: `HttpClientRequest.post("https://api.meta.ai/muse-code/key")` with `bearerToken`, header `x-api-version: 1.0.0`, `bodyJsonUnsafe({ onboard: false })`. Around `execute`, `Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" })`. `Effect.timeout("15 seconds")` and `Effect.catchTag("TimeoutError", ...)`.

After a successful decode: `is_subs_active === false` → inactive detail; `is_subs_active !== true` → `Muse key: is_subs_active is absent`; `!user_email` → `Muse key: user_email is absent`. Illustrative span line: `minutes === undefined ? "5h" : classifySpan(Duration.minutes(minutes))`. Weekly is `"week"`. `resetsAt` is `DateTime.fromEpochSeconds` when `resets_at` is present. Plan is `subs_tier_name` when non-empty. `observedAt` is `DateTime.now`, `via: "endpoint"`, `stale: false`. `readMuse` is discover then `Muse.read`. Duplicate Anthropic's `Retry-After` seconds / IMF-fixdate / omit path inside `Muse`; do not import `anthropic.ts`.

Export `Muse` and `readMuse` from `index.ts`. Append this to `src/sources/README.md`:

`discoverMuse({ configDir?, skipKeychain? })` reads `<configDir>/auth.json` (`MUSE_AUTH_PATH`, else an absolute `$XDG_CONFIG_HOME/muse/auth.json`, else `$HOME/.config/muse/auth.json`). `MUSE_AUTH_PATH` is the file; the source records its directory. A token-less file then reads Keychain item `ai.meta.dev.credentials`, unless `skipKeychain`. The access token is redacted and refresh tokens are discarded. An API-key login is `ReadError` `unsupported-plan`. `Muse.read` POSTs `https://api.meta.ai/muse-code/key` with `{"onboard":false}`, `x-api-version: 1.0.0`, and the bearer token; redirects are refused; the bound is 15 seconds. Identity is `user_email`. `subs_usage.window` is rolling and `subs_usage.weekly` is weekly. `readMuse` composes the two. Failures stay `ReadError` until Usage maps them.

- [ ] **Step 4: Run the tests**

Run: `bun test src/sources/muse.test.ts`

Expect PASS, including the original decode test. Unobserved until implemented. Known-bad watched: redirect check without `RequestInit` prints `unset` and exits 1.

- [ ] **Step 5: Commit**

`feat(sources): read Muse subscription windows from the key endpoint`

## Verification `do` runs

Run each to completion. Do not run `bun run check`.

- `bun run lint`
- `bun run typecheck`
- `bun test src/sources/muse.test.ts`
- `bun test src/sources/claude-code.test.ts` (`fakeSecurity` gained `hang`; existing calls stay two-arg)
- `bun test test/boundaries.test.ts`

Search and run every test file that hits a changed literal:

`rg -n "api.meta.ai/muse-code/key|ai.meta.dev.credentials|MUSE_AUTH_PATH|x-api-version|fakeSecurity" src test`

Probed at `f69302a`: those endpoint strings are only in `src/sources/muse.ts` comments and docs, and `fakeSecurity(` is only `src/sources/claude-code.test.ts`. After the edit, the search should name `muse.test.ts` and `claude-code.test.ts`.
