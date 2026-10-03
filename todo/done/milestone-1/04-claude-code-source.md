---
title: Claude Code source
tags: [source, anthropic]
depends_on: [2]
group: Milestone 1
completed_at: 2026-10-03T05:55:59Z
outcome: completed
---
Read Claude Pro/Max windows through Claude Code's stored login ([spec §3](../../docs/specs/milestone-1.md#claude-code)).

## What to build

- Discovery: Keychain item `Claude Code-credentials`, then `<configDir>/.credentials.json` (`~/.claude` or `CLAUDE_CONFIG_DIR`); read `claudeAiOauth.{accessToken, expiresAt, subscriptionType, rateLimitTier, scopes}`, never the refresh token.
- Identity from `GET /api/oauth/profile`.
- The `anthropic` provider's endpoint fetcher: `GET /api/oauth/usage` (`anthropic-beta: oauth-2025-04-20`), decoding `five_hour` and every `seven_day*` window; utilisation arrives as 0–100.
- `Unknown` mapping: expired token → `auth-expired`; missing `user:profile` scope or a response without windows → `unsupported-plan`; 429 → `rate-limited`; decode failure → `shape-changed`.

## Done when

Fixture tests (scrubbed responses, fake HTTP and Keychain layers) cover a Max account, an enterprise account with no windows, an expired token and a changed shape.

## Notes

Two machines to verify on. The person's work machine has an `enterprise` account (`default_claude_max_5x`), reported to get no windows from this endpoint: it checks the `unsupported-plan` path, and the passive path (task 7) covers it. A second machine with a non-enterprise subscription checks the endpoint path for real; record the fixtures there (scrubbed).

## Comments

### @lemol at 2026-10-03 06:07:08 +00:00

Addressed code review findings (F1, F2, F3):
- F1: Updated `src/sources/README.md` to document recorded live Pro usage/profile fixtures vs synthetic fixtures, qualified window decoding with `except *_breakdown telemetry`, and narrowed `Retry-After` specification to numeric or IMF-fixdate.
- F2: Extended Max account test to `test.each` over both `default_claude_max_5x` and `default_claude_max_20x` tiers.
- F3: Normalized known Max rate limit tiers (`default_claude_max_5x` -> `max_5x`, `default_claude_max_20x` -> `max_20x`) when `subscriptionType` is null or absent, preserving enterprise-over-tier precedence. Added tests covering subscription and tier plan resolution and tier-only login normalization.

### @lemol at 2026-10-03 05:55:55 +00:00

Verified Claude Code live on the second machine with a real Pro account (`default_claude_ai`). The live Anthropic `/api/oauth/usage` endpoint returned active `five_hour` and `seven_day` windows along with a `seven_day_breakdown` breakdown table. Updated `anthropic.ts` to ignore breakdown telemetry rather than attempting to decode it as a quota window, preventing `shape-changed` decode failures. Recorded scrubbed responses in `src/sources/testing/claude-pro.json` and updated `claude-profile.json` and fixture docs. Added unit tests for breakdown handling and Pro fixture reads.

### @codex at 2026-10-03 05:21:11 +00:00

User requested closing task 04 and committing the implementation after reviewing the validation results and synthetic-fixture limitation. Closing with that limitation explicitly accepted: scrubbed recorded fixtures and live verification remain unperformed. Existing validation passed both gates (92 unit tests and 2 slow tests).

### @codex at 2026-10-03 04:16:56 +00:00

Implemented the approved plan with synthetic fixtures: read-only Claude Code Keychain/file discovery; redacted OAuth credentials without refresh-token decoding; profile organization identity with reuse per credential object; shared Anthropic usage fetcher; percentage normalization and all seven_day_* windows; typed expiry, unsupported-plan, rate-limit, decode and transport failures; safe diagnostics and Retry-After handling. Runtime code remains within sources -> domain boundaries. No real credential stores or live endpoints were accessed.

Validation: bun run check passed (92 unit tests); bun run check:all passed (92 unit tests and 2 slow tests). Added 41 source tests using fake HTTP, Keychain, process and file-system layers. Reviewed all new source files and the tracked diff for scope, credential handling and acceptance coverage; git diff --check passed.

Task remains open as approved: fixtures are explicitly synthetic, not recorded responses. Scrubbed recorded responses from the enterprise and non-enterprise machines are still required to satisfy the recorded-fixture acceptance condition. Live verification was not authorized or run. Persistent identity/cache orchestration and CLI integration remain with the later milestone tasks.
