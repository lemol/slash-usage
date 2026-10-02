---
title: Claude Code source
tags: [source, anthropic]
depends_on: [2]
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
