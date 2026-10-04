#!/usr/bin/env bun
// The `slash-usage` executable: the composition root. It binds the live Usage
// service to the Bun platform and runs the CLI.
import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Layer } from "effect"
import { Command } from "effect/cli"
import { FetchHttpClient } from "effect/http"
import { Usage } from "../usage/index.ts"
import { cli, version } from "./command.ts"

const live = Usage.live().pipe(
  Layer.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)),
)

Command.run({ version })(cli).pipe(
  Effect.provide(live),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
)
