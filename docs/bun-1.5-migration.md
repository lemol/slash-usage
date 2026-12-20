# Bun 1.5.0 migration (2026-12-20)

A dated record of moving slash-usage from Bun 1.4.4 to 1.5.0.

## What changed

| Area | Before | After |
| --- | --- | --- |
| `@types/bun` | `^1.4.2` | `1.5.0` |
| Lint | `oxlint` | `bun lint --no-script`, same `.oxlintrc.json`; oxlint removed |

Commits: f4e01be, f1f1f44.

Nothing broke on 1.5.0: `bun run check:all` passed before and after (unit 388,
slow 9). There are no Bun workarounds to re-verify and no CI workflows.

## Lint: oxlint to bun lint

`bun lint` reads `.oxlintrc.json` including `jsPlugins`. Two rules Bun files
outside correctness and suspicious
(`typescript/no-non-null-asserted-nullish-coalescing`,
`unicorn/no-useless-error-capture-stack-trace`) are named in the config.
Planted violations and `--fix` output match oxlint's; whole repo 0 from both
(63 files). Time (interleaved, 7 runs, load ~17): oxlint 312 ms, `bun lint`
121 ms.
