# Stale Snapshot Keeps Its Failure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stale snapshot carries the `reason` and `detail` of the failed fetch that made it stale; the table shows the reason, `--json` carries both.

**Architecture:** `Snapshot` gains an optional `failure: { reason, detail }` *beside* `stale` (not replacing it: `--json` consumers read `stale` today). The cache's `fallback` sets it; `current` (every non-stale path, including `record`) strips it, so the cache file never holds one and a later success clears it.

**Tech Stack:** Bun, Effect 4 `Schema`, `bun:test`.

**Spec:** task slash-usage:37 (`todo show 37`), `docs/architecture.md` (Model, Reading an account), `docs/specs/milestone-1.md` §4, §6.

## Global Constraints

- `domain` imports only `effect`.
- Missing is not zero: an absent `failure` means the snapshot is not stale.
- Blank-line style rules from AGENTS.md; `bun run fix` applies them.
- Do not commit `bun.lock` (task 40): `git checkout bun.lock` before every commit.

## Decision

`failure` sits beside `stale`; invariant "`failure` is present exactly when
`stale` is true" is documented on `Snapshot` and owned by the cache (the only
producer of `stale: true`), not enforced by a schema check. Evidence that the
cache is the only producer:

```
$ grep -rn "stale: true" src --include='*.ts' | grep -v test
src/cache/Cache.ts:153:      : { ...entry.snapshot, account, stale: true }
```

(observed at base `6502985`). A table row with `stale: true` and no `failure`
(a hand-built `Reading`) keeps today's `endpoint (stale)`.

## Review Focus

1. `record`/`observe` of a snapshot that already carries `failure` (a caller passing a stale reading back) — kept without it, `stale: false`. Pinned in Task 1.
2. Back-off path — the stale snapshot's failure is the back-off (`rate-limited`, `backing off until …`), not the original 429 detail. Pinned in Task 1.
3. Lock timeout path — `fallback(…, "unreachable", "another slash-usage process …")` goes through the same `fallback`, so it is covered by construction; no new test.
4. Old cache files (no `failure` key) still decode: `optionalKey` makes this so; existing Cache tests cover decode.
5. End-to-end Muse symptom — Usage test asserts the failure. Pinned in Task 1.

---

### Task 1: Domain field, cache keeps and clears the failure, docs

**Files:**
- Modify: `src/domain/Reading.ts` — move `UnknownReason` above `Snapshot` (a `const` used before definition throws at load); add `StaleFailure` and `Snapshot.failure`.
- Modify: `src/cache/Cache.ts:139-153` (`current`, `fallback`), `:260` (`record`).
- Modify: `src/cache/Cache.test.ts`, `src/usage/Usage.test.ts:715-722`.
- Docs: `docs/architecture.md:62-63,112-113`, `docs/specs/milestone-1.md` §4 (line 90) and §6 (line 115), `src/cache/README.md:13-15`, `src/domain/README.md:15-17`.

**Interfaces:**
- Produces:
  ```ts
  /** The failed fetch that made a snapshot stale. */
  export const StaleFailure = Schema.Struct({ reason: UnknownReason, detail: Schema.String })
  export type StaleFailure = typeof StaleFailure.Type
  // in Snapshot, after `stale`:
  failure: Schema.optionalKey(StaleFailure),
  ```
  `src/domain/index.ts` already does `export * from "./Reading.ts"`.

- [ ] **Step 1: Write the failing tests.** Append to `src/cache/Cache.test.ts` (uses the file's existing `run`, `read`, `counter`, `failing`, `rateLimited`, `snapshotAt`):

```ts
describe("stale failure", () => {
  test("a stale snapshot carries the reason and detail that made it stale", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.3).fetch)
        yield* TestClock.adjust("10 minutes")
        const reading = yield* read(
          failing(
            new ReadError({ reason: "unsupported-plan", detail: "Muse reported no quota windows" }),
          ).fetch,
        )

        expect(reading).toMatchObject({
          _tag: "Snapshot",
          stale: true,
          failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
        })
      }),
    ))

  test("while backing off the failure is the back-off", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.7).fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(rateLimited()).fetch)
        const reading = yield* read(counter().fetch)

        expect(reading).toMatchObject({
          stale: true,
          failure: {
            reason: "rate-limited",
            detail: "backing off until 2026-10-02T12:15:00.000Z",
          },
        })
      }),
    ))

  test("a later success clears it", () =>
    run(() =>
      Effect.gen(function* () {
        yield* read(counter(0.3).fetch)
        yield* TestClock.adjust("10 minutes")
        yield* read(failing(new ReadError({ reason: "unreachable", detail: "ECONNREFUSED" })).fetch)
        const reading = yield* read(counter(0.4).fetch)

        expect(reading).toMatchObject({ _tag: "Snapshot", stale: false })
        expect(reading).not.toHaveProperty("failure")
      }),
    ))

  test("a recorded snapshot is kept without a failure", () =>
    run(() =>
      Effect.gen(function* () {
        yield* (yield* Cache).record({
          ...snapshotAt(yield* DateTime.now, 0.4),
          stale: true,
          failure: { reason: "unreachable", detail: "ECONNREFUSED" },
        })
        const reading = yield* read(counter().fetch)

        expect(reading).toMatchObject({ stale: false })
        expect(reading).not.toHaveProperty("failure")
      }),
    ))
})
```

In `src/usage/Usage.test.ts` ("a key response without subs_usage serves the last snapshot as stale"), add to the expected object after `stale: true,`:

```ts
            failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
```

- [ ] **Step 2: Run them; they fail.** `bun test src/cache/Cache.test.ts src/usage/Usage.test.ts`
  Observed at base (scratch worktree, tests above applied): Cache — `(fail) stale failure > a stale snapshot carries the reason …`, `(fail) stale failure > while backing off the failure is the back-off`, run together with Task 2's format tests: `33 pass / 4 fail` (the two above plus Task 2's two); Usage — `(fail) live wiring > muse Keychain approval > a key response without subs_usage serves the last snapshot as stale`, `36 pass / 1 fail`. "a later success clears it" and "a recorded snapshot …" pass at base vacuously (no field exists yet); they are guards for after the schema change.

- [ ] **Step 3: Implement.**
  - `Reading.ts`: reorder, add `StaleFailure`, `failure` field; update the `Snapshot` doc comment: "A stale snapshot keeps its original time and carries the failure that made it stale."
  - `Cache.ts` `fallback`: `{ ...entry.snapshot, account, stale: true, failure: { reason, detail } }`.
  - `Cache.ts` `current`: drop any `failure` (destructure it out, e.g. `({ failure: _, ...snapshot }: Snapshot)` — probed green in scratch; if oxlint flags the unused binding, use a rest-without-name alternative it accepts).
  - `Cache.ts` `record`: save `current(snapshot.account, snapshot)` instead of `{ ...snapshot, stale: false }`.
  Known-bad observed in scratch: with the schema field and `fallback` change but `record` still saving `{ ...snapshot, stale: false }`, `(fail) stale failure > a recorded snapshot is kept without a failure` (`23 pass / 1 fail`). That is the shared known-bad for both `not.toHaveProperty("failure")` guards.

- [ ] **Step 4: Run them; they pass.** `bun test src/cache src/domain src/usage`
  Observed in scratch with Step 3 applied: all cache/domain/usage tests pass (only the not-yet-implemented format test failed in that run).

- [ ] **Step 5: Docs.**
  - `architecture.md` Snapshot: `{ account, windows, observedAt, via: …, stale: boolean, failure?: { reason, detail } }` — `failure` present exactly when `stale`, with the `Unknown` reasons.
  - `architecture.md` "Reading an account": "A failed fetch returns the last snapshot marked `stale`, carrying the failure's `reason` and `detail`, or `Unknown` …; the next success clears it."
  - `milestone-1.md` §4: "A stale snapshot keeps its original `observedAt` and carries the failure that made it stale." §6: "a stale row says so, with the failure's reason (`endpoint (stale: unsupported-plan)`), and its age; `--json` carries the reason and detail."
  - `src/cache/README.md`, `src/domain/README.md`: same sentence for the stale path.

- [ ] **Step 6: Commit.** `git checkout bun.lock && git add src docs && git commit -m "fix(cache): a stale snapshot keeps the failure that made it stale"`

### Task 2: CLI shows the failure

**Files:**
- Modify: `src/cli/format.ts:89` (via cell), doc comment at `:66-70`.
- Test: `src/cli/format.test.ts`.

- [ ] **Step 1: Write the failing tests.** In `describe("formatTable")`, before "no accounts explains itself":

```ts
  test("a stale row names the failure that made it stale", () => {
    const stale: Reading = {
      ...snapshot,
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    }

    const lines = formatTable([stale], now).split("\n")

    expect(lines[1]).toContain("endpoint (stale: unsupported-plan)")
  })
```

In `describe("readingsJson")`, before "encodes Unknown readings with their reason":

```ts
  test("a stale reading carries its failure's reason and detail", () => {
    const stale: Reading = {
      ...snapshot,
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    }

    const parsed = JSON.parse(readingsJson([stale])) as Array<Record<string, unknown>>

    expect(parsed[0]).toMatchObject({
      stale: true,
      failure: { reason: "unsupported-plan", detail: "Muse reported no quota windows" },
    })
  })
```

The existing "a stale row says so and keeps its age" (no `failure`) stays and still expects `endpoint (stale)`.

- [ ] **Step 2: Run; they fail.** `bun test src/cli/format.test.ts`
  Observed at base: `Expected to contain: "endpoint (stale: unsupported-plan)"` / `Received: "… endpoint (stale)  2m"`, and `(fail) readingsJson > a stale reading carries its failure's reason and detail`. After Task 1 only the table test fails (observed in scratch).

- [ ] **Step 3: Implement.** Via cell: not stale → `via`; stale with `failure` → `` `${via} (stale: ${failure.reason})` ``; stale without → `` `${via} (stale)` ``. The JSON test passes from Task 1's schema alone. Update the `formatTable` doc comment ("a stale row marks its `via` with the failure's reason").

- [ ] **Step 4: Run; they pass.** `bun test src/cli/format.test.ts` → all pass.

- [ ] **Step 5: Commit.** `git checkout bun.lock && git add src/cli && git commit -m "fix(cli): a stale row names the failure that made it stale"`

## Verification (implementer, not run by the planner)

Run each to completion, separately: `bun run lint` (`oxfmt --check && oxlint`), `bun run typecheck` (`tsc`); `bun run fix` first if lint reports formatting. Focused tests: `bun test src/cache src/domain src/usage src/cli`. Search that found the affected tests: `grep -rn "stale" src --include='*.ts'` (pins in `Cache.test.ts`, `Usage.test.ts`, `format.test.ts`, `passive.test.ts`, `Reading.test.ts`; existing ones use `toMatchObject`, so the added field does not break them — observed in scratch: `113 pass / 1 fail`, the one being Task 2's table test). Report the search in the summary. Do not run `bun run check`; the check stage does.
