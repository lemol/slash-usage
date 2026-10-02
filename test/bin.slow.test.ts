import { expect, test } from "bun:test"
import { resolve } from "node:path"

const bin = resolve(import.meta.dir, "..", "src", "cli", "bin.ts")

test("the slash-usage executable runs and exits 0", async () => {
  const child = Bun.spawn([process.execPath, bin], { stdout: "pipe", stderr: "pipe" })
  expect(await child.exited).toBe(0)
})
