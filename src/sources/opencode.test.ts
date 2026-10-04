import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { OpenCodeAuthStore, OpenCodeGoUsage } from "./opencode.ts"
import store from "./testing/opencode-auth.json"
import usage from "./testing/opencode-go-usage.json"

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
