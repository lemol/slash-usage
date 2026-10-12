---
title: "Muse reports no quota windows: the key endpoint no longer returns subs_usage"
tags: [bug]
completed_at: 2026-10-12T01:05:07Z
outcome: completed
---
## Symptom

`slash-usage --refresh --allow-keychain` (2026-10-11) shows Muse as one row
with no windows:

```
muse:muse:/Users/lemol/.config/muse  -  unknown: unsupported-plan  -  -  -  -
```

`--json` gives the detail: `unsupported-plan: Muse reported no quota windows`.

## Verified cause

Discovery works. `auth.json` holds an `oauth` login with
`storage` set and no `access_token`, so the token comes from Keychain item
`ai.meta.dev.credentials`. `POST https://api.meta.ai/muse-code/key` answers
HTTP 200 with `is_subs_active: true`, `user_email`, and
`subs_tier_name: "Muse Code Everyday Usage"`. **The response has no
`subs_usage` key at all.** Every other field matches the spike fixture
`src/sources/testing/muse-key.json`, so the parser is fine. The quota data
is simply not in that response any more, at least for this tier.
`Muse.read` (`src/sources/muse.ts`) finds zero windows and fails with
`unsupported-plan`.

## Work

1. Spike: find where Muse exposes usage now. Try a different request body
   or `x-api-version` on `/muse-code/key`, look for a separate usage
   endpoint, and check what the Muse CLI/TUI calls when it shows usage.
   Also check whether this tier (`Muse Code Everyday Usage`) has quota
   windows at all. Record a scrubbed response as a fixture.
2. Map the windows from the new source. Missing is not zero: if the tier
   really has no windows, the row should say so rather than raise a
   misleading `unsupported-plan` for an active subscription. Decide which
   reason fits.
3. Update `src/sources/README.md` (Muse paragraph) and the tests.

## Also noticed

The Unknown row's account id is `muse:muse:/Users/lemol/.config/muse`.
`muse` appears twice, and the email from the key response is lost.
`src/usage/Credentials.ts` (around line 660) uses `museAuthEmail` only for
`needs-approval`. A failure from `providers.muse.read` falls back to a
source-derived id instead of the auth file's `user_email`. The account
should keep its `muse:<email>` id whatever the failure.

## Comments

### @lemol at 2026-10-12 01:03:53 +00:00

Verified after the weekly reset: `slash-usage --refresh --allow-keychain` reads `muse:<email>` fresh again (plan "Muse Code Everyday Usage", 5h 57%, week 19% resetting in 6d 22h, via endpoint). `subs_usage` is back, so the key endpoint omits it while the weekly quota is spent and the window has not reset yet. The spec now states this.

### @lemol at 2026-10-11 22:07:43 +00:00

Muse's own TUI agrees (2026-10-11): `/usage` in a fresh session (0 turns) shows "Subscription · Muse Code Everyday Usage — Currently unavailable". With no model call yet, its only input is the key response, so Muse's client also gets no `subs_usage`. The server is withholding it for every client; slash-usage isn't parsing it wrong. Still unconfirmed whether a spent quota causes the omission or a server-side outage does; re-check after 2026-10-12T00:00Z.

### @lemol at 2026-10-11 21:43:07 +00:00

Spike findings (2026-10-11):

- Muse 1.4.4 (`~/.local/bin/muse-bin-1.4.4-R5419.1`, installed 2026-10-08) still sends `POST /muse-code/key` with `x-api-version: 1.0.0`. Its `MintedKey` struct types `subs_usage` as optional, so the request didn't change.
- The client's only other source of usage is a `SubscriptionUsageEvent` (`subscription`) on model SSE streams, held in memory and exposed through its JSON-RPC `usage/read` / `usage/changed`. Nothing is saved under `~/.local/share/muse`. slash-usage cannot read it without a model call.
- Likely trigger: on 2026-10-09 the same tier returned windows (week 98%, reset 2026-10-12T00:00Z). Today's session log records a `quota_hit` at 21:24Z, and the key call at ~21:35Z had no `subs_usage`. The server seems to omit it once the quota is spent. **To verify:** probe again after 2026-10-12T00:00Z and expect `subs_usage` back.
- The doubled `muse:muse:<dir>` id is the intended fallback format (`provider:sourceTag:dir`). The defect was that a failed key read did not fall back to the auth file's email, so the cached `muse:<email>` snapshot was never found.

Fix (uncommitted): `src/usage/Credentials.ts` resolves a failed Muse read to `muse:<auth user_email>`, the same as needs-approval. The cache then serves the last snapshot as stale. Two tests are in `src/usage/Usage.test.ts`, and `docs/specs/milestone-2.md` is updated. `check` and `check:all` pass. The live CLI shows 5h 6% and week 98% as `endpoint (stale)`, age 2d 6h.

Left: verify after the reset; decide whether a spent quota deserves more than stale windows plus `unsupported-plan` (for example, inferring 100% from `quota_hit`; not done, it would be a guess).
