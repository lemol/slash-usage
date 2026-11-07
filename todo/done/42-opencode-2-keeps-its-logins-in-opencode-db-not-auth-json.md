---
title: OpenCode 2 keeps its logins in opencode.db, not auth.json
tags: [bug]
completed_at: 2026-11-07T01:18:10Z
outcome: completed
---
OpenCode v2 (seen on v2.2.6) no longer writes `<dataDir>/auth.json`. A login made
with `opencode auth login` is a row in the `credential` table of
`<dataDir>/opencode.db`:

```sql
CREATE TABLE credential (
  id text PRIMARY KEY, integration_id text, label text NOT NULL,
  value text NOT NULL, connector_id text, method_id text, active integer,
  time_created integer NOT NULL, time_updated integer NOT NULL
);
```

An OpenCode Go login is `integration_id = 'opencode-go'`, `active = 1`, and
`value = {"type":"key","key":"<secret>"}` (note `"key"`, not the `auth.json`
`"api"` tag). `discoverOpenCode` only reads `auth.json`, so on such a machine
`--sources` reports `no-credential: OpenCode auth.json is absent` while the
user is logged in.

## Done when

- When `auth.json` is absent and `OPENCODE_AUTH_CONTENT` is unset, discovery
  reads active `credential` rows through a read-only `sqlite3` subprocess
  (`file:…?mode=ro`, as Cursor does), newest first per integration.
- `opencode-go`, then `opencode`, yields the Go key; `OPENCODE_GO_API_KEY`
  still wins. Other active integrations are reported in `unsupported`: their
  v2 value shapes are unrecorded, so they are not routed yet.
- `auth.json` stays the first choice for older OpenCode versions.
- No database, or no `sqlite3`, is `no-credential`, not a failure.
- A scrubbed fixture of the row shape lives in `src/sources/testing/`.
- `src/sources/README.md` documents the new lookup.

Out of scope: the `account`/`control_account` tables (opencode.ai console
logins with refresh tokens); slash-usage never refreshes tokens.

## Comments

### @lemol at 2026-11-07 01:18:10 +00:00

Done. `discoverOpenCode` falls back to `opencode.db` when `auth.json` is absent: `sqlite3 -json file:<dataDir>/opencode.db?mode=ro` over active `credential` rows, newest first. Only `opencode-go`/`opencode` values are kept; other integrations go to `unsupported`. `OpenCodeGoApiKeyEntry` accepts the v2 `"key"` tag. The credential cache in `usage/Credentials.ts` now tracks `opencode.db` and `opencode.db-wal` next to `auth.json`. Verified live on OpenCode v2.2.6: `--sources` shows the opencode account ok, and the Go windows read through the endpoint.
