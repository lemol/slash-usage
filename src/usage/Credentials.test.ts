import { describe, expect, test } from "bun:test"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, Duration, Effect, FileSystem, Layer } from "effect"
import { TestClock } from "effect/testing"
import { fakeCursorKeychain, fakeHttp, fakeKeychain, fakeMuseKeychain } from "../sources/testing.ts"
import { makeCredentials } from "./Credentials.ts"

const cursorToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjdXJzb3ItdXNlci0xMjMifQ.sig"

describe("makeCredentials", () => {
  test("a Keychain diagnosis is reused within the TTL and rediscovers after it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* fs.makeTempDirectoryScoped()
      const keychain = fakeCursorKeychain(cursorToken)
      const credentials = makeCredentials({ ttl: Duration.millis(100) })

      const env = Layer.mergeAll(
        BunServices.layer,
        keychain.layer,
        fakeKeychain().layer,
        fakeMuseKeychain().layer,
        fakeHttp([]).layer,
        ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home })),
      )

      yield* Effect.gen(function* () {
        yield* credentials.getOrDiagnoseCursor(undefined)
        expect(keychain.calls.count).toBe(1)

        yield* credentials.getOrDiagnoseCursor(undefined)
        expect(keychain.calls.count).toBe(1)

        yield* TestClock.adjust(Duration.millis(200))

        yield* credentials.getOrDiagnoseCursor(undefined)
        expect(keychain.calls.count).toBe(2)
      }).pipe(Effect.provide(env))
    }).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provide(BunServices.layer),
      Effect.scoped,
      Effect.runPromise,
    ))
})
