import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { DateTime, Duration, Effect, FileSystem, Layer, type Path, Schema } from "effect"
import { TestClock } from "effect/testing"
import {
  type Account,
  makeAccountId,
  ReadError,
  type Reading,
  type Snapshot,
} from "../domain/index.ts"
import { Cache, type ReadOptions } from "./Cache.ts"
import { Holder } from "./Lock.ts"
import { fakeProcesses } from "./testing.ts"

const start = "2026-10-02T12:00:00Z"
const account: Account = {
  id: makeAccountId("openai", "acct-1"),
  plan: "pro",
  sources: [{ _tag: "codex", home: "/home/me/.codex" }],
}

type Env = Cache | FileSystem.FileSystem | Path.Path

/**
 * Runs `body` with a cache in a fresh temporary directory, as process 100. The
 * clock is a test clock set to `start` unless `liveClock` is given, for tests
 * that wait on a lock.
 */
const run = <A, E>(
  body: (directory: string) => Effect.Effect<A, E, Env>,
  options: { readonly running?: number[]; readonly liveClock?: boolean } = {},
) =>
  Effect.gen(function* () {
    const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped()
    const cache = Cache.layer({
      directory,
      lock: { timeout: "100 millis", retryEvery: "5 millis" },
    }).pipe(Layer.provide(fakeProcesses(100, options.running)))

    if (!options.liveClock) yield* TestClock.setTime(Date.parse(start))

    return yield* body(directory).pipe(Effect.provide(cache))
  }).pipe(
    options.liveClock ? (effect) => effect : Effect.provide(TestClock.layer()),
    Effect.provide(BunServices.layer),
    Effect.scoped,
    Effect.runPromise,
  )

/** A fetch that counts its calls and observes the account at the current time. */
const counter = (usedRatio = 0.5) => {
  const calls = { count: 0 }
  const fetch = Effect.gen(function* () {
    calls.count++

    return snapshotAt(yield* DateTime.now, usedRatio)
  })

  return { calls, fetch }
}

const failing = (error: ReadError) => {
  const calls = { count: 0 }
  const fetch = Effect.suspend(() => {
    calls.count++

    return Effect.fail(error)
  })

  return { calls, fetch }
}

const rateLimited = (retryAfter?: Duration.Duration) =>
  new ReadError({
    reason: "rate-limited",
    detail: "429",
    ...(retryAfter !== undefined && { retryAfter }),
  })

const snapshotAt = (observedAt: DateTime.Utc, usedRatio: number): Snapshot => ({
  _tag: "Snapshot",
  account,
  windows: [{ span: "5h", usedRatio }],
  observedAt,
  via: "endpoint",
  stale: false,
})

const read = (fetch: Effect.Effect<Snapshot, ReadError>, options?: ReadOptions) =>
  Effect.gen(function* () {
    return yield* (yield* Cache).read(account, fetch, options)
  })

const used = (reading: Reading) =>
  reading._tag === "Snapshot" ? reading.windows[0]?.usedRatio : reading.reason

describe("freshness", () => {
  test("a snapshot younger than maxAge is returned without fetching", () =>
    run(() =>
      Effect.gen(function* () {
        const { calls, fetch } = counter()

        yield* read(fetch)
        yield* TestClock.adjust("4 minutes")
        const reading = yield* read(fetch)

        expect(calls.count).toBe(1)
        expect(reading).toMatchObject({ _tag: "Snapshot", stale: false })
      }),
    ))

  test("an older one is fetched again and kept", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.1).fetch)
        yield* TestClock.adjust("5 minutes")
        const { calls, fetch } = counter(0.2)

        expect(used(yield* read(fetch))).toBe(0.2)
        expect(used(yield* read(fetch))).toBe(0.2)
        expect(calls.count).toBe(1)
      }),
    ))

  test("maxAge is the caller's", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter().fetch)
        yield* TestClock.adjust("1 minute")
        const { calls, fetch } = counter()

        yield* read(fetch, { maxAge: "30 seconds" })
        expect(calls.count).toBe(1)
      }),
    ))

  test("refresh fetches a fresh snapshot anyway", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.1).fetch)
        const { calls, fetch } = counter(0.2)

        expect(used(yield* read(fetch, { refresh: true }))).toBe(0.2)
        expect(calls.count).toBe(1)
      }),
    ))

  test("a cached snapshot shows the caller's account", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter().fetch)
        const merged: Account = {
          ...account,
          sources: [...account.sources, { _tag: "pi", agentDir: "/home/me/.pi/agent" }],
        }

        const cache = yield* Cache
        const reading = yield* cache.read(merged, counter().fetch)

        expect(reading.account).toEqual(merged)
      }),
    ))

  test("a file that no longer decodes is an empty cache", () =>
    run((directory) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem

        yield* fs.writeFileString(`${directory}/openai.acct-1.json`, "{ not json")
        const { calls, fetch } = counter()

        expect(used(yield* read(fetch))).toBe(0.5)
        expect(calls.count).toBe(1)
      }),
    ))
})

describe("stale fallback", () => {
  test("a failed fetch gives the last snapshot, stale, with its original time", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.3).fetch)
        yield* TestClock.adjust("10 minutes")
        const reading = yield* read(
          failing(new ReadError({ reason: "unreachable", detail: "ECONNREFUSED" })).fetch,
        )

        expect(reading).toMatchObject({ _tag: "Snapshot", stale: true })
        expect(used(reading)).toBe(0.3)
        expect(reading._tag === "Snapshot" && DateTime.formatIso(reading.observedAt)).toBe(
          "2026-10-02T12:00:00.000Z",
        )
      }),
    ))

  test("with nothing cached it is Unknown with the fetch's reason", () =>
    run(() =>
      Effect.gen(function* () {
        const reading = yield* read(
          failing(new ReadError({ reason: "auth-expired", detail: "token expired" })).fetch,
        )

        expect(reading).toEqual({
          _tag: "Unknown",
          account,
          reason: "auth-expired",
          detail: "token expired",
        })
      }),
    ))

  test("a stale snapshot does not count as fresh", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter().fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(new ReadError({ reason: "unreachable", detail: "" })).fetch)
        const { calls, fetch } = counter()

        yield* read(fetch)
        expect(calls.count).toBe(1)
      }),
    ))
})

describe("back-off", () => {
  test("a 429 stops every read, even a refresh, for five minutes", () =>
    run(() =>
      Effect.gen(function* () {
        expect(yield* read(failing(rateLimited()).fetch)).toMatchObject({
          _tag: "Unknown",
          reason: "rate-limited",
        })
        yield* TestClock.adjust("4 minutes")
        const { calls, fetch } = counter()
        const reading = yield* read(fetch, { refresh: true })

        expect(calls.count).toBe(0)
        expect(reading).toMatchObject({
          _tag: "Unknown",
          reason: "rate-limited",
          detail: "backing off until 2026-10-02T12:05:00.000Z",
        })
        yield* TestClock.adjust("1 minute")
        yield* read(fetch)
        expect(calls.count).toBe(1)
      }),
    ))

  test("returns the last snapshot, stale, while backing off", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.7).fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(rateLimited()).fetch)
        const reading = yield* read(counter().fetch)

        expect(reading).toMatchObject({ _tag: "Snapshot", stale: true })
        expect(used(reading)).toBe(0.7)
      }),
    ))

  test("doubles while the 429s continue, and a success resets it", () =>
    run(() =>
      Effect.gen(function* () {
        // How long each back-off holds: no fetch before it ends, a fetch right at its end.
        const holds = (minutes: number) =>
          Effect.gen(function* () {
            yield* TestClock.adjust(Duration.minutes(minutes - 1))
            const blocked = failing(rateLimited())

            yield* read(blocked.fetch)
            expect(blocked.calls.count).toBe(0)
            yield* TestClock.adjust("1 minute")
          })

        yield* read(failing(rateLimited()).fetch)
        yield* holds(5)
        yield* read(failing(rateLimited()).fetch)
        yield* holds(10)
        yield* read(failing(rateLimited()).fetch)
        yield* holds(20)
        yield* read(counter().fetch)
        yield* TestClock.adjust("5 minutes")
        yield* read(failing(rateLimited()).fetch)
        yield* holds(5)
      }),
    ))

  test("honours the response's retry-after", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(failing(rateLimited(Duration.seconds(90))).fetch)
        yield* TestClock.adjust("89 seconds")
        const { calls, fetch } = counter()

        yield* read(fetch)
        expect(calls.count).toBe(0)
        yield* TestClock.adjust("1 second")
        yield* read(fetch)
        expect(calls.count).toBe(1)
      }),
    ))

  test("other failures record no back-off", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(failing(new ReadError({ reason: "unreachable", detail: "" })).fetch)
        const { calls, fetch } = counter()

        yield* read(fetch)
        expect(calls.count).toBe(1)
      }),
    ))
})

describe("lock", () => {
  const lockFile = (directory: string) => `${directory}/openai.acct-1.lock`
  const writeLock = (directory: string, pid: number, startedAt: string) =>
    Effect.flatMap(FileSystem.FileSystem, (fs) =>
      fs.writeFileString(
        lockFile(directory),
        Schema.encodeSync(Schema.fromJsonString(Schema.toCodecJson(Holder)))({
          pid,
          startedAt: DateTime.makeUnsafe(startedAt),
        }),
      ),
    )

  test("is released after a read", () =>
    run((directory) =>
      Effect.gen(function* () {
        yield* read(counter().fetch)
        expect(yield* (yield* FileSystem.FileSystem).exists(lockFile(directory))).toBe(false)
      }),
    ))

  test("a dead holder's lock is taken over", () =>
    run((directory) =>
      Effect.gen(function* () {
        yield* writeLock(directory, 4242, start)
        const { calls, fetch } = counter()

        expect(used(yield* read(fetch))).toBe(0.5)
        expect(calls.count).toBe(1)
      }),
    ))

  test("a lock held longer than staleAfter is taken over even if its pid runs", () =>
    run(
      (directory) =>
        Effect.gen(function* () {
          yield* writeLock(directory, 4242, "2026-10-02T11:00:00Z")
          const { calls, fetch } = counter()

          yield* read(fetch)
          expect(calls.count).toBe(1)
        }),
      { running: [4242] },
    ))

  test("a live holder is waited for, then the read gives up without fetching", () =>
    run(
      (directory) =>
        Effect.gen(function* () {
          yield* writeLock(directory, 4242, DateTime.formatIso(yield* DateTime.now))
          const { calls, fetch } = counter()
          const reading = yield* read(fetch)

          expect(calls.count).toBe(0)
          expect(reading).toMatchObject({ _tag: "Unknown", reason: "unreachable" })
        }),
      { running: [4242], liveClock: true },
    ))
})

describe("record", () => {
  const record = (snapshot: Snapshot) =>
    Effect.gen(function* () {
      yield* (yield* Cache).record(snapshot)
    })

  test("keeps a snapshot newer than the cached one", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.1).fetch)
        yield* TestClock.adjust("1 minute")
        yield* record({ ...snapshotAt(yield* DateTime.now, 0.4), via: "passive" })
        const { calls, fetch } = counter()
        const reading = yield* read(fetch)

        expect(calls.count).toBe(0)
        expect(reading).toMatchObject({ via: "passive", stale: false })
        expect(used(reading)).toBe(0.4)
      }),
    ))

  test("ignores an older one", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.1).fetch)
        yield* record(snapshotAt(DateTime.makeUnsafe("2026-10-02T11:00:00Z"), 0.9))
        expect(used(yield* read(counter().fetch))).toBe(0.1)
      }),
    ))
})

describe("stale failure", () => {
  test("a stale snapshot carries the reason and detail that made it stale", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.3).fetch)
        yield* TestClock.adjust("10 minutes")
        const reading = yield* read(
          failing(
            new ReadError({ reason: "unsupported-plan", detail: "Muse reported no quota windows" }),
          ).fetch,
        )

        expect(reading).toMatchObject({
          _tag: "Snapshot",
          stale: true,
          failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
        })
      }),
    ))

  test("while backing off the failure is the back-off", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.7).fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(rateLimited()).fetch)
        const reading = yield* read(counter().fetch)

        expect(reading).toMatchObject({
          stale: true,
          failure: {
            reason: "rate-limited",
            detail: "backing off until 2026-10-02T12:15:00.000Z",
          },
        })
      }),
    ))

  test("a later success clears it", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.3).fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(new ReadError({ reason: "unreachable", detail: "ECONNREFUSED" })).fetch)
        const reading = yield* read(counter(0.4).fetch)

        expect(reading).toMatchObject({ _tag: "Snapshot", stale: false })
        expect(reading).not.toHaveProperty("failure")
      }),
    ))

  test("a recorded snapshot is kept without a failure", () =>
    run(() =>
      Effect.gen(function* () {
        yield* (yield* Cache).record({
          ...snapshotAt(yield* DateTime.now, 0.4),
          stale: true,
          failure: { reason: "unreachable", detail: "ECONNREFUSED" },
        })
        const reading = yield* read(counter().fetch)

        expect(reading).toMatchObject({ stale: false })
        expect(reading).not.toHaveProperty("failure")
      }),
    ))
})
