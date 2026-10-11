---
title: "Muse reports no quota windows: the key endpoint no longer returns subs_usage"
tags: [bug]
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
