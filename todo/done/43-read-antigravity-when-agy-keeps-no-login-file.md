---
title: Read Antigravity when agy keeps no login file
completed_at: 2026-11-07T03:41:17Z
outcome: completed
---
agy 1.5.2 no longer writes `~/.gemini/antigravity-cli/antigravity-oauth-token` (nor `oauth_creds.json`), so `discoverAntigravity` fails with `no-credential` and `agy -p /usage` never runs, although the CLI answers `status: SUCCESS` with the quota groups.

- When neither credential file holds an identity but `<geminiDir>/antigravity-cli` exists, discover anyway with no `sub` and run the CLI.
- Identity falls back to the gemini directory: `google-antigravity:<geminiDir>`, as OpenCode names its account by data directory.
- Record an agy 1.5.2 `/usage` response as a fixture. A bucket marked `disabled: true` (it carries `remaining_fraction: 1`) is skipped, not reported as a 0%-used window.

## Comments

### @lemol at 2026-11-07 03:41:17 +00:00

Discovery now succeeds without a credential file when `<geminiDir>/antigravity-cli` exists; the account is `google-antigravity:<geminiDir>` and the CLI is read. Buckets with `disabled: true` are skipped (agy 1.5.2 sends them with `remaining_fraction: 1`). Fixture `antigravity-usage-1.5.2.json` recorded 2026-11-06; verified live: four windows via cli, `--sources` reports ok.
