import { realpathSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { cleanup } from "./cleanup.ts"
import { close, idea, reopen } from "./lifecycle.ts"
import type { Outcome } from "./lifecycle.ts"
import { migrateRoots, renderMigrationReport } from "./migrate.ts"
import { loadRoots, rootsPath } from "./roots.ts"
import { expandHome, scanRoots } from "./scan.ts"
import type { Item, RootsConfig } from "./scan.ts"
import { DEFAULT_PORT, serve } from "./server.ts"

export { loadRoots, rootsPath } from "./roots.ts"

export function renderItem(item: Item): string {
  const flags = item.flags.length ? `  flags: ${item.flags.join(", ")}` : ""
  return [
    `${item.id}  [${item.plane}]  state: ${item.state}  slices: ${item.slices.done}/${item.slices.total}  last change: ${item.lastChange}${flags}`,
    `  title: ${item.title}`,
    `  repo: ${item.repo}  slug: ${item.slug}`,
    `  ticket: ${item.ticket ?? "-"}  parent: ${item.parent ?? "-"}  proposal: ${item.proposal ?? "-"}`,
    `  files: ${item.files.length ? item.files.join(", ") : "-"}`,
  ].join("\n")
}

const USAGE = [
  "usage: work scan [--json]",
  "       work serve [--port N]",
  '       work close <repo>/<slug> <shipped|dropped|parked> [--reason "..."]',
  "       work reopen <repo>/<slug>",
  '       work idea "<title>" [--repo <path|name>] [--parent <key>]',
  "       work cleanup [--dry-run]",
  "       work migrate [--dry-run] [--root R]",
].join("\n")

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function readRoots(): { ok: true; cfg: RootsConfig } | { ok: false; message: string } {
  const path = rootsPath()
  try {
    return { ok: true, cfg: loadRoots(path) }
  } catch (err) {
    return { ok: false, message: `work: cannot read roots config ${path}: ${errorMessage(err)}` }
  }
}

function parseMigrateArgs(args: string[]): { dryRun: boolean; root?: string } {
  let dryRun = false
  let root: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--dry-run") {
      dryRun = true
      continue
    }
    if (arg === "--root") {
      if (i + 1 >= args.length) throw new Error("missing value for --root")
      const value = args[++i]
      if (value.trim() === "") throw new Error("missing value for --root")
      root = value
      continue
    }
    if (arg.startsWith("--root=")) {
      root = arg.slice("--root=".length)
      if (root.trim() === "") throw new Error("missing value for --root")
      continue
    }
    throw new Error(`unknown argument: ${arg}`)
  }
  return { dryRun, root }
}

function parseOptions(
  args: string[],
  known: string[],
): { positionals: string[]; flags: Record<string, string> } {
  const positionals: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith("--")) {
      positionals.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    const name = eq === -1 ? arg : arg.slice(0, eq)
    if (!known.includes(name)) throw new Error(`unknown option: ${name}`)
    let value: string
    if (eq !== -1) {
      value = arg.slice(eq + 1)
    } else {
      if (i + 1 >= args.length) throw new Error(`missing value for ${name}`)
      value = args[++i]
    }
    flags[name.slice(2)] = value
  }
  return { positionals, flags }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv
  try {
    if (cmd === "scan") {
      const unknown = rest.filter((arg) => arg !== "--json")
      if (unknown.length > 0) {
        console.error(`work: unknown argument: ${unknown[0]}`)
        return 2
      }
      const roots = readRoots()
      if (!roots.ok) {
        console.error(roots.message)
        return 2
      }
      const items = scanRoots(roots.cfg)
      if (rest.includes("--json")) {
        process.stdout.write(JSON.stringify(items, null, 2) + "\n")
      } else if (items.length === 0) {
        process.stdout.write("no work items\n")
      } else {
        process.stdout.write(items.map(renderItem).join("\n") + "\n")
      }
      return 0
    }

    if (cmd === "serve") {
      const { positionals, flags } = parseOptions(rest, ["--port"])
      if (positionals.length !== 0) {
        console.error(USAGE)
        return 2
      }
      let port = DEFAULT_PORT
      if (flags.port !== undefined) {
        if (!/^\d+$/.test(flags.port) || Number(flags.port) > 65535) {
          console.error(`work: invalid port: ${flags.port}`)
          return 2
        }
        port = Number(flags.port)
      }
      const roots = readRoots()
      if (!roots.ok) {
        console.error(roots.message)
        return 2
      }
      const handle = await serve({ port, roots: roots.cfg })
      process.stdout.write(
        `work: serving on ${handle.url} (127.0.0.1 only, Ctrl-C to stop)\n`,
      )
      const stop = () => {
        handle.close().then(
          () => process.exit(0),
          () => process.exit(0),
        )
      }
      process.once("SIGINT", stop)
      process.once("SIGTERM", stop)
      return 0
    }

    if (cmd === "close") {
      const { positionals, flags } = parseOptions(rest, ["--reason"])
      if (positionals.length !== 2) {
        console.error(`usage: work close <repo>/<slug> <shipped|dropped|parked> [--reason "..."]`)
        return 2
      }
      const [id, outcome] = positionals
      if (!["shipped", "dropped", "parked"].includes(outcome)) {
        console.error(`work: invalid outcome: ${outcome} (expected shipped, dropped or parked)`)
        return 2
      }
      const roots = readRoots()
      if (!roots.ok) {
        console.error(roots.message)
        return 2
      }
      const result = close(id, outcome as Outcome, flags.reason, { roots: roots.cfg })
      const where = result.archived ? "archived" : "in place"
      process.stdout.write(`${result.id}: ${result.state} (${where})\n`)
      return 0
    }

    if (cmd === "reopen") {
      const { positionals } = parseOptions(rest, [])
      if (positionals.length !== 1) {
        console.error("usage: work reopen <repo>/<slug>")
        return 2
      }
      const roots = readRoots()
      if (!roots.ok) {
        console.error(roots.message)
        return 2
      }
      const result = reopen(positionals[0], { roots: roots.cfg })
      for (const notice of result.notices) process.stdout.write(`${notice}\n`)
      process.stdout.write(`${result.id}: reopened\n`)
      return 0
    }

    if (cmd === "cleanup") {
      const unknown = rest.filter((arg) => arg !== "--dry-run")
      if (unknown.length > 0) {
        console.error(`work: unknown argument: ${unknown[0]}`)
        return 2
      }
      const roots = readRoots()
      if (!roots.ok) {
        console.error(roots.message)
        return 2
      }
      const report = cleanup({ roots: roots.cfg, dryRun: rest.includes("--dry-run") })
      process.stdout.write(`${report.summary}\n`)
      return 0
    }

    if (cmd === "migrate") {
      let parsed: { dryRun: boolean; root?: string }
      try {
        parsed = parseMigrateArgs(rest)
      } catch (err) {
        console.error(`work: ${errorMessage(err)}`)
        console.error("usage: work migrate [--dry-run] [--root R]")
        return 2
      }
      if (parsed.root !== undefined) {
        const rootPath = resolve(expandHome(parsed.root))
        let isDirectory = false
        try {
          isDirectory = statSync(rootPath).isDirectory()
        } catch {
          isDirectory = false
        }
        if (!isDirectory) {
          console.error(`work: root not found: ${parsed.root}`)
          return 2
        }
      }
      let roots: RootsConfig | undefined
      if (parsed.root === undefined) {
        const loaded = readRoots()
        if (!loaded.ok) {
          console.error(loaded.message)
          return 2
        }
        roots = loaded.cfg
      }
      try {
        const report = migrateRoots(
          parsed.root !== undefined
            ? { root: parsed.root, dryRun: parsed.dryRun }
            : { roots, dryRun: parsed.dryRun },
        )
        process.stdout.write(renderMigrationReport(report) + "\n")
        const failed = report.roots.reduce((n, root) => n + root.errors.length, 0)
        if (failed > 0) {
          console.error(`work: migrate finished with ${failed} error(s); see ERROR lines above`)
          return 1
        }
        return 0
      } catch (err) {
        console.error(`work: migrate failed: ${errorMessage(err)}`)
        return 1
      }
    }

    if (cmd === "idea") {
      const { positionals, flags } = parseOptions(rest, ["--repo", "--parent"])
      if (positionals.length !== 1) {
        console.error('usage: work idea "<title>" [--repo <path|name>] [--parent <key>]')
        return 2
      }
      const result = idea(positionals[0], {
        repo: flags.repo,
        parent: flags.parent,
        cwd: process.cwd(),
      })
      process.stdout.write(`${result.id}: idea created at ${result.file}\n`)
      return 0
    }

    console.error(USAGE)
    return 2
  } catch (err) {
    console.error(`work: ${errorMessage(err)}`)
    return 2
  }
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      console.error(`work: ${errorMessage(err)}`)
      process.exitCode = 2
    })
}
