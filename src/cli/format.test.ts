import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { makeAccountId, ReadError, type Reading } from "../domain/index.ts"
import { formatSources, formatTable, locationOf, readingsJson } from "./format.ts"

const now = DateTime.makeUnsafe("2026-10-03T04:00:00Z")

const snapshot: Reading = {
  _tag: "Snapshot",
  account: {
    id: makeAccountId("anthropic", "org-1"),
    name: "work",
    plan: "max_5x",
    sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
  },
  windows: [
    { span: "5h", usedRatio: 0.375, resetsAt: DateTime.makeUnsafe("2026-10-03T06:05:00Z") },
    {
      span: "week",
      scope: "opus",
      usedRatio: 0.62,
      resetsAt: DateTime.makeUnsafe("2026-10-10T04:00:00Z"),
    },
  ],
  observedAt: DateTime.makeUnsafe("2026-10-03T03:57:30Z"),
  via: "endpoint",
  stale: false,
}

describe("formatTable", () => {
  test("one row per window with every column", () => {
    const lines = formatTable([snapshot], now).split("\n")

    expect(lines[0]?.split(/\s+/)).toEqual([
      "account",
      "plan",
      "window",
      "used",
      "resets-in",
      "via",
      "age",
    ])
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain("work")
    expect(lines[1]).toContain("max_5x")
    expect(lines[1]).toContain("5h")
    expect(lines[1]).toContain("37.5%")
    expect(lines[1]).toContain("2h 5m")
    expect(lines[1]).toContain("endpoint")
    expect(lines[2]).toContain("week (opus)")
    expect(lines[2]).toContain("62%")
    expect(lines[2]).toContain("7d")
  })

  test("columns align across rows", () => {
    const table = formatTable([snapshot], now)
    const [header = "", first = "", second = ""] = table.split("\n")

    expect(header.indexOf("plan")).toBe(first.indexOf("max_5x"))
    expect(first.indexOf("max_5x")).toBe(second.indexOf("max_5x"))
  })

  test("an Unknown row shows its reason", () => {
    const unknown: Reading = {
      _tag: "Unknown",
      account: { id: makeAccountId("openai", "acct-1"), sources: [] },
      reason: "auth-expired",
      detail: "ChatGPT usage rejected the token",
    }

    const lines = formatTable([unknown], now).split("\n")

    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain("openai:acct-1")
    expect(lines[1]).toContain("unknown: auth-expired")
  })

  test("a stale row says so and keeps its age", () => {
    const stale: Reading = {
      ...snapshot,
      stale: true,
      observedAt: DateTime.makeUnsafe("2026-10-03T03:48:00Z"),
    }

    const lines = formatTable([stale], now).split("\n")

    expect(lines[1]).toContain("endpoint (stale)")
    expect(lines[1]).toContain("12m")
  })

  test("a stale row names the failure that made it stale", () => {
    const stale: Reading = {
      ...snapshot,
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    }

    const lines = formatTable([stale], now).split("\n")

    expect(lines[1]).toContain("endpoint (stale: unsupported-plan)")
  })

  test("a window past its reset shows unknown usage and reset", () => {
    const expired: Reading = {
      ...snapshot,
      windows: [
        { span: "5h", usedRatio: 0.84, resetsAt: DateTime.makeUnsafe("2026-10-02T05:52:00Z") },
      ],
    }

    const lines = formatTable([expired], now).split("\n")

    expect(lines[1]).not.toContain("84%")
    expect(lines[1]).toMatch(/5h\s+-\s+reset\s/)
    expect(lines[1]).not.toContain("due")
  })

  test("an expired window in a stale row keeps its stale via", () => {
    const expiredStale: Reading = {
      ...snapshot,
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
      windows: [
        { span: "5h", usedRatio: 0.84, resetsAt: DateTime.makeUnsafe("2026-10-02T05:52:00Z") },
      ],
    }

    const lines = formatTable([expiredStale], now).split("\n")

    expect(lines[1]).toContain("endpoint (stale: unsupported-plan)")
    expect(lines[1]).not.toContain("84%")
    expect(lines[1]).toMatch(/5h\s+-\s+reset\s/)
  })

  test("no accounts explains itself", () => {
    expect(formatTable([], now)).toBe("No accounts found.")
  })
})

describe("formatSources", () => {
  test("resolved, failed and unsupported locations each read clearly", () => {
    const table = formatSources([
      {
        source: { _tag: "claude-code", configDir: "/home/fake/.claude" },
        accounts: [
          {
            id: makeAccountId("anthropic", "org-1"),
            sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
          },
        ],
        failures: [],
        unsupported: [],
      },
      {
        source: { _tag: "codex", home: "/home/fake/.codex" },
        accounts: [],
        failures: [new ReadError({ reason: "no-credential", detail: "Codex auth.json is absent" })],
        unsupported: [],
      },
      {
        source: { _tag: "pi", agentDir: "/home/fake/.pi/agent" },
        accounts: [],
        failures: [],
        unsupported: ["github-copilot"],
      },
    ])

    const lines = table.split("\n")

    expect(lines[0]?.split(/\s+/)).toEqual(["source", "location", "account", "status"])
    expect(lines[1]).toContain("anthropic:org-1")
    expect(lines[1]).toContain("ok")
    expect(lines[2]).toContain("no-credential: Codex auth.json is absent")
    expect(lines[3]).toContain("unsupported: github-copilot")
  })

  test("a fallback login lists its failure without ok", () => {
    const table = formatSources([
      {
        source: { _tag: "claude-code", configDir: "/home/fake/.claude" },
        accounts: [
          {
            id: makeAccountId("anthropic", "claude-code:/home/fake/.claude"),
            sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
          },
        ],
        failures: [new ReadError({ reason: "auth-expired", detail: "Claude OAuth token expired" })],
        unsupported: [],
      },
    ])

    const [row = ""] = table.split("\n").slice(1)

    expect(row).toContain("auth-expired: Claude OAuth token expired")
    expect(row).not.toMatch(/(?:^|\s)ok(?:;|\s|$)/)
  })

  test("a location with both a resolved and a fallback account stays ok", () => {
    const table = formatSources([
      {
        source: { _tag: "pi", agentDir: "/home/fake/.pi/agent" },
        accounts: [
          {
            id: makeAccountId("openai", "acct-1"),
            sources: [{ _tag: "pi", agentDir: "/home/fake/.pi/agent" }],
          },
          {
            id: makeAccountId("anthropic", "pi:/home/fake/.pi/agent"),
            sources: [{ _tag: "pi", agentDir: "/home/fake/.pi/agent" }],
          },
        ],
        failures: [new ReadError({ reason: "auth-expired", detail: "Claude OAuth token expired" })],
        unsupported: [],
      },
    ])

    const [row = ""] = table.split("\n").slice(1)

    expect(row).toContain("ok")
    expect(row).toContain("auth-expired: Claude OAuth token expired")
  })
})

describe("readingsJson", () => {
  test("encodes Reading[] as parseable JSON", () => {
    const parsed = JSON.parse(readingsJson([snapshot])) as Array<Record<string, unknown>>

    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ _tag: "Snapshot", via: "endpoint", stale: false })
  })

  test("a stale reading carries its failure's reason and detail", () => {
    const stale: Reading = {
      ...snapshot,
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    }

    const parsed = JSON.parse(readingsJson([stale])) as Array<Record<string, unknown>>

    expect(parsed[0]).toMatchObject({
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    })
  })

  test("encodes Unknown readings with their reason", () => {
    const unknown: Reading = {
      _tag: "Unknown",
      account: { id: makeAccountId("openai", "acct-1"), sources: [] },
      reason: "auth-expired",
      detail: "ChatGPT usage rejected the token",
    }

    const parsed = JSON.parse(readingsJson([unknown])) as Array<Record<string, unknown>>

    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ _tag: "Unknown", reason: "auth-expired" })
  })

  test("--json keeps an expired window as observed", () => {
    const expired: Reading = {
      ...snapshot,
      windows: [
        { span: "5h", usedRatio: 0.84, resetsAt: DateTime.makeUnsafe("2026-10-02T05:52:00Z") },
      ],
    }

    const parsed = JSON.parse(readingsJson([expired])) as Array<Record<string, unknown>>

    expect(parsed[0]).toMatchObject({
      windows: [{ span: "5h", usedRatio: 0.84, resetsAt: "2026-10-02T05:52:00.000Z" }],
    })
  })
})

describe("locationOf", () => {
  test("reads the location field of every new source", () => {
    expect(locationOf({ _tag: "muse", configDir: "/c" })).toBe("/c")
    expect(locationOf({ _tag: "cursor", userDir: "/u" })).toBe("/u")
    expect(locationOf({ _tag: "antigravity", geminiDir: "/g" })).toBe("/g")
    expect(locationOf({ _tag: "opencode", dataDir: "/d" })).toBe("/d")
  })
})
