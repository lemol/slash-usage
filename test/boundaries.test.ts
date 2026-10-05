import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { Glob } from "bun"

// The module graph from docs/architecture.md. Each module may import its own
// files, the modules in `modules`, and the external packages in `packages`.
// An entry ending in ":" allows a whole scheme (e.g. every `node:` builtin).
// The composition root binds the Bun platform services to the Usage service,
// so only `cli` may import the platform implementation.
const rules: Record<string, { modules: string[]; packages: string[] }> = {
  domain: { modules: [], packages: ["effect"] },
  sources: { modules: ["domain"], packages: ["effect"] },
  cache: { modules: ["domain"], packages: ["effect"] },
  config: { modules: ["domain"], packages: ["effect"] },
  usage: { modules: ["domain", "sources", "cache", "config"], packages: ["effect"] },
  cli: {
    modules: ["domain", "usage"],
    packages: ["effect", "node:", "bun", "@effect/platform-bun"],
  },
}

// Fakes (`<module>/testing.ts`, `<module>/testing/`) and tests may use the test
// runner and the Bun platform services (a real file system in a temporary
// directory); runtime code may not import either.
const testingPackages = ["bun:test", "@effect/platform-bun"]

const isTestingFile = (path: string) => {
  const [, second] = path.split(sep)

  return second === "testing.ts" || second === "testing"
}

const isTestFile = (path: string) => path.endsWith(".test.ts")

const srcRoot = resolve(import.meta.dir, "..", "src")

const importPattern =
  /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g

const specifiersOf = (source: string): string[] =>
  [...source.matchAll(importPattern)].map((match) => match[1] ?? match[2] ?? "")

const allows = (entry: string, specifier: string) =>
  specifier === entry ||
  specifier.startsWith(`${entry}/`) ||
  (entry.endsWith(":") && specifier.startsWith(entry))

/** Returns a message for each import in `source` that breaks the rules. `file` is relative to src. */
export const violations = (file: string, source: string): string[] => {
  const module = file.split(sep)[0] ?? ""
  const rule = rules[module]

  if (rule === undefined || !file.includes(sep)) return [`${file}: not inside a known module`]

  const mayTest = isTestingFile(file) || isTestFile(file)

  return specifiersOf(source).flatMap((specifier) => {
    if (specifier.startsWith(".")) {
      const target = relative(srcRoot, resolve(srcRoot, dirname(file), specifier))
      const targetModule = target.split(sep)[0] ?? ""

      if (target.startsWith("..")) return [`${file}: imports ${specifier}, outside src`]

      if (isTestingFile(target) && !mayTest) {
        return [`${file}: runtime code imports test helpers (${specifier})`]
      }

      if (targetModule === module || rule.modules.includes(targetModule)) return []

      return [`${file}: module ${module} must not import module ${targetModule}`]
    }

    if (mayTest && testingPackages.some((entry) => allows(entry, specifier))) return []

    if (rule.packages.some((entry) => allows(entry, specifier))) return []

    return [`${file}: module ${module} must not import package ${specifier}`]
  })
}

describe("module boundaries", () => {
  test("every source file respects the module graph", () => {
    const files = [...new Glob("**/*.ts").scanSync({ cwd: srcRoot, onlyFiles: true })]
    const found = files.flatMap((file) =>
      violations(file, readFileSync(join(srcRoot, file), "utf8")),
    )

    expect(found).toEqual([])
  })

  describe("the checker", () => {
    const at = (...parts: string[]) => join(...parts)

    test("keeps domain pure", () => {
      expect(violations(at("domain", "Window.ts"), 'import { Schema } from "effect"')).toEqual([])
      expect(violations(at("domain", "Window.ts"), 'import * as D from "effect/Duration"')).toEqual(
        [],
      )
      expect(violations(at("domain", "Window.ts"), 'import { homedir } from "node:os"')).toEqual([
        `${at("domain", "Window.ts")}: module domain must not import package node:os`,
      ])
      expect(
        violations(at("domain", "Window.ts"), 'import { x } from "../cache/index.ts"'),
      ).toEqual([`${at("domain", "Window.ts")}: module domain must not import module cache`])
    })

    test("lets sources, cache and config use domain and not each other", () => {
      const domain = 'import { Reading } from "../domain/index.ts"'

      for (const module of ["sources", "cache", "config"]) {
        expect(violations(at(module, "a.ts"), domain)).toEqual([])
      }

      expect(
        violations(at("sources", "codex.ts"), 'import { x } from "../cache/index.ts"'),
      ).toEqual([`${at("sources", "codex.ts")}: module sources must not import module cache`])
      expect(violations(at("cache", "lock.ts"), 'import { x } from "../config/index.ts"')).toEqual([
        `${at("cache", "lock.ts")}: module cache must not import module config`,
      ])
      expect(violations(at("config", "file.ts"), 'import { x } from "../sources/pi.ts"')).toEqual([
        `${at("config", "file.ts")}: module config must not import module sources`,
      ])
    })

    test("lets usage wire the lower modules, and nothing import usage but cli", () => {
      const source = [
        'import { Reading } from "../domain/index.ts"',
        'import { codex } from "../sources/index.ts"',
        'import { Cache } from "../cache/index.ts"',
        'import { Config } from "../config/index.ts"',
      ].join("\n")

      expect(violations(at("usage", "Usage.ts"), source)).toEqual([])
      expect(violations(at("cli", "main.ts"), 'import { Usage } from "../usage/index.ts"')).toEqual(
        [],
      )
      expect(violations(at("sources", "pi.ts"), 'import { x } from "../usage/index.ts"')).toEqual([
        `${at("sources", "pi.ts")}: module sources must not import module usage`,
      ])
      expect(violations(at("usage", "Usage.ts"), 'import { x } from "../cli/index.ts"')).toEqual([
        `${at("usage", "Usage.ts")}: module usage must not import module cli`,
      ])
    })

    test("keeps cli on usage rather than its parts", () => {
      expect(violations(at("cli", "main.ts"), 'import { x } from "../sources/index.ts"')).toEqual([
        `${at("cli", "main.ts")}: module cli must not import module sources`,
      ])
      expect(
        violations(at("cli", "bin.ts"), 'import { BunServices } from "@effect/platform-bun"'),
      ).toEqual([])
      expect(
        violations(at("usage", "Usage.ts"), 'import { x } from "@effect/platform-bun"'),
      ).toEqual([
        `${at("usage", "Usage.ts")}: module usage must not import package @effect/platform-bun`,
      ])
    })

    test("keeps test helpers out of runtime code", () => {
      expect(violations(at("sources", "testing.ts"), 'import { test } from "bun:test"')).toEqual([])
      expect(
        violations(at("sources", "codex.test.ts"), 'import { fixture } from "./testing/codex.ts"'),
      ).toEqual([])
      expect(violations(at("sources", "codex.ts"), 'import { test } from "bun:test"')).toHaveLength(
        1,
      )
      expect(
        violations(
          at("cache", "Cache.test.ts"),
          'import { BunServices } from "@effect/platform-bun"',
        ),
      ).toEqual([])
      expect(
        violations(at("cache", "Cache.ts"), 'import { BunServices } from "@effect/platform-bun"'),
      ).toHaveLength(1)
      expect(
        violations(at("sources", "codex.ts"), 'import { fixture } from "./testing/codex.ts"'),
      ).toEqual([
        `${at("sources", "codex.ts")}: runtime code imports test helpers (./testing/codex.ts)`,
      ])
    })

    test("rejects escapes and files outside a module", () => {
      expect(violations(at("cli", "main.ts"), 'const lazy = import("../../package.json")')).toEqual(
        [`${at("cli", "main.ts")}: imports ../../package.json, outside src`],
      )
      expect(violations("index.ts", "")).toEqual(["index.ts: not inside a known module"])
    })
  })
})
