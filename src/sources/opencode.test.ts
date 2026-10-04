import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, type FileSystem, Layer, Path, Redacted, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Anthropic } from "./anthropic.ts"
import { OpenAI } from "./openai.ts"
import { discoverOpenCode, OpenCodeAuthStore, OpenCodeGoUsage } from "./opencode.ts"
import store from "./testing/opencode-auth.json"
import usage from "./testing/opencode-go-usage.json"
import { type FakeResponse, fakeFiles, fakeHttp } from "./testing.ts"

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
    expect(Object.keys(decoded).sort()).toEqual([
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
  body: Effect.Effect<A, E, Anthropic | OpenAI | FileSystem.FileSystem | Path.Path>,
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
    Effect.provide(
      ConfigProvider.layer(ConfigProvider.fromUnknown(options.env ?? { HOME: "/home/fake" })),
    ),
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
