import {
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect"
import {
  type Account,
  type AccountId,
  providerOf,
  type ReadError,
  type Reading,
  type Snapshot,
  type UnknownReason,
} from "../domain/index.ts"
import { activeBackoff, type Entry, EntryJson, isFresh, nextBackoff } from "./Entry.ts"
import { LockError, type LockOptions, withLock } from "./Lock.ts"
import { Processes } from "./Processes.ts"

export interface ReadOptions {
  /** A cached snapshot younger than this is returned without fetching. Default 5 minutes. */
  readonly maxAge?: Duration.Input
  /** Fetch even when the cached snapshot is fresh. A recorded back-off is still honoured. */
  readonly refresh?: boolean
}

export interface CacheOptions {
  /** Where the files live. Default `$XDG_CACHE_HOME/slash-usage`, else `~/.cache/slash-usage`. */
  readonly directory?: string
  readonly lock?: Partial<LockOptions>
}

export const defaultMaxAge = Duration.minutes(5)

/** The cache directory or one of its files could not be written. */
export class CacheError extends Schema.TaggedError<CacheError>()("CacheError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * The on-disk observation store every process shares: one file per account
 * with its last snapshot and back-off, and one lock per account so only one
 * process fetches it at a time.
 */
export class Cache extends Context.Service<
  Cache,
  {
    /**
     * An account's reading: the cached snapshot while it is fresh, else the
     * result of `fetch`, run under the account's lock by one process at a time.
     * A failed fetch gives the last snapshot marked stale, or `Unknown` when
     * there is none; a rate-limited one also records a back-off that every
     * process honours.
     */
    readonly read: <R>(
      account: Account,
      fetch: Effect.Effect<Snapshot, ReadError, R>,
      options?: ReadOptions,
    ) => Effect.Effect<Reading, CacheError, R>
    /** Keeps a snapshot obtained elsewhere when it is newer than the cached one. */
    readonly record: (snapshot: Snapshot) => Effect.Effect<void, CacheError>
  }
>()("@lemol/slash-usage/cache/Cache") {
  /** Requires Effect's `FileSystem` and `Path` (e.g. `BunServices.layer`) and `Processes`. */
  static readonly layer = (options?: CacheOptions) => Layer.effect(Cache, make(options))
}

/** `$XDG_CACHE_HOME/slash-usage`, else `$HOME/.cache/slash-usage`. */
const defaultDirectory = Effect.gen(function* () {
  const path = yield* Path.Path
  const xdg = yield* Config.option(Config.NonEmptyString("XDG_CACHE_HOME"))

  // XDG asks to ignore a relative path.
  if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) return path.join(xdg.value, "slash-usage")

  return path.join(yield* Config.NonEmptyString("HOME"), ".cache", "slash-usage")
})

const fileStem = (id: AccountId) =>
  `${providerOf(id)}.${encodeURIComponent(id.slice(id.indexOf(":") + 1))}`

const decodeEntry = Schema.decodeUnknownOption(Schema.fromJsonString(EntryJson))
const encodeEntry = Schema.encodeSync(Schema.fromJsonString(EntryJson))

const make = Effect.fnUntraced(function* (options?: CacheOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const processes = yield* Processes
  const directory = options?.directory ?? (yield* defaultDirectory)

  const fileOf = (id: AccountId) => path.join(directory, `${fileStem(id)}.json`)
  const lockOf = (id: AccountId) => path.join(directory, `${fileStem(id)}.lock`)
  const failed = (file: string) => (cause: unknown) => new CacheError({ path: file, cause })

  const ensureDirectory = fs
    .makeDirectory(directory, { recursive: true, mode: 0o700 })
    .pipe(Effect.mapError(failed(directory)))

  // A missing or unreadable file is an empty cache: it holds observations, not truth.
  const load = (account: Account): Effect.Effect<Entry> =>
    fs
      .readFileString(fileOf(account.id))
      .pipe(
        Effect.map(decodeEntry),
        Effect.orElseSucceed(Option.none<Entry>),
        Effect.map(Option.getOrElse((): Entry => ({ account }))),
      )

  // Written aside and renamed into place, so a reader never sees half a file.
  const save = (entry: Entry) => {
    const file = fileOf(entry.account.id)
    const temporary = `${file}.${processes.pid}.tmp`

    return fs
      .writeFileString(temporary, encodeEntry(entry), { mode: 0o600 })
      .pipe(Effect.andThen(fs.rename(temporary, file)), Effect.mapError(failed(file)))
  }

  const locked = <A, E, R>(account: Account, effect: Effect.Effect<A, E, R>) =>
    ensureDirectory.pipe(
      Effect.andThen(withLock(lockOf(account.id), options?.lock)(effect)),
      Effect.mapError((error) =>
        error instanceof LockError
          ? new CacheError({ path: error.path, cause: error.cause })
          : error,
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Processes, processes),
    )

  // The account is the caller's: sources found since the snapshot was taken show up.
  const current = (account: Account, { failure: _failure, ...snapshot }: Snapshot): Snapshot => ({
    ...snapshot,
    account,
    stale: false,
  })

  const fallback = (
    account: Account,
    entry: Entry,
    reason: UnknownReason,
    detail: string,
  ): Reading =>
    entry.snapshot === undefined
      ? { _tag: "Unknown", account, reason, detail }
      : { ...entry.snapshot, account, stale: true, failure: { reason, detail } }

  const backingOff = (account: Account, entry: Entry, now: DateTime.Utc) =>
    Option.map(activeBackoff(entry, now), (backoff) =>
      fallback(
        account,
        entry,
        "rate-limited",
        `backing off until ${DateTime.formatIso(backoff.until)}`,
      ),
    )

  const read = <R>(
    account: Account,
    fetch: Effect.Effect<Snapshot, ReadError, R>,
    readOptions?: ReadOptions,
  ): Effect.Effect<Reading, CacheError, R> =>
    Effect.gen(function* () {
      const maxAge = Duration.fromInputUnsafe(readOptions?.maxAge ?? defaultMaxAge)
      const refresh = readOptions?.refresh ?? false
      const askedAt = yield* DateTime.now

      // Fresh enough for this request: within maxAge, or with refresh, observed
      // since the request began (another process fetched while this one waited).
      const answers = (snapshot: Snapshot, now: DateTime.Utc) =>
        refresh
          ? DateTime.isGreaterThan(snapshot.observedAt, askedAt)
          : isFresh(snapshot, now, maxAge)

      const cached = yield* load(account)

      if (!refresh && cached.snapshot !== undefined && isFresh(cached.snapshot, askedAt, maxAge)) {
        return current(account, cached.snapshot)
      }

      const waiting = backingOff(account, cached, askedAt)

      if (Option.isSome(waiting)) return waiting.value

      return yield* locked(
        account,
        Effect.gen(function* () {
          // Another process may have fetched, or been told to back off, while this one waited.
          const entry = yield* load(account)
          const now = yield* DateTime.now

          if (entry.snapshot !== undefined && answers(entry.snapshot, now)) {
            return current(account, entry.snapshot)
          }

          const stillWaiting = backingOff(account, entry, now)

          if (Option.isSome(stillWaiting)) return stillWaiting.value

          const fetched = yield* Effect.result(fetch)

          if (fetched._tag === "Success") {
            const snapshot = current(account, fetched.success)

            yield* save({ account, snapshot })

            return snapshot
          }

          const error = fetched.failure

          if (error.reason === "rate-limited") {
            const at = yield* DateTime.now

            yield* save({
              ...entry,
              account,
              backoff: nextBackoff(entry.backoff, at, error.retryAfter),
            })
          }

          return fallback(account, entry, error.reason, error.detail)
        }),
      ).pipe(
        Effect.catchTag("LockTimeout", () =>
          load(account).pipe(
            Effect.map((entry) =>
              fallback(
                account,
                entry,
                "unreachable",
                "another slash-usage process is still reading this account",
              ),
            ),
          ),
        ),
      )
    })

  const record = (snapshot: Snapshot): Effect.Effect<void, CacheError> =>
    locked(
      snapshot.account,
      Effect.gen(function* () {
        const entry = yield* load(snapshot.account)
        const newer =
          entry.snapshot === undefined ||
          DateTime.isGreaterThan(snapshot.observedAt, entry.snapshot.observedAt)

        if (newer) {
          yield* save({
            ...entry,
            account: snapshot.account,
            snapshot: current(snapshot.account, snapshot),
          })
        }
      }),
    ).pipe(Effect.catchTag("LockTimeout", () => Effect.void))

  return Cache.of({ read, record })
})
