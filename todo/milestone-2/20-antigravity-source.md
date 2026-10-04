---
title: Antigravity source
tags: [source, antigravity]
depends_on: [14, 16]
triage: '{"complexity": "moderate", "risk": "medium", "workDomains": ["backend"], "areas": ["src/sources"], "uncertainty": ["CLI output quirks pending fixtures"], "rationale": "New CLI-first reader with an endpoint fallback; read-only with Schema decode at the edge.", "rubricVersion": 1}'
---
Read Antigravity quota through the agy CLI with the endpoint fallback ([spec §2](../../docs/specs/milestone-2.md#2-sources), spike 14).

## What to build

- CLI first: spawn `agy -p "/usage" --output-format json`, decode buckets, invert `remaining_fraction` to `usedRatio` at the edge, scope per bucket or model group.
- Fallback: Cloud Code Assist `retrieveUserQuota` with the Gemini CLI login when agy is not signed in; best effort.
- Tests behind fake process, HTTP and file-system layers using the spike fixture; the real-process spawn test joins the slow tier.

## Done when

A signed-in machine reads per-bucket windows from the CLI, the fallback covers an unsigned agy, and `bun run check:all` passes.
