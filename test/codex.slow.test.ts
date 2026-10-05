import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { DateTime, Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { readCodex } from "../src/sources/codex.ts"
import { OpenAI } from "../src/sources/openai.ts"

const serverScript = resolve(import.meta.dir, "fixtures", "fake-codex-app-server.ts")

const dummyHttp = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 500 }))),
  ),
)

describe("Codex app-server process execution (slow tier)", () => {
  test("spawns a real process for codex app-server and reads rate limits over stdio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-slow-test-"))

    try {
      const authFile = join(dir, "auth.json")

      writeFileSync(
        authFile,
        JSON.stringify({
          tokens: {
            access_token: "test-token",
            account_id: "proc-test-account",
          },
        }),
      )

      const wrapper = join(dir, "codex")

      writeFileSync(
        wrapper,
        `#!/bin/sh\nif [ "$1" != "app-server" ]; then echo "expected app-server" >&2; exit 99; fi\nexec "${process.execPath}" run "${serverScript}" "$@"\n`,
      )
      chmodSync(wrapper, 0o755)

      const program = readCodex({ home: dir, codexBinary: wrapper })
      const snapshot = await Effect.runPromise(
        program.pipe(
          Effect.provide(OpenAI.layer.pipe(Layer.provide(dummyHttp))),
          Effect.provide(BunServices.layer),
        ),
      )

      expect(snapshot.via).toBe("cli")
      expect(snapshot.account).toEqual({
        id: "openai:proc-test-account",
        plan: "plus",
        sources: [{ _tag: "codex", home: dir }],
      })
      expect(snapshot.windows).toEqual([
        {
          span: "5h",
          usedRatio: 0.15,
          resetsAt: DateTime.fromEpochSeconds(1791000000),
        },
        {
          span: "week",
          usedRatio: 0.5,
          resetsAt: DateTime.fromEpochSeconds(1791500000),
        },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("retries once when app-server process returns empty rate limits initially", async () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-slow-test-"))

    try {
      const authFile = join(dir, "auth.json")

      writeFileSync(
        authFile,
        JSON.stringify({
          tokens: {
            access_token: "test-token",
            account_id: "proc-test-account",
          },
        }),
      )

      const wrapper = join(dir, "codex")

      writeFileSync(
        wrapper,
        `#!/bin/sh\nif [ "$1" != "app-server" ]; then echo "expected app-server" >&2; exit 99; fi\nexport CODEX_EMPTY_FIRST=1\nexec "${process.execPath}" run "${serverScript}" "$@"\n`,
      )
      chmodSync(wrapper, 0o755)

      const program = readCodex({ home: dir, codexBinary: wrapper })
      const snapshot = await Effect.runPromise(
        program.pipe(
          Effect.provide(OpenAI.layer.pipe(Layer.provide(dummyHttp))),
          Effect.provide(BunServices.layer),
        ),
      )

      expect(snapshot.via).toBe("cli")
      expect(snapshot.windows).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
