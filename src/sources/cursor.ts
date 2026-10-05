import {
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  SchemaIssue,
  Stream,
} from "effect"
import { Base64Url } from "effect/encoding"
import { HttpClient, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type Account,
  makeAccountId,
  ReadError,
  type Snapshot,
  type Source,
  usedRatio,
  type Window,
} from "../domain/index.ts"

/**
 * Cursor source: discovery, identity, endpoint fetch and window mapping for
 * `GET https://cursor.com/api/usage-summary`, decoded from the task 13 spike
 * recorded 2026-10-04 against a logged-in machine. The scrubbed response
 * lives in `./testing/cursor-usage-summary.json` (billing dates shifted, no
 * token, email or id in the shape).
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

export const CursorSandUsage = Schema.Struct({
  currentPeriodStart: Schema.optionalKey(Schema.String),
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

        if (exit !== 0) {
          return yield* new ReadError({
            reason: "unreachable",
            detail: "Cursor Keychain item could not be read",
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
 * subprocess. The stored value is a JSON string on newer stores and a raw
 * JWT on older ones; either decodes to a leg, anything else skips it.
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

    return decodeCursorToken(Option.isSome(raw) ? raw.value : output)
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

const resetInstant = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "InvalidValue",
})

const safeFields = new Set([
  "billingCycleStart",
  "billingCycleEnd",
  "membershipType",
  "limitType",
  "isUnlimited",
  "autoModelSelectedDisplayMessage",
  "namedModelSelectedDisplayMessage",
  "individualUsage",
  "teamUsage",
  "plan",
  "onDemand",
  "overall",
  "pooled",
  "enabled",
  "used",
  "limit",
  "remaining",
  "breakdown",
  "included",
  "bonus",
  "total",
  "autoPercentUsed",
  "apiPercentUsed",
  "totalPercentUsed",
  "currentPeriodStart",
  "usagePercent",
  "nextResetTimestampUtc",
  "hasAvailableUsage",
  "hasNonZeroIncludedLimit",
  "upgradeRecommendation",
  "upgradeRecommendations",
  "onDemandSettings",
  "grokPlanLabel",
  "cursorPlanName",
  "billingBrand",
  "visible",
  "eligible",
  "dashboardUrl",
  "cta",
  "label",
  "url",
  "supportingText",
  "kind",
])

/** Include decode locations and issue kinds, never rejected values or the session token. */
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

/** The cookie user id is the JWT `sub` after its last `|`, else the whole `sub`. */
const cookieUserId = (sub: string): string => {
  const index = sub.lastIndexOf("|")

  return index === -1 ? sub : sub.slice(index + 1)
}

const cookieFor = (credential: CursorCredential): string =>
  `WorkosCursorSessionToken=${cookieUserId(credential.sub)}%3A%3A${Redacted.value(credential.sessionToken)}`

const getSummary = (
  client: HttpClient.HttpClient,
  credential: CursorCredential,
): Effect.Effect<CursorUsageSummary, ReadError> =>
  Effect.gen(function* () {
    const request = HttpClientRequest.get("https://cursor.com/api/usage-summary").pipe(
      HttpClientRequest.setHeader("Cookie", cookieFor(credential)),
      HttpClientRequest.setHeader("Origin", "https://cursor.com"),
      HttpClientRequest.acceptJson,
    )

    const response = yield* client.execute(request).pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "unreachable",
            detail: "Cursor usage-summary request failed",
          }),
      ),
    )

    if (response.status === 429) {
      const raw = response.headers["retry-after"]?.trim()
      const now = yield* DateTime.now
      const delay =
        raw === undefined
          ? Option.none<Duration.Duration>()
          : Option.match(seconds(raw), {
              onSome: (value) => Option.some(Duration.seconds(value)),
              onNone: () =>
                Option.map(Option.flatMap(httpDate(raw), instant), (at) =>
                  Duration.millis(
                    Math.max(0, DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now)),
                  ),
                ),
            })

      return yield* new ReadError({
        reason: "rate-limited",
        detail: "Cursor usage-summary returned HTTP 429",
        ...(Option.isSome(delay) && { retryAfter: delay.value }),
      })
    }

    if (response.status === 401) {
      return yield* new ReadError({
        reason: "auth-expired",
        detail: "Cursor usage-summary rejected the token",
      })
    }

    if (response.status === 403) {
      return yield* new ReadError({
        reason: "unsupported-plan",
        detail: "Cursor usage-summary access is forbidden",
      })
    }

    if (response.status < 200 || response.status >= 300) {
      return yield* new ReadError({
        reason: "unreachable",
        detail: `Cursor usage-summary returned HTTP ${response.status}`,
      })
    }

    const json = yield* response.json.pipe(
      Effect.mapError(
        () =>
          new ReadError({
            reason: "shape-changed",
            detail: "Cursor usage-summary did not return readable JSON",
          }),
      ),
    )

    return yield* Schema.decodeUnknownEffect(CursorUsageSummary)(json).pipe(
      Effect.mapError((error) => shapeError("Cursor usage summary", error)),
    )
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.catchTag("TimeoutError", () =>
      Effect.fail(
        new ReadError({ reason: "unreachable", detail: "Cursor usage-summary request timed out" }),
      ),
    ),
  )

/** The Grok Bot lane is best effort: any failure is absence, never a read failure. */
const getSand = (
  client: HttpClient.HttpClient,
  credential: CursorCredential,
): Effect.Effect<Option.Option<Window>, never> =>
  Effect.gen(function* () {
    const base = HttpClientRequest.post(
      "https://cursor.com/api/dashboard/get-sand-usage-status",
    ).pipe(
      HttpClientRequest.setHeader("Cookie", cookieFor(credential)),
      HttpClientRequest.setHeader("Origin", "https://cursor.com"),
      HttpClientRequest.acceptJson,
    )

    const request = yield* HttpClientRequest.bodyJson(base, {})
    const response = yield* client.execute(request)

    if (response.status < 200 || response.status >= 300) return Option.none<Window>()

    const body = yield* Schema.decodeUnknownEffect(CursorSandUsage)(yield* response.json)

    if (typeof body.usagePercent !== "number") return Option.none<Window>()

    const reset = resetInstant(body.nextResetTimestampUtc)

    return Option.some({
      span: "week",
      scope: "grok-bot",
      usedRatio: usedRatio(body.usagePercent, "percent"),
      ...(Option.isSome(reset) && { resetsAt: reset.value }),
    } satisfies Window)
  }).pipe(
    Effect.timeout("15 seconds"),
    Effect.catch(() => Effect.succeed(Option.none<Window>())),
  )

const readWith = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  source: Extract<Source, { readonly _tag: "cursor" }>,
  credential: CursorCredential,
) {
  const body = yield* getSummary(client, credential)
  const resetsAt = Option.getOrUndefined(resetInstant(body.billingCycleEnd))
  const windows: Window[] = []

  const month = (scope: string | undefined, ratio: number) => {
    windows.push({
      span: "month",
      ...(scope !== undefined && { scope }),
      usedRatio: ratio,
      ...(resetsAt !== undefined && { resetsAt }),
    })
  }

  const plan = body.individualUsage?.plan

  if (plan?.autoPercentUsed !== undefined) {
    month("cursor-models", usedRatio(plan.autoPercentUsed, "percent"))
  }

  if (plan?.apiPercentUsed !== undefined) {
    month("other-models", usedRatio(plan.apiPercentUsed, "percent"))
  }

  if (plan?.autoPercentUsed === undefined && plan?.apiPercentUsed === undefined) {
    if (plan?.totalPercentUsed !== undefined) {
      month(undefined, usedRatio(plan.totalPercentUsed, "percent"))
    } else if (
      typeof plan?.used === "number" &&
      typeof plan?.limit === "number" &&
      plan.limit > 0
    ) {
      month(undefined, usedRatio(plan.used / plan.limit, "fraction"))
    }
  }

  const onDemand = body.individualUsage?.onDemand

  if (
    typeof onDemand?.used === "number" &&
    typeof onDemand?.limit === "number" &&
    onDemand.limit > 0
  ) {
    month("on-demand", usedRatio(onDemand.used / onDemand.limit, "fraction"))
  }

  const grok = yield* getSand(client, credential)

  if (Option.isSome(grok)) windows.push(grok.value)

  if (windows.length === 0) {
    return yield* new ReadError({
      reason: "unsupported-plan",
      detail: "Cursor usage reported no quota windows",
    })
  }

  const base = yield* resolveCursor(credential, source)

  return {
    _tag: "Snapshot",
    account: {
      ...base,
      ...(body.membershipType !== undefined && { plan: body.membershipType }),
    },
    windows,
    observedAt: yield* DateTime.now,
    via: "endpoint",
    stale: false,
  } satisfies Snapshot
})

/** Reads monthly pools given an already-discovered Cursor login. */
export const readCursorWith = Effect.fnUntraced(function* (discovery: CursorDiscovery) {
  const client = yield* HttpClient.HttpClient
  const candidates: CursorCredential[] = []

  if (discovery.editor !== undefined) candidates.push(discovery.editor)

  if (discovery.cli !== undefined) candidates.push(discovery.cli)

  let pending: ReadError | undefined

  for (const credential of candidates) {
    const outcome = yield* Effect.result(readWith(client, discovery.source, credential))

    if (outcome._tag === "Success") return outcome.success

    const last = candidates[candidates.length - 1]

    if (outcome.failure.reason === "auth-expired" && credential !== last) {
      pending = outcome.failure
      continue
    }

    return yield* outcome.failure
  }

  return yield* (
    pending ??
      new ReadError({
        reason: "no-credential",
        detail: "Cursor has no editor session or CLI token",
      })
  )
})

/**
 * Reads monthly pools for one logged-in Cursor account. The editor session is
 * tried first; only an expired token (`auth-expired`) falls through to the CLI
 * token, whose identity then defines the account. Cursor bills monthly, so
 * each pool is a `month` window resetting at the billing-cycle end; the Grok
 * Bot weekly lane never fails the monthly bars.
 */
export const readCursor = Effect.fnUntraced(function* (options?: CursorOptions) {
  const discovery = yield* discoverCursor(options)

  return yield* readCursorWith(discovery)
})
