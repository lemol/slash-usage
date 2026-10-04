# @lemol/slash-usage/cli

`slash-usage`, the composition root: it provides the Usage service its layers
and renders readings as a table or JSON. `bin.ts` is the executable,
`command.ts` the commands (`slash-usage [account] [--json] [--refresh]
[--sources]`, `slash-usage observe --from claude-statusline`), `format.ts`
their rendering.
