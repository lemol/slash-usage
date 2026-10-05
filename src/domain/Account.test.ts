import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import {
  Account,
  AccountId,
  makeAccountId,
  mergeAccounts,
  providerOf,
  type Sighting,
  Source,
} from "./Account.ts"

describe("AccountId", () => {
  test("is the provider and a stable id", () => {
    const id = makeAccountId("openai", "acct-1")

    expect(id).toBe("openai:acct-1")
    expect(providerOf(id)).toBe("openai")
  })

  test("decodes only for a known provider and a non-empty id", () => {
    expect(Schema.decodeUnknownSync(AccountId)("anthropic:org-1")).toBe("anthropic:org-1")
    expect(() => Schema.decodeUnknownSync(AccountId)("copilot:x")).toThrow()
    expect(() => Schema.decodeUnknownSync(AccountId)("openai:")).toThrow()
  })
})

describe("mergeAccounts", () => {
  const chatgpt = makeAccountId("openai", "acct-1")

  test("merges a pi openai-codex login and a ~/.codex login on the same account", () => {
    const sightings: Sighting[] = [
      { id: chatgpt, source: { _tag: "pi", agentDir: "/home/me/.pi/agent" } },
      { id: chatgpt, source: { _tag: "codex", home: "/home/me/.codex" }, plan: "pro" },
    ]

    expect(mergeAccounts(sightings)).toEqual([
      {
        id: chatgpt,
        plan: "pro",
        sources: [
          { _tag: "pi", agentDir: "/home/me/.pi/agent" },
          { _tag: "codex", home: "/home/me/.codex" },
        ],
      },
    ])
  })

  test("keeps different accounts apart, in the order first seen", () => {
    const other = makeAccountId("openai", "acct-2")
    const claude = makeAccountId("anthropic", "org-1")
    const merged = mergeAccounts([
      { id: other, source: { _tag: "codex", home: "/a" } },
      { id: claude, source: { _tag: "claude-code", configDir: "/c" } },
      { id: chatgpt, source: { _tag: "pi", agentDir: "/p" } },
    ])

    expect(merged.map((account) => account.id)).toEqual([other, claude, chatgpt])
  })

  test("takes the first known plan and name", () => {
    const [account] = mergeAccounts([
      { id: chatgpt, source: { _tag: "pi", agentDir: "/p" } },
      { id: chatgpt, source: { _tag: "codex", home: "/a" }, plan: "pro", name: "work" },
      { id: chatgpt, source: { _tag: "codex", home: "/b" }, plan: "plus", name: "home" },
    ])

    expect(account?.plan).toBe("pro")
    expect(account?.name).toBe("work")
  })

  test("lists a source once when it is seen twice", () => {
    const [account] = mergeAccounts([
      { id: chatgpt, source: { _tag: "codex", home: "/a" } },
      { id: chatgpt, source: { _tag: "codex", home: "/a" } },
    ])

    expect(account?.sources).toEqual([{ _tag: "codex", home: "/a" }])
  })
})

describe("new providers and sources", () => {
  const chatgpt = makeAccountId("openai", "acct-1")

  test("every new provider id decodes and round-trips through JSON", () => {
    for (const provider of ["opencode", "google-antigravity", "cursor", "muse"] as const) {
      const id = makeAccountId(provider, "acct-1")

      expect(providerOf(id)).toBe(provider)
      expect(Schema.decodeUnknownSync(AccountId)(id)).toBe(id)
      expect(Schema.decodeUnknownSync(AccountId)(Schema.encodeSync(AccountId)(id))).toBe(id)
    }
  })

  test("every new source round-trips through JSON", () => {
    const sources = [
      { _tag: "muse", configDir: "/home/me/.config/muse" },
      { _tag: "cursor", userDir: "/home/me/.cursor" },
      { _tag: "antigravity", geminiDir: "/home/me/.gemini" },
      { _tag: "opencode", dataDir: "/home/me/.local/share/opencode" },
    ] as const

    for (const source of sources) {
      const json = Schema.encodeSync(Source)(source)

      expect(Schema.decodeUnknownSync(Source)(JSON.parse(JSON.stringify(json)))).toEqual(source)
    }

    const account = {
      id: makeAccountId("cursor", "sub-1"),
      sources: [{ _tag: "cursor", userDir: "/home/me/.cursor" }],
    } as const

    const json = Schema.encodeSync(Account)(account)

    expect(Schema.decodeUnknownSync(Account)(JSON.parse(JSON.stringify(json)))).toEqual(account)
  })

  test("merges same-account logins from multiple harnesses into one row", () => {
    const id = makeAccountId("openai", "acct-1")

    expect(
      mergeAccounts([
        { id, source: { _tag: "pi", agentDir: "/pi" } },
        { id, source: { _tag: "opencode", dataDir: "/opencode" } },
      ]),
    ).toEqual([
      {
        id,
        sources: [
          { _tag: "pi", agentDir: "/pi" },
          { _tag: "opencode", dataDir: "/opencode" },
        ],
      },
    ])
  })

  test("merges a pi login with an OpenCode login on the same ChatGPT account", () => {
    const sightings: Sighting[] = [
      { id: chatgpt, source: { _tag: "pi", agentDir: "/home/me/.pi/agent" } },
      {
        id: chatgpt,
        source: { _tag: "opencode", dataDir: "/home/me/.local/share/opencode" },
        plan: "pro",
      },
    ]

    expect(mergeAccounts(sightings)).toEqual([
      {
        id: chatgpt,
        plan: "pro",
        sources: [
          { _tag: "pi", agentDir: "/home/me/.pi/agent" },
          { _tag: "opencode", dataDir: "/home/me/.local/share/opencode" },
        ],
      },
    ])
  })

  test("lists a new source once when it is seen twice", () => {
    const id = makeAccountId("cursor", "sub-1")
    const [account] = mergeAccounts([
      { id, source: { _tag: "cursor", userDir: "/u" } },
      { id, source: { _tag: "cursor", userDir: "/u" } },
    ])

    expect(account?.sources).toEqual([{ _tag: "cursor", userDir: "/u" }])
  })
})
