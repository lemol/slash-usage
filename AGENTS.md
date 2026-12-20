# AGENTS.md

slash-usage reports subscription quota windows per account for coding agents.
One Bun + Effect 4 package, `@lemol/slash-usage`, with a subpath export per
module.

## Read first

- [docs/architecture.md](docs/architecture.md) is the source of truth for
  principles, the model and module boundaries. If code and the architecture
  disagree, change one of them deliberately.
- [docs/specs/](docs/specs/) holds one spec per milestone. A spec refines the
  architecture and must not contradict it.

## Tasks

Work is tracked in the todo.md list under [todo/](todo/TODO.md), one file per
task. Manage it with the `todo` CLI, not by hand: `todo next` picks the ready
task, `todo show <id>` reads it, `todo comment <id> -` records progress or a
decision, and `todo done <id>` completes it. Run `todo --help` and
`todo <command> --help` to learn the rest. If `todo` is not on your path, stop
and ask the user how to run it; do not edit the list's files directly.

## Rules

- **`domain` is pure.** It imports only `effect`. Time arrives as an argument.
- **Module graph.** `sources`, `cache` and `config` import `domain`, never each
  other; `usage` wires them; `cli` is the composition root.
  `test/boundaries.test.ts` enforces it.
- **Never write a harness's credentials, never refresh its tokens.**
- **Never print or commit a secret.** Fixtures are recorded responses with
  every token, email and id replaced.
- **Missing is not zero.** A window a source did not report is absent; an
  unreadable account is `Unknown` with a reason.
- **Tests are colocated** (`foo.test.ts` beside `foo.ts`; fakes in the
  module's `testing.ts`). Cross-module suites go in `test/`.
- **Blank lines carry structure.** Separate value consts from function
  consts; leave a blank line after a multi-line const, between consts and
  a following call, around every `if`, loop, `switch` and `try`, and before
  `return`. An `if` whose body spans
  lines takes braces; a one-line `if (x) return y` does not. `bun lint`
  enforces this from the oxlint-format `.oxlintrc.json` (local rules in
  `lint/style.js`), and `bun fmt` formats (`.oxfmtrc.json`); `bun run fix`
  applies both.
- **Two gates.** `bun run check` every round; `bun run check:all` adds suites
  that start processes or lock across processes. Live tests run only with
  `SLASH_USAGE_LIVE=1`.
- **Effect version.** `effect` is an exact peer dependency. Before
  writing Effect code, read `node_modules/effect/AGENTS.md` completely.
