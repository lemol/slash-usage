# Antigravity source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read Antigravity quota through the `agy` CLI with Cloud Code Assist `retrieveUserQuota` endpoint fallback.

**Architecture:** CLI first: spawn `agy -p "/usage" --output-format json` via `ChildProcessSpawner`, decode buckets, invert `remaining_fraction` to `usedRatio` at the edge, scope per model group. Fallback: on unsigned/failed `agy`, read `<geminiDir>/oauth_creds.json` and call `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota`. Identity: `sub` claim of `id_token` in `antigravity-oauth-token` (or `oauth_creds.json`).

**Tech Stack:** Bun, Effect 4 (`effect`, `effect/encoding`, `effect/http`, `effect/process`).

**Spec:** `docs/specs/milestone-2.md` §0.3 + §2 `antigravity`; fixture `src/sources/testing/antigravity-usage.json` from spike task 14.

## Global Constraints

- `sources` imports `domain` + `effect` only; Usage wiring belongs to task 22, not this diff.
- Never write credentials, never refresh tokens; secrets stay `Redacted`.
- Missing is not zero: absent buckets stay absent; empty quota fails closed.
- Hermetic unit tests behind fake process, HTTP, and file-system layers; real-process execution joins slow tier in `test/antigravity.slow.test.ts`.

## Review Focus

- Identity from `id_token` `sub` in `antigravity-oauth-token` (fallback to `oauth_creds.json`); resolved ID is `google-antigravity:<sub>` and name is `email`.
- `remaining_fraction` is inverted at edge: `usedRatio(1 - remaining, "fraction")`.
- Model groups scope CLI windows: `group.name` ("Gemini Models", "Claude and GPT models").
- Unsigned `agy`, non-zero exit, or spawn failure falls through to `retrieveUserQuota` fallback.
- Endpoint failure maps HTTP statuses: 401->`auth-expired`, 429->`rate-limited`, 403->`unsupported-plan`.

---

### Task 1: Discovery, identity, and CLI execution with window mapping

**Files:** Modify `src/sources/antigravity.ts`, `src/sources/antigravity.test.ts`, `src/sources/index.ts`, `src/sources/README.md`.

**Interfaces:**
- Consumes: `Source`, `Account`, `makeAccountId`, `ReadError`, `Snapshot`, `usedRatio`, `Window` (domain); `fakeFiles`, `fakeSecurity` (testing.ts).
- Produces: `AntigravityOptions` (`{ geminiDir?, agyBinary? }`); `AntigravityDiscovery` (`{ source, sub, email?, fallbackToken? }`); `discoverAntigravity(options?): Effect<AntigravityDiscovery, ReadError, Config|Path|FileSystem>`; `resolveAntigravity(discovery): Account`; `readAntigravity(options?): Effect<Snapshot, ReadError, ChildProcessSpawner|HttpClient|Config|Path|FileSystem>`.

- [ ] **Step 1: Write the failing tests** — discovery and CLI execution suite (unobserved; new code):
```ts
import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Path, Redacted } from "effect"
import { Base64Url } from "effect/encoding"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { discoverAntigravity, readAntigravity, resolveAntigravity } from "./antigravity.ts"
import usage from "./testing/antigravity-usage.json"
import { fakeFiles, fakeHttp, fakeSecurity } from "./testing.ts"

const start = "2026-10-04T02:00:00Z"
const jwt = (sub: string, email = "test@example.com"): string =>
  `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify({ sub, email }))}.sig`

type Env = HttpClient.HttpClient | ChildProcessSpawner.ChildProcessSpawner | Path.Path
const run = <A, E>(body: Effect.Effect<A, E, Env>, options: {
  readonly http?: ReturnType<typeof fakeHttp>
  readonly proc?: ReturnType<typeof fakeSecurity>
  readonly files?: ReturnType<typeof fakeFiles>
} = {}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))
    return yield* body
  }).pipe(
    Effect.provide((options.http ?? fakeHttp([])).layer),
    Effect.provide((options.proc ?? fakeSecurity("", 1)).layer),
    Effect.provide((options.files ?? fakeFiles({})).layer),
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: "/home/fake" }))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

describe("Antigravity discovery", () => {
  const sub = "google-user-123"
  const tokenFile = { id_token: jwt(sub, "user@gmail.com") }
  test("reads antigravity-oauth-token and resolves identity", async () => {
    const files = fakeFiles({ "/home/fake/.gemini/antigravity-cli/antigravity-oauth-token": JSON.stringify(tokenFile) })
    const discovery = await run(discoverAntigravity(), { files })
    expect(discovery.source).toEqual({ _tag: "antigravity", geminiDir: "/home/fake/.gemini" })
    expect(discovery.sub).toBe(sub)
    expect(discovery.email).toBe("user@gmail.com")
    expect(resolveAntigravity(discovery).id).toBe("google-antigravity:google-user-123")
  })
  test("falls back to oauth_creds.json when antigravity-oauth-token is absent", async () => {
    const creds = { access_token: "cred-tok", id_token: jwt("cred-sub", "cred@gmail.com") }
    const files = fakeFiles({ "/home/fake/.gemini/oauth_creds.json": JSON.stringify(creds) })
    const discovery = await run(discoverAntigravity(), { files })
    expect(discovery.sub).toBe("cred-sub")
    expect(discovery.fallbackToken ? Redacted.value(discovery.fallbackToken) : undefined).toBe("cred-tok")
  })
  test("absent everywhere fails with no-credential", async () => {
    const res = await run(Effect.result(discoverAntigravity()), { files: fakeFiles({}) })
    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
})

describe("Antigravity CLI execution", () => {
  const sub = "google-user-123"
  const files = fakeFiles({ "/home/fake/.gemini/antigravity-cli/antigravity-oauth-token": JSON.stringify({ id_token: jwt(sub) }) })
  test("spawns agy /usage and maps windows with inverted usedRatio", async () => {
    const proc = fakeSecurity(JSON.stringify(usage))
    const snapshot = await run(readAntigravity(), { proc, files })
    expect(snapshot.account.id).toBe("google-antigravity:google-user-123")
    expect(snapshot.via).toBe("cli")
    expect(snapshot.windows).toHaveLength(4)
    expect(snapshot.windows[0]).toMatchObject({ span: "week", scope: "Gemini Models" })
    expect(snapshot.windows[0]?.usedRatio).toBeCloseTo(1 - 0.9482234120368958, 5)
    expect(snapshot.windows[1]).toMatchObject({ span: "5h", scope: "Gemini Models" })
    expect(snapshot.windows[1]?.usedRatio).toBeCloseTo(1 - 0.9876626133918762, 5)
    expect(proc.commands[0]).toMatchObject({ command: "agy", args: ["-p", "/usage", "--output-format", "json"] })
  })
})
```
- [ ] **Step 2: Run `bun test src/sources/antigravity.test.ts`** → new tests FAIL (functions do not exist yet). (observed command; base output in Verification)
- [ ] **Step 3: Implement Task 1 interfaces** (unobserved; `do` derives bodies): `discoverAntigravity` computes `geminiDir` (`options?.geminiDir ?? path.join(home, ".gemini")`), decodes `id_token` `sub`/`email` via `Base64Url.decodeString` + `JwtPayload` Schema; `readAntigravityCli` spawns `ChildProcess.make(options?.agyBinary ?? "agy", ["-p", "/usage", "--output-format", "json"], { stderr: "ignore" })`, 15s timeout; maps groups and buckets with `usedRatio(1 - remaining, "fraction")`, `span: window === "5h" ? "5h" : "week"`, `scope: group.name ?? bucket.id`; returns Snapshot (`via: "cli"`). Update `src/sources/README.md` lines 3 and 12 and export from `src/sources/index.ts`.
- [ ] **Step 4: Run `bun test src/sources/antigravity.test.ts`** → PASS, then `git add src/sources/antigravity.ts src/sources/antigravity.test.ts src/sources/index.ts src/sources/README.md && git commit -m "feat(sources): antigravity discovery and cli execution"` (unobserved).

---

### Task 2: Endpoint fallback and slow-tier real-process test

**Files:** Modify `src/sources/antigravity.ts`, `src/sources/antigravity.test.ts`, `src/sources/index.ts`, `test/antigravity.slow.test.ts`.

**Interfaces:**
- Consumes: Task 1 discovery and CLI; `fakeHttp` (testing.ts).
- Produces: `RetrieveUserQuotaResponse` Schema (`{ buckets: [{ modelId?, tokenType?, remainingFraction?, resetTime? }] }`); `readAntigravityEndpoint`: calls `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with Bearer auth; `readAntigravity` falls through from CLI failure to endpoint when `fallbackToken` exists; `test/antigravity.slow.test.ts` tests real OS process spawning.

- [ ] **Step 1: Write the failing tests** — endpoint fallback unit tests and slow tier test (unobserved; new code):
```ts
// In src/sources/antigravity.test.ts:
describe("Antigravity endpoint fallback", () => {
  const creds = { access_token: "cred-tok", id_token: jwt("cred-sub") }
  const files = fakeFiles({ "/home/fake/.gemini/oauth_creds.json": JSON.stringify(creds) })
  const quotaResponse = { buckets: [{ modelId: "gemini-1.5-pro", remainingFraction: 0.8, resetTime: "2026-10-04T07:00:00Z" }] }
  test("falls back to retrieveUserQuota when CLI fails", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([{ body: quotaResponse }])
    const snapshot = await run(readAntigravity(), { proc, files, http })
    expect(snapshot.via).toBe("endpoint")
    expect(snapshot.account.id).toBe("google-antigravity:cred-sub")
    expect(snapshot.windows).toHaveLength(1)
    expect(snapshot.windows[0]).toMatchObject({ span: "5h", scope: "gemini-1.5-pro" })
    expect(snapshot.windows[0]?.usedRatio).toBeCloseTo(0.2, 5)
    expect(http.requests[0]?.headers["authorization"]).toBe("Bearer cred-tok")
  })
  test("endpoint 401 maps to auth-expired", async () => {
    const proc = fakeSecurity("authentication failed", 1)
    const http = fakeHttp([{ status: 401, body: { error: "unauthenticated" } }])
    const res = await run(Effect.result(readAntigravity()), { proc, files, http })
    expect(res).toMatchObject({ _tag: "Failure", failure: { reason: "auth-expired" } })
  })
})
```
And `test/antigravity.slow.test.ts`:
```ts
import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { Base64Url } from "effect/encoding"
import { HttpClient, HttpClientResponse } from "effect/http"
import { readAntigravity } from "../src/sources/antigravity.ts"
import usage from "../src/sources/testing/antigravity-usage.json"

const jwt = (sub: string) =>
  `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode(JSON.stringify({ sub }))}.sig`

const dummyHttp = Layer.succeed(HttpClient.HttpClient, HttpClient.make((req) =>
  Effect.succeed(HttpClientResponse.fromWeb(req, new Response("{}", { status: 500 })))))

describe("Antigravity process execution (slow tier)", () => {
  test("spawns a real process for agy /usage and reads windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-slow-test-"))
    try {
      const cliDir = join(dir, "antigravity-cli")
      const wrapper = join(dir, "agy")
      writeFileSync(wrapper, `#!/bin/sh\ncat << 'EOF'\n${JSON.stringify(usage)}\nEOF\n`)
      chmodSync(wrapper, 0o755)
      mkdtempSync(cliDir)
      writeFileSync(join(cliDir, "antigravity-oauth-token"), JSON.stringify({ id_token: jwt("slow-user") }))

      const snapshot = await Effect.runPromise(
        readAntigravity({ geminiDir: dir, agyBinary: wrapper }).pipe(
          Effect.provide(dummyHttp),
          Effect.provide(BunServices.layer),
        ),
      )
      expect(snapshot.via).toBe("cli")
      expect(snapshot.account.id).toBe("google-antigravity:slow-user")
      expect(snapshot.windows).toHaveLength(4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
```
- [ ] **Step 2: Run `bun test src/sources/antigravity.test.ts`** → new tests FAIL. (observed command)
- [ ] **Step 3: Implement endpoint fallback + exports** (unobserved): `RetrieveUserQuotaResponse` Schema (`{ buckets: Schema.optionalKey(Schema.Array(QuotaBucket)) }`); `readAntigravityEndpoint` posts to `https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota` with Bearer auth; maps 401->`auth-expired`, 429->`rate-limited`, 403->`unsupported-plan`, 200->Snapshot (`via: "endpoint"`). In `readAntigravity`, CLI failure falls through to endpoint when `discovery.fallbackToken` exists. Export `readAntigravity`, `discoverAntigravity`, `resolveAntigravity`, `RetrieveUserQuotaResponse` from `src/sources/index.ts`.
- [ ] **Step 4: Run `bun test src/sources/antigravity.test.ts` and `bun test test/antigravity.slow.test.ts`** → PASS, then `git add src/sources/antigravity.ts src/sources/antigravity.test.ts src/sources/index.ts test/antigravity.slow.test.ts && git commit -m "feat(sources): antigravity endpoint fallback and slow test"` (unobserved).

---

## Verification (for `do`; planner ran only the focused base command)

- Focused: `bun test src/sources/antigravity.test.ts` (observed at base `29c93b3`):
  `1 pass`, `0 fail`, `Ran 1 test across 1 file. [132.00ms]`
- Known-bad (observed; one case suffices for shared Schema-assert pattern): `bun -e 'import {Schema} from "effect"; Schema.decodeUnknownSync(Schema.Struct({ status: Schema.Number }))({ status: "SUCCESS" })'` fails with `Expected number at ["status"]`.
- `do` runs to completion, separately: `bun run lint`, then `bun run typecheck`, then `bun test src/sources/antigravity.test.ts` and `bun test test/antigravity.slow.test.ts`. `do`'s report lists the `src/`+`test/` search for values the diff alters (`AntigravityUsage`, `google-antigravity`, `retrieveUserQuota`) and the suites it implies; it does not narrow verification to focused tests alone.

## Load-bearing claims (command → observed output)

- Domain provider and source already define antigravity: `git grep -n "antigravity" src/domain/Account.ts` → `:8, :29, :46`.
- Module boundaries enforce pure domain and no usage imports in sources: `bun test test/boundaries.test.ts` → `7 pass`, `0 fail`.
- `fakeSecurity` in testing.ts provides child process handle without real OS: `git grep -n "fakeSecurity" src/sources/testing.ts` → `:135: export const fakeSecurity = (output: string, exit = 0) =>`.
- Spike 14 fixture exists and decodes: `bun test src/sources/antigravity.test.ts` → `1 pass`, `0 fail`.
- Slow tier runs `*.slow.test.ts` and currently passes 3 files: `bun test .slow.test.ts` → `8 pass`, `0 fail`.
- Live `agy` command confirms args and structure: `agy -p "/usage" --output-format json` exits 0 with `command.data.groups[].buckets[]`.
