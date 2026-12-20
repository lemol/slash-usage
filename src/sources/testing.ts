import { Effect, FileSystem, Layer, Option, PlatformError, Queue, Sink, Stream } from "effect"
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http"
import { type ChildProcess, ChildProcessSpawner } from "effect/process"
import { ReadError } from "../domain/index.ts"
import { Keychain } from "./claude-code.ts"
import { CursorKeychain } from "./cursor.ts"
import { MuseKeychain } from "./muse.ts"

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

/** Stands in for the `cursor-access-token` Keychain item without an OS process. */
export const fakeCursorKeychain = (raw?: string, failure = false) => {
  const calls = { count: 0 }
  const read = Effect.suspend(() => {
    calls.count++

    return failure
      ? Effect.fail(new ReadError({ reason: "unreachable", detail: "Keychain unavailable" }))
      : Effect.succeed(Option.fromUndefinedOr(raw))
  })

  return { calls, layer: Layer.succeed(CursorKeychain, CursorKeychain.of({ read })) }
}

export const fakeMuseKeychain = (raw?: string, failure = false) => {
  // `count` is reads (the ones that prompt); `exists` is attribute lookups.
  const calls = { count: 0, exists: 0 }
  const exists = Effect.sync(() => {
    calls.exists++

    return raw !== undefined
  })

  const read = Effect.suspend(() => {
    calls.count++

    return failure
      ? Effect.fail(new ReadError({ reason: "unreachable", detail: "Keychain unavailable" }))
      : Effect.succeed(Option.fromUndefinedOr(raw))
  })

  return { calls, layer: Layer.succeed(MuseKeychain, MuseKeychain.of({ exists, read })) }
}

/** Only supplied files can be read. No file can be written. */
export const fakeFiles = (files: Record<string, string>, unreadable = false) => {
  const reads: string[] = []
  const layer = FileSystem.layerNoop({
    readFileString: (path) =>
      Effect.suspend(() => {
        reads.push(path)
        const raw = files[path]

        if (unreadable || raw === undefined) {
          return Effect.fail(
            PlatformError.systemError({
              _tag: unreadable ? "PermissionDenied" : "NotFound",
              module: "FileSystem",
              method: "readFileString",
            }),
          )
        }

        return Effect.succeed(raw)
      }),
    exists: (path) =>
      Effect.sync(() => {
        const prefix = path.endsWith("/") ? path : `${path}/`

        return Object.keys(files).some((file) => file === path || file.startsWith(prefix))
      }),
    readDirectory: (dir, options) =>
      Effect.suspend(() => {
        if (unreadable) {
          return Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "readDirectory",
            }),
          )
        }

        const prefix = dir.endsWith("/") ? dir : `${dir}/`
        const matching: string[] = []

        for (const filePath of Object.keys(files)) {
          if (filePath.startsWith(prefix)) {
            const rel = filePath.slice(prefix.length)

            if (options?.recursive) {
              matching.push(rel)
            } else {
              const firstSegment = rel.split("/")[0]

              if (firstSegment !== undefined && !matching.includes(firstSegment)) {
                matching.push(firstSegment)
              }
            }
          }
        }

        if (matching.length === 0 && !Object.keys(files).some((p) => p.startsWith(prefix))) {
          return Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readDirectory",
            }),
          )
        }

        return Effect.succeed(matching)
      }),
  })

  return { reads, layer }
}

/** Exercises the real Keychain adapter's command and exit handling without an OS process. */
export const fakeSecurity = (output: string, exit = 0, hang = false) => {
  const commands: ChildProcess.Command[] = []
  const released = { count: 0 }
  const stdout = Stream.fromIterable([new TextEncoder().encode(output)])
  const exitCode = hang
    ? Effect.flatMap(Effect.never, () => Effect.succeed(ChildProcessSpawner.ExitCode(0)))
    : Effect.succeed(ChildProcessSpawner.ExitCode(exit))

  const handle = ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(100),
    exitCode,
    exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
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

export interface FakeAppServerOptions {
  readonly rateLimitsResponses?: ReadonlyArray<unknown>
  readonly exit?: number
  readonly initializeError?: unknown
  readonly spawnFailure?: boolean
  readonly notifications?: ReadonlyArray<unknown>
}

export const fakeAppServer = (options: FakeAppServerOptions = {}) => {
  const commands: ChildProcess.Command[] = []
  const released = { count: 0 }
  const requests: Array<Record<string, unknown>> = []
  const spawn = Effect.fnUntraced(function* (command: ChildProcess.Command) {
    commands.push(command)
    // This fake speaks only the codex app-server protocol: any other binary
    // fails fast instead of hanging on a stdout that never answers.
    const binary = command._tag === "StandardCommand" ? command.command.split("/").pop() : undefined

    if (options.spawnFailure || binary !== "codex") {
      return yield* Effect.fail(
        PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
        }),
      )
    }

    const stdoutQueue = yield* Queue.unbounded<Uint8Array>()
    let rateLimitsIndex = 0
    let lineBuffer = ""

    const stdinSink = Sink.forEach((chunk: Uint8Array) =>
      Effect.gen(function* () {
        lineBuffer += new TextDecoder().decode(chunk)
        const lines = lineBuffer.split("\n")

        lineBuffer = lines.pop() ?? ""

        for (const line of lines) {
          if (!line.trim()) continue

          try {
            const msg = JSON.parse(line) as { id?: number; method?: string }

            requests.push(msg as Record<string, unknown>)

            if (msg.method === "initialize") {
              const reply = options.initializeError
                ? { jsonrpc: "2.0", id: msg.id, error: options.initializeError }
                : { jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex/0.1.0" } }

              yield* Queue.offer(
                stdoutQueue,
                new TextEncoder().encode(`${JSON.stringify(reply)}\n`),
              )

              if (options.notifications) {
                for (const notif of options.notifications) {
                  yield* Queue.offer(
                    stdoutQueue,
                    new TextEncoder().encode(`${JSON.stringify(notif)}\n`),
                  )
                }
              }
            } else if (msg.method === "account/rateLimits/read") {
              const resp = options.rateLimitsResponses?.[rateLimitsIndex++]
              const respObj = resp as Record<string, unknown> | undefined
              const reply =
                respObj && typeof respObj === "object" && "error" in respObj
                  ? { jsonrpc: "2.0", id: msg.id, error: respObj.error }
                  : respObj && typeof respObj === "object" && "result" in respObj
                    ? { jsonrpc: "2.0", id: msg.id, result: respObj.result }
                    : { jsonrpc: "2.0", id: msg.id, result: resp ?? {} }

              yield* Queue.offer(
                stdoutQueue,
                new TextEncoder().encode(`${JSON.stringify(reply)}\n`),
              )
            }
          } catch {
            // ignore
          }
        }
      }),
    )

    const handle = ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(200),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(options.exit ?? 0)),
      exitStatus: Effect.succeed({
        _tag: "Exited",
        code: ChildProcessSpawner.ExitCode(options.exit ?? 0),
      }),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: stdinSink,
      stdout: Stream.fromQueue(stdoutQueue),
      stderr: Stream.empty,
      all: Stream.fromQueue(stdoutQueue),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    })

    return yield* Effect.acquireRelease(Effect.succeed(handle), () =>
      Effect.sync(() => {
        released.count++
      }),
    )
  })

  return {
    commands,
    released,
    requests,
    layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, ChildProcessSpawner.make(spawn)),
  }
}
