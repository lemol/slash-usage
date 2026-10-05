import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import statusline from "../src/usage/testing/claude-statusline.json"

const bin = resolve(import.meta.dir, "..", "src", "cli", "bin.ts")

// A home with no logins, so the run never depends on this machine's accounts.
// `HOME` plus every location override points under the temp dir, so file
// stores miss there; the Keychain lookup inherits that `HOME` and finds no
// item either.
const isolatedEnv = () => {
  const home = mkdtempSync(join(tmpdir(), "slash-usage-bin-"))

  return {
    home,
    env: {
      ...process.env,
      HOME: home,
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_CONFIG_HOME: join(home, ".config"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    },
  }
}

const run = async (args: ReadonlyArray<string>, stdin?: string, seed?: (home: string) => void) => {
  const { home, env } = isolatedEnv()

  try {
    seed?.(home)
    const child = Bun.spawn([process.execPath, bin, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]).stream(),
      env,
    })

    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])

    return { code, stdout, stderr }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

describe("the slash-usage executable (slow tier)", () => {
  test("runs and exits 0 with no accounts", async () => {
    const { code, stdout } = await run([])

    expect(code).toBe(0)
    expect(stdout).toContain("No accounts found.")
  }, 60_000)

  test("--json prints a Reading array", async () => {
    const { code, stdout } = await run(["--json"])

    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toEqual([])
  }, 60_000)

  test("--sources names every default location", async () => {
    const { code, stdout } = await run(["--sources"])

    expect(code).toBe(0)
    expect(stdout).toContain("claude-code")
    expect(stdout).toContain("codex")
    expect(stdout).toContain("no-credential")
  }, 60_000)

  test("observe refuses without a Claude account", async () => {
    const { code, stdout, stderr } = await run(
      ["observe", "--from", "claude-statusline"],
      JSON.stringify(statusline),
    )

    expect(code).toBe(1)
    expect(stdout).toBe("")
    expect(stderr).toContain("no Claude account")
  }, 60_000)

  test("observe records statusline stdin for an expired login, printing nothing", async () => {
    // An expired credential never resolves, so no network is touched: expiry
    // is validated before HTTP. Discovery still surfaces the fallback Claude
    // account, which is what `observe` records for.
    const seed = (home: string) => {
      mkdirSync(join(home, ".claude"), { recursive: true })
      writeFileSync(
        join(home, ".claude", ".credentials.json"),
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "REDACTED-access-token",
            refreshToken: "REDACTED-refresh-token",
            expiresAt: 0,
            scopes: ["user:profile", "user:inference"],
          },
        }),
      )
    }

    const { code, stdout, stderr } = await run(
      ["observe", "--from", "claude-statusline"],
      JSON.stringify(statusline),
      seed,
    )

    expect(stderr).toBe("")
    expect(code).toBe(0)
    expect(stdout).toBe("")
  }, 60_000)
})
