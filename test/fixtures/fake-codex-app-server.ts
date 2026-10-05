// Stdio JSON-RPC server simulating `codex app-server` for slow-tier process testing.
import { createInterface } from "node:readline"

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
})

let rateLimitsCalls = 0

rl.on("line", (line) => {
  const trimmed = line.trim()

  if (!trimmed) return

  try {
    const msg = JSON.parse(trimmed)

    if (msg.method === "initialize") {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "codex/0.1.0" } })}\n`,
      )
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "remoteControl/status/changed", params: {} })}\n`,
      )
    } else if (msg.method === "account/rateLimits/read") {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "account/updated", params: {} })}\n`,
      )
      rateLimitsCalls++

      if (process.env.CODEX_EMPTY_FIRST === "1" && rateLimitsCalls === 1) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { rateLimits: {} } })}\n`,
        )
      } else {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              rateLimitsByLimitId: {
                codex: {
                  limitId: "codex",
                  primary: {
                    usedPercent: 15,
                    windowDurationMins: 300,
                    resetsAt: 1791000000,
                  },
                  secondary: {
                    usedPercent: 50,
                    windowDurationMins: 10080,
                    resetsAt: 1791500000,
                  },
                  planType: "plus",
                },
              },
            },
          })}\n`,
        )
      }
    }
  } catch {
    // ignore parse error
  }
})
