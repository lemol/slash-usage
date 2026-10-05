import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const reader = resolve(import.meta.dir, "fixtures", "read-account.ts")

test("two processes reading one account at once fetch it once", async () => {
  const directory = mkdtempSync(join(tmpdir(), "slash-usage-cache-"))

  try {
    const fetchLog = join(directory, "fetches.log")

    writeFileSync(fetchLog, "")
    // Both start reading at the same moment, well after both have booted.
    const startAt = String(Date.now() + 1000)
    const children = [1, 2].map(() =>
      Bun.spawn([process.execPath, reader, join(directory, "cache"), fetchLog, startAt], {
        stdout: "pipe",
        stderr: "inherit",
      }),
    )

    const outputs = await Promise.all(
      children.map(async (child) => {
        expect(await child.exited).toBe(0)

        return JSON.parse(await new Response(child.stdout).text())
      }),
    )

    expect(readFileSync(fetchLog, "utf8").trim().split("\n")).toHaveLength(1)
    const [first, second] = outputs

    expect(first._tag).toBe("Snapshot")
    // The second process waited for the lock and took the first one's snapshot.
    expect(second).toEqual(first)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
