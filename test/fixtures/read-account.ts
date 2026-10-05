// One process reading one account through a shared cache, for
// test/cache.slow.test.ts. Usage: read-account.ts <cache dir> <fetch log> <start at, epoch ms>
// It waits until `start at`, reads with a fetch that appends a line to the
// fetch log and takes a moment, and prints the reading as JSON.
import { appendFileSync } from "node:fs"
import { BunServices } from "@effect/platform-bun"
import { DateTime, Effect, Layer, Schema } from "effect"
import { Cache, Processes } from "../../src/cache/index.ts"
import { makeAccountId, Reading, type Snapshot } from "../../src/domain/index.ts"

const [directory = "", fetchLog = "", startAt = "0"] = process.argv.slice(2)
const account = { id: makeAccountId("openai", "acct-1"), sources: [] }

const fetch = Effect.gen(function* () {
  appendFileSync(fetchLog, `${process.pid}\n`)
  yield* Effect.sleep("300 millis")
  const snapshot: Snapshot = {
    _tag: "Snapshot",
    account,
    windows: [{ span: "5h", usedRatio: 0.5 }],
    observedAt: yield* DateTime.now,
    via: "endpoint",
    stale: false,
  }

  return snapshot
})

const program = Effect.gen(function* () {
  yield* Effect.sleep(Math.max(0, Number(startAt) - Date.now()))
  const reading = yield* (yield* Cache).read(account, fetch)

  console.log(JSON.stringify(Schema.encodeSync(Schema.toCodecJson(Reading))(reading)))
})

await Effect.runPromise(
  program.pipe(
    Effect.provide(
      Cache.layer({ directory }).pipe(
        Layer.provide(Processes.layer),
        Layer.provide(BunServices.layer),
      ),
    ),
  ),
)
