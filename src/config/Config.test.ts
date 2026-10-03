import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, Effect, FileSystem, Path, type Scope } from "effect"
import {
  ConfigError,
  type ConfigFile,
  defaultConfigPath,
  emptyConfig,
  loadConfig,
  resolveConfig,
} from "./Config.ts"

const run = <A, E>(
  body: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>,
  env: Record<string, string> = { HOME: "/home/fake" },
) =>
  body.pipe(
    Effect.provide(Path.layer),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
    Effect.provide(BunServices.layer),
    Effect.scoped,
    Effect.runPromise,
  )

const full = {
  accounts: {
    "anthropic:org-123": { name: "work", hidden: true },
    "openai:acct-456": { name: "personal" },
  },
  sources: {
    "claude-code": [{ configDir: "/volumes/extra/.claude" }],
    codex: [{ home: "/volumes/extra/.codex" }],
    pi: [{ agentDir: "/volumes/extra/.pi/agent" }],
  },
} satisfies ConfigFile

describe("config file schema", () => {
  test("an empty object is an empty config", () => {
    const resolved = resolveConfig({})
    expect(resolved).toEqual(emptyConfig)
    expect(resolved.names.size).toBe(0)
    expect(resolved.hidden.size).toBe(0)
  })

  test("names, hidden accounts and extra sources resolve", () => {
    const resolved = resolveConfig(full)
    expect(resolved.names.get("anthropic:org-123")).toBe("work")
    expect(resolved.names.get("openai:acct-456")).toBe("personal")
    expect([...resolved.hidden]).toEqual(["anthropic:org-123"])
    expect(resolved.extraClaudeCode).toEqual(["/volumes/extra/.claude"])
    expect(resolved.extraCodex).toEqual(["/volumes/extra/.codex"])
    expect(resolved.extraPi).toEqual(["/volumes/extra/.pi/agent"])
  })

  test("a hidden account without a name is still hidden", () => {
    const resolved = resolveConfig({ accounts: { "openai:acct-9": { hidden: true } } })
    expect([...resolved.hidden]).toEqual(["openai:acct-9"])
    expect(resolved.names.size).toBe(0)
  })
})

describe("loadConfig", () => {
  test("a missing file is an empty config, not an error", () =>
    run(
      Effect.gen(function* () {
        const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
        const resolved = yield* loadConfig({ path: `${directory}/config.json` })
        expect(resolved).toEqual(emptyConfig)
      }),
    ))

  test("a present file resolves", () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped()
        const path = `${directory}/config.json`
        yield* fs.writeFileString(path, JSON.stringify(full))
        const resolved = yield* loadConfig({ path })
        expect(resolved.names.get("anthropic:org-123")).toBe("work")
        expect([...resolved.hidden]).toEqual(["anthropic:org-123"])
        expect(resolved.extraCodex).toEqual(["/volumes/extra/.codex"])
      }),
    ))

  test("malformed JSON and schema violations are ConfigError without file contents", () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const directory = yield* fs.makeTempDirectoryScoped()
        const badJson = `${directory}/bad.json`
        const badValue = `${directory}/bad-value.json`
        const badId = `${directory}/bad-id.json`
        yield* fs.writeFileString(badJson, "{ not json")
        yield* fs.writeFileString(
          badValue,
          JSON.stringify({ accounts: { "openai:acct-9": { hidden: "yes" } } }),
        )
        yield* fs.writeFileString(badId, JSON.stringify({ accounts: { nope: {} } }))
        for (const path of [badJson, badValue, badId]) {
          const result = yield* Effect.result(loadConfig({ path }))
          expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "ConfigError" } })
          if (result._tag === "Failure" && result.failure instanceof ConfigError) {
            expect(result.failure.path).toBe(path)
          }
          expect(JSON.stringify(result)).not.toContain("not json")
        }
      }),
    ))

  test("the default path honours XDG_CONFIG_HOME, else HOME", () =>
    run(
      Effect.gen(function* () {
        expect(yield* defaultConfigPath).toBe("/xdg/slash-usage/config.json")
      }),
      { XDG_CONFIG_HOME: "/xdg", HOME: "/home/fake" },
    )
      .then(() =>
        run(
          Effect.gen(function* () {
            expect(yield* defaultConfigPath).toBe("/home/fake/.config/slash-usage/config.json")
          }),
          { HOME: "/home/fake" },
        ),
      )
      .then(() =>
        run(
          Effect.gen(function* () {
            // A relative XDG path is ignored per the XDG spec.
            expect(yield* defaultConfigPath).toBe("/home/fake/.config/slash-usage/config.json")
          }),
          { XDG_CONFIG_HOME: "relative/path", HOME: "/home/fake" },
        ),
      ))
})
