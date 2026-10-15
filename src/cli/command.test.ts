import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { DateTime, Effect, FileSystem } from "effect"
import { TestClock } from "effect/testing"
import type { Account, Snapshot } from "../domain/index.ts"
import { makeAccountId, ReadError } from "../domain/index.ts"
import { testCacheLayer, testLayer, type UsageFakes } from "../usage/testing.ts"
import statusline from "../usage/testing/claude-statusline.json"
import type { Usage } from "../usage/Usage.ts"
import { observeStatusline, report } from "./command.ts"
import { approvalHint } from "./format.ts"

const start = "2026-10-03T04:00:00Z"

const claudeAccount: Account = {
  id: makeAccountId("anthropic", "org-1"),
  name: "work",
  plan: "max_5x",
  sources: [{ _tag: "claude-code", configDir: "/home/fake/.claude" }],
}

const codexAccount: Account = {
  id: makeAccountId("openai", "acct-1"),
  plan: "pro",
  sources: [{ _tag: "codex", home: "/home/fake/.codex" }],
}

const snapshotAt = (account: Account, observedAt: DateTime.Utc): Snapshot => ({
  _tag: "Snapshot",
  account,
  windows: [{ span: "5h", usedRatio: 0.5 }],
  observedAt,
  via: "endpoint",
  stale: false,
})

const run = <A, E>(body: Effect.Effect<A, E, Usage>, fakes: UsageFakes) =>
  Effect.gen(function* () {
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
    const cache = testCacheLayer(directory)

    yield* TestClock.setTime(Date.parse(start))

    return yield* body.pipe(Effect.provide(testLayer(fakes)), Effect.provide(cache))
  }).pipe(
    Effect.provide(TestClock.layer()),
    Effect.provide(BunServices.layer),
    Effect.scoped,
    Effect.runPromise,
  )

const fakes: UsageFakes = {
  accounts: [claudeAccount, codexAccount],
  read: (account) =>
    Effect.gen(function* () {
      return snapshotAt(account, yield* DateTime.now)
    }),
}

describe("Keychain approval", () => {
  const museAccount: Account = {
    id: makeAccountId("muse", "user@example.com"),
    sources: [{ _tag: "muse", configDir: "/home/fake/.config/muse" }],
  }

  const museFakes: UsageFakes = {
    accounts: [museAccount],
    read: (account, config) =>
      config.allowKeychain
        ? Effect.flatMap(DateTime.now, (now) => Effect.succeed(snapshotAt(account, now)))
        : Effect.fail(
            new ReadError({
              reason: "needs-approval",
              detail: "Muse token is in the macOS Keychain; reading it shows a password prompt",
            }),
          ),
  }

  test("a login awaiting approval is unknown, with a hint under the table", () =>
    run(
      Effect.gen(function* () {
        const text = yield* report({})

        expect(text).toContain("unknown: needs-approval")
        expect(text.endsWith(approvalHint)).toBe(true)
      }),
      museFakes,
    ))

  test("--json carries the reason and detail, without the hint", () =>
    run(
      Effect.gen(function* () {
        const text = yield* report({ json: true })

        expect(JSON.parse(text)).toMatchObject([
          { _tag: "Unknown", account: { id: museAccount.id }, reason: "needs-approval" },
        ])
        expect(text).not.toContain(approvalHint)
      }),
      museFakes,
    ))

  test("--allow-keychain reads it", () =>
    run(
      Effect.gen(function* () {
        const text = yield* report({ allowKeychain: true, json: true })

        expect(JSON.parse(text)).toMatchObject([
          { _tag: "Snapshot", account: { id: museAccount.id } },
        ])
      }),
      museFakes,
    ))
})

describe("report", () => {
  test("a table with one row per account", () =>
    run(
      Effect.gen(function* () {
        const text = yield* report({})
        const lines = text.split("\n")

        expect(lines[0]?.split(/\s+/)).toEqual([
          "account",
          "plan",
          "window",
          "used",
          "resets-in",
          "via",
          "age",
        ])
        expect(text).toContain("work")
        expect(text).toContain("openai:acct-1")
      }),
      fakes,
    ))

  test("--json parses as Reading[]", () =>
    run(
      Effect.gen(function* () {
        const parsed = JSON.parse(yield* report({ json: true })) as Array<{
          _tag: string
          account: { id: string }
        }>

        expect(parsed.map((reading) => reading.account.id)).toEqual([
          "anthropic:org-1",
          "openai:acct-1",
        ])
      }),
      fakes,
    ))

  test("an account filter matches ids and names, and says when nothing matches", () =>
    run(
      Effect.gen(function* () {
        expect(yield* report({ account: "work" })).toContain("work")
        expect(yield* report({ account: "work" })).not.toContain("openai:acct-1")
        expect(yield* report({ account: "acct-1" })).toContain("openai:acct-1")
        expect(yield* report({ account: "nope" })).toBe('No accounts match "nope".')
      }),
      fakes,
    ))

  test("--json with a filter that matches nothing prints an empty array", () =>
    run(
      Effect.gen(function* () {
        expect(yield* report({ json: true, account: "nope" })).toBe("[]")
      }),
      fakes,
    ))

  test("--refresh fetches again", async () => {
    let calls = 0
    await run(
      Effect.gen(function* () {
        yield* report({})
        yield* report({ refresh: true })
      }),
      {
        accounts: [claudeAccount],
        read: (account) =>
          Effect.gen(function* () {
            calls++

            return snapshotAt(account, yield* DateTime.now)
          }),
      },
    )
    expect(calls).toBe(2)
  })

  test("--sources lists every source location", () =>
    run(
      Effect.gen(function* () {
        const text = yield* report({ sources: true })

        expect(text).toContain("claude-code")
        expect(text).toContain("codex")
        expect(text).toContain("ok")
        const parsed = JSON.parse(yield* report({ sources: true, json: true })) as Array<{
          source: { _tag: string }
        }>

        expect(parsed.map((diagnosis) => diagnosis.source._tag).toSorted()).toEqual([
          "claude-code",
          "codex",
        ])
      }),
      fakes,
    ))

  test("--sources says when no source matches the filter", () =>
    run(
      Effect.gen(function* () {
        expect(yield* report({ sources: true, account: "nope" })).toBe('No sources match "nope".')
        expect(yield* report({ sources: true, account: "claude" })).toContain("claude-code")
      }),
      fakes,
    ))
})

describe("observeStatusline", () => {
  test("records the statusline input as a passive snapshot", () =>
    run(
      Effect.gen(function* () {
        yield* observeStatusline(JSON.stringify(statusline))
        const text = yield* report({})
        const json = JSON.parse(yield* report({ json: true })) as Array<{
          _tag: string
          via?: string
          windows?: Array<{ span: string; usedRatio: number; resetsAt: string }>
        }>

        expect(text).toContain("passive")
        // The fixture's resets (2026-09-16/20) predate the test clock
        // (2026-10-03), so its windows render expired: unknown usage.
        expect(text).toContain("reset")
        expect(text).not.toContain("37.5%")

        // --json keeps the snapshot as observed: ratios and resets survive
        // observe → cache → report even though the table hides them.
        const passive = json.find((reading) => reading.via === "passive")

        expect(passive?._tag).toBe("Snapshot")
        expect(passive?.windows).toEqual([
          { span: "5h", usedRatio: 0.375, resetsAt: new Date(1789529400 * 1000).toISOString() },
          { span: "week", usedRatio: 0.62, resetsAt: new Date(1789905600 * 1000).toISOString() },
        ])
      }),
      fakes,
    ))

  test("rejects input without rate limits, and needs a Claude account", async () => {
    await run(
      Effect.gen(function* () {
        const bad = yield* Effect.result(observeStatusline('{"hook_event_name":"Statusline"}'))

        expect(bad._tag).toBe("Failure")

        if (bad._tag === "Failure") expect(String(bad.failure)).toContain("statusline")
      }),
      fakes,
    )
    await run(
      Effect.gen(function* () {
        const lonely = yield* Effect.result(observeStatusline(JSON.stringify(statusline)))

        expect(lonely._tag).toBe("Failure")

        if (lonely._tag === "Failure") expect(String(lonely.failure)).toContain("no Claude account")
      }),
      { accounts: [codexAccount], read: fakes.read },
    )
  })
})
