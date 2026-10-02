---
title: pi source
tags: [source]
depends_on: [4, 5]
---
pi holds logins to other providers' subscriptions; read them as those providers' accounts ([spec §3](../../docs/specs/milestone-1.md#pi)).

## What to build

- Discovery: `<agentDir>/auth.json` (`~/.pi/agent` or `PI_CODING_AGENT_DIR`). `anthropic` → a Claude credential; `openai-codex` → a ChatGPT credential whose `accountId` is both identity and `ChatGPT-Account-Id`.
- Fetch through the `anthropic` and `openai` endpoint fetchers; tokens used read-only (pi refreshes under its own lock).
- Unsupported keys (`github-copilot`, `google-*`, …) are reported by `--sources` and otherwise ignored.

## Done when

A fixture test shows a pi `openai-codex` login and a `~/.codex` login with the same account id read as one account with both sources.
