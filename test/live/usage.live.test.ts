// Live suite: reads this machine's real accounts. Runs only with
// `SLASH_USAGE_LIVE=1 bun test test/live`. Never in CI: it touches the
// network, the Keychain and real harness processes.
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import type { Reading } from "../../src/domain/index.ts"
import { Usage } from "../../src/usage/index.ts"

const live = process.env.SLASH_USAGE_LIVE === "1"
if (!live) {
  console.log("live suite skipped: set SLASH_USAGE_LIVE=1 to read this machine's accounts")
}
const describeLive = live ? describe : describe.skip

const home = process.env.HOME ?? ""
const codexHome = process.env.CODEX_HOME ?? join(home, ".codex")
const piAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent")
const newHarnessProviders = new Set(["muse", "cursor", "google-antigravity", "opencode"])

const readJson = (path: string): unknown | undefined => {
  try {
    if (!existsSync(path)) return undefined
    return JSON.parse(readFileSync(path, "utf8")) as unknown
  } catch {
    return undefined
  }
}

const codexAccountId = (): string | undefined => {
  const store = readJson(join(codexHome, "auth.json")) as
    | { tokens?: { account_id?: unknown; accountId?: unknown } }
    | undefined
  const id = store?.tokens?.account_id ?? store?.tokens?.accountId
  return typeof id === "string" && id.length > 0 ? id : undefined
}

const piAccountId = (): string | undefined => {
  const store = readJson(join(piAgentDir, "auth.json")) as
    | { "openai-codex"?: { accountId?: unknown } }
    | undefined
  const id = store?.["openai-codex"]?.accountId
  return typeof id === "string" && id.length > 0 ? id : undefined
}

const allLive = Effect.gen(function* () {
  const service = yield* Usage
  return yield* service.all({ refresh: true })
}).pipe(
  Effect.provide(
    Usage.live().pipe(
      Layer.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)),
      Layer.provide(BunServices.layer),
    ),
  ),
  Effect.provide(BunServices.layer),
  Effect.runPromise,
)

describeLive("live accounts", () => {
  test("every reading is well-formed", async () => {
    const readings: ReadonlyArray<Reading> = await allLive
    for (const reading of readings) {
      expect(reading.account.id).toMatch(
        /^(anthropic|openai|muse|cursor|google-antigravity|opencode):.+/,
      )
      if (reading._tag === "Snapshot") {
        for (const window of reading.windows) {
          expect(window.usedRatio).toBeGreaterThanOrEqual(0)
          expect(window.usedRatio).toBeLessThanOrEqual(1)
        }
      } else {
        expect([
          "no-credential",
          "auth-expired",
          "unsupported-plan",
          "rate-limited",
          "shape-changed",
          "unreachable",
        ]).toContain(reading.reason)
      }
    }
    for (const provider of newHarnessProviders) {
      const accounts = readings.filter((reading) => reading.account.id.startsWith(`${provider}:`))
      expect(accounts.length).toBeGreaterThan(0)
    }
    const summary = readings.map((reading) =>
      reading._tag === "Snapshot"
        ? `${reading.account.id} plan=${reading.account.plan ?? "-"} windows=${reading.windows.length} via=${reading.via} stale=${reading.stale}`
        : `${reading.account.id} unknown(${reading.reason})`,
    )
    console.log(summary.join("\n") || "(no accounts)")
  }, 120_000)

  test("a pi openai-codex login and Codex CLI on one account read as one row", async () => {
    const codex = codexAccountId()
    const pi = piAccountId()
    if (codex === undefined || pi === undefined || codex !== pi) {
      console.log(`merge check not applicable here (codex=${codex ?? "-"} pi=${pi ?? "-"})`)
      return
    }
    const readings: ReadonlyArray<Reading> = await allLive
    const rows = readings.filter((reading) => reading.account.id === `openai:${codex}`)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.account.sources.map((source) => source._tag).sort()).toEqual(["codex", "pi"])
  }, 120_000)
})
