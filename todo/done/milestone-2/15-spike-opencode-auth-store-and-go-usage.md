---
title: "Spike: opencode auth store and Go usage"
tags: [spike, opencode]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["OpenCode auth file path", "Go usage response shape", "Provider login key map"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
group: Milestone 2
completed_at: 2026-10-04T05:21:35Z
outcome: completed
---
Record where OpenCode keeps its auth and what the Go usage endpoint returns ([spec §0.4](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Find the OpenCode authentication file; map the provider-login keys in the store onto the existing providers.
- Confirm `GET https://opencode.ai/zen/go/v1/usage` returns the three dollar windows and find the stable user identifier.
- Record scrubbed fixtures (usage response, store sample) in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed auth path, usage shape and key map, and a draft Schema decodes the fixtures.

## Comments

### @lemol at 2026-10-04 05:21:35 +00:00

Spike recorded. Store: <dataDir>/auth.json ($XDG_DATA_HOME/opencode else ~/.local/share/opencode); XDG_DATA_HOME and OPENCODE_AUTH_CONTENT overrides confirmed live; OPENCODE_GO_API_KEY is slash-usage-only (absent from binary). Usage endpoint returns percent-only rolling/weekly/monthly windows, no identity/plan/dollars; both opencode and opencode-go keys read the identical pool so Go identity falls back to store location. Key map: openai (ChatGPT OAuth, metadata.accountID), anthropic oauth if present (normally API key), rest unsupported. Spec corrections: store key is openai not openai-codex; dollar derivation dropped (endpoint carries no amounts); 401 AuthError observed, 403 EntitlementError unprobed. Fixtures opencode-go-usage.json + opencode-auth.json, draft OpenCodeGoUsage + OpenCodeAuthStore Schemas, decode tests. bun run check:all green.
