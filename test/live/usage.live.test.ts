// Live suite: reads this machine's real accounts. Runs only with
// `SLASH_USAGE_LIVE=1 bun test test/live`. Never in CI: it touches the
// network, the Keychain and real harness processes.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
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

// Login evidence for gating presence assertions only. Each helper answers
// whether this machine's file store holds a directly usable login marker;
// discovery and reads stay the source of truth for the readings themselves.
// Markers are existence and shape checks: values that could authenticate
// (tokens, secrets) are never logged or returned, only their presence is
// reported.
//
// Evidence is file-only on purpose: probing the macOS Keychain with
// `security find-generic-password` hangs on consent (observed 2026-10-04:
// direct shell read took 11.1s wall before exit 0, and a spawned read with
// piped stdio hit a 5s timeout), so a helper that shells out to `security`
// would stall the suite and still answer late. Keychain-only logins need no
// evidence leg: the skip below applies only when no reading carries the
// provider prefix, so wherever discovery resolves a Keychain credential the
// assertion runs on the readings as before.

const museAuthPath = (): string => {
  const override = process.env.MUSE_AUTH_PATH

  if (override !== undefined && override !== "") return override

  const xdg = process.env.XDG_CONFIG_HOME

  if (xdg !== undefined && xdg !== "") return join(xdg, "muse", "auth.json")

  return join(home, ".config", "muse", "auth.json")
}

const museLoggedIn = (): boolean => {
  const store = readJson(museAuthPath()) as
    | { providers?: { meta?: { mechanism?: unknown; access_token?: unknown } } }
    | undefined

  const meta = store?.providers?.meta

  // Muse rejects API-key mechanisms before it constructs a subscription account.
  return (
    meta?.mechanism === "oauth" &&
    typeof meta.access_token === "string" &&
    meta.access_token.trim() !== ""
  )
}

// Cursor and Antigravity derive their account IDs from a JWT `sub`; a present
// but undecodable token cannot yield a provider reading. This inspects only
// the payload locally and never returns the token or its claims.
const hasJwtSub = (token: string): boolean => {
  try {
    const payload = token
      .trim()
      .split(".")[1]
      ?.replace(/[\n\r]/g, "")

    if (
      payload === undefined ||
      payload.length % 4 === 1 ||
      !/^[-_A-Z0-9]*?={0,2}$/i.test(payload)
    ) {
      return false
    }

    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))

    return (
      typeof claims === "object" &&
      claims !== null &&
      typeof (claims as { sub?: unknown }).sub === "string" &&
      (claims as { sub: string }).sub.length > 0
    )
  } catch {
    return false
  }
}

const cursorLoggedIn = (): boolean => {
  const userDir =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Cursor", "User")
      : process.platform === "win32"
        ? join(home, "AppData", "Roaming", "Cursor", "User")
        : join(home, ".config", "Cursor", "User")

  const db = join(userDir, "globalStorage", "state.vscdb")

  if (!existsSync(db)) return false

  // A read-only query for the session value: fast local file, no secrets leave here.
  try {
    const output = execFileSync(
      "sqlite3",
      [`file:${db}?mode=ro`, "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken';"],
      { timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    )

    const stored = output.toString().trim()

    // Cursor supports both JSON-string and raw JWT values, but only a JWT
    // whose payload has `sub` can construct a Cursor account.
    try {
      const json: unknown = JSON.parse(stored)

      return typeof json === "string" && hasJwtSub(json)
    } catch {
      return hasJwtSub(stored)
    }
  } catch {
    return false
  }
}

const antigravityLoggedIn = (): boolean => {
  const geminiDir = join(home, ".gemini")
  const token = readJson(join(geminiDir, "antigravity-cli", "antigravity-oauth-token")) as
    | { id_token?: unknown }
    | undefined

  if (typeof token?.id_token === "string" && hasJwtSub(token.id_token)) return true

  const creds = readJson(join(geminiDir, "oauth_creds.json")) as { id_token?: unknown } | undefined

  // The access token is only a request fallback; discovery still needs the
  // identity-bearing id_token before it can yield an Antigravity account.
  return typeof creds?.id_token === "string" && hasJwtSub(creds.id_token)
}

const openCodeDataDir = (): string => {
  const xdg = process.env.XDG_DATA_HOME

  if (xdg !== undefined && xdg !== "") return join(xdg, "opencode")

  return join(home, ".local", "share", "opencode")
}

// Only an `opencode-go` (or zen `opencode`) api-key entry, or the env key,
// yields an `opencode:` reading (src/sources/opencode.ts builds `go` from
// exactly those). The `anthropic` and `openai` entries feed the Anthropic and
// OpenAI readers under other account prefixes, so they are not evidence here.
const openCodeLoggedIn = (): boolean => {
  if ((process.env.OPENCODE_GO_API_KEY ?? "") !== "") return true

  const authContent = process.env.OPENCODE_AUTH_CONTENT ?? ""
  let store: unknown

  if (authContent !== "") {
    try {
      store = JSON.parse(authContent)
    } catch {
      return false
    }
  } else {
    store = readJson(join(openCodeDataDir(), "auth.json"))
  }

  if (typeof store !== "object" || store === null) return false

  const entries = store as Record<string, unknown>

  return ["opencode-go", "opencode"].some((name) => {
    const entry = entries[name] as { type?: unknown; key?: unknown } | null | undefined

    return entry?.type === "api" && typeof entry.key === "string" && entry.key !== ""
  })
}

const newHarnessLoginEvidence: Readonly<Record<string, () => boolean>> = {
  muse: museLoggedIn,
  cursor: cursorLoggedIn,
  "google-antigravity": antigravityLoggedIn,
  opencode: openCodeLoggedIn,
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
          "no-windows",
          "rate-limited",
          "shape-changed",
          "unreachable",
        ]).toContain(reading.reason)
      }
    }

    for (const provider of newHarnessProviders) {
      const accounts = readings.filter((reading) => reading.account.id.startsWith(`${provider}:`))

      // A provider with no login on this machine leaves no readings at all
      // (locations without a login add no account), so its absence is
      // skipped, not failed. A provider whose file store holds a login but
      // still yields no reading keeps the assertion: discovery dropped a
      // credential it should resolve.
      if (accounts.length === 0 && newHarnessLoginEvidence[provider]?.() !== true) {
        console.log(`live check skipped for ${provider}: not logged in on this machine`)
        continue
      }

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
    expect(rows[0]?.account.sources.map((source) => source._tag).toSorted()).toEqual([
      "codex",
      "pi",
    ])
  }, 120_000)
})
