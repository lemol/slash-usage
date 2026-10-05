import { Effect, Layer } from "effect"
import { Processes } from "./Processes.ts"

/** `Processes` for a process with id `pid`, where only the pids in `running` (and `pid`) run. */
export const fakeProcesses = (pid: number, running: Iterable<number> = []) => {
  const alive = new Set([pid, ...running])

  return Layer.succeed(
    Processes,
    Processes.of({ pid, isRunning: (other) => Effect.succeed(alive.has(other)) }),
  )
}
