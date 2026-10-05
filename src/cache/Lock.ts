import { DateTime, Duration, Effect, FileSystem, Option, type PlatformError, Schema } from "effect"
import { Processes } from "./Processes.ts"

/** Who holds a lock: the process, and when it took the lock. */
export const Holder = Schema.Struct({ pid: Schema.Int, startedAt: Schema.DateTimeUtc })
export type Holder = typeof Holder.Type

const HolderJson = Schema.fromJsonString(Schema.toCodecJson(Holder))

export interface LockOptions {
  /** How long to wait for a live holder before giving up. */
  readonly timeout: Duration.Input
  /** A lock held longer than this is taken over even if its pid runs: the pid may have been reused. */
  readonly staleAfter: Duration.Input
  /** How long to wait between attempts. */
  readonly retryEvery: Duration.Input
}

export const defaultLockOptions: LockOptions = {
  timeout: "30 seconds",
  staleAfter: "2 minutes",
  retryEvery: "50 millis",
}

/** Another process held the lock for longer than the timeout. */
export class LockTimeout extends Schema.TaggedError<LockTimeout>()("LockTimeout", {
  path: Schema.String,
}) {}

/** The lock file could not be created or read. */
export class LockError extends Schema.TaggedError<LockError>()("LockError", {
  path: Schema.String,
  cause: Schema.Defect(),
}) {}

const isReason = (tag: PlatformError.SystemErrorTag) => (error: PlatformError.PlatformError) =>
  error.reason._tag === tag

/**
 * Runs an effect holding the lock file at `path`, created exclusively and
 * holding the holder's pid and the time it took the lock. A lock whose holder
 * no longer runs, or that is older than `staleAfter`, is taken over. The lock
 * is released however the effect ends.
 */
export const withLock =
  (path: string, options?: Partial<LockOptions>) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | LockTimeout | LockError, R | FileSystem.FileSystem | Processes> =>
    Effect.gen(function* () {
      const opts = { ...defaultLockOptions, ...options }
      const fs = yield* FileSystem.FileSystem
      const processes = yield* Processes

      const failed = (cause: unknown) => new LockError({ path, cause })

      // What is in the lock file now, if it still exists.
      const current = fs.readFileString(path).pipe(
        Effect.map(Option.some),
        Effect.catchIf(isReason("NotFound"), () => Effect.succeedNone),
        Effect.mapError(failed),
      )

      // A lock nobody will release: its holder is gone, or it is too old to trust.
      const isAbandoned = Effect.fnUntraced(function* (content: string, now: DateTime.Utc) {
        const holder = Schema.decodeUnknownOption(HolderJson)(content)
        // A holder that has created the file but not yet written it is alive; a file
        // that never gets written is judged by its age alone.
        const since = Option.isSome(holder)
          ? holder.value.startedAt
          : yield* fs.stat(path).pipe(
              Effect.map((info) => Option.getOrElse(info.mtime, () => new Date())),
              Effect.map(DateTime.fromDateUnsafe),
              Effect.orElseSucceed(() => now),
            )

        if (
          DateTime.toEpochMillis(now) - DateTime.toEpochMillis(since) >
          Duration.toMillis(opts.staleAfter)
        ) {
          return true
        }

        return Option.isSome(holder) && !(yield* processes.isRunning(holder.value.pid))
      })

      const acquire = Effect.gen(function* () {
        const deadline = DateTime.addDuration(yield* DateTime.now, opts.timeout)

        while (true) {
          const now = yield* DateTime.now
          const mine = Schema.encodeSync(HolderJson)({ pid: processes.pid, startedAt: now })
          const created = yield* fs.writeFileString(path, mine, { flag: "wx" }).pipe(
            Effect.as(true),
            Effect.catchIf(isReason("AlreadyExists"), () => Effect.succeed(false)),
            Effect.mapError(failed),
          )

          if (created) return mine

          const theirs = yield* current

          if (Option.isNone(theirs)) continue

          if (yield* isAbandoned(theirs.value, now)) {
            // Remove it only if it is still the lock we judged, so a process that
            // took it over a moment ago keeps it.
            const again = yield* current

            if (Option.contains(again, theirs.value)) {
              yield* fs.remove(path).pipe(
                Effect.catchIf(isReason("NotFound"), () => Effect.void),
                Effect.mapError(failed),
              )
            }

            continue
          }

          if (!DateTime.isLessThan(now, deadline)) return yield* new LockTimeout({ path })

          yield* Effect.sleep(opts.retryEvery)
        }
      })

      const release = (mine: string) =>
        current.pipe(
          Effect.flatMap((content) =>
            Option.contains(content, mine) ? fs.remove(path) : Effect.void,
          ),
          Effect.ignore,
        )

      return yield* Effect.acquireUseRelease(acquire, () => effect, release)
    })
