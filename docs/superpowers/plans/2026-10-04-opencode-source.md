# OpenCode source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read one OpenCode Go quota as three percent windows, and route the store's Anthropic and ChatGPT logins through the existing fetchers.

**Architecture:** One `opencode` source discovers both. `dataDir` plus the store (or `OPENCODE_AUTH_CONTENT`) yields one Go API key and, when present, an `AnthropicCredential` and an `OpenAICredential`. Go usage is a source-local GET. Provider reads call `Anthropic` and `OpenAI`. Usage wiring stays in task 22.

**Tech Stack:** Bun, Effect 4 (`effect`, `effect/http`), existing `fakeHttp` and `fakeFiles`.

**Spec:** `docs/specs/milestone-2.md` §0.4 and §2 `opencode`. Fixtures from spike task 15.

## Task Shape

Go key selection, the Go HTTP status map, and the Anthropic and ChatGPT fetchers each fail on a different input, so one shared example cannot pin them.

## Global Constraints

- `sources` imports `domain` and `effect` only. Do not edit `src/usage/**` (task 22 owns `diagnoseAll` / `readLive`).
- Read-only: never write the store, never keep a `refresh` token, never refresh one.
- Missing is not zero. No dollar fields and no local request-count estimate (spec §2: the endpoint has no amounts; estimates are not vendor truth). No CLI and no files path (spec §2: none exist).
- Tests use `fakeHttp` / `fakeFiles` only. No test touches the network.
- Leave `OpenCodeGoUsage` and `OpenCodeAuthStore`, and their two decode tests, unchanged.
- Store key for ChatGPT is `openai` (`metadata.accountID`). `openai-codex` is not a store key (spec §0.4); the task sentence that says `openai-codex` is the pre-spike name.

## Review Focus

- `OPENCODE_GO_API_KEY` is the Bearer value even when the file holds a different `opencode-go` key.
- ChatGPT login is the `openai` entry; an `openai-codex` entry is unsupported.
- An `anthropic` `api` entry is ignored; only `oauth` is fetched.
- A window object with no `percent` stays absent.
- `opencode` and `opencode-go` are one account and one GET.

---

### Task 1: Discover the store

**Files:** Modify `src/sources/opencode.ts`, `src/sources/opencode.test.ts`.

**Interfaces:**
- Consumes: `AnthropicCredential`, `OpenAICredential`; `fakeFiles` (`src/sources/testing.ts`).
- Produces: `OpenCodeOptions` `{ dataDir?: string }`; `OpenCodeDiscovery` `{ source: Extract<Source, { _tag: "opencode" }>, go?: Redacted, anthropic?: AnthropicCredential, openai?: OpenAICredential, unsupported: string[] }`; `discoverOpenCode(options?: OpenCodeOptions): Effect<OpenCodeDiscovery, ReadError, FileSystem | Path | Config>`.

- [ ] **Step 1: Write the failing tests** (unobserved; new code). Keep the two existing decode describes and their `store` / `usage` imports. Add:

```ts
import { Config, ConfigProvider, Effect, type FileSystem, Layer, Path, Redacted } from "effect"
import { TestClock } from "effect/testing"
import { Anthropic } from "./anthropic.ts"
import { discoverOpenCode } from "./opencode.ts"
import { OpenAI } from "./openai.ts"
import { type FakeResponse, fakeFiles, fakeHttp } from "./testing.ts"

const start = "2026-10-03T04:00:00Z"
const dataDir = "/home/fake/.local/share/opencode"
const authPath = `${dataDir}/auth.json`
const run = <A, E>(
  body: Effect.Effect<A, E, Anthropic | OpenAI | FileSystem.FileSystem | Path.Path | Config.Config>,
  options: {
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
  } = {},
) => {
  const http = fakeHttp(options.responses ?? [])
  const files = options.files ?? fakeFiles({ [authPath]: JSON.stringify(store) })
  const result = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))
    return yield* body
  }).pipe(
    Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(files.layer),
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" }))),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )
  return { result, requests: http.requests, files }
}

describe("OpenCode discovery", () => {
  test("reads the default store and lists keys that are not Go or a routed login", async () => {
    const { result, files } = run(discoverOpenCode())
    const discovery = await result
    expect(discovery.source).toEqual({ _tag: "opencode", dataDir })
    expect(discovery.unsupported).toEqual(["github-copilot", "openrouter", "ollama", "nvidia"])
    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.go && Redacted.value(discovery.go)).toBe("REDACTED")
    expect(files.reads).toEqual([authPath])
    expect(JSON.stringify(discovery)).not.toContain("REDACTED-access-token")
  })

  test("prefers the env key, then opencode-go, then opencode", async () => {
    const file = JSON.stringify({
      "opencode-go": { type: "api", key: "go-key" },
      opencode: { type: "api", key: "zen-key" },
    })
    const fromFile = await run(discoverOpenCode(), { files: fakeFiles({ [authPath]: file }) }).result
    expect(fromFile.go && Redacted.value(fromFile.go)).toBe("go-key")
    const zenOnly = JSON.stringify({ opencode: { type: "api", key: "zen-key" } })
    const fromZen = await run(discoverOpenCode(), { files: fakeFiles({ [authPath]: zenOnly }) }).result
    expect(fromZen.go && Redacted.value(fromZen.go)).toBe("zen-key")
    const fromEnv = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: file }),
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    }).result
    expect(fromEnv.go && Redacted.value(fromEnv.go)).toBe("env-go-key")
    expect(JSON.stringify(fromEnv)).not.toContain("env-go-key")
  })

  test.each([
    [{ HOME: "/home/fake", XDG_DATA_HOME: "/xdg" }, "/xdg/opencode"],
    [{ HOME: "/home/fake", XDG_DATA_HOME: "relative" }, dataDir],
  ] as const)("resolves dataDir from XDG when it is absolute (%j)", async (env, dir) => {
    const files = fakeFiles({ [`${dir}/auth.json`]: JSON.stringify(store) })
    const discovery = await run(discoverOpenCode(), { files, env }).result
    expect(discovery.source).toEqual({ _tag: "opencode", dataDir: dir })
    expect(files.reads).toEqual([`${dir}/auth.json`])
  })

  test("an explicit dataDir beats XDG, and AUTH_CONTENT replaces the file", async () => {
    const files = fakeFiles({ "/explicit/auth.json": JSON.stringify(store) })
    const explicit = await run(discoverOpenCode({ dataDir: "/explicit" }), {
      files,
      env: { HOME: "/home/fake", XDG_DATA_HOME: "/xdg" },
    }).result
    expect(explicit.source.dataDir).toBe("/explicit")
    const content = fakeFiles({})
    const inline = await run(discoverOpenCode(), {
      files: content,
      env: { HOME: "/home/fake", OPENCODE_AUTH_CONTENT: JSON.stringify(store) },
    }).result
    expect(inline.source.dataDir).toBe(dataDir)
    expect(inline.unsupported).toEqual(["github-copilot", "openrouter", "ollama", "nvidia"])
    expect(content.reads).toEqual([])
  })

  test("an absent store with an env key is Go only; with neither, no-credential", async () => {
    const go = await run(discoverOpenCode(), {
      files: fakeFiles({}),
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    }).result
    expect(go.unsupported).toEqual([])
    expect(go.go && Redacted.value(go.go)).toBe("env-go-key")
    const none = await run(Effect.result(discoverOpenCode()), { files: fakeFiles({}) }).result
    expect(none).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })

  test("an unreadable store is unreachable and a broken store does not leak the secret", async () => {
    const denied = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({}, true),
    }).result
    expect(denied).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
    const deniedWithKey = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({}, true),
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    }).result
    expect(deniedWithKey).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
    const leaked = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({ [authPath]: '{"openai":{"type":"oauth","access":"LEAK-ME"}}' }),
    }).result
    expect(leaked).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(leaked)).not.toContain("LEAK-ME")
  })

  test("routes openai and anthropic oauth, and lists openai-codex", async () => {
    const file = JSON.stringify({
      openai: { type: "oauth", access: "oc-oai", refresh: "drop-me", metadata: { accountID: "acct-9" } },
      "openai-codex": { type: "oauth", access: "not-a-store-key", refresh: "drop-me" },
      anthropic: { type: "oauth", access: "oc-claude", refresh: "drop-me", expires: 1893456000000 },
    })
    const discovery = await run(discoverOpenCode(), { files: fakeFiles({ [authPath]: file }) }).result
    expect(discovery.openai?.accountId).toBe("acct-9")
    expect(discovery.openai && Redacted.value(discovery.openai.accessToken)).toBe("oc-oai")
    expect(discovery.anthropic?.expiresAt).toBe(1893456000000)
    expect(discovery.anthropic?.scopes).toEqual([
      "org:create_api_key", "user:profile", "user:inference",
      "user:sessions:claude_code", "user:mcp_servers", "user:file_upload",
    ])
    expect(discovery.unsupported).toEqual(["openai-codex"])
    expect(JSON.stringify(discovery)).not.toContain("drop-me")
  })

  test("an anthropic api key and a nulled key are ignored", async () => {
    const file = JSON.stringify({
      anthropic: { type: "api", key: "sk-ignored" },
      nvidia: null,
      openrouter: { type: "api", key: "REDACTED" },
    })
    const discovery = await run(discoverOpenCode(), { files: fakeFiles({ [authPath]: file }) }).result
    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.go).toBeUndefined()
    expect(discovery.unsupported).toEqual(["openrouter"])
  })

  test("does not need HOME when dataDir is supplied", async () => {
    const files = fakeFiles({ "/explicit/auth.json": JSON.stringify(store) })
    const discovery = await run(discoverOpenCode({ dataDir: "/explicit" }), { files, env: {} }).result
    expect(discovery.source.dataDir).toBe("/explicit")
    const missing = await run(Effect.result(discoverOpenCode()), { env: {} }).result
    expect(missing).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })
})
```

- [ ] **Step 2: Run `bun test src/sources/opencode.test.ts`.** New tests FAIL because `discoverOpenCode` is not exported. Observed at base `ecaa6e7` (Verification).
- [ ] **Step 3: Implement `discoverOpenCode`** (unobserved). Location: explicit `dataDir`, else absolute `$XDG_DATA_HOME/opencode` (`path.isAbsolute`, muse.ts:211), else `$HOME/.local/share/opencode`. Missing home with no explicit dir → `unreachable` "OpenCode data directory could not be determined". Store text: `OPENCODE_AUTH_CONTENT` when set (do not read the file); else `readFileString(<dataDir>/auth.json)`. `NotFound` → empty store. Any other read error → `unreachable`, including when `OPENCODE_GO_API_KEY` is set (that key does not skip the file). `OPENCODE_AUTH_CONTENT` is the only path that does not read the file. Decode `Schema.Record(Schema.String, Schema.Unknown)` from JSON; failure → local `shapeError` like `pi.ts` (safe fields only: `anthropic`, `openai`, `opencode`, `opencode-go`, `type`, `access`, `key`, `expires`, `metadata`, `accountID`). Null entries are absent. Go key, first hit, `Redacted.make`: `OPENCODE_GO_API_KEY`, else `opencode-go` `{type:"api", key: NonEmptyString}`, else `opencode` the same. Other shapes of those two keys are not credentials and not `unsupported`. `openai` oauth with `access` and `metadata.accountID` (`NonEmptyString`) → `OpenAICredential`; a present `openai` oauth missing either is `shape-changed` for the whole store. `openai` `api` is ignored. `anthropic` oauth requires `access` and `expires` (finite, `>= 0`) and uses pi's scope list (`org:create_api_key`, `user:profile`, `user:inference`, `user:sessions:claude_code`, `user:mcp_servers`, `user:file_upload`); no `subscriptionType`. `anthropic` `api` is ignored. Any other non-null key, including `openai-codex`, is `unsupported` in `Object.keys` order. Empty store and no Go key → `no-credential` "OpenCode auth.json is absent".

- [ ] **Step 4: Run `bun test src/sources/opencode.test.ts`** → PASS (pattern in Verification), then commit (unobserved):

```bash
git add src/sources/opencode.ts src/sources/opencode.test.ts
git commit -m "$(cat <<'EOF'
feat(sources): discover OpenCode logins from the auth store

EOF
)"
```

### Task 2: Read Go windows and provider logins

**Files:** Modify `src/sources/opencode.ts`, `src/sources/opencode.test.ts`, `src/sources/index.ts`, `src/sources/README.md`.

**Interfaces:**
- Consumes: Task 1's `discoverOpenCode` and `OpenCodeDiscovery`; `OpenCodeGoUsage`; `Anthropic`, `OpenAI`; `usedRatio`, `makeAccountId`.
- Produces: `readOpenCodeGo(discovery): Effect<Snapshot, ReadError, HttpClient>`; `readOpenCodeAnthropic(discovery): Effect<Snapshot, ReadError, Anthropic>`; `readOpenCodeOpenAI(discovery): Effect<Snapshot, ReadError, OpenAI>`; `readOpenCode(options?: OpenCodeOptions): Effect<ReadonlyArray<Snapshot>, ReadError, FileSystem | Path | Config | HttpClient | Anthropic | OpenAI>`. Go account id is `makeAccountId("opencode", dataDir)` (`opencode:/…`), not `opencode:opencode:/…`. Spans: `rolling` → `"5h"`, `weekly` → `"week"`, `monthly` → `"month"`. No `scope`.

- [ ] **Step 1: Write the failing tests** (unobserved). Reuse `run`, `store`, and `usage`. Add imports: `DateTime`, `Duration`, `mergeAccounts` from `../domain/index.ts`, `discoverPi` from `./pi.ts`, `readOpenCode`, `readOpenCodeAnthropic`, `readOpenCodeOpenAI`, plus `profile` (`claude-profile.json`), `max` (`claude-max.json`), `openaiUsage` (`openai-usage.json`), `piStored` (`pi-auth.json`).

```ts
describe("OpenCode Go", () => {
  test("reads the three percent windows with one bearer GET", async () => {
    const { result, requests } = run(readOpenCode())
    const snapshots = await result
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      _tag: "Snapshot", via: "endpoint", stale: false,
      account: { id: `opencode:${dataDir}`, sources: [{ _tag: "opencode", dataDir }] },
    })
    expect(snapshots[0]?.windows).toEqual([
      { span: "5h", usedRatio: 0, resetsAt: DateTime.makeUnsafe(usage.usage.rolling.resetsAt) },
      { span: "week", usedRatio: 0.31, resetsAt: DateTime.makeUnsafe(usage.usage.weekly.resetsAt) },
      { span: "month", usedRatio: 0.26, resetsAt: DateTime.makeUnsafe(usage.usage.monthly.resetsAt) },
    ])
    expect(requests.map((r) => [r.method, r.url])).toEqual([["GET", "https://opencode.ai/zen/go/v1/usage"]])
    expect(requests[0]?.headers.authorization).toBe("Bearer REDACTED")
    expect(snapshots[0]?.observedAt).toEqual(DateTime.makeUnsafe(start))
  })

  test("the env key is the bearer value", async () => {
    const { result, requests } = run(readOpenCode(), {
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    })
    expect((await result)[0]?.account.id).toBe(`opencode:${dataDir}`)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.headers.authorization).toBe("Bearer env-go-key")
  })

  test("a window without percent is absent", async () => {
    const body = { usage: { ...usage.usage, monthly: { status: "ok", resetsAt: usage.usage.monthly.resetsAt } } }
    const snapshots = await run(readOpenCode(), { responses: [{ body }] }).result
    expect(snapshots[0]?.windows.map((w) => w.span)).toEqual(["5h", "week"])
  })

  test.each([
    [{ body: { usage: {} } }, "unsupported-plan"],
    [{ status: 401, body: { type: "error", error: { type: "AuthError", message: "Unauthorized" } } }, "auth-expired"],
    [{ status: 403, body: { type: "error", error: { type: "EntitlementError", message: "forbidden" } } }, "unsupported-plan"],
    [{ status: 429, headers: { "retry-after": "30" } }, "rate-limited"],
    [{ status: 500 }, "unreachable"],
    [{ transportFailure: true }, "unreachable"],
  ] as const)("Go failure %j", async (response, reason) => {
    const outcome = await run(Effect.result(readOpenCode()), { responses: [response] }).result
    expect(outcome).toMatchObject({ _tag: "Failure", failure: { reason } })
    if (reason === "rate-limited" && outcome._tag === "Failure") {
      expect(outcome.failure.retryAfter).toEqual(Duration.seconds(30))
    }
  })

  test("a moved percent fails closed without the key", async () => {
    const outcome = await run(Effect.result(readOpenCode()), {
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
      responses: [{ body: { usage: { rolling: { percent: "lots" } } } }],
    }).result
    expect(outcome).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(outcome)).not.toContain("env-go-key")
  })

  test("an unparseable resetsAt is shape-changed", async () => {
    const outcome = await run(Effect.result(readOpenCode()), {
      responses: [{ body: { usage: { rolling: { percent: 1, resetsAt: "not-a-date" } } } }],
    }).result
    expect(outcome).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  })
})

describe("OpenCode provider logins", () => {
  const routed = JSON.stringify({
    openai: { type: "oauth", access: "oc-oai", refresh: "drop-me", metadata: { accountID: "acct-9", email: "hidden@example.invalid" } },
    anthropic: { type: "oauth", access: "oc-claude", refresh: "drop-me", expires: 1893456000000 },
  })

  test("a shared Anthropic oauth login merges with its pi row", async () => {
    const { result, requests } = run(Effect.gen(function* () {
      const anthropic = yield* Anthropic
      const pi = yield* discoverPi()
      const oc = yield* discoverOpenCode()
      if (pi.anthropic === undefined || oc.anthropic === undefined) throw new Error("both logins")
      const snap = yield* readOpenCodeAnthropic(oc)
      const fromPi = yield* anthropic.resolve(pi.anthropic, pi.source)
      const piSource = fromPi.sources[0]
      const ocSource = snap.account.sources[0]
      if (piSource === undefined || ocSource === undefined) throw new Error("one source each")
      return { snap, merged: mergeAccounts([{ id: fromPi.id, source: piSource }, { id: snap.account.id, source: ocSource }]) }
    }), {
      responses: [{ body: profile }, { body: max }, { body: profile }],
      files: fakeFiles({
        "/home/fake/.pi/agent/auth.json": JSON.stringify(piStored),
        [authPath]: routed,
      }),
    })
    const { snap, merged } = await result
    expect(snap.account.id).toBe("anthropic:organization-placeholder")
    expect(merged).toEqual([{
      id: "anthropic:organization-placeholder",
      sources: [
        { _tag: "pi", agentDir: "/home/fake/.pi/agent" },
        { _tag: "opencode", dataDir },
      ],
    }])
    expect(requests.map((r) => r.url)).toEqual([
      "https://api.anthropic.com/api/oauth/profile",
      "https://api.anthropic.com/api/oauth/usage",
      "https://api.anthropic.com/api/oauth/profile",
    ])
    expect(JSON.stringify(snap)).not.toContain("oc-claude")
    expect(JSON.stringify(snap)).not.toContain("drop-me")
  })

  test("an openai oauth login is read through the ChatGPT endpoint", async () => {
    const { result, requests } = run(Effect.gen(function* () {
      return yield* readOpenCodeOpenAI(yield* discoverOpenCode())
    }), {
      responses: [{ body: openaiUsage }],
      files: fakeFiles({ [authPath]: routed }),
    })
    const snapshot = await result
    expect(snapshot.account).toEqual({
      id: "openai:acct-9", plan: "plus",
      sources: [{ _tag: "opencode", dataDir }],
    })
    expect(snapshot.via).toBe("endpoint")
    expect(requests.map((r) => [r.method, r.url])).toEqual([["GET", "https://chatgpt.com/backend-api/wham/usage"]])
    expect(requests[0]?.headers["chatgpt-account-id"]).toBe("acct-9")
    expect(requests[0]?.headers.authorization).toBe("Bearer oc-oai")
  })

  test("a Go 403 does not hide an Anthropic snapshot, and unsupported-only is no-credential", async () => {
    const both = await run(readOpenCode(), {
      responses: [
        { status: 403, body: { type: "error", error: { type: "EntitlementError" } } },
        { body: profile },
        { body: max },
      ],
      files: fakeFiles({ [authPath]: JSON.stringify({ ...store, anthropic: { type: "oauth", access: "oc-claude", refresh: "drop-me", expires: 1893456000000 } }) }),
    }).result
    expect(both.map((s) => s.account.id)).toEqual(["anthropic:organization-placeholder"])
    const none = await run(Effect.result(readOpenCode()), {
      files: fakeFiles({ [authPath]: JSON.stringify({ openrouter: { type: "api", key: "REDACTED" } }) }),
    }).result
    expect(none).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
})
```

The 403 body is synthetic: spike §0.4 recorded no EntitlementError response. Status decides, matching `openai.ts`.

- [ ] **Step 2: Run `bun test src/sources/opencode.test.ts`.** New tests FAIL (names missing). Same observed base as Task 1.
- [ ] **Step 3: Implement the four read functions** (unobserved). `readOpenCodeGo`: missing `go` → `no-credential`. `GET https://opencode.ai/zen/go/v1/usage` with `HttpClientRequest.bearerToken`, `acceptJson`, 15s timeout; timeout → `unreachable`. Status map as `openai.ts`: 401 → `auth-expired`, 403 → `unsupported-plan` (do not parse the error type), 429 → `rate-limited` plus numeric or IMF `retry-after`, other non-2xx and transport → `unreachable`. Decode `OpenCodeGoUsage`; failure → `shape-changed`. For each present `rolling` / `weekly` / `monthly`, ignore `status`. Skip when `percent` is absent (do not use 0). Else `usedRatio(percent, "percent")`, span from the key, `resetsAt` via `DateTimeUtcFromString` when the string is present (unparseable → `shape-changed`; absent → omit). Zero windows → `unsupported-plan` "OpenCode Go reported no quota windows". Account `{ id: makeAccountId("opencode", dataDir), sources: [source] }`, `via: "endpoint"`, `stale: false`, `observedAt: DateTime.now`. `readOpenCodeAnthropic` / `readOpenCodeOpenAI`: missing credential → `no-credential`; else `provider.resolve` then `provider.read` with `discovery.source`, same as `readPiAnthropic` / `readPiOpenAI`. `readOpenCode`: same success/failure fold as `readPi` (Go, then anthropic, then openai); a failure does not hide a snapshot; no snapshot and no failure → `no-credential`. Export the Task 1 and Task 2 names from `src/sources/index.ts`. One README paragraph: discovery order, the three spans, provider routing, `unsupported`.

- [ ] **Step 4: Run `bun test src/sources/opencode.test.ts`** → PASS, then commit (unobserved):

```bash
git add src/sources/opencode.ts src/sources/opencode.test.ts src/sources/index.ts src/sources/README.md
git commit -m "$(cat <<'EOF'
feat(sources): read OpenCode Go windows and provider logins

EOF
)"
```

## Verification (for `do`; this stage did not run lint, typecheck, or `bun run check`)

- Focused: `bun test src/sources/opencode.test.ts`. Observed at base `ecaa6e7`: `2 pass`, `0 fail`, `Ran 2 tests across 1 file.`
- Known-bad (observed): `bun -e 'import { discoverOpenCode } from "./src/sources/opencode.ts"; console.log(typeof discoverOpenCode)'` → `SyntaxError: Export named 'discoverOpenCode' not found in module '…/src/sources/opencode.ts'.`, exit 1 (the bare import without use prints nothing and exits 0 — the unused import is optimized away, so the use is required). Decoding the usage fixture with `percent: Schema.String` → `SchemaError(Expected string`.
- `do` runs to completion, separately: `bun run lint`, then `bun run typecheck` (both unobserved here), then the focused command. Do not run `bun run check`. `do`'s report lists the `src/` and `test/` search for `OpenCodeGoUsage`, `OpenCodeAuthStore`, `OPENCODE_GO_API_KEY`, `opencode-go`, and `discoverOpenCode`, and every suite that search names. At base that search hits `src/sources/opencode.ts`, `opencode.test.ts`, `index.ts`, `testing/README.md` only (`test/` has no matches; `OPENCODE_GO_API_KEY` and `discoverOpenCode` are absent).

## Load-bearing claims (command → observed output)

- ChatGPT key and no dollars: `rg -n "openai" docs/specs/milestone-2.md` → `143: Key map: openai`, `145: openai-codex occurs … never as a store`; `rg -n "dollar remaining" docs/specs/milestone-2.md` → `236: so dollar remaining`.
- Successful id must not be the unresolved-login id: `rg -n fallbackAccountId src/cli/format.ts src/usage/Usage.ts` → format.ts:103 compares against it; Usage.ts:103 builds `opencode:opencode:${dataDir}`. Probe: `makeAccountId("opencode", "/d")` → `opencode:/d`, and that string decodes as `AccountId`. The two strings differ.
- Ratios of the fixture percents: `usedRatio(0|31|26|250, "percent")` → `0`, `0.31`, `0.26`, `1`. Fixture window keys are only `status`, `percent`, `resetsAt`. `DateTime.makeUnsafe` on the three `resetsAt` strings → `DateTime.Utc(2026-10-04T06:03:40.000Z)`, `…T00:00:00.000Z` (weekly), `2026-10-16T16:12:39.000Z`.
- Bearer header is lowercase `authorization`: `src/sources/openai.test.ts:57` and `anthropic.test.ts:57`. `Struct` keeps unknown metadata keys (`{accountID, email}` decodes). Absolute XDG only: `src/sources/muse.ts:211`. `Redacted.make("env-go-key")` JSON is `{"go":"<redacted>"}`.
- `TestClock` at `2026-10-03T04:00:00Z` matches `DateTime.makeUnsafe(start)`: both print `DateTime.Utc(2026-10-03T04:00:00.000Z)` and `Equal.equals` is true.
- Wiring is task 22: `todo/milestone-2/22-usage-wiring-for-new-sources.md` exists; `diagnoseAll` is `src/usage/Usage.ts:291`.
