import { Context, Effect, Layer } from "effect"

/** This process's id, and whether another process is still running. Lets the lock tell a dead holder. */
export class Processes extends Context.Service<
  Processes,
  {
    readonly pid: number
    readonly isRunning: (pid: number) => Effect.Effect<boolean>
  }
>()("@lemol/slash-usage/cache/Processes") {
  /** The running process. Signal 0 checks a pid exists without signalling it. */
  static readonly layer = Layer.succeed(
    Processes,
    Processes.of({
      pid: process.pid,
      isRunning: (pid) =>
        Effect.sync(() => {
          try {
            process.kill(pid, 0)

            return true
          } catch (error) {
            // EPERM: the process exists but belongs to someone else.
            return (error as { code?: string }).code === "EPERM"
          }
        }),
    }),
  )
}
