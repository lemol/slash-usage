# Cursor source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read a logged-in Cursor account's monthly pools as scoped windows resetting at the billing-cycle end.

**Architecture:** Source-local discovery (editor `state.vscdb` via read-only `sqlite3` subprocess, CLI token via a cursor Keychain service), identity from the local JWT `sub`, one endpoint fetch with 401 fallback to the second token, Schema decode at the edge.

**Tech Stack:** Bun, Effect 4 (`effect`, `effect/encoding`, `effect/http`, `effect/process`), `sqlite3` CLI (ships with macOS; no new dependency).

**Spec:** `docs/specs/milestone-2.md` §0.2 + §2 `cursor`; fixtures from spike task 13.

## Global Constraints

- `sources` imports `domain` + `effect` only; Usage wiring belongs to task 22, not this diff.
- Read-only: sqlite opens `mode=ro`; never touch `cursor-refresh-token`; tokens stay `Redacted`.
- Missing is not zero: absent pools stay absent; zero windows is `unsupported-plan`.
- Tests use fake HTTP/Keychain/process layers + spike fixtures; no network, Keychain, or live DB.

## Review Focus

- Editor value is not a JSON string: the leg is skipped and the CLI leg still reads.
- Editor and CLI tokens carry different `sub`s: the token that reads defines the account.
- `billingCycleEnd` is unparseable: windows persist without `resetsAt`.
- `onDemand.limit` is null or 0: no `on-demand` window, other windows intact.
- Grok POST fails: monthly bars intact, no `grok-bot` window.

---

### Task 1: Discovery and local identity

**Files:** Modify `src/sources/cursor.ts`, `src/sources/testing.ts`, `src/sources/cursor.test.ts`, `src/sources/index.ts`.

**Interfaces:**
- Consumes: `Source`, `Account`, `ReadError` (domain); `fakeSecurity`, `fakeHttp` (testing.ts).
- Produces: `CursorCredential` (`{ sessionToken: Redacted, sub: NonEmptyString }`, encode disallowed); `CursorKeychain` service + `layer` (darwin-only, `-s cursor-access-token`, stderr ignored, 5s bound, exit 44 = absent); `defaultCursorUserDir(home, platform?): string`; `discoverCursor(options?: CursorOptions): Effect<CursorDiscovery, ReadError, Config|Path|CursorKeychain|ChildProcessSpawner>`; `CursorDiscovery` (`{ source, editor?, cli? }`); `resolveCursor(credential, source): Effect<Account, never>`; `fakeCursorKeychain(raw?, failure?): { calls, layer }`.

- [ ] **Step 1: Write the failing tests** — shared helper + discovery suite (unobserved; new code):
```ts
import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Layer, Path, Redacted } from "effect"
import { Base64Url } from "effect/encoding"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { CursorKeychain, defaultCursorUserDir, discoverCursor, resolveCursor } from "./cursor.ts"
import { type FakeResponse, fakeCursorKeychain, fakeHttp, fakeSecurity } from "./testing.ts"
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
```
- [ ] **Step 2: Run `bun test src/sources/cursor.test.ts`** → new tests FAIL (names do not exist yet). (observed command; base output in Verification)
- [ ] **Step 3: Implement the Task 1 interfaces** (unobserved; `do` derives bodies): keep draft Schemas untouched; sqlite via `ChildProcess.make("sqlite3", [roUri, sql], { stderr: "ignore" })`, scoped, 5s bound, any leg failure skips the leg (claude-code precedent); JWT `sub` via `Base64Url.decodeString` + `Schema.fromJsonString`, matching `result._tag` (probed); `resolveCursor` is `Effect.succeed({ id: makeAccountId("cursor", sub), sources: [source] })`; `HOME` via `Config.NonEmptyString`, no env override (spike: none found); no local `exp` check — expiry surfaces as 401 and falls through (pinned by Task 2's 401 test). `cursor.ts` needs no `FileSystem`: hermeticity comes from the fake process layer, and no test touches a live DB.
- [ ] **Step 4: Run `bun test src/sources/cursor.test.ts`** → PASS (pattern in Verification), then `git add src/sources/cursor.ts src/sources/cursor.test.ts src/sources/testing.ts src/sources/index.ts && git commit -m "feat(sources): cursor discovery and identity"` (unobserved).

### Task 2: Endpoint fetch and window mapping

**Files:** Modify `src/sources/cursor.ts`, `src/sources/cursor.test.ts`, `src/sources/index.ts`, `src/sources/README.md`.

**Interfaces:**
- Consumes: Task 1's `discoverCursor`, `CursorCredential`, `CursorDiscovery`; `CursorUsageSummary`, `CursorSandUsage` (draft Schemas, unchanged); `usedRatio` (domain).
- Produces: `readCursor(options?: CursorOptions): Effect<Snapshot, ReadError, HttpClient|Config|Path|CursorKeychain|ChildProcessSpawner>`; scope rules: `autoPercentUsed`→`cursor-models`, `apiPercentUsed`→`other-models` (span `month`, reset `billingCycleEnd`); neither present→unscoped `month` from `totalPercentUsed` else `used/limit`; `onDemand` (used+limit>0)→`on-demand`; Grok `usagePercent`→`grok-bot` (span `week`, reset `nextResetTimestampUtc?`); account `plan` = `membershipType`.

- [ ] **Step 1: Write the failing tests** — extend Task 1's imports with `DateTime`, `Duration`, `readCursor`, `summary`/`sand` fixtures (one-line diff each), then (unobserved; new code):
```ts
describe("Cursor endpoint", () => {
  const sub = "auth0|user1"
  const token = jwt(sub)
  const cookie = `WorkosCursorSessionToken=user1%3A%3A${token}`
  const reset = DateTime.makeUnsafe("2026-02-16T01:12:56.000Z")
  test("reads monthly pools with the cycle-end reset", async () => {
    const http = fakeHttp([{ body: summary }, { body: sand }])
    const snapshot = await run(readCursor({ userDir: "/u" }),
      { http, sqlite: fakeSecurity(JSON.stringify(token)), keychain: fakeCursorKeychain(token) })
    expect(snapshot.account).toEqual({ id: "cursor:auth0|user1", plan: "pro", sources: [{ _tag: "cursor", userDir: "/u" }] })
    expect(snapshot).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
    expect(snapshot.windows).toEqual([
      { span: "month", scope: "cursor-models", usedRatio: 1, resetsAt: reset },
      { span: "month", scope: "other-models", usedRatio: 1, resetsAt: reset },
      { span: "week", scope: "grok-bot", usedRatio: 0 },
    ])
    expect(http.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "https://cursor.com/api/usage-summary"], ["POST", "https://cursor.com/api/dashboard/get-sand-usage-status"]])
    expect(http.requests[0]?.headers["cookie"]).toBe(cookie)
    expect(http.requests[0]?.headers["origin"]).toBe("https://cursor.com")
  })
  test("maps enabled on-demand to a dollar-cap window", async () => {
    const body = { ...summary, individualUsage: { plan: summary.individualUsage.plan,
      onDemand: { enabled: true, used: 500, limit: 2000, remaining: 1500 } } }
    const http = fakeHttp([{ body }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), { http, sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(snapshot.windows).toContainEqual({ span: "month", scope: "on-demand", usedRatio: 0.25, resetsAt: reset })
  })
  test("an unparseable cycle end and zeroed on-demand degrade gracefully", async () => {
    const body = { ...summary, billingCycleEnd: "not-a-date",
      individualUsage: { ...summary.individualUsage, onDemand: { enabled: true, used: 1, limit: 0, remaining: -1 } } }
    const http = fakeHttp([{ body }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), { http, sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(snapshot.windows).toHaveLength(2)
    expect(snapshot.windows.every((w) => w.resetsAt === undefined && w.scope !== "on-demand")).toBe(true)
  })
  test("a failed Grok lane never fails the monthly bars", async () => {
    const http = fakeHttp([{ body: summary }, { status: 500 }])
    const snapshot = await run(readCursor({ userDir: "/u" }), { http, sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(snapshot.windows).toHaveLength(2)
    expect(snapshot.windows.every((w) => w.span === "month")).toBe(true)
  })
  test("an expired editor token falls back to the CLI token", async () => {
    const cli = jwt("auth0|user2")
    const http = fakeHttp([{ status: 401, body: { error: "not_authenticated" } }, { body: summary }, { body: sand }])
    const snapshot = await run(readCursor({ userDir: "/u" }),
      { http, sqlite: fakeSecurity(JSON.stringify(token)), keychain: fakeCursorKeychain(cli) })
    expect(snapshot.account.id).toBe("cursor:auth0|user2")
    expect(http.requests[1]?.headers["cookie"]).toBe(`WorkosCursorSessionToken=user2%3A%3A${cli}`)
    expect(snapshot.windows).toHaveLength(3)
  })
  test("a summary with no pools is unsupported-plan", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })),
      { http: fakeHttp([{ body: { ...summary, individualUsage: {}, teamUsage: {} } }]),
        sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "unsupported-plan" } })
  })
  test("a moved shape fails closed without secrets", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })),
      { http: fakeHttp([{ body: { ...summary, individualUsage: { plan: { autoPercentUsed: "lots" } } } }]),
        sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(result)).not.toContain(token)
  })
  test("a 429 preserves retry-after for the shared back-off", async () => {
    const result = await run(Effect.result(readCursor({ userDir: "/u" })),
      { http: fakeHttp([{ status: 429, headers: { "retry-after": "30" } }]),
        sqlite: fakeSecurity(JSON.stringify(token)) })
    expect(result).toMatchObject({ _tag: "Failure", failure: { reason: "rate-limited", retryAfter: Duration.seconds(30) } })
  })
})
```
- [ ] **Step 2: Run `bun test src/sources/cursor.test.ts`** → new tests FAIL. (observed command)
- [ ] **Step 3: Implement `readCursor` + mapping** (unobserved): cookie `` `WorkosCursorSessionToken=${userId}%3A%3A${Redacted.value(token)}` `` with `userId` = `sub` after last `|` else `sub`; `Origin: https://cursor.com`; GET summary then POST sand `{}` via yielded `HttpClientRequest.bodyJson({})` (Effect-returning, probed); 15s timeout; status map 401→`auth-expired`, 429→`rate-limited` (+numeric/IMF `retry-after`), 403→`unsupported-plan`, else→`unreachable` (openai.ts precedent); only `auth-expired` tries the next token; Grok errors all swallowed; reset via `decodeUnknownOption(DateTimeUtcFromString)`, unparseable→omit; zero windows→`unsupported-plan`; local `shapeError` mirroring openai.ts safe-field style. Export `readCursor` from index.ts; add a README paragraph mirroring the pi entry.
- [ ] **Step 4: Run `bun test src/sources/cursor.test.ts`** → PASS (pattern in Verification), then `git add src/sources/cursor.ts src/sources/cursor.test.ts src/sources/index.ts src/sources/README.md && git commit -m "feat(sources): cursor endpoint and windows"` (unobserved).

## Verification (for `do`; planner ran only the focused base command)

- Focused: `bun test src/sources/cursor.test.ts` (observed at base `e3374c2`):
  `2 pass`, `0 fail`, `Ran 2 tests across 1 file.`
- Known-bad (observed; one case suffices for the shared Schema-assert pattern): decoding the spike fixture against `Struct({ billingCycleEnd: Number })` fails with `SchemaError(Expected number`.
- `do` runs to completion, separately: `bun run lint`, then `bun run typecheck` (both unobserved: forbidden to this stage), then the focused command above. `do`'s report lists the `src/`+`test/` search for values the diff alters (`CursorUsageSummary`, `CursorSandUsage`, `cursor-access-token`, `mode=ro`) and the suites it implies; it does not narrow verification to focused tests alone.

## Load-bearing claims (command → observed output)

- Keychain is Claude-fixed, so cursor needs its own service: `grep -n find-generic-password src/sources/claude-code.ts` → `22: ["find-generic-password", "-s", "Claude Code-credentials", "-w"],`
- No sqlite driver exists; the spawner is the seam: `grep -n '"effect"' package.json` → only `effect 4.0.0` (+ cli-only `@effect/platform-bun`); `grep -n "export const fake" src/sources/testing.ts` → `fakeHttp, fakeKeychain, fakeFiles, fakeSecurity, fakeAppServer`
- ro-URI sqlite reads the quoted value and never creates a DB (probed, /tmp scratch): `sqlite3 "file:...?mode=ro" "SELECT value ..."` → `"FAKE.JWT.TOKEN"`; missing DB → `unable to open database file`, `exit=1`, no file created
- JWT seam: `Base64Url` from `effect/encoding` (boundary-allowed `effect/` prefix): `decodeString` → `{_tag:Success,value:...}` / `{_tag:Failure,...}` (probed)
- Header assertions read direct lowercase keys (probed + `pi.test.ts:207`, `openai.test.ts:55-57`): `headers["cookie"]` → full value; `headers["origin"]` → value or `undefined`
- Config extras exist and Usage wiring is task 22's: `grep -n ExtraCursor src/config/Config.ts` → `:15,:33,:84`; `ls todo/milestone-2/22-*` exists; `diagnoseAll`/`readLive` live in `src/usage/Usage.ts:291,424`
- POST seam: `HttpClientRequest.bodyJson` is Effect-returning (`HttpClientRequest.d.ts:739`), `bodyJsonUnsafe` sync (probed)
