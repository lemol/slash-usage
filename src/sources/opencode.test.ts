import { describe, expect, test } from "bun:test"
import {
  ConfigProvider,
  DateTime,
  Duration,
  Effect,
  type FileSystem,
  Layer,
  Path,
  Redacted,
  Schema,
} from "effect"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"
import { TestClock } from "effect/testing"
import { mergeAccounts } from "../domain/index.ts"
import { Anthropic } from "./anthropic.ts"
import { OpenAI } from "./openai.ts"
import {
  discoverOpenCode,
  OpenCodeAuthStore,
  OpenCodeCredentialRows,
  OpenCodeGoUsage,
  readOpenCode,
  readOpenCodeAnthropic,
  readOpenCodeOpenAI,
} from "./opencode.ts"
import { discoverPi } from "./pi.ts"
import { type FakeResponse, fakeFiles, fakeHttp, fakeSecurity } from "./testing.ts"
import max from "./testing/claude-max.json"
import profile from "./testing/claude-profile.json"
import openaiUsage from "./testing/openai-usage.json"
import store from "./testing/opencode-auth.json"
import credentialRows from "./testing/opencode-credential.json"
import usage from "./testing/opencode-go-usage.json"
import piStored from "./testing/pi-auth.json"

describe("opencode go usage response", () => {
  test("decodes the recorded three-window shape", () => {
    const body = Schema.decodeUnknownSync(OpenCodeGoUsage)(usage)

    expect(body.usage?.rolling).toEqual({
      status: "ok",
      percent: 0,
      resetsAt: "2026-10-04T06:03:40.000Z",
    })
    expect(body.usage?.weekly).toEqual({
      status: "ok",
      percent: 31,
      resetsAt: "2026-10-05T00:00:00.000Z",
    })
    expect(body.usage?.monthly).toEqual({
      status: "ok",
      percent: 26,
      resetsAt: "2026-10-16T16:12:39.000Z",
    })
  })
})

describe("opencode auth store", () => {
  test("decodes the scrubbed store sample", () => {
    const decoded = Schema.decodeUnknownSync(OpenCodeAuthStore)(store)

    expect(Object.keys(decoded).toSorted()).toEqual([
      "github-copilot",
      "nvidia",
      "ollama",
      "opencode",
      "opencode-go",
      "openrouter",
    ])
    expect(decoded["opencode-go"]).toEqual({ type: "api", key: "REDACTED" })
    expect(decoded["github-copilot"]).toEqual({
      type: "oauth",
      access: "REDACTED-access-token",
      refresh: "REDACTED-refresh-token",
      expires: 0,
    })
  })
})

const start = "2026-10-03T04:00:00Z"
const dataDir = "/home/fake/.local/share/opencode"
const authPath = `${dataDir}/auth.json`

const run = <A, E>(
  body: Effect.Effect<
    A,
    E,
    | Anthropic
    | OpenAI
    | HttpClient.HttpClient
    | FileSystem.FileSystem
    | Path.Path
    | ChildProcessSpawner.ChildProcessSpawner
  >,
  options: {
    readonly responses?: ReadonlyArray<FakeResponse>
    readonly files?: ReturnType<typeof fakeFiles>
    readonly env?: Record<string, string>
    readonly sqlite?: ReturnType<typeof fakeSecurity>
  } = {},
) => {
  const sqlite = options.sqlite ?? fakeSecurity("", 1)
  const http = fakeHttp(options.responses ?? [{ body: usage }])
  const files = options.files ?? fakeFiles({ [authPath]: JSON.stringify(store) })
  const result = Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(start))

    return yield* body
  }).pipe(
    Effect.provide(Anthropic.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(OpenAI.layer.pipe(Layer.provide(http.layer))),
    Effect.provide(http.layer),
    Effect.provide(files.layer),
    Effect.provide(sqlite.layer),
    Effect.provide(Path.layer),
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  )

  return { result, requests: http.requests, files, sqlite }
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

    const fromFile = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: file }),
    }).result

    expect(fromFile.go && Redacted.value(fromFile.go)).toBe("go-key")
    const zenOnly = JSON.stringify({ opencode: { type: "api", key: "zen-key" } })
    const fromZen = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: zenOnly }),
    }).result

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

  test("without auth.json, the Go key comes from the v2 credential table", async () => {
    const sqlite = fakeSecurity(JSON.stringify(credentialRows))
    const discovery = await run(discoverOpenCode(), { files: fakeFiles({}), sqlite }).result

    expect(Schema.decodeUnknownSync(OpenCodeCredentialRows)(credentialRows)).toHaveLength(1)
    expect(discovery.go && Redacted.value(discovery.go)).toBe("REDACTED")
    expect(discovery.unsupported).toEqual([])
    expect(JSON.stringify(discovery)).not.toContain("REDACTED")
    expect(sqlite.commands).toHaveLength(1)
    expect(sqlite.commands[0]).toMatchObject({
      command: "sqlite3",
      args: [
        "-json",
        `file:${dataDir}/opencode.db?mode=ro`,
        expect.stringContaining("FROM credential WHERE active = 1"),
      ],
    })
    expect(sqlite.released.count).toBe(1)
  })

  test("the credential table prefers the newest opencode-go row and names other integrations", async () => {
    const rows = [
      { integration_id: "anthropic", value: '{"type":"oauth","access":"LEAK-ME"}' },
      { integration_id: "opencode", value: '{"type":"key","key":"zen-key"}' },
      { integration_id: "opencode-go", value: '{"type":"key","key":"new-go"}' },
      { integration_id: "opencode-go", value: '{"type":"key","key":"old-go"}' },
    ]

    const discovery = await run(discoverOpenCode(), {
      files: fakeFiles({}),
      sqlite: fakeSecurity(JSON.stringify(rows)),
    }).result

    expect(discovery.go && Redacted.value(discovery.go)).toBe("new-go")
    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.unsupported).toEqual(["anthropic"])
    expect(JSON.stringify(discovery)).not.toContain("LEAK-ME")
  })

  test("auth.json wins over the credential table, which is not queried", async () => {
    const sqlite = fakeSecurity(JSON.stringify(credentialRows))
    const discovery = await run(discoverOpenCode(), {
      files: fakeFiles({
        [authPath]: JSON.stringify({ "opencode-go": { type: "api", key: "v1" } }),
      }),
      sqlite,
    }).result

    expect(discovery.go && Redacted.value(discovery.go)).toBe("v1")
    expect(sqlite.commands).toEqual([])
  })

  test.each([
    ["no database", fakeSecurity("", 1)],
    ["no rows", fakeSecurity("")],
    ["unreadable output", fakeSecurity("not json")],
  ] as const)("a credential table with %s is no-credential", async (_, sqlite) => {
    const result = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({}),
      sqlite,
    }).result

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        reason: "no-credential",
        detail: "OpenCode has no login in auth.json or opencode.db",
      },
    })
  })

  test("an unreadable store is unreachable and a broken store does not leak the secret", async () => {
    const denied = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({}, true),
    }).result

    expect(denied).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
    const leaked = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({ [authPath]: '{"openai":{"type":"oauth","access":"LEAK-ME"}}' }),
    }).result

    expect(leaked).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
    expect(JSON.stringify(leaked)).not.toContain("LEAK-ME")
  })

  test("an env Go key survives an unreadable store", async () => {
    const { result, files } = run(discoverOpenCode(), {
      files: fakeFiles({}, true),
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    })

    const discovery = await result

    expect(discovery.go && Redacted.value(discovery.go)).toBe("env-go-key")
    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.unsupported).toEqual([])
    expect(files.reads).toEqual([authPath])
  })

  test("an env Go key survives a corrupt store while the store still fails without it", async () => {
    const corrupt = fakeFiles({ [authPath]: "not-json{" })
    const withKey = await run(discoverOpenCode(), {
      files: corrupt,
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    }).result

    expect(withKey.go && Redacted.value(withKey.go)).toBe("env-go-key")
    const withoutKey = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({ [authPath]: "not-json{" }),
    }).result

    expect(withoutKey).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  })

  test("an env Go key survives a malformed provider login while it still fails without it", async () => {
    const file = JSON.stringify({
      openai: {
        type: "oauth",
        access: "oc-oai",
        refresh: "drop-me",
        metadata: { accountID: "acct-9" },
      },
      anthropic: { type: "oauth", access: "oc-claude", refresh: "drop-me" },
    })

    const withKey = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: file }),
      env: { HOME: "/home/fake", OPENCODE_GO_API_KEY: "env-go-key" },
    }).result

    expect(withKey.go && Redacted.value(withKey.go)).toBe("env-go-key")
    expect(withKey.openai?.accountId).toBe("acct-9")
    expect(withKey.anthropic).toBeUndefined()
    const withoutKey = await run(Effect.result(discoverOpenCode()), {
      files: fakeFiles({ [authPath]: file }),
    }).result

    expect(withoutKey).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  })

  test("an empty AUTH_CONTENT override counts as unset and reads the file", async () => {
    const files = fakeFiles({
      [authPath]: JSON.stringify({ "opencode-go": { type: "api", key: "file-key" } }),
    })

    const discovery = await run(discoverOpenCode(), {
      files,
      env: { HOME: "/home/fake", OPENCODE_AUTH_CONTENT: "" },
    }).result

    expect(discovery.go && Redacted.value(discovery.go)).toBe("file-key")
    expect(files.reads).toEqual([authPath])
  })

  test("routes openai and anthropic oauth, and lists openai-codex", async () => {
    const file = JSON.stringify({
      openai: {
        type: "oauth",
        access: "oc-oai",
        refresh: "drop-me",
        metadata: { accountID: "acct-9" },
      },
      "openai-codex": { type: "oauth", access: "not-a-store-key", refresh: "drop-me" },
      anthropic: {
        type: "oauth",
        access: "oc-claude",
        refresh: "drop-me",
        expires: 1893456000000,
      },
    })

    const discovery = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: file }),
    }).result

    expect(discovery.openai?.accountId).toBe("acct-9")
    expect(discovery.openai && Redacted.value(discovery.openai.accessToken)).toBe("oc-oai")
    expect(discovery.anthropic?.expiresAt).toBe(1893456000000)
    expect(discovery.anthropic?.scopes).toEqual([
      "org:create_api_key",
      "user:profile",
      "user:inference",
      "user:sessions:claude_code",
      "user:mcp_servers",
      "user:file_upload",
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

    const discovery = await run(discoverOpenCode(), {
      files: fakeFiles({ [authPath]: file }),
    }).result

    expect(discovery.anthropic).toBeUndefined()
    expect(discovery.openai).toBeUndefined()
    expect(discovery.go).toBeUndefined()
    expect(discovery.unsupported).toEqual(["openrouter"])
  })

  test("does not need HOME when dataDir is supplied", async () => {
    const files = fakeFiles({ "/explicit/auth.json": JSON.stringify(store) })
    const discovery = await run(discoverOpenCode({ dataDir: "/explicit" }), {
      files,
      env: {},
    }).result

    expect(discovery.source.dataDir).toBe("/explicit")
    const missing = await run(Effect.result(discoverOpenCode()), { env: {} }).result

    expect(missing).toMatchObject({ _tag: "Failure", failure: { reason: "unreachable" } })
  })
})

describe("OpenCode Go", () => {
  test("reads the three percent windows with one bearer GET", async () => {
    const { result, requests } = run(readOpenCode())
    const snapshots = await result

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      _tag: "Snapshot",
      via: "endpoint",
      stale: false,
      account: { id: `opencode:${dataDir}`, sources: [{ _tag: "opencode", dataDir }] },
    })
    expect(snapshots[0]?.windows).toEqual([
      { span: "5h", usedRatio: 0, resetsAt: DateTime.makeUnsafe(usage.usage.rolling.resetsAt) },
      { span: "week", usedRatio: 0.31, resetsAt: DateTime.makeUnsafe(usage.usage.weekly.resetsAt) },
      {
        span: "month",
        usedRatio: 0.26,
        resetsAt: DateTime.makeUnsafe(usage.usage.monthly.resetsAt),
      },
    ])
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "https://opencode.ai/zen/go/v1/usage"],
    ])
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
    const body = {
      usage: { ...usage.usage, monthly: { status: "ok", resetsAt: usage.usage.monthly.resetsAt } },
    }

    const snapshots = await run(readOpenCode(), { responses: [{ body }] }).result

    expect(snapshots[0]?.windows.map((w) => w.span)).toEqual(["5h", "week"])
  })

  test.each([
    [{ body: { usage: {} } }, "unsupported-plan"],
    [
      {
        status: 401,
        body: { type: "error", error: { type: "AuthError", message: "Unauthorized" } },
      },
      "auth-expired",
    ],
    [
      {
        status: 403,
        body: { type: "error", error: { type: "EntitlementError", message: "forbidden" } },
      },
      "unsupported-plan",
    ],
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

  test("a negative percent is shape-changed, not clamped to zero", async () => {
    const outcome = await run(Effect.result(readOpenCode()), {
      responses: [{ body: { usage: { rolling: { percent: -1 } } } }],
    }).result

    expect(outcome).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  })

  test("a non-finite parsed percent is shape-changed, not capped at one", async () => {
    const outcome = await run(Effect.result(readOpenCode()), {
      responses: [{ text: '{"usage":{"rolling":{"percent":1e400}}}' }],
    }).result

    expect(outcome).toMatchObject({ _tag: "Failure", failure: { reason: "shape-changed" } })
  })

  test("a finite over-limit percent caps at fully used", async () => {
    const snapshots = await run(readOpenCode(), {
      responses: [{ body: { usage: { rolling: { percent: 150 } } } }],
    }).result

    expect(snapshots[0]?.windows).toEqual([{ span: "5h", usedRatio: 1 }])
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
    openai: {
      type: "oauth",
      access: "oc-oai",
      refresh: "drop-me",
      metadata: { accountID: "acct-9", email: "hidden@example.invalid" },
    },
    anthropic: { type: "oauth", access: "oc-claude", refresh: "drop-me", expires: 1893456000000 },
  })

  test("a shared Anthropic oauth login merges with its pi row", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        const anthropic = yield* Anthropic
        const pi = yield* discoverPi()
        const oc = yield* discoverOpenCode()

        if (pi.anthropic === undefined || oc.anthropic === undefined) throw new Error("both logins")

        const snap = yield* readOpenCodeAnthropic(oc)
        const fromPi = yield* anthropic.resolve(pi.anthropic, pi.source)
        const piSource = fromPi.sources[0]
        const ocSource = snap.account.sources[0]

        if (piSource === undefined || ocSource === undefined) throw new Error("one source each")

        return {
          snap,
          merged: mergeAccounts([
            { id: fromPi.id, source: piSource },
            { id: snap.account.id, source: ocSource },
          ]),
        }
      }),
      {
        responses: [{ body: profile }, { body: max }, { body: profile }],
        files: fakeFiles({
          "/home/fake/.pi/agent/auth.json": JSON.stringify(piStored),
          [authPath]: routed,
        }),
      },
    )

    const { snap, merged } = await result

    expect(snap.account.id).toBe("anthropic:organization-placeholder")
    expect(merged).toEqual([
      {
        id: "anthropic:organization-placeholder",
        sources: [
          { _tag: "pi", agentDir: "/home/fake/.pi/agent" },
          { _tag: "opencode", dataDir },
        ],
      },
    ])
    expect(requests.map((r) => r.url)).toEqual([
      "https://api.anthropic.com/api/oauth/profile",
      "https://api.anthropic.com/api/oauth/usage",
      "https://api.anthropic.com/api/oauth/profile",
    ])
    expect(JSON.stringify(snap)).not.toContain("oc-claude")
    expect(JSON.stringify(snap)).not.toContain("drop-me")
  })

  test("an openai oauth login is read through the ChatGPT endpoint", async () => {
    const { result, requests } = run(
      Effect.gen(function* () {
        return yield* readOpenCodeOpenAI(yield* discoverOpenCode())
      }),
      {
        responses: [{ body: openaiUsage }],
        files: fakeFiles({ [authPath]: routed }),
      },
    )

    const snapshot = await result

    expect(snapshot.account).toEqual({
      id: "openai:acct-9",
      plan: "plus",
      sources: [{ _tag: "opencode", dataDir }],
    })
    expect(snapshot.via).toBe("endpoint")
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "https://chatgpt.com/backend-api/wham/usage"],
    ])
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
      files: fakeFiles({
        [authPath]: JSON.stringify({
          ...store,
          anthropic: {
            type: "oauth",
            access: "oc-claude",
            refresh: "drop-me",
            expires: 1893456000000,
          },
        }),
      }),
    }).result

    expect(both.map((s) => s.account.id)).toEqual(["anthropic:organization-placeholder"])
    const none = await run(Effect.result(readOpenCode()), {
      files: fakeFiles({
        [authPath]: JSON.stringify({ openrouter: { type: "api", key: "REDACTED" } }),
      }),
    }).result

    expect(none).toMatchObject({ _tag: "Failure", failure: { reason: "no-credential" } })
  })
})
