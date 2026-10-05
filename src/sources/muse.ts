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
  SchemaIssue,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type Account,
  classifySpan,
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"

/**
 * Muse source: discovery, identity, endpoint fetch and window mapping for
 * `POST https://api.meta.ai/muse-code/key`, decoded from the task 12 spike
 * recorded 2026-10-04 against a logged-in machine. The scrubbed response
 * lives in `./testing/muse-key.json`.
 */
const MuseUsageWindow = Schema.Struct({
  used_percent: Schema.Finite,
  window_duration_mins: Schema.optionalKey(Schema.Finite),
  resets_at: Schema.optionalKey(Schema.Finite),
})

export const MuseKeyResponse = Schema.Struct({
  api_key: Schema.optionalKey(Schema.String),
  base_url: Schema.optionalKey(Schema.String),
  has_payment_method: Schema.optionalKey(Schema.Boolean),
  require_payment: Schema.optionalKey(Schema.Boolean),
  is_subs_active: Schema.optionalKey(Schema.Boolean),
  can_subscribe: Schema.optionalKey(Schema.Boolean),
  show_subs_upsell: Schema.optionalKey(Schema.Boolean),
  user_full_name: Schema.optionalKey(Schema.String),
  user_email: Schema.optionalKey(Schema.String),
  user_avatar_url: Schema.optionalKey(Schema.String),
  payment_method: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  action_url: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  subs_tier_id: Schema.optionalKey(Schema.String),
  subs_tier_name: Schema.optionalKey(Schema.String),
  is_subs_upgrade_available: Schema.optionalKey(Schema.Boolean),
  subs_usage: Schema.optionalKey(
    Schema.Struct({
      window: Schema.optionalKey(MuseUsageWindow),
      weekly: Schema.optionalKey(MuseUsageWindow),
      tier: Schema.optionalKey(Schema.String),
    }),
  ),
})
export type MuseKeyResponse = typeof MuseKeyResponse.Type

const keychainService = "ai.meta.dev.credentials"

/**
 * Read-only macOS credential access, replaceable without ever touching a real
 * Keychain. Muse writes its item from its own binary, so `read` shows a
 * Keychain password dialog unless the person chose "Always Allow"; `exists`
 * looks at the item's attributes only and never prompts.
 */
export class MuseKeychain extends Context.Service<
  MuseKeychain,
  {
    readonly exists: Effect.Effect<boolean, ReadError>
    readonly read: Effect.Effect<Option.Option<string>, ReadError>
  }
>()("@lemol/slash-usage/sources/MuseKeychain") {
  static readonly layer = Layer.effect(
    MuseKeychain,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const unreadable = () =>
        new ReadError({ reason: "unreachable", detail: "Muse Keychain item could not be read" })

      const exists = Effect.gen(function* () {
        if (process.platform !== "darwin") return false

        const handle = yield* spawner.spawn(
          ChildProcess.make("/usr/bin/security", ["find-generic-password", "-s", keychainService], {
            stdout: "ignore",
            stderr: "ignore",
          }),
        )

        const exit = yield* handle.exitCode

        if (exit === 44) return false

        if (exit !== 0) return yield* unreadable()

        return true
      }).pipe(Effect.scoped, Effect.timeout("5 seconds"), Effect.mapError(unreadable))

      // A person types the login password into the dialog, so the bound is
      // generous. The outcome, a refusal included, is shared for a minute so
      // discovery and the read that follows run `security` once. (With
      // "Allow", macOS shows that one read's dialog twice.)
      const read = yield* Effect.gen(function* () {
        if (process.platform !== "darwin") return Option.none<string>()

        const handle = yield* spawner.spawn(
          ChildProcess.make(
            "/usr/bin/security",
            ["find-generic-password", "-s", keychainService, "-w"],
            {
              stderr: "ignore",
            },
          ),
        )

        const output = yield* Stream.mkString(Stream.decodeText(handle.stdout))
        const exit = yield* handle.exitCode

        if (exit === 44) return Option.none<string>()

        if (exit !== 0) return yield* unreadable()

        return Option.some(output)
      }).pipe(
        Effect.scoped,
        Effect.timeout("2 minutes"),
        Effect.mapError(unreadable),
        Effect.cachedWithTTL("1 minute"),
      )

      return MuseKeychain.of({ exists, read })
    }),
  )
}

export const MuseCredential = Schema.Struct({
  accessToken: Schema.RedactedFromValue(Schema.NonEmptyString, { disallowEncode: true }),
})
export type MuseCredential = typeof MuseCredential.Type

export interface MuseOptions {
  readonly configDir?: string
  readonly skipKeychain?: boolean
  /**
   * Read the Keychain item even though it shows a password dialog. Without
   * it a login kept there is `needs-approval`, and nothing prompts.
   */
  readonly allowKeychain?: boolean
}

export interface MuseLogin {
  readonly source: Extract<Source, { readonly _tag: "muse" }>
  readonly credential: MuseCredential
}

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "providers",
  "meta",
  "access_token",
  "mechanism",
  "storage",
  "secret_schema_version",
  "api_key",
  "user_email",
  "is_subs_active",
  "subs_usage",
  "window",
  "weekly",
  "used_percent",
  "window_duration_mins",
  "resets_at",
  "subs_tier_name",
])

const shapeError = (where: string, error: Schema.SchemaError): ReadError =>
  new ReadError({
    reason: "shape-changed",
    detail: `${where}: ${formatIssues(error.issue)
      .issues.map(
        (issue) =>
          `${issue.path?.map((key) => (typeof key === "string" && safeFields.has(key) ? key : "?")).join(".") || "response"} (${issue.message})`,
      )
      .join("; ")}`,
  })

const MuseMetaAuth = Schema.Struct({
  access_token: Schema.optionalKey(Schema.String),
  mechanism: Schema.optionalKey(Schema.String),
  storage: Schema.optionalKey(Schema.Unknown),
  user_email: Schema.optionalKey(Schema.String),
}).pipe(
  Schema.refine(
    (meta): meta is typeof meta =>
      meta.access_token === undefined ||
      meta.access_token.trim() === "" ||
      (meta.mechanism !== undefined && meta.mechanism.trim() !== ""),
  ),
)

const MuseAuthFile = Schema.Struct({
  providers: Schema.Struct({
    meta: MuseMetaAuth,
  }),
})

const MuseKeychainSecret = Schema.Struct({
  secret_schema_version: Schema.optionalKey(Schema.Number),
  api_key: Schema.optionalKey(Schema.String),
  access_token: Schema.optionalKey(Schema.String),
})

/** The auth file's location and its `meta` login, decoded. */
const readMuseAuth = Effect.fnUntraced(function* (options?: MuseOptions) {
  const path = yield* Path.Path

  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Muse config directory could not be determined",
    })

  let authFilePath: string
  let sourceConfigDir: string

  if (options?.configDir !== undefined) {
    sourceConfigDir = options.configDir
    authFilePath = path.join(options.configDir, "auth.json")
  } else {
    const museAuthPath = yield* Config.option(Config.NonEmptyString("MUSE_AUTH_PATH")).pipe(
      Effect.mapError(configError),
    )

    if (Option.isSome(museAuthPath)) {
      authFilePath = museAuthPath.value
      sourceConfigDir = path.dirname(museAuthPath.value)
    } else {
      const xdg = yield* Config.option(Config.NonEmptyString("XDG_CONFIG_HOME")).pipe(
        Effect.mapError(configError),
      )

      if (Option.isSome(xdg) && path.isAbsolute(xdg.value)) {
        sourceConfigDir = path.join(xdg.value, "muse")
        authFilePath = path.join(sourceConfigDir, "auth.json")
      } else {
        const home = yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError))

        sourceConfigDir = path.join(home, ".config", "muse")
        authFilePath = path.join(sourceConfigDir, "auth.json")
      }
    }
  }

  const fs = yield* FileSystem.FileSystem
  const raw = yield* fs.readFileString(authFilePath).pipe(
    Effect.mapError((error) => {
      if (error.reason._tag === "NotFound") {
        return new ReadError({
          reason: "no-credential",
          detail: "Muse auth file is absent",
        })
      }

      return new ReadError({
        reason: "unreachable",
        detail: "Muse auth file could not be read",
      })
    }),
  )

  const authFile = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MuseAuthFile))(raw).pipe(
    Effect.mapError((error) => shapeError("Muse auth file", error)),
  )

  return { sourceConfigDir, meta: authFile.providers.meta }
})

/**
 * The login's email as the auth file records it, when it does. It names the
 * account of a login whose token cannot be read without a prompt, so the row
 * keeps the id the key endpoint gives once the read is allowed.
 */
export const museAuthEmail = (options?: MuseOptions) =>
  readMuseAuth(options).pipe(
    Effect.map(({ meta }) =>
      meta.user_email !== undefined && meta.user_email.trim() !== ""
        ? Option.some(meta.user_email)
        : Option.none<string>(),
    ),
    Effect.orElseSucceed(() => Option.none<string>()),
  )

export const discoverMuse = Effect.fnUntraced(function* (options?: MuseOptions) {
  const { sourceConfigDir, meta } = yield* readMuseAuth(options)

  if (meta.mechanism !== undefined && meta.mechanism !== "oauth") {
    return yield* new ReadError({
      reason: "unsupported-plan",
      detail: "Muse API-key login has no subscription",
    })
  }

  const fileToken =
    meta.access_token !== undefined && meta.access_token.trim() !== ""
      ? meta.access_token
      : undefined

  if (fileToken !== undefined) {
    const credential = yield* Schema.decodeUnknownEffect(MuseCredential)({
      accessToken: fileToken,
    }).pipe(Effect.mapError((error) => shapeError("Muse credential", error)))

    return {
      source: { _tag: "muse", configDir: sourceConfigDir } as const,
      credential,
    }
  }

  if (options?.skipKeychain) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Muse auth file has no access token",
    })
  }

  const kc = yield* MuseKeychain

  if (options?.allowKeychain !== true) {
    if (yield* kc.exists) {
      return yield* new ReadError({
        reason: "needs-approval",
        detail: "Muse token is in the macOS Keychain; reading it shows a password prompt",
      })
    }

    return yield* new ReadError({
      reason: "no-credential",
      detail: "Muse auth file has no access token",
    })
  }

  const item = yield* kc.read

  if (Option.isNone(item)) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Muse auth file has no access token",
    })
  }

  const secret = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MuseKeychainSecret))(
    item.value,
  ).pipe(Effect.mapError((error) => shapeError("Muse Keychain secret", error)))

  const kcToken =
    secret.access_token !== undefined && secret.access_token.trim() !== ""
      ? secret.access_token
      : undefined

  if (kcToken !== undefined) {
    const credential = yield* Schema.decodeUnknownEffect(MuseCredential)({
      accessToken: kcToken,
    }).pipe(Effect.mapError((error) => shapeError("Muse credential", error)))

    return {
      source: { _tag: "muse", configDir: sourceConfigDir } as const,
      credential,
    }
  }

  if (secret.api_key !== undefined && secret.api_key.trim() !== "") {
    return yield* new ReadError({
      reason: "unsupported-plan",
      detail: "Muse API-key login has no subscription",
    })
  }

  return yield* new ReadError({
    reason: "no-credential",
    detail: "Muse auth file has no access token",
  })
})

const seconds = Schema.decodeUnknownOption(
  Schema.NumberFromString.pipe(Schema.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0))),
)

const instant = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)
const httpDate = Schema.decodeUnknownOption(
  Schema.String.check(
    Schema.isPattern(
      /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/,
    ),
  ),
)

export class Muse extends Context.Service<
  Muse,
  {
    readonly read: (
      credential: MuseCredential,
      source: Extract<Source, { readonly _tag: "muse" }>,
    ) => Effect.Effect<Snapshot, ReadError>
  }
>()("@lemol/slash-usage/sources/Muse") {
  static readonly layer = Layer.effect(
    Muse,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const read = Effect.fnUntraced(function* (
        credential: MuseCredential,
        source: Extract<Source, { readonly _tag: "muse" }>,
      ) {
        const request = HttpClientRequest.post("https://api.meta.ai/muse-code/key").pipe(
          HttpClientRequest.bearerToken(credential.accessToken),
          HttpClientRequest.setHeader("x-api-version", "1.0.0"),
          HttpClientRequest.bodyJsonUnsafe({ onboard: false }),
        )

        const response = yield* client.execute(request).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.mapError(
            () => new ReadError({ reason: "unreachable", detail: "Muse key request failed" }),
          ),
          Effect.timeout("15 seconds"),
          Effect.catchTag("TimeoutError", () =>
            Effect.fail(
              new ReadError({ reason: "unreachable", detail: "Muse key request timed out" }),
            ),
          ),
        )

        if (response.status >= 300 && response.status < 400) {
          return yield* new ReadError({
            reason: "unreachable",
            detail: "Muse key refused a redirect",
          })
        }

        if (response.status === 401) {
          return yield* new ReadError({
            reason: "auth-expired",
            detail: "Muse key rejected the OAuth token",
          })
        }

        if (response.status === 403) {
          return yield* new ReadError({
            reason: "unsupported-plan",
            detail: "Muse key access is forbidden",
          })
        }

        if (response.status === 429) {
          const raw = response.headers["retry-after"]?.trim()
          const now = yield* DateTime.now
          const delay =
            raw === undefined
              ? Option.none()
              : Option.match(seconds(raw), {
                  onSome: (sec) => Option.some(Duration.seconds(sec)),
                  onNone: () =>
                    Option.map(Option.flatMap(httpDate(raw), instant), (at) =>
                      Duration.millis(
                        Math.max(0, DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now)),
                      ),
                    ),
                })

          return yield* new ReadError({
            reason: "rate-limited",
            detail: "Muse key returned HTTP 429",
            ...(Option.isSome(delay) && { retryAfter: delay.value }),
          })
        }

        if (response.status < 200 || response.status >= 300) {
          return yield* new ReadError({
            reason: "unreachable",
            detail: `Muse key returned HTTP ${response.status}`,
          })
        }

        const body = yield* response.json.pipe(
          Effect.mapError(
            () =>
              new ReadError({
                reason: "shape-changed",
                detail: "Muse key did not return readable JSON",
              }),
          ),
        )

        const decoded = yield* Schema.decodeUnknownEffect(MuseKeyResponse)(body).pipe(
          Effect.mapError((error) => shapeError("Muse key", error)),
        )

        if (decoded.is_subs_active === false) {
          return yield* new ReadError({
            reason: "unsupported-plan",
            detail: "Muse subscription is inactive",
          })
        }

        if (decoded.is_subs_active !== true) {
          return yield* new ReadError({
            reason: "shape-changed",
            detail: "Muse key: is_subs_active is absent",
          })
        }

        if (!decoded.user_email || decoded.user_email.trim() === "") {
          return yield* new ReadError({
            reason: "shape-changed",
            detail: "Muse key: user_email is absent",
          })
        }

        const windows: Window[] = []

        if (decoded.subs_usage?.window !== undefined) {
          const w = decoded.subs_usage.window
          const span =
            w.window_duration_mins === undefined
              ? "5h"
              : classifySpan(Duration.minutes(w.window_duration_mins))

          windows.push({
            span,
            usedRatio: usedRatio(w.used_percent, "percent"),
            ...(w.resets_at !== undefined && { resetsAt: DateTime.fromEpochSeconds(w.resets_at) }),
          })
        }

        if (decoded.subs_usage?.weekly !== undefined) {
          const w = decoded.subs_usage.weekly

          windows.push({
            span: "week",
            usedRatio: usedRatio(w.used_percent, "percent"),
            ...(w.resets_at !== undefined && { resetsAt: DateTime.fromEpochSeconds(w.resets_at) }),
          })
        }

        if (windows.length === 0) {
          return yield* new ReadError({
            reason: "unsupported-plan",
            detail: "Muse reported no quota windows",
          })
        }

        const plan =
          decoded.subs_tier_name && decoded.subs_tier_name.trim() !== ""
            ? decoded.subs_tier_name
            : undefined

        const account: Account = {
          id: makeAccountId("muse", decoded.user_email),
          sources: [source],
          ...(plan !== undefined && { plan }),
        }

        return {
          _tag: "Snapshot" as const,
          account,
          windows,
          observedAt: yield* DateTime.now,
          via: "endpoint" as const,
          stale: false,
        }
      })

      return Muse.of({ read })
    }),
  )
}

export const readMuse = Effect.fnUntraced(function* (options?: MuseOptions) {
  const login = yield* discoverMuse(options)
  const muse = yield* Muse

  return yield* muse.read(login.credential, login.source)
})
