// Live suite: runs the real binary against this machine's real accounts.
// Runs only with `SLASH_USAGE_LIVE=1 bun test test/live`. Never in CI.
import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"

const live = process.env.SLASH_USAGE_LIVE === "1"
const describeLive = live ? describe : describe.skip

const bin = resolve(import.meta.dir, "..", "..", "src", "cli", "bin.ts")

const run = async (args: ReadonlyArray<string>) => {
  const child = Bun.spawn([process.execPath, bin, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  })

  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])

  return { code, stdout, stderr }
}

describeLive("live CLI", () => {
  test("the table exits 0 on this machine's accounts", async () => {
    const { code, stdout, stderr } = await run([])

    expect(stderr).toBe("")
    expect(code).toBe(0)
    expect(stdout.length).toBeGreaterThan(0)
    console.log(stdout)
  }, 120_000)

  test("--json prints this machine's Reading[]", async () => {
    const { code, stdout } = await run(["--json"])

    expect(code).toBe(0)
    const parsed = JSON.parse(stdout) as Array<{ _tag: string; account: { id: string } }>

    expect(Array.isArray(parsed)).toBe(true)

    for (const reading of parsed) {
      expect(["Snapshot", "Unknown"]).toContain(reading._tag)
    }

    console.log(`live readings: ${parsed.length}`)
  }, 120_000)
})
