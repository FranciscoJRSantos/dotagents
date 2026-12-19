import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { getField, parse } from "./frontmatter.ts"
import type { Field } from "./frontmatter.ts"
import { isClosable, isStale, parseBoard } from "./flags.ts"

export type State =
  | "idea"
  | "specced"
  | "planned"
  | "building"
  | "built"
  | "parked"
  | "dropped"
  | "shipped"

export type Flag = "stale" | "closable"

export type Item = {
  id: string
  repo: string
  slug: string
  plane: string
  title: string
  ticket: string | null
  parent: string | null
  proposal: string | null
  state: State
  slices: { done: number; total: number }
  lastChange: string
  files: string[]
  flags: Flag[]
}

export type RootsConfig = Record<string, string[]>

const MD_ORDER = ["idea.md", "decisions.md", "plan.md", "board.md", "review.md"]
const ORG_ORDER = ["idea.org", "decisions.org", "plan.org", "board.org"]
const SKIP_DIRS = new Set([
  ".git",
  ".agents",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
])
const TRACKED_FIELDS = ["title", "ticket", "parent", "proposal", "state"] as const

function orderedTopLevel(folder: string, order: string[], ext: string): string[] {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return []
  }
  const names = entries
    .filter((e) => e.isFile() && e.name.endsWith(ext))
    .map((e) => e.name)
  const rank = (name: string) => {
    const i = order.indexOf(name)
    return i === -1 ? order.length : i
  }
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

function readFields(folder: string, name: string): Field[] | null {
  try {
    return parse(readFileSync(join(folder, name), "utf8")).fields
  } catch {
    return null
  }
}

function orgKeywords(folder: string, name: string): Record<string, string> {
  const out: Record<string, string> = {}
  let text: string
  try {
    text = readFileSync(join(folder, name), "utf8")
  } catch {
    return out
  }
  for (const line of text.split(/\r?\n/)) {
    const m = /^#\+([A-Z_]+):\s?(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim()
    if (value && !(key in out)) out[key] = value
  }
  return out
}

function collectMeta(folder: string): { values: Record<string, string>; idea: boolean; decisions: boolean; plan: boolean; board: boolean } {
  const mdFiles = orderedTopLevel(folder, MD_ORDER, ".md")
  const orgFiles = orderedTopLevel(folder, ORG_ORDER, ".org")
  const values: Record<string, string> = {}
  for (const name of mdFiles) {
    const fields = readFields(folder, name)
    if (!fields) continue
    for (const key of TRACKED_FIELDS) {
      if (!values[key]) {
        const value = getField(fields, key)
        if (value) values[key] = value
      }
    }
  }
  for (const name of orgFiles) {
    const kw = orgKeywords(folder, name)
    for (const key of TRACKED_FIELDS) {
      if (!values[key] && kw[key]) values[key] = kw[key]
    }
  }
  const has = (...names: string[]) =>
    names.some((n) => mdFiles.includes(n) || orgFiles.includes(n))
  return {
    values,
    idea: has("idea.md", "idea.org"),
    decisions: has("decisions.md", "decisions.org"),
    plan: has("plan.md", "plan.org"),
    board: has("board.md", "board.org"),
  }
}

function boardSlices(folder: string): { done: number; skipped: number; total: number } {
  for (const [name, org] of [
    ["board.md", false],
    ["board.org", true],
  ] as const) {
    const file = join(folder, name)
    if (!existsSync(file)) continue
    try {
      const slices = parseBoard(readFileSync(file, "utf8"), org)
      return {
        done: slices.filter((s) => s.status === "DONE").length,
        skipped: slices.filter((s) => s.status === "SKIPPED").length,
        total: slices.length,
      }
    } catch {
      return { done: 0, skipped: 0, total: 0 }
    }
  }
  return { done: 0, skipped: 0, total: 0 }
}

function walkFiles(dir: string): { abs: string; mtime: number }[] {
  const out: { abs: string; mtime: number }[] = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs))
    } else if (entry.isFile()) {
      try {
        out.push({ abs, mtime: statSync(abs).mtimeMs })
      } catch {
        // raced with a delete; ignore
      }
    }
  }
  return out
}

export function inferRepo(folder: string): string {
  const path = resolve(folder)
  const agents = dirname(dirname(path))
  if (basename(agents) === ".agents") return dirname(agents)
  let cur = path
  while (true) {
    const parent = dirname(cur)
    if (parent === cur) return dirname(path)
    if (basename(parent) === ".agents") return dirname(parent)
    cur = parent
  }
}

function deriveState(
  values: Record<string, string>,
  archived: boolean,
  flags: { idea: boolean; decisions: boolean; plan: boolean; board: boolean },
  slices: { done: number; skipped: number; total: number },
): State {
  const manual = values.state
  if (manual === "parked" || manual === "dropped") return manual
  if (archived) return "shipped"
  if (flags.board) {
    const terminal = slices.done + slices.skipped
    if (slices.done > 0 && slices.total > 0 && terminal === slices.total) return "built"
    if (slices.done > 0) return "building"
    return "planned"
  }
  if (flags.plan) return "planned"
  if (flags.decisions) return "specced"
  if (flags.idea) return "idea"
  return "idea"
}

export function refreshFlags(item: Item, repo: string, now: number | Date = Date.now()): Flag[] {
  const flags: Flag[] = []
  if (isStale(item, now)) flags.push("stale")
  if (isClosable(item, repo)) flags.push("closable")
  item.flags = flags
  return flags
}

export function scanFolder(folder: string, now: number | Date = Date.now()): Item {
  const abs = resolve(folder)
  const repoRoot = inferRepo(abs)
  const repo = basename(repoRoot)
  const slug = basename(abs)
  const archived = basename(dirname(abs)) === "archive"

  // Only the folder's own files count as progress; handoffs are history.
  const meta = collectMeta(abs)
  const slices = boardSlices(abs)
  const state = deriveState(meta.values, archived, meta, slices)

  const walked = walkFiles(abs).map((f) => ({
    ...f,
    rel: relative(repoRoot, f.abs),
  }))
  walked.sort((a, b) => a.rel.localeCompare(b.rel))
  const files = walked.map((f) => f.rel)
  const newest = walked.reduce((max, f) => Math.max(max, f.mtime), 0)
  let fallback = Date.now()
  try {
    fallback = statSync(abs).mtimeMs
  } catch {
    // folder vanished mid-scan; keep walking other folders
  }
  const lastChange = new Date(newest || fallback).toISOString()

  let title = meta.values.title
  if (!title) {
    // A legacy Org title like "Board: Foo" keeps its name; slug is the last resort.
    title = slug
  }

  const item: Item = {
    id: `${repo}/${slug}`,
    repo,
    slug,
    plane: "",
    title,
    ticket: meta.values.ticket || null,
    parent: meta.values.parent || null,
    proposal: meta.values.proposal || null,
    state,
    slices: { done: slices.done, total: slices.total },
    lastChange,
    files,
    flags: [],
  }
  refreshFlags(item, repoRoot, now)
  return item
}

export function expandHome(path: string): string {
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  return path
}

export function findRepos(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.some((e) => e.name === ".git")) out.push(dir)
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (SKIP_DIRS.has(entry.name)) continue
      walk(join(dir, entry.name))
    }
  }
  walk(resolve(root))
  return out
}

export function isWorktreeAgents(repo: string): boolean {
  const agents = join(repo, ".agents")
  let st
  try {
    st = lstatSync(agents)
  } catch {
    return false
  }
  if (st.isSymbolicLink()) return true
  if (!st.isDirectory()) return false
  for (const name of ["artifacts", "archive", "handoffs", "STATE.md"]) {
    try {
      if (lstatSync(join(agents, name)).isSymbolicLink()) return true
    } catch {
      // entry absent
    }
  }
  return false
}

export function isRealDir(path: string): boolean {
  try {
    const st = lstatSync(path)
    return st.isDirectory() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

export function scanRoots(cfg: RootsConfig, now: number | Date = Date.now()): Item[] {
  const items: Item[] = []
  const seen = new Set<string>()
  for (const [plane, roots] of Object.entries(cfg)) {
    if (!Array.isArray(roots)) continue
    for (const raw of roots) {
      if (typeof raw !== "string" || raw === "") continue
      const root = expandHome(raw)
      if (!existsSync(root)) continue
      for (const repo of findRepos(root)) {
        const key = resolve(repo)
        if (seen.has(key)) continue
        seen.add(key)
        if (isWorktreeAgents(repo)) continue
        for (const where of ["artifacts", "archive"]) {
          const base = join(repo, ".agents", where)
          if (!isRealDir(base)) continue
          let entries
          try {
            entries = readdirSync(base, { withFileTypes: true })
          } catch {
            continue
          }
          for (const entry of entries) {
            if (!entry.isDirectory() || entry.isSymbolicLink()) continue
            if (entry.name.startsWith(".")) continue
            if (where === "archive" && entry.name === "legacy-flat") continue
            const folder = join(base, entry.name)
            if (!isRealDir(folder)) continue
            try {
              const item = scanFolder(folder, now)
              item.plane = plane
              items.push(item)
            } catch {
              // raced with a delete; skip this folder
            }
          }
        }
      }
    }
  }
  items.sort((a, b) => a.id.localeCompare(b.id) || a.plane.localeCompare(b.plane))
  return items
}
