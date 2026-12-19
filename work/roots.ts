import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { RootsConfig } from "./scan.ts"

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
