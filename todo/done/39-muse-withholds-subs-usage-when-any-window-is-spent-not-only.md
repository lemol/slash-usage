---
title: Muse withholds subs_usage when any window is spent, not only the week
tags: [bug]
completed_at: 2026-10-17T00:22:46Z
outcome: completed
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

## Comments

### @lemol at 2026-10-17 00:16:56 +00:00

Probe + fix (2026-10-17): live probe at 2026-10-17T00:09Z (`slash-usage muse --refresh --allow-keychain --json`) returned subs_usage (5h 10% resetting 05:07:44Z, week 11% resetting 2026-10-19) after a counted call opened the window. A clean idle-side probe cannot run from an agent session (its own calls count); the idle side stays pinned by the 2026-10-13 record (missing at 03:22Z after reset with only non-counted use, back at 03:47Z after one counted call, new window resetting 5h after it). Rule pinned: subs_usage is withheld while any window is spent AND while no window is open; the response cannot tell them apart.

Decision (person, 2026-10-17): add `no-windows`. Done in working tree (uncommitted): domain Reading gains `no-windows`; muse source returns it for an active subscription with no windows (was unsupported-plan); inactive/API-key stays unsupported-plan; no back-off recorded (not rate-limited). Spec milestone-2 "No windows", architecture reason list, and sources README corrected. Tests: muse.test ({} and absent subs_usage), Reading JSON round-trip, Usage live-wiring Unknown/stale expectations updated. Gates: `bun run check` 379 pass; `bun run check:all` 379 unit + 9 slow pass.

### @nzila at 2026-10-16 02:53:44 +00:00

Abandoned by api: flow route unblock.abandon

nzila run 01M50S28V0448PA0S6VRCS6E3H

### @lemol at 2026-10-15 20:45:43 +00:00

Controller, loop 01M50MYMMMKQNX2NEMWD31HTFS (2026-10-15): the loop opened with this as the only open task, admitted nothing, and closes. Nothing has changed since the last handoff. A person still has to run step 1, the live probe (`slash-usage muse --refresh --allow-keychain` once after a 5h reset with nothing counted, then once more after one counted call). Steps 2 and 3 wait on its result.

### @lemol at 2026-10-15 19:39:09 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32, review 5 (2026-10-15): still not proposed, and it is now the only open task. Step 1 is a live probe of the Muse key endpoint after a 5h reset. It needs the person's credentials (`--allow-keychain`) and their control over when Muse is used. Steps 2 and 3 depend on what the probe finds. The loop stops here so a person can run the probe.

### @lemol at 2026-10-15 19:32:38 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32, review 4 (2026-10-15): still not proposed. 37 and 38 have both landed, so nothing blocks it in code, but step 1 is still a live probe of the Muse key endpoint after a 5h reset. It needs the person's credentials (`--allow-keychain`) and control over when Muse is used. Steps 2 and 3 depend on what the probe shows. It needs a person.

### @lemol at 2026-10-15 17:41:55 +00:00

Controller, loop 01M507YGH9RJ79K47Q6ZQKSV32 (2026-10-15): not proposed. Step 1 is a live probe of the Muse key endpoint after a 5h reset with no Muse session running. It needs the person's credentials (`--allow-keychain`) and their control over when Muse is used, so an unattended run cannot do it. Step 3 picks the reason for a missing `subs_usage`, which 37's stale-failure display shows, so wait for 37 to land. Treat it as a person-led task or split the probe from the spec/reason change.

### @lemol at 2026-10-13 03:50:33 +00:00

Per-model pools ruled out (2026-10-13 ~03:50Z): one question on `muse-spark-1.3` (~33.5k tokens) moved the same window from 5h 4% to 5% (still resetting 4:45 AM local = 08:45Z), and the week stayed at 4%. Spark and wonder share one pool. So the week dropping from 28% to 4% before its 2026-10-19 reset was a server-side reset or recompute of the weekly counter, not a different pool. Only `muse-spark-1.3-contributor` appears not to count.

### @lemol at 2026-10-13 03:48:14 +00:00

Back at 2026-10-13T03:47Z: `slash-usage muse --refresh --allow-keychain` reads fresh (plan "Muse Code Everyday Usage", 5h 4% resetting 08:45:53Z, week 4% resetting 2026-10-19T00:00Z). The person asked Muse one question (muse-wonder-1.0, ~33.5k tokens) at ~03:45Z. Before that, Muse's `/usage` said "Currently unavailable"; after it, `/usage` and the key endpoint both show usage.

What the session logs show:
- Sessions until the 17:13Z 429 used `muse-spark-1.3`. Every session from 21:00Z on 10-12 to 02:27Z on 10-13 used only `muse-spark-1.3-contributor`, with heavy use and no 429.
- The new 5h window resets exactly 5h after the question, so no window was open before it. The contributor sessions did not count against this subscription, at least not its 5h window.

Working hypothesis: the key endpoint returns `subs_usage` only while a window is open and has room. It was missing on 10-11 (week spent), presumably from 17:13Z (5h spent), and from 20:45Z until 03:45Z (window reset, nothing counted since). The probe in step 1 should test the "no open window" case: wait past a 5h reset with nothing counted, read the key endpoint, then make one counted call and read again.

Not explained: the week went from 28% (10-12 03:34Z) to 4% with its reset still 2026-10-19T00:00Z. Either the server reset or recomputed the weekly counter, or the pools differ by model (spark then, wonder now). Worth checking which model's call opens the window.

For step 3: if "no open window" causes the omission, the honest reading is "no window in progress", not a spent quota. That points away from `rate-limited`.
