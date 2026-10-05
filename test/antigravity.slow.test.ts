import { describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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

const dummyHttp = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((req) =>
    Effect.succeed(HttpClientResponse.fromWeb(req, new Response("{}", { status: 500 }))),
  ),
)

describe("Antigravity process execution (slow tier)", () => {
  test("spawns a real process for agy /usage and reads windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agy-slow-test-"))

    try {
      const cliDir = join(dir, "antigravity-cli")
      const wrapper = join(dir, "agy")

      writeFileSync(wrapper, `#!/bin/sh\ncat << 'EOF'\n${JSON.stringify(usage)}\nEOF\n`)
      chmodSync(wrapper, 0o755)
      mkdirSync(cliDir)
      writeFileSync(
        join(cliDir, "antigravity-oauth-token"),
        JSON.stringify({ id_token: jwt("slow-user") }),
      )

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
