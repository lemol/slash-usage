---
title: "Spike: muse quota shape and identity"
tags: [spike, muse]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["Key response shape and identity field", "Token location: auth file versus Keychain"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
---
Record how Muse exposes its subscription quota ([spec §0.1](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Confirm `POST https://api.meta.ai/muse-code/key` with body `{"onboard": false}` and header `x-api-version: 1.0.0` returns `subs_usage.window`, `subs_usage.weekly`, `is_subs_active` and `subs_tier_name`.
- Find the stable user identifier in the response and the token location: `~/.config/muse/auth.json` with `XDG_CONFIG_HOME` / `MUSE_AUTH_PATH` overrides, or the `ai.meta.dev.credentials` Keychain item.
- Record a scrubbed fixture in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed shape, identity field and token location, and a draft Schema decodes the fixture.
