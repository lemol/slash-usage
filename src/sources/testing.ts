import { Effect, FileSystem, Layer, Option, PlatformError, Sink, Stream } from "effect"
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http"
import { type ChildProcess, ChildProcessSpawner } from "effect/process"
import { ReadError } from "../domain/index.ts"
import { Keychain } from "./claude-code.ts"

export interface FakeResponse {
  readonly body?: unknown
  readonly text?: string
  readonly status?: number
  readonly headers?: Record<string, string>
  readonly transportFailure?: boolean
}

/** A finite response queue: an unexpected request fails instead of reaching the network. */
export const fakeHttp = (responses: ReadonlyArray<FakeResponse>) => {
  const requests: HttpClientRequest.HttpClientRequest[] = []
  const client = HttpClient.make((request) =>
    Effect.suspend(() => {
      requests.push(request)
      const reply = responses[requests.length - 1]
      if (reply === undefined || reply.transportFailure) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: "REDACTED transport diagnostic",
            }),
          }),
        )
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(reply.text ?? JSON.stringify(reply.body), {
            status: reply.status ?? 200,
            ...(reply.headers !== undefined && { headers: reply.headers }),
          }),
        ),
      )
    }),
  )
  return { requests, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

export const fakeKeychain = (raw?: string, failure = false) => {
  const calls = { count: 0 }
  const read = Effect.suspend(() => {
    calls.count++
    return failure
      ? Effect.fail(new ReadError({ reason: "unreachable", detail: "Keychain unavailable" }))
      : Effect.succeed(Option.fromUndefinedOr(raw))
  })
  return { calls, layer: Layer.succeed(Keychain, Keychain.of({ read })) }
}

/** Only supplied files can be read. No file can be written. */
export const fakeFiles = (files: Record<string, string>, unreadable = false) => {
  const reads: string[] = []
  const layer = FileSystem.layerNoop({
    readFileString: (path) =>
      Effect.suspend(() => {
        reads.push(path)
        const raw = files[path]
        if (unreadable || raw === undefined)
          return Effect.fail(
            PlatformError.systemError({
              _tag: unreadable ? "PermissionDenied" : "NotFound",
              module: "FileSystem",
              method: "readFileString",
            }),
          )
        return Effect.succeed(raw)
      }),
  })
  return { reads, layer }
}

/** Exercises the real Keychain adapter's command and exit handling without an OS process. */
export const fakeSecurity = (output: string, exit = 0) => {
  const commands: ChildProcess.Command[] = []
  const released = { count: 0 }
  const stdout = Stream.fromIterable([new TextEncoder().encode(output)])
  const handle = ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(100),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exit)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout,
    stderr: Stream.empty,
    all: stdout,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(Effect.void),
  })
  const spawn = Effect.fnUntraced(function* (command: ChildProcess.Command) {
    commands.push(command)
    return yield* Effect.acquireRelease(Effect.succeed(handle), () =>
      Effect.sync(() => {
        released.count++
      }),
    )
  })
  return {
    commands,
    released,
    layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(spawn)),
  }
}
