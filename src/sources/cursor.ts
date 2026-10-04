import { Config, Context, Effect, Layer, Option, Redacted, Schema, Stream } from "effect"
import { Base64Url } from "effect/encoding"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { type Account, makeAccountId, ReadError, type Source } from "../domain/index.ts"

/**
 * Draft decode of `GET https://cursor.com/api/usage-summary` from the task 13
 * spike, recorded 2026-10-04 against a logged-in machine. The scrubbed
 * response lives in `./testing/cursor-usage-summary.json` (billing dates
 * shifted, no token, email or id in the shape). Task 19 grows this into the
 * full source: discovery, identity, endpoint fetch and window mapping.
 *
 * All fields stay optional: over-limit, team and enterprise accounts omit
 * blocks, and `onDemand.limit`/`remaining` are null when on-demand is off.
 * Percents arrive in percentage units (100 means fully used).
 */
const CursorPlanBreakdown = Schema.Struct({
  included: Schema.optionalKey(Schema.Number),
  bonus: Schema.optionalKey(Schema.Number),
  total: Schema.optionalKey(Schema.Number),
})

const CursorPlanUsage = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  used: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.Number),
  remaining: Schema.optionalKey(Schema.Number),
  breakdown: Schema.optionalKey(CursorPlanBreakdown),
  autoPercentUsed: Schema.optionalKey(Schema.Number),
  apiPercentUsed: Schema.optionalKey(Schema.Number),
  totalPercentUsed: Schema.optionalKey(Schema.Number),
})

const CursorCappedUsage = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  used: Schema.optionalKey(Schema.Number),
  limit: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  remaining: Schema.optionalKey(Schema.NullOr(Schema.Number)),
})

const CursorIndividualUsage = Schema.Struct({
  plan: Schema.optionalKey(CursorPlanUsage),
  onDemand: Schema.optionalKey(CursorCappedUsage),
  overall: Schema.optionalKey(CursorCappedUsage),
})

const CursorTeamUsage = Schema.Struct({
  onDemand: Schema.optionalKey(CursorCappedUsage),
  pooled: Schema.optionalKey(CursorCappedUsage),
})

export const CursorUsageSummary = Schema.Struct({
  billingCycleStart: Schema.optionalKey(Schema.String),
  billingCycleEnd: Schema.optionalKey(Schema.String),
  membershipType: Schema.optionalKey(Schema.String),
  limitType: Schema.optionalKey(Schema.String),
  isUnlimited: Schema.optionalKey(Schema.Boolean),
  autoModelSelectedDisplayMessage: Schema.optionalKey(Schema.String),
  namedModelSelectedDisplayMessage: Schema.optionalKey(Schema.String),
  individualUsage: Schema.optionalKey(CursorIndividualUsage),
  teamUsage: Schema.optionalKey(CursorTeamUsage),
})
export type CursorUsageSummary = typeof CursorUsageSummary.Type

/**
 * Draft decode of `POST https://cursor.com/api/dashboard/get-sand-usage-status`
 * (Grok Bot weekly lane), recorded alongside the summary in the task 13 spike.
 * The scrubbed response lives in `./testing/cursor-sand-usage.json` with the
 * dashboard user id replaced. This account's response carries no reset stamp;
 * `nextResetTimestampUtc` is CodexBar-documented for paid allowances and stays
 * optional. Best effort: a failure never fails the monthly bars.
 */
const CursorSandCta = Schema.Struct({
  label: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.Struct({ url: Schema.optionalKey(Schema.String) })),
})

const CursorSandRecommendation = Schema.Struct({
  cta: Schema.optionalKey(CursorSandCta),
  supportingText: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
})

export const CursorSandUsage = Schema.Struct({  currentPeriodStart: Schema.optionalKey(Schema.String),
  usagePercent: Schema.optionalKey(Schema.Number),
  nextResetTimestampUtc: Schema.optionalKey(Schema.String),
  hasAvailableUsage: Schema.optionalKey(Schema.Boolean),
  hasNonZeroIncludedLimit: Schema.optionalKey(Schema.Boolean),
  upgradeRecommendation: Schema.optionalKey(CursorSandRecommendation),
  upgradeRecommendations: Schema.optionalKey(Schema.Array(CursorSandRecommendation)),
  onDemandSettings: Schema.optionalKey(
    Schema.Struct({
      visible: Schema.optionalKey(Schema.Boolean),
      eligible: Schema.optionalKey(Schema.Boolean),
      dashboardUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  grokPlanLabel: Schema.optionalKey(Schema.String),
  cursorPlanName: Schema.optionalKey(Schema.String),
  billingBrand: Schema.optionalKey(Schema.String),
})
export type CursorSandUsage = typeof CursorSandUsage.Type

/** A Cursor session JWT with its locally decoded identity. Refresh tokens are deliberately absent. */
export const CursorCredential = Schema.Struct({
  sessionToken: Schema.RedactedFromValue(Schema.NonEmptyString, { disallowEncode: true }),
  sub: Schema.NonEmptyString,
})
export type CursorCredential = typeof CursorCredential.Type

/** Read-only macOS credential access for the CLI agent token, replaceable without a real Keychain. */
export class CursorKeychain extends Context.Service<
  CursorKeychain,
  {
    readonly read: Effect.Effect<Option.Option<string>, ReadError>
  }
>()("@lemol/slash-usage/sources/CursorKeychain") {
  static readonly layer = Layer.effect(
    CursorKeychain,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const read = Effect.gen(function* () {
        if (process.platform !== "darwin") return Option.none<string>()
        const handle = yield* spawner.spawn(
          ChildProcess.make(
            "/usr/bin/security",
            ["find-generic-password", "-s", "cursor-access-token", "-w"],
            { stderr: "ignore" },
          ),
        )
        const output = yield* Stream.mkString(Stream.decodeText(handle.stdout))
        const exit = yield* handle.exitCode
        if (exit === 44) return Option.none<string>()
        if (exit !== 0)
          return yield* new ReadError({
            reason: "unreachable",
            detail: "Cursor Keychain item could not be read",
          })
        return Option.some(output)
      }).pipe(
        Effect.scoped,
        Effect.timeout("5 seconds"),
        Effect.mapError(
          () =>
            new ReadError({
              reason: "unreachable",
              detail: "Cursor Keychain item could not be read",
            }),
        ),
      )
      return CursorKeychain.of({ read })
    }),
  )
}

export interface CursorOptions {
  readonly userDir?: string
}

export interface CursorDiscovery {
  readonly source: Extract<Source, { readonly _tag: "cursor" }>
  readonly editor?: CursorCredential
  readonly cli?: CursorCredential
}

/** Platform default for the Cursor `User` directory holding `state.vscdb`. */
export const defaultCursorUserDir = (home: string, platform: string = process.platform): string => {
  switch (platform) {
    case "darwin":
      return `${home}/Library/Application Support/Cursor/User`
    case "win32":
      return `${home}/AppData/Roaming/Cursor/User`
    default:
      return `${home}/.config/Cursor/User`
  }
}

const JwtPayload = Schema.Struct({ sub: Schema.NonEmptyString })

/** Decodes the JWT `sub` locally. Any malformed token is absence, never an error. */
const decodeCursorToken = (token: string): Option.Option<CursorCredential> => {
  const trimmed = token.trim()
  if (trimmed === "") return Option.none()
  const payload = trimmed.split(".")[1]
  if (payload === undefined) return Option.none()
  const text = Base64Url.decodeString(payload)
  if (text._tag === "Failure") return Option.none()
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(JwtPayload))(text.success)
  if (Option.isNone(decoded)) return Option.none()
  return Option.some({ sessionToken: Redacted.make(trimmed), sub: decoded.value.sub })
}

const editorQuery = "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken';"

/**
 * Reads the editor session from `state.vscdb` through a read-only `sqlite3`
 * subprocess. The stored value is a JSON string; anything else skips the leg.
 * Never touches `cursorAuth/refreshToken`.
 */
const readEditorCredential = Effect.fnUntraced(function* (userDir: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        "sqlite3",
        [`file:${userDir}/globalStorage/state.vscdb?mode=ro`, editorQuery],
        { stderr: "ignore" },
      ),
    )
    const output = yield* Stream.mkString(Stream.decodeText(handle.stdout))
    const exit = yield* handle.exitCode
    if (exit !== 0) return Option.none<CursorCredential>()
    const raw = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))(output.trim())
    if (Option.isNone(raw)) return Option.none<CursorCredential>()
    return decodeCursorToken(raw.value)
  }).pipe(Effect.scoped, Effect.timeout("5 seconds"))
})

/**
 * Discovers the editor session first, then the CLI agent token. Either leg
 * may be absent or malformed; both resolve to one account and merge. No
 * expiry is checked locally: an expired token surfaces as a 401 at fetch.
 */
export const discoverCursor = Effect.fnUntraced(function* (options?: CursorOptions) {
  const configError = () =>
    new ReadError({
      reason: "unreachable",
      detail: "Cursor user directory could not be determined",
    })
  const userDir =
    options?.userDir ??
    defaultCursorUserDir(yield* Config.NonEmptyString("HOME").pipe(Effect.mapError(configError)))
  const source = { _tag: "cursor", userDir } as const

  const editorResult = yield* Effect.result(readEditorCredential(userDir))
  const editor =
    editorResult._tag === "Success" ? Option.getOrUndefined(editorResult.success) : undefined

  const keychain = yield* CursorKeychain
  const cliResult = yield* Effect.result(
    keychain.read.pipe(
      Effect.flatMap((raw) =>
        Option.isSome(raw)
          ? Effect.succeed(decodeCursorToken(raw.value))
          : Effect.succeed(Option.none<CursorCredential>()),
      ),
    ),
  )
  const cliOption =
    cliResult._tag === "Success" ? cliResult.success : Option.none<CursorCredential>()
  const cli = Option.getOrUndefined(cliOption)

  if (editor === undefined && cli === undefined) {
    return yield* new ReadError({
      reason: "no-credential",
      detail: "Cursor has no editor session or CLI token",
    })
  }
  return {
    source,
    ...(editor !== undefined && { editor }),
    ...(cli !== undefined && { cli }),
  } satisfies CursorDiscovery
})

/** Identity is the locally decoded JWT `sub`; no network probe. */
export const resolveCursor = (
  credential: CursorCredential,
  source: Extract<Source, { readonly _tag: "cursor" }>,
): Effect.Effect<Account, never> =>
  Effect.succeed({
    id: makeAccountId("cursor", credential.sub),
    sources: [source],
  } satisfies Account)
