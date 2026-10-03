# usage testing fixtures

- `claude-rate-limit-event.json`: a recorded Claude Code stream-json
  `rate_limit_event` with ids replaced. Its `unifiedWindows` carry
  `utilization` 0–1 and epoch-second `resetsAt` — the shapes the nzila run
  corpus (`$NZILA_HOME/attempts/*/output.log`, one real `rate_limit_event`)
  produced, which the parser accepts alongside ISO strings.
- `claude-statusline.json`: constructed per the spec
  (`rate_limits.{five_hour, seven_day}.{used_percentage, resets_at}`); no
  recorded statusline payload was found in that corpus.
