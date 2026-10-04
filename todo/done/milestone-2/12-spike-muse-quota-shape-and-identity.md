---
title: "Spike: muse quota shape and identity"
tags: [spike, muse]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["Key response shape and identity field", "Token location: auth file versus Keychain"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T04:46:01Z
outcome: completed
---
Record how Muse exposes its subscription quota ([spec §0.1](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Confirm `POST https://api.meta.ai/muse-code/key` with body `{"onboard": false}` and header `x-api-version: 1.0.0` returns `subs_usage.window`, `subs_usage.weekly`, `is_subs_active` and `subs_tier_name`.
- Find the stable user identifier in the response and the token location: `~/.config/muse/auth.json` with `XDG_CONFIG_HOME` / `MUSE_AUTH_PATH` overrides, or the `ai.meta.dev.credentials` Keychain item.
- Record a scrubbed fixture in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed shape, identity field and token location, and a draft Schema decodes the fixture.

## Comments

### @lemol at 2026-10-04 04:46 +00:00

Spike recorded 2026-10-04 against a logged-in machine (Muse Code 1.4.2).

Confirmed: POST https://api.meta.ai/muse-code/key with {"onboard": false}, x-api-version 1.0.0 and the login Bearer token returns HTTP 200 with subs_usage.window, subs_usage.weekly, is_subs_active and subs_tier_name. Rolling window is 5h (window_duration_mins 300); resets are epoch seconds. No user_id field exists; identity is user_email.

Token location: <configDir>/auth.json (MUSE_AUTH_PATH, else $XDG_CONFIG_HOME/muse/auth.json, else ~/.config/muse/auth.json, verified in the launcher's read_credential) as providers.meta.access_token with mechanism oauth, or the ai.meta.dev.credentials Keychain item ({secret_schema_version, api_key, access_token} JSON) when the file carries no access_token. The access_token is opaque, not a JWT. No refresh token observed anywhere. No rate-limit headers on the response.

Delivered: src/sources/testing/muse-key.json (scrubbed), draft MuseKeyResponse Schema in src/sources/muse.ts with muse.test.ts, spec §0.1 + §2 identity updated. bun run check passes (226 tests).
