import { Config, Context, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { ReadError, type Source } from "../domain/index.ts"
import { Anthropic, AnthropicCredential, shapeError } from "./anthropic.ts"

/** Read-only macOS credential access, replaceable without ever touching a real Keychain. */
export class Keychain extends Context.Service<
  Keychain,
  {
    readonly read: Effect.Effect<Option.Option<string>, ReadError>
  }
>()("@lemol/slash-usage/sources/Keychain") {
  static readonly layer = Layer.effect(
    Keychain,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const read = Effect.gen(function* () {
        if (process.platform !== "darwin") return Option.none<string>()

        const handle = yield* spawner.spawn(
          ChildProcess.make(
            "/usr/bin/security",
            ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
            { stderr: "ignore" },
          ),
        )

        const output = yield* Stream.mkString(Stream.decodeText(handle.stdout))
        const exit = yield* handle.exitCode

        if (exit === 44) return Option.none<string>()

        if (exit !== 0) {
          return yield* new ReadError({
            reason: "unreachable",
            detail: "Claude Keychain item could not be read",
          })
        }

        return Option.some(output)
      }).pipe(
        Effect.scoped,
        Effect.timeout("5 seconds"),
        Effect.mapError(
          () =>
            new ReadError({
              reason: "unreachable",
              detail: "Claude Keychain item could not be read",
            }),
        ),
      )

      return Keychain.of({ read })
    }),
  )
}

const Store = Schema.Struct({ claudeAiOauth: Schema.optionalKey(AnthropicCredential) })
const decodeStore = Effect.fnUntraced(function* (raw: string) {
  const store = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Store))(raw).pipe(
    Effect.mapError((error) => shapeError("Claude credential store", error)),
  )

  if (store.claudeAiOauth === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Claude store has no subscription login",
    })
  }

  return store.claudeAiOauth
})

export interface ClaudeCodeOptions {
  readonly configDir?: string
  /**
   * Extra directories read their own credential file. The Keychain holds the
   * default login only: consulting it for an extra directory would attribute
   * the default account's quota to the extra source.
   */
  readonly skipKeychain?: boolean
}
export interface ClaudeLogin {
  readonly source: Extract<Source, { readonly _tag: "claude-code" }>
  readonly credential: AnthropicCredential
}

/** Keychain first, then the selected directory — or only the directory with `skipKeychain`. Never writes either store. */
export const discoverClaudeCode = Effect.fnUntraced(function* (options?: ClaudeCodeOptions) {
  const path = yield* Path.Path

  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Claude config directory could not be determined",
    })

  const configured =
    options?.configDir === undefined
      ? yield* Config.option(Config.NonEmptyString("CLAUDE_CONFIG_DIR")).pipe(
          Effect.mapError(configError),
        )
      : Option.some(options.configDir)

  const configDir = Option.isSome(configured)
    ? configured.value
    : path.join(yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError)), ".claude")

  const source = { _tag: "claude-code", configDir } as const
  const keychain = yield* Keychain
  const skipped = new ReadError({
    reason: "no-credential",
    detail: "Claude Keychain holds the default login only",
  })

  const first =
    options?.skipKeychain === true
      ? ({ _tag: "Failure", failure: skipped } as const)
      : yield* Effect.result(
          keychain.read.pipe(
            Effect.flatMap((raw) =>
              Option.isSome(raw)
                ? decodeStore(raw.value)
                : Effect.fail(
                    new ReadError({
                      reason: "no-credential",
                      detail: "Claude Keychain item is absent",
                    }),
                  ),
            ),
          ),
        )

  if (first._tag === "Success") return { source, credential: first.success } satisfies ClaudeLogin

  const fs = yield* FileSystem.FileSystem
  const raw = yield* fs.readFileString(path.join(configDir, ".credentials.json")).pipe(
    Effect.mapError((error) => {
      if (error.reason._tag === "NotFound") {
        return options?.skipKeychain === true
          ? new ReadError({
              reason: "no-credential",
              detail: "Claude credential file is absent",
            })
          : first.failure
      }

      return new ReadError({
        reason: "unreachable",
        detail: "Claude credential file could not be read",
      })
    }),
  )

  return { source, credential: yield* decodeStore(raw) } satisfies ClaudeLogin
})

/** One source read. Usage will translate typed failures to Unknown and supply the shared cache. */
export const readClaudeCode = Effect.fnUntraced(function* (options?: ClaudeCodeOptions) {
  const login = yield* discoverClaudeCode(options)
  const provider = yield* Anthropic
  const account = yield* provider.resolve(login.credential, login.source)

  return yield* provider.read(account, login.credential)
})
