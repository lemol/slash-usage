---
title: Muse Keychain read is opt-in; a locked login reads as Unknown needs-approval
group: Milestone 2
completed_at: 2026-10-04T17:06:17Z
outcome: completed
---
Reading `ai.meta.dev.credentials` from `/usr/bin/security` always shows a macOS
password dialog: Muse writes the item from an unsigned binary, and the
"fail instead of prompt" Keychain flag is ignored for this item. The 5-second
bound also gave up before a person could type the password, a refresh read the
item twice, and a failed read dropped the row entirely.

- New `UnknownReason` `needs-approval`: the read would show a system prompt the
  caller has not allowed. Consumers (xonton) show Unknown with a button that
  re-runs with the allowance.
- Opt-in: `allowKeychain: true` in the config file, `--allow-keychain` on the
  CLI, `allowKeychain` in `Usage.all`/`snapshot`/`sources` options.
- Without it, discovery checks the item exists by attributes only (no prompt).
  Present → `needs-approval`; absent → `no-credential`. The account id comes
  from `auth.json` `user_email`, so the row keeps the same id before and after
  approval and a cached snapshot still answers.
- With it, the read waits long enough to type a password and is shared for a
  minute, so one run prompts at most once.

## Comments

### @lemol at 2026-10-04 17:06:17 +00:00

Verified by hand: `--allow-keychain --refresh` reads Muse under the same `muse:<email>` id, with plan `Muse Code Everyday Usage` and 5h and week windows.

### @lemol at 2026-10-04 16:44:47 +00:00

Implemented, uncommitted. `bun run check` and `check:all` pass (356 + 9). Live run on a Keychain-login machine: Muse reads `unknown: needs-approval` under `muse:<auth-file email>` with no dialog, and the table prints the `--allow-keychain` hint. Still to verify by hand: `--allow-keychain` shows one dialog per run and fills the same row; "Always Allow" silences later runs. Out of scope: xonton's refresh button lives in repos/xonton.
