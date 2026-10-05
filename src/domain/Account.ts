import { Schema } from "effect"

/** Who owns a quota. */
export const Provider = Schema.Literals([
  "anthropic",
  "openai",
  "opencode",
  "google-antigravity",
  "cursor",
  "muse",
])
export type Provider = typeof Provider.Type

/** `<provider>:<stable id>`: the Claude organisation id, the ChatGPT `account_id`. */
export const AccountId = Schema.TemplateLiteral([Provider, ":", Schema.NonEmptyString])
export type AccountId = typeof AccountId.Type

export const makeAccountId = (provider: Provider, id: string): AccountId => `${provider}:${id}`

export const providerOf = (id: AccountId): Provider => id.slice(0, id.indexOf(":")) as Provider

/** One place a credential or a signal lives. */
export const Source = Schema.Union([
  Schema.TaggedStruct("claude-code", { configDir: Schema.String }),
  Schema.TaggedStruct("codex", { home: Schema.String }),
  Schema.TaggedStruct("pi", { agentDir: Schema.String }),
  Schema.TaggedStruct("muse", { configDir: Schema.String }),
  Schema.TaggedStruct("cursor", { userDir: Schema.String }),
  Schema.TaggedStruct("antigravity", { geminiDir: Schema.String }),
  Schema.TaggedStruct("opencode", { dataDir: Schema.String }),
]).pipe(Schema.toTaggedUnion("_tag"))
export type Source = typeof Source.Type

export const sourceKey = (source: Source): string => {
  switch (source._tag) {
    case "claude-code":
      return `claude-code:${source.configDir}`
    case "codex":
      return `codex:${source.home}`
    case "pi":
      return `pi:${source.agentDir}`
    case "muse":
      return `muse:${source.configDir}`
    case "cursor":
      return `cursor:${source.userDir}`
    case "antigravity":
      return `antigravity:${source.geminiDir}`
    case "opencode":
      return `opencode:${source.dataDir}`
  }
}

/** One quota pool at a provider, with every source that saw it. */
export const Account = Schema.Struct({
  id: AccountId,
  name: Schema.optionalKey(Schema.String),
  plan: Schema.optionalKey(Schema.String),
  sources: Schema.Array(Source),
})
export type Account = typeof Account.Type

/** A source's credential, resolved to the account it belongs to. Never the secret itself. */
export interface Sighting {
  readonly id: AccountId
  readonly source: Source
  readonly plan?: string
  readonly name?: string
}

/**
 * Credentials that resolve to the same `AccountId` become one account listing
 * each source once. Accounts keep the order they were first seen in; the plan
 * and name are the first known.
 */
export const mergeAccounts = (sightings: ReadonlyArray<Sighting>): Account[] => {
  const merged = new Map<AccountId, { account: Account; keys: Set<string> }>()

  for (const { id, source, plan, name } of sightings) {
    const entry = merged.get(id) ?? { account: { id, sources: [] }, keys: new Set<string>() }
    const { account, keys } = entry
    const key = sourceKey(source)

    entry.account = {
      ...account,
      ...(account.name === undefined && name !== undefined && { name }),
      ...(account.plan === undefined && plan !== undefined && { plan }),
      sources: keys.has(key) ? account.sources : [...account.sources, source],
    }
    keys.add(key)
    merged.set(id, entry)
  }

  return [...merged.values()].map(({ account }) => account)
}
