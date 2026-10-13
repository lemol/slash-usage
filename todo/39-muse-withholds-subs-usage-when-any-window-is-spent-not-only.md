---
title: Muse withholds subs_usage when any window is spent, not only the week
tags: [bug]
---
## Finding (2026-10-13)

The milestone-2 spec (`docs/specs/milestone-2.md:197`, "No windows") says
the key endpoint leaves out `subs_usage` "while its weekly quota is spent".
That is too narrow.

- The last good snapshot (2026-10-12T03:34Z) had the week at 28%, the 5h
  window at 84%.
- At 2026-10-12T17:13Z a Muse session ended with `API error 429 ...
  Subscription quota exhausted. Your usage window resets at
  2026-10-12T20:45:51Z. (rate_limit_error)`. That is the 5h window, with
  the week well short of spent.
- Since then `POST /muse-code/key` returns no `subs_usage`. Muse 1.4.7's own
  `/usage` shows "Subscription · Muse Code Everyday Usage — Currently
  unavailable" in a fresh session, so the server withholds it from every
  client.
- Not yet explained: the 5h window reset at 20:45Z, Muse was used until
  02:27Z on 10-13 with no further 429, and at 03:22Z `subs_usage` was still
  missing. Either the window was spent again without a model call hitting
  it, or the omission outlasts the reset.

## Work

1. Probe the key endpoint again after a 5h reset when no Muse session is
   running, and record whether `subs_usage` returns. Pin down the rule.
2. Correct the spec's "No windows" paragraph and `src/sources/README.md`
   to what the probe shows.
3. Decide the reason for an active subscription with no `subs_usage`.
   `unsupported-plan` says the plan has no windows, which is false here. The
   likely cause is a spent window. Options: keep `unsupported-plan`, use
   `rate-limited` without recording a back-off, or add a reason. The
   stale-reason task makes this visible in the table, so the choice matters.
