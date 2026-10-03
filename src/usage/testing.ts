import { Effect, Layer } from "effect"
import { Cache } from "../cache/index.ts"
import { emptyConfig, type ResolvedConfig } from "../config/index.ts"
import type { Account, ReadError, Snapshot } from "../domain/index.ts"
import { makeUsage, Usage } from "./Usage.ts"

/** Fake discovery and reads for `Usage` tests. Reads run through the real `Cache`. */
export interface UsageFakes {
  /** Accounts `all` discovers, before config names and hidden flags apply. */
  readonly accounts: ReadonlyArray<Account>
  /** One account's fetch. Failures become stale snapshots or `Unknown` via the cache. */
  readonly read: (account: Account) => Effect.Effect<Snapshot, ReadError>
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
          readAccount: fakes.read,
          loadResolved: Effect.succeed(fakes.config ?? emptyConfig),
        },
        cache,
      )
    }),
  )
