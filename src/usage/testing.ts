import { Effect, Layer } from "effect"
import { Cache } from "../cache/index.ts"
import { fakeProcesses } from "../cache/testing.ts"
import { emptyConfig, type ResolvedConfig } from "../config/index.ts"
import type { Account, ReadError, Snapshot, Source } from "../domain/index.ts"
import { makeUsage, type SourceDiagnosis, Usage } from "./Usage.ts"

/** Fake discovery and reads for `Usage` tests. Reads run through the real `Cache`. */
export interface UsageFakes {
  /** Accounts `all` discovers, before config names and hidden flags apply. */
  readonly accounts: ReadonlyArray<Account>
  /**
   * One account's fetch, with the config the call sees (`allowKeychain`
   * included). Failures become stale snapshots or `Unknown` via the cache.
   */
  readonly read: (account: Account, config: ResolvedConfig) => Effect.Effect<Snapshot, ReadError>
  readonly config?: ResolvedConfig
}

/** `Usage` over `fakes`. Provide `Cache` (e.g. in a temporary directory) alongside. */
export const testLayer = (fakes: UsageFakes): Layer.Layer<Usage, never, Cache> =>
  Layer.effect(
    Usage,
    Effect.gen(function* () {
      const cache = yield* Cache

      return makeUsage(
        {
          discoverAccounts: () => Effect.succeed(fakes.accounts),
          diagnoseSources: () => Effect.succeed(diagnosesOf(fakes.accounts)),
          readAccount: fakes.read,
          loadResolved: Effect.succeed(fakes.config ?? emptyConfig),
        },
        cache,
      )
    }),
  )

/** `Cache` in `directory` with short lock timeouts, for tests over `testLayer`. */
export const testCacheLayer = (directory: string) =>
  Cache.layer({ directory, lock: { timeout: "100 millis", retryEvery: "5 millis" } }).pipe(
    Layer.provide(fakeProcesses(100)),
  )

/** One diagnosis per source location, mirroring the live `diagnoseAll` grouping. */ const diagnosesOf =
  (accounts: ReadonlyArray<Account>): SourceDiagnosis[] => {
    const bySource = new Map<string, { source: Source; accounts: Account[] }>()

    for (const account of accounts) {
      for (const source of account.sources) {
        const key = JSON.stringify(source)
        const entry = bySource.get(key) ?? { source, accounts: [] }

        entry.accounts.push(account)
        bySource.set(key, entry)
      }
    }

    return [...bySource.values()].map(({ source, accounts }) => ({
      source,
      accounts,
      failures: [],
      unsupported: [],
    }))
  }
