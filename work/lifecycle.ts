import { spawnSync } from "node:child_process"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parse, serialize } from "./frontmatter.ts"
import type { Field } from "./frontmatter.ts"
import { loadRoots } from "./roots.ts"
import { expandHome, findRepos, isRealDir } from "./scan.ts"
import type { RootsConfig } from "./scan.ts"

export type Outcome = "shipped" | "dropped" | "parked"

export type ArtifactDirRunner = (repoRoot: string, slug: string) => void

export type LifecycleOptions = {
  roots?: RootsConfig
  artifactDir?: string | ArtifactDirRunner
  now?: Date | number
}

export type IdeaOptions = LifecycleOptions & {
  repo?: string
  parent?: string
  cwd?: string
}

export type CloseResult = {
  id: string
  repo: string
  slug: string
  folder: string
  archived: boolean
  state: Outcome
}

export type ReopenResult = {
  id: string
  repo: string
  slug: string
  folder: string
  reopened: boolean
  notices: string[]
}

export type IdeaResult = {
  id: string
  repo: string
  slug: string
  folder: string
  file: string
}

const OUTCOMES: Outcome[] = ["shipped", "dropped", "parked"]
const MAIN_MD = ["idea.md", "decisions.md", "plan.md", "board.md", "review.md", "STATE.md"]

function existsPath(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function configuredRepos(cfg: RootsConfig): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const roots of Object.values(cfg)) {
    if (!Array.isArray(roots)) continue
    for (const raw of roots) {
      if (typeof raw !== "string" || raw === "") continue
      const root = expandHome(raw)
      if (!existsSync(root)) continue
      for (const repo of findRepos(root)) {
        const abs = resolve(repo)
        if (seen.has(abs)) continue
        seen.add(abs)
        out.push(abs)
      }
    }
  }
  return out
}

// Real slugs carry ticket keys (AIH-10239); a leading letter/digit keeps the slug off argv flags and dotfiles.
export const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !slug.includes("..")
}
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function locate(id: string, cfg: RootsConfig): {
  repoRoot: string
  repo: string
  slug: string
  folder: string
  archived: boolean
} {
  const parts = id.split("/")
  if (
    parts.length !== 2 ||
    !REPO_RE.test(parts[0]) ||
    !isValidSlug(parts[1])
  ) {
    throw new Error(`invalid work item id: ${id} (expected <repo>/<slug>)`)
  }
  const [repo, slug] = parts
  const repos = configuredRepos(cfg).filter((repoRoot) => basename(repoRoot) === repo)
  if (repos.length > 1) {
    throw new Error(`ambiguous repo '${repo}': multiple roots have one (${repos.join(", ")})`)
  }
  if (repos.length === 1) {
    const repoRoot = repos[0]
    const active = join(repoRoot, ".agents/artifacts", slug)
    if (isRealDir(active)) return { repoRoot, repo, slug, folder: active, archived: false }
    const archived = join(repoRoot, ".agents/archive", slug)
    if (isRealDir(archived)) return { repoRoot, repo, slug, folder: archived, archived: true }
  }
  throw new Error(`no work item: ${id}`)
}

/** The folder's primary Markdown artifact, or null when it has none (e.g. legacy Org). */
function mainMd(folder: string): string | null {
  for (const name of MAIN_MD) {
    const path = join(folder, name)
    if (existsSync(path)) return path
  }
  let names: string[] = []
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => e.name)
      .sort()
  } catch {
    return null
  }
  return names.length > 0 ? join(folder, names[0]) : null
}

function withFrontmatter(text: string, updates: Record<string, string>): string {
  const { fields, body } = parse(text)
  const next: Field[] = fields.map(([k, v]) => [k, v])
  for (const [key, value] of Object.entries(updates)) {
    const found = next.find(([k]) => k === key)
    if (found) found[1] = value
    else next.push([key, value])
  }
  return serialize(next, body)
}

function updateFrontmatter(file: string, updates: Record<string, string>): void {
  writeFileSync(file, withFrontmatter(readFileSync(file, "utf8"), updates))
}

export function close(
  id: string,
  outcome: Outcome,
  reason?: string,
  opts: LifecycleOptions = {},
): CloseResult {
  if (!OUTCOMES.includes(outcome)) {
    throw new Error(`invalid outcome: ${outcome} (expected shipped, dropped or parked)`)
  }
  if (reason !== undefined && /[\r\n]/.test(reason)) {
    throw new Error("reason must be a single line")
  }
  const cfg = opts.roots ?? loadRoots()
  const loc = locate(id, cfg)
  if (loc.archived) throw new Error(`item is already archived: ${id}`)
  const main = mainMd(loc.folder)

  const updates: Record<string, string> = { state: outcome }
  if (reason) updates.reason = reason

  if (outcome === "parked") {
    if (!main) throw new Error(`no Markdown artifact to record state in: ${loc.folder}`)
    updateFrontmatter(main, updates)
    return { id, repo: loc.repo, slug: loc.slug, folder: loc.folder, archived: false, state: outcome }
  }

  const dest = join(loc.repoRoot, ".agents/archive", loc.slug)
  if (existsPath(dest)) throw new Error(`archive destination already exists: ${dest}`)
  // Record the state before the move and restore it if the move fails, so an
  // archived folder never lacks its recorded outcome. Org-only folders have no
  // Markdown to record it in; the archive location alone says shipped.
  const original = main ? readFileSync(main, "utf8") : null
  if (main && original !== null) writeFileSync(main, withFrontmatter(original, updates))
  try {
    mkdirSync(dirname(dest), { recursive: true })
    renameSync(loc.folder, dest)
  } catch (err) {
    if (main && original !== null) writeFileSync(main, original)
    throw err
  }
  return { id, repo: loc.repo, slug: loc.slug, folder: dest, archived: true, state: outcome }
}

function defaultArtifactDir(): string {
  return fileURLToPath(new URL("../bin/artifact-dir", import.meta.url))
}

export function reopen(id: string, opts: LifecycleOptions = {}): ReopenResult {
  const cfg = opts.roots ?? loadRoots()
  const loc = locate(id, cfg)
  const runner = opts.artifactDir ?? defaultArtifactDir()
  let notices: string[] = []
  if (typeof runner === "function") {
    runner(loc.repoRoot, loc.slug)
  } else {
    const res = spawnSync(runner, [loc.slug], { cwd: loc.repoRoot, encoding: "utf8" })
    if (res.error) throw new Error(`artifact-dir failed: ${res.error.message}`)
    if (res.status !== 0) {
      const detail = (res.stderr || "").trim() || `exit ${res.status}`
      throw new Error(`artifact-dir failed for ${loc.slug}: ${detail}`)
    }
    notices = (res.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("ARTIFACT_DIR="))
  }

  const active = join(loc.repoRoot, ".agents/artifacts", loc.slug)
  if (!isRealDir(active)) throw new Error(`artifact-dir did not restore active folder: ${id}`)
  const main = mainMd(active)
  if (main) updateFrontmatter(main, { state: "", reason: "" })
  return { id, repo: loc.repo, slug: loc.slug, folder: active, reopened: loc.archived, notices }
}

/** Slug convention of bin/slug: ASCII, lowercase, hyphens, <= 40 chars cut on a word boundary. */
export function slugify(text: string): string {
  const ascii = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  let slug = ascii
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (slug.length > 40) {
    let cut = slug.slice(0, 40)
    if (slug[40] !== "-" && cut.includes("-")) cut = cut.slice(0, cut.lastIndexOf("-"))
    slug = cut.replace(/-+$/g, "")
  }
  if (!slug) throw new Error(`slugify: no letters or digits in '${text}'`)
  return slug
}

/**
 * `repo` is a path or a repo basename under the configured roots. Omitted uses
 * the git repo containing `cwd`; outside a repo it is an error, never a guess.
 */
function resolveIdeaRepo(repo: string | undefined, opts: IdeaOptions): string {
  if (repo !== undefined && repo.trim() !== "") {
    const named = expandHome(repo)
    const asPath = resolve(named)
    if (named.includes("/") || isRealDir(asPath)) {
      if (!isRealDir(asPath) || !existsPath(join(asPath, ".git"))) {
        throw new Error(`not a git repository: ${repo}`)
      }
      return asPath
    }
    const cfg = opts.roots ?? loadRoots()
    const matches = configuredRepos(cfg).filter((r) => basename(r) === repo)
    if (matches.length === 0) throw new Error(`no repo named '${repo}' under configured roots`)
    if (matches.length > 1) {
      throw new Error(`ambiguous repo '${repo}': use a path instead (${matches.join(", ")})`)
    }
    return matches[0]
  }

  let cur = resolve(opts.cwd ?? process.cwd())
  while (true) {
    if (existsPath(join(cur, ".git"))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  throw new Error("not inside a git repository; pass --repo <path|name>")
}

export function idea(title: string, opts: IdeaOptions = {}): IdeaResult {
  const clean = (title ?? "").trim()
  if (!clean) throw new Error("idea needs a non-empty title")
  if (/[\r\n]/.test(clean)) throw new Error("idea title must be a single line")
  if (opts.parent !== undefined && /[\r\n]/.test(opts.parent)) {
    throw new Error("parent must be a single line")
  }
  const slug = slugify(clean)
  const repoRoot = resolveIdeaRepo(opts.repo, opts)
  const repo = basename(repoRoot)
  const dir = join(repoRoot, ".agents/artifacts", slug)
  const archived = join(repoRoot, ".agents/archive", slug)
  if (existsPath(dir) || existsPath(archived)) {
    throw new Error(`work item slug already exists in ${repo}: ${slug}`)
  }

  const now = opts.now instanceof Date ? opts.now : new Date(opts.now ?? Date.now())
  const fields: Field[] = [
    ["title", clean],
    ["created", now.toISOString()],
    ["proposal", "unproposed"],
  ]
  if (opts.parent) fields.push(["parent", opts.parent])

  const parent = join(repoRoot, ".agents/artifacts")
  mkdirSync(parent, { recursive: true })
  try {
    mkdirSync(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`work item slug already exists in ${repo}: ${slug}`)
    }
    throw err
  }
  const file = join(dir, "idea.md")
  writeFileSync(file, serialize(fields, `\n# ${clean}\n`))
  return { id: `${repo}/${slug}`, repo, slug, folder: dir, file }
}
