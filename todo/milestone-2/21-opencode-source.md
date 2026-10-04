---
title: OpenCode source
tags: [source, opencode]
depends_on: [15, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["Endpoint quirks pending fixtures"], "rationale": "New Go quota reader plus provider-login routing; read-only with Schema decode at the edge.", "rubricVersion": 1}'
---
Read the OpenCode Go quota and route OpenCode provider logins ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 15).

## What to build

- Go: discovery from `OPENCODE_GO_API_KEY` then the auth file; `GET https://opencode.ai/zen/go/v1/usage` with the Bearer key. Percent yields `usedRatio`; `403 EntitlementError` maps to `Unknown{unsupported-plan}`.
- Provider logins: read the store like pi, route `anthropic` and `openai-codex` entries through the existing endpoint fetchers, list the rest as unsupported. No local request-count estimation.
- Tests behind fake HTTP and file-system layers using the spike fixtures; no test touches the network.

## Done when

A Go subscription reads its three dollar windows, a shared Anthropic login merges with its pi row, and `bun run check` passes.
