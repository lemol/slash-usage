---
title: "Spike: opencode auth store and Go usage"
tags: [spike, opencode]
triage: '{"complexity": "simple", "risk": "low", "workDomains": ["research"], "areas": ["docs/specs", "src/sources/testing"], "uncertainty": ["OpenCode auth file path", "Go usage response shape", "Provider login key map"], "rationale": "Local read-only probes with a clear approach; findings recorded as scrubbed fixtures.", "rubricVersion": 1}'
---
Record where OpenCode keeps its auth and what the Go usage endpoint returns ([spec §0.4](../../docs/specs/milestone-2.md#0-spikes)).

## What to build

- Find the OpenCode authentication file; map the provider-login keys in the store onto the existing providers.
- Confirm `GET https://opencode.ai/zen/go/v1/usage` returns the three dollar windows and find the stable user identifier.
- Record scrubbed fixtures (usage response, store sample) in `src/sources/testing/` with every token, email and id replaced.

## Done when

The spec spike section names the confirmed auth path, usage shape and key map, and a draft Schema decodes the fixtures.
