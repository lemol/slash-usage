# @lemol/slash-usage/domain

The model from the [architecture](../../docs/architecture.md#domain-model):
providers, accounts, sources, windows, snapshots and readings, with window
classification and account merge. Pure: it imports only `effect`, and time
arrives as an argument.

- `Account.ts`: `Provider`, `AccountId`, `Source`, `Account`, and
  `mergeAccounts`, which folds credentials on the same account into one.
- `Window.ts`: `Span`, `Window`, `classifySpan` (a reported duration to
  `5h`, `week`, `month` or the duration itself) and `usedRatio` (percent or
  fraction to 0..1).
- `Reading.ts`: `Snapshot`, `Unknown` and `Reading`. Use
  `Schema.toCodecJson(Reading)` to write one as JSON.
  `ReadError{reason, detail, retryAfter?}` is how a fetch fails; the cache
  turns it into a stale snapshot (carrying the failure's `reason` and
  `detail` as `failure`) or an `Unknown`, and a `rate-limited` one
  into a back-off.
