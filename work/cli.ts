import { readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { scanRoots } from "./scan.ts"
import type { Item, RootsConfig } from "./scan.ts"

export function rootsPath(): string {
  return join(homedir(), ".config/work-index/roots.json")
}

export function loadRoots(path = rootsPath()): RootsConfig {
  const parsed = JSON.parse(readFileSync(path, "utf8"))
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("expected an object of plane -> root paths")
  }
  const cfg: RootsConfig = {}
  for (const [plane, roots] of Object.entries(parsed)) {
    if (!Array.isArray(roots) || roots.some((r) => typeof r !== "string")) {
      throw new Error(`plane '${plane}' must be a list of paths`)
    }
    cfg[plane] = roots
  }
  return cfg
}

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

function main(argv: string[]): number {
  const [cmd, ...rest] = argv
  if (cmd !== "scan") {
    console.error("usage: work scan [--json]")
    return 2
  }
  const unknown = rest.filter((arg) => arg !== "--json")
  if (unknown.length > 0) {
    console.error(`work: unknown argument: ${unknown[0]}`)
    return 2
  }
  const path = rootsPath()
  let cfg: RootsConfig
  try {
    cfg = loadRoots(path)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    console.error(`work: cannot read roots config ${path}: ${reason}`)
    return 2
  }
  const items = scanRoots(cfg)
  if (rest.includes("--json")) {
    process.stdout.write(JSON.stringify(items, null, 2) + "\n")
  } else if (items.length === 0) {
    process.stdout.write("no work items\n")
  } else {
    process.stdout.write(items.map(renderItem).join("\n") + "\n")
  }
  return 0
}

function sameFile(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2))
}
