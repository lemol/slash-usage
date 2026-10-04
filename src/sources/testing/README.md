# Source fixtures

These Claude fixtures include scrubbed recorded responses from the Anthropic OAuth
endpoints on macOS, with every token, identity, organization, email, and private
field replaced with placeholders.

- `claude-pro.json`: scrubbed recorded response from `GET /api/oauth/usage` on a
  live machine with a Claude Pro subscription (`default_claude_ai`), including
  active `five_hour` and `seven_day` quota windows, null model-specific windows,
  and vendor `seven_day_breakdown` telemetry.
- `claude-profile.json`: scrubbed recorded response from `GET /api/oauth/profile`.
- `claude-enterprise.json`: scrubbed response for an enterprise account with no
  quota windows.
- `claude-max.json`: fixture covering a Max account with normalized, scoped and
  absent windows.
- `claude-credentials.json`: scrubbed credential store representation.
- `claude-changed.json`: malformed usage fixture exercising `shape-changed` error
  handling.
- `muse-key.json`: scrubbed recorded response from `POST /muse-code/key`
  (task 12 spike), with active rolling and weekly subscription windows.
- `cursor-usage-summary.json`: scrubbed recorded response from
  `GET cursor.com/api/usage-summary` (task 13 spike), with an exhausted plan
  pool, disabled on-demand and an empty team block; billing dates shifted.
- `cursor-sand-usage.json`: scrubbed recorded response from
  `POST cursor.com/api/dashboard/get-sand-usage-status` (task 13 spike), with
  the dashboard user id replaced and no reset stamp in the shape.
- `antigravity-usage.json`: scrubbed recorded response from
  `agy -p "/usage" --output-format json` (task 14 spike), with two model
  groups, weekly and 5h buckets, zero turns and zero token counters; the
  shape carries no token, email or id.

All tests run against fake HTTP, Keychain, process, and file system layers; no test
touches live credentials or network endpoints.
