---
title: Codex source
tags: [source, openai]
depends_on: [2]
group: Milestone 1
completed_at: 2026-10-03T14:12:01Z
outcome: completed
---
Read ChatGPT Plus/Pro windows through Codex CLI ([spec §3](../../docs/specs/milestone-1.md#codex)).

## What to build

- Discovery: `<home>/auth.json` (`~/.codex` or `CODEX_HOME`); identity from `tokens.account_id`.
- CLI: `codex app-server` JSON-RPC, `initialize` then `account/rateLimits/read`; an empty answer is retried once.
- The `openai` provider's endpoint fetcher: `GET chatgpt.com/backend-api/wham/usage` with bearer and `ChatGPT-Account-Id`.
- Files fallback: the newest rollout JSONL `token_count` event with `limit_id: "codex"`; `observedAt` is the event's time.
- Windows classified by duration, never by `primary`/`secondary`.

## Done when

Fixture tests cover each of the three paths, a weekly-only primary with a null secondary, and the fall-through order cli → endpoint → files. The app-server test that spawns a process belongs to the slow tier.

## Notes

Codex isn't installed on the person's work machine. Write the tests first against the shapes CodexBar documents, then record real fixtures (scrubbed) on the second machine, which has every harness logged in.

## Comments

### @lemol at 2026-10-03 14:00:39 +00:00

Starting implementation of Codex source and OpenAI provider.
- Discovery: <home>/auth.json (CODEX_HOME or ~/.codex), identity tokens.account_id
- CLI: codex app-server JSON-RPC initialize then account/rateLimits/read with retry on empty
- Endpoint: GET chatgpt.com/backend-api/wham/usage with bearer and ChatGPT-Account-Id
- Files: newest sessions/**/rollout-*.jsonl token_count event with limit_id: "codex"
- Fall-through order: cli -> endpoint -> files
