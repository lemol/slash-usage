import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { AccountId, makeAccountId, mergeAccounts, providerOf, type Sighting } from "./Account.ts"

describe("AccountId", () => {
  test("is the provider and a stable id", () => {
    const id = makeAccountId("openai", "acct-1")
    expect(id).toBe("openai:acct-1")
    expect(providerOf(id)).toBe("openai")
  })

  test("decodes only for a known provider and a non-empty id", () => {
    expect(Schema.decodeUnknownSync(AccountId)("anthropic:org-1")).toBe("anthropic:org-1")
    expect(() => Schema.decodeUnknownSync(AccountId)("cursor:x")).toThrow()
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
