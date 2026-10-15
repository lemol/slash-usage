import { DateTime, Duration, Schema } from "effect"
import { providerOf, Reading, type Source } from "../domain/index.ts"
import { fallbackAccountId, type SourceDiagnosis } from "../usage/index.ts"

type ReadingValue = typeof Reading.Type

/** A duration in coarse clock units: `45s`, `5m`, `2h 5m`, `7d`. */
export const formatDuration = (millis: number): string => {
  const totalSeconds = Math.max(0, Math.floor(millis / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (days > 0) return hours % 24 > 0 ? `${days}d ${hours % 24}h` : `${days}d`

  if (hours > 0) return minutes % 60 > 0 ? `${hours}h ${minutes % 60}m` : `${hours}h`

  if (minutes > 0) return `${minutes}m`

  return `${totalSeconds}s`
}

const formatPercent = (usedRatio: number): string => `${Math.round(usedRatio * 1000) / 10}%`

const formatSpan = (span: string | Duration.Duration): string =>
  typeof span === "string" ? span : formatDuration(Duration.toMillis(span))

export const locationOf = (source: Source): string => {
  switch (source._tag) {
    case "claude-code":
      return source.configDir
    case "codex":
      return source.home
    case "pi":
      return source.agentDir
    case "muse":
      return source.configDir
    case "cursor":
      return source.userDir
    case "antigravity":
      return source.geminiDir
    case "opencode":
      return source.dataDir
  }
}

const accountOf = (reading: ReadingValue): string => reading.account.name ?? reading.account.id

const table = (
  header: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string => {
  const widths = header.map((cell, index) =>
    Math.max(cell.length, ...rows.map((row) => row[index]?.length ?? 0)),
  )

  const line = (cells: ReadonlyArray<string>) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? cell.length))
      .join("  ")
      .trimEnd()

  return [line(header), ...rows.map(line)].join("\n")
}

/**
 * `slash-usage [account]`: one row per window, in discovery order. An
 * `Unknown` row shows its reason where the window would be; a stale row marks
 * its `via` with the failure's reason and keeps the snapshot's age. A window
 * past its reset shows `-` for used and `reset` for resets-in: its usage is
 * unknown once `resetsAt` is reached, not the snapshot's old value. `--json`
 * keeps the snapshot as observed.
 */
export const formatTable = (readings: ReadonlyArray<ReadingValue>, now: DateTime.Utc): string => {
  if (readings.length === 0) return "No accounts found."

  const rows: string[][] = []

  for (const reading of readings) {
    const account = accountOf(reading)
    const plan = reading.account.plan ?? "-"

    if (reading._tag === "Unknown") {
      rows.push([account, plan, `unknown: ${reading.reason}`, "-", "-", "-", "-"])
      continue
    }

    const age = formatDuration(
      DateTime.toEpochMillis(now) - DateTime.toEpochMillis(reading.observedAt),
    )

    const via = !reading.stale
      ? reading.via
      : reading.failure === undefined
        ? `${reading.via} (stale)`
        : `${reading.via} (stale: ${reading.failure.reason})`

    for (const window of reading.windows) {
      const span =
        window.scope === undefined
          ? formatSpan(window.span)
          : `${formatSpan(window.span)} (${window.scope})`

      const expired =
        window.resetsAt !== undefined &&
        DateTime.toEpochMillis(window.resetsAt) <= DateTime.toEpochMillis(now)

      const used = expired ? "-" : formatPercent(window.usedRatio)

      const resets =
        window.resetsAt === undefined
          ? "-"
          : expired
            ? "reset"
            : formatDuration(DateTime.toEpochMillis(window.resetsAt) - DateTime.toEpochMillis(now))

      rows.push([account, plan, span, used, resets, via, age])
    }
  }

  return table(["account", "plan", "window", "used", "resets-in", "via", "age"], rows)
}

/** `slash-usage --sources`: one row per source location, what it found and why not. */
export const formatSources = (diagnoses: ReadonlyArray<SourceDiagnosis>): string => {
  const rows = diagnoses.map((diagnosis) => {
    const parts: string[] = []
    // A fallback account is the login that would not resolve, not a resolved
    // login: only `ok` when at least one account really resolved here. A
    // login awaiting Keychain approval has its account but no token yet.
    const resolved =
      diagnosis.accounts.some(
        (account) => account.id !== fallbackAccountId(providerOf(account.id), diagnosis.source),
      ) && !diagnosis.failures.some((failure) => failure.reason === "needs-approval")

    if (resolved) parts.push("ok")

    for (const failure of diagnosis.failures) parts.push(`${failure.reason}: ${failure.detail}`)

    if (diagnosis.unsupported.length > 0) {
      parts.push(`unsupported: ${diagnosis.unsupported.join(", ")}`)
    }

    if (parts.length === 0) parts.push("no supported login")

    return [
      diagnosis.source._tag,
      locationOf(diagnosis.source),
      diagnosis.accounts.length > 0
        ? diagnosis.accounts.map((account) => account.name ?? account.id).join(", ")
        : "-",
      parts.join("; "),
    ]
  })

  return table(["source", "location", "account", "status"], rows)
}

/** Shown under a report whose rows include a login awaiting Keychain approval. */
export const approvalHint =
  'Some logins are in the macOS Keychain. Run again with --allow-keychain to read them; macOS asks for your login password, and "Always Allow" stops it asking again.'

const ReadingsJson = Schema.toCodecJson(Schema.Array(Reading))

/** `--json`: the readings as `Reading[]`. */
export const readingsJson = (readings: ReadonlyArray<ReadingValue>): string =>
  JSON.stringify(Schema.encodeSync(ReadingsJson)([...readings]), null, 2)
