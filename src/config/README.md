# config

The optional config file, decoded with `Schema`: account names, extra sources,
hidden accounts, and `allowKeychain` (read logins behind a Keychain password
dialog). Without it, discovery uses each harness default and its
documented environment overrides.

Imports `domain` only.

- `Config.ts`: `ConfigFile` (accounts by `AccountId`, `allowKeychain`, extra
  `sources` keyed by source tag), `resolveConfig`, `loadConfig` (a missing file is an empty
  config) and `ConfigError`. Default path `$XDG_CONFIG_HOME/slash-usage/config.json`,
  else `~/.config/slash-usage/config.json`.
