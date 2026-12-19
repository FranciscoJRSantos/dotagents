import { spawnSync } from "node:child_process"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { parseBoard, slicesClosable } from "./flags.ts"
import type { Slice } from "./flags.ts"
import { parse, serialize } from "./frontmatter.ts"
import type { Field } from "./frontmatter.ts"
import { loadRoots } from "./roots.ts"
import { expandHome, findRepos, isRealDir, isWorktreeAgents } from "./scan.ts"
import type { RootsConfig } from "./scan.ts"

export type PandocRunner = (input: string, file: string) => string

export type MigrateOptions = {
  dryRun?: boolean
  stateDir?: string
  now?: Date | number
  pandoc?: string | PandocRunner
}

export type MigrateRootsOptions = MigrateOptions & {
  roots?: RootsConfig
  root?: string
}

export type FileMigration = {
  from: string
  to: string
  fields: Record<string, string>
}

export type FolderMigration = {
  id: string
  repo: string
  slug: string
  folder: string
  /** Folder-level identity fields applied to the top-level artifacts. */
  fields: Record<string, string>
  files: FileMigration[]
  gaps: string[]
  errors: string[]
  /** Whether the first cleanup after migration would archive this item. */
  closable: boolean
  noop: boolean
}

export type MigrationReport = {
  root: string
  dryRun: boolean
  backup: string | null
  folders: FolderMigration[]
  flat: Array<{ from: string; to: string }>
  handoffs: FileMigration[]
  states: FileMigration[]
  gaps: string[]
  /** `<path>: <why>` for `.agents/` entries the flat sweep left in place (also in gaps). */
  untouched: string[]
  errors: string[]
  firstCleanup: string[]
  summary: string
}

export type MigrateRootsReport = {
  dryRun: boolean
  roots: MigrationReport[]
  summary: string
}

const KEYWORD_RE = /^#\+([A-Za-z0-9_-]+):[ \t]*(.*?)\s*$/
const SKIP_KEYWORDS = new Set(["todo"])
const KNOWN_DIRS = new Set(["artifacts", "archive", "handoffs", "notes", "codemap"])
const KNOWN_FILES = new Set([
  "STATE.org",
  "STATE.md",
  "conventions.md",
  "review.md",
  ".gitignore",
  "system.md",
  "confluence.md",
  "project.yaml",
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
])
const FLAT_EXT_RE = /\.(md|org)$/
const IDENTITY_KEYS = ["ticket", "parent", "proposal", "state"] as const
const TOP_ORDER = ["idea", "decisions", "plan", "board", "review"]
const MD_ORDER = ["idea.md", "decisions.md", "plan.md", "board.md", "review.md"]
const JIRA_KEY_RE = /(?:^|[-_])([A-Za-z][A-Za-z0-9]+-[0-9]+)(?=$|[-_])/
const PARENT_RE = /\(parent\s+([A-Za-z][A-Za-z0-9]+-[0-9]+)\)/i
const AC_RE = /^\s*(?:- (?:\[[ X-]\] )?AC\d+(?: \([^)]*\))?:|\|\s*AC\d+\s*\|)/
const SLICE_HEADING_RE = /^\* (?:(TODO|DOING|DONE|SKIPPED)\s+)?Slice\s+(\d+):\s*(.*?)\s*$/
const BLOCK_BEGIN_RE = /^\s*#\+begin_[A-Za-z0-9_-]+(?:\s.*)?$/i
const BLOCK_END_RE = /^\s*#\+end_[A-Za-z0-9_-]+(?:\s.*)?$/i
const NUMERIC_LIST_RE = /^\d+(?: \d+)*$/

function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function isFileNotSymlink(path: string): boolean {
  try {
    const st = lstatSync(path)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function isDirectoryPath(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function ensureNewline(text: string): string {
  return text === "" || text.endsWith("\n") ? text : text + "\n"
}

type Converted = { org: string; md: string; text: string }

/**
 * Write every .md, then unlink every .org, each .md keeping its source mtime so
 * staleness survives migration. A failed write removes the .md files already
 * written and keeps all the .org, so a folder is never half converted.
 */
function commitConverted(entries: Converted[]): void {
  const written: string[] = []
  try {
    for (const entry of entries) {
      const mtime = statSync(entry.org).mtime
      writeFileSync(entry.md, entry.text)
      written.push(entry.md)
      utimesSync(entry.md, mtime, mtime)
    }
  } catch (err) {
    for (const md of written) {
      try {
        unlinkSync(md)
      } catch {
        // best effort: the .org is still there
      }
    }
    throw err
  }
  for (const entry of entries) unlinkSync(entry.org)
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function defaultStateDir(): string {
  return join(homedir(), ".local/share/work-index")
}

function extractKeywords(text: string): { fields: Field[]; stripped: string } {
  const fields: Field[] = []
  const seen = new Set<string>()
  const kept: string[] = []
  let blockDepth = 0
  for (const line of text.split(/\r?\n/)) {
    if (blockDepth > 0) {
      kept.push(line)
      if (BLOCK_BEGIN_RE.test(line)) blockDepth++
      else if (BLOCK_END_RE.test(line)) blockDepth = Math.max(0, blockDepth - 1)
      continue
    }
    if (BLOCK_BEGIN_RE.test(line)) {
      blockDepth++
      kept.push(line)
      continue
    }
    const match = KEYWORD_RE.exec(line)
    if (!match) {
      kept.push(line)
      continue
    }
    const key = match[1].toLowerCase()
    const value = match[2].trim()
    if (!SKIP_KEYWORDS.has(key) && value && !seen.has(key)) {
      fields.push([key, value])
      seen.add(key)
    }
  }
  return { fields, stripped: kept.join("\n") }
}

function fieldValue(fields: Field[], key: string): string {
  for (const [k, v] of fields) {
    if (k === key) return v
  }
  return ""
}

function fieldsToRecord(fields: Field[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of fields) {
    if (!(key in out)) out[key] = value
  }
  return out
}

function addIdentity(fields: Field[], identity: Record<string, string>): Field[] {
  const next: Field[] = fields.map(([key, value]) => [key, value])
  const present = new Set(next.map(([key]) => key))
  for (const key of IDENTITY_KEYS) {
    const value = identity[key]
    if (value && !present.has(key)) {
      next.push([key, value])
      present.add(key)
    }
  }
  return next
}

function walkOrgFiles(dir: string): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const out: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkOrgFiles(abs))
    } else if (entry.isFile() && entry.name.endsWith(".org")) {
      out.push(abs)
    }
  }
  return out
}

function orderedOrgFiles(folder: string): string[] {
  let entries
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const top: string[] = []
  const nested: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const abs = join(folder, entry.name)
    if (entry.isDirectory()) {
      nested.push(...walkOrgFiles(abs))
    } else if (entry.isFile() && entry.name.endsWith(".org")) {
      top.push(abs)
    }
  }
  const rank = (abs: string) => {
    const i = TOP_ORDER.indexOf(basename(abs, ".org"))
    return i === -1 ? TOP_ORDER.length : i
  }
  top.sort((a, b) => rank(a) - rank(b) || basename(a).localeCompare(basename(b)))
  nested.sort((a, b) => a.localeCompare(b))
  return [...top, ...nested]
}

function existingMdFields(folder: string): Record<string, string> {
  let names: string[] = []
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.isSymbolicLink() && e.name.endsWith(".md"))
      .map((e) => e.name)
  } catch {
    return {}
  }
  const rank = (name: string) => {
    const i = MD_ORDER.indexOf(name)
    return i === -1 ? MD_ORDER.length : i
  }
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const out: Record<string, string> = {}
  for (const name of names) {
    let fields: Field[]
    try {
      fields = parse(readFileSync(join(folder, name), "utf8")).fields
    } catch {
      continue
    }
    for (const key of IDENTITY_KEYS) {
      if (out[key]) continue
      const value = fieldValue(fields, key)
      if (value) out[key] = value
    }
  }
  return out
}

function collectIdentity(
  orgPaths: string[],
  orgData: Map<string, { fields: Field[]; stripped: string; text: string }>,
  mdFields: Record<string, string>,
  slug: string,
): { identity: Record<string, string>; ticketFromSlug: boolean } {
  const values: Record<string, string> = {}
  for (const key of IDENTITY_KEYS) {
    for (const abs of orgPaths) {
      const value = fieldValue(orgData.get(abs)!.fields, key)
      if (value) {
        values[key] = value
        break
      }
    }
    if (!values[key] && mdFields[key]) values[key] = mdFields[key]
  }

  let ticket = values.ticket
  let ticketFromSlug = false
  if (!ticket) {
    const match = JIRA_KEY_RE.exec(slug)
    if (match) {
      ticket = match[1].toUpperCase()
      ticketFromSlug = true
    }
  }

  let parent = values.parent
  if (!parent) {
    for (const abs of orgPaths) {
      const match = PARENT_RE.exec(orgData.get(abs)!.text)
      if (match) {
        parent = match[1].toUpperCase()
        break
      }
    }
  }

  const proposal = values.proposal || (!ticket ? "unproposed" : "")
  const state = values.state || ""

  const identity: Record<string, string> = {}
  if (ticket) identity.ticket = ticket
  if (parent) identity.parent = parent
  if (proposal) identity.proposal = proposal
  if (state) identity.state = state
  return { identity, ticketFromSlug }
}

function planNumbersAcs(folder: string): boolean {
  for (const name of ["plan.md", "plan.org"]) {
    const file = join(folder, name)
    if (!isFileNotSymlink(file)) continue
    try {
      if (readFileSync(file, "utf8").split(/\r?\n/).some((line) => AC_RE.test(line))) {
        return true
      }
    } catch {
      // ignore unreadable plan
    }
  }
  return false
}

type OrgSlice = {
  num: number
  title: string
  status: string
  mode: string
  blocks: string
  blocked_by: string
  acs: string
  commit: string
  body: string
  gaps: string[]
}

type ParsedOrgBoard = { slices: OrgSlice[]; extra: string; gaps: string[] }

function parseOrgBoard(text: string): ParsedOrgBoard {
  const preamble: string[] = []
  const segments: Array<{ heading: string; lines: string[] }> = []
  let cur: { heading: string; lines: string[] } | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/^\* /.test(line)) {
      if (cur) segments.push(cur)
      cur = { heading: line, lines: [] }
    } else if (cur) {
      cur.lines.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (cur) segments.push(cur)

  const slices: OrgSlice[] = []
  const extra: string[] = []
  const headingGaps: string[] = []
  if (preamble.join("\n").trim() !== "") extra.push(preamble.join("\n"))
  let expected = 1

  for (const segment of segments) {
    const head = SLICE_HEADING_RE.exec(segment.heading)
    if (!head) {
      if (/^\* (?:[A-Z]+ )?Slice/.test(segment.heading)) {
        headingGaps.push(`slice heading not in shape: ${segment.heading}`)
      }
      extra.push([segment.heading, ...segment.lines].join("\n"))
      continue
    }
    const num = Number(head[2])
    const gaps: string[] = []
    const props: Record<string, string> = {}
    const bodyLines: string[] = []
    let inDrawer = false
    for (const line of segment.lines) {
      const trimmed = line.trim()
      if (trimmed === ":PROPERTIES:") {
        inDrawer = true
        continue
      }
      if (inDrawer) {
        if (trimmed === ":END:") {
          inDrawer = false
          continue
        }
        const prop = /^:([A-Za-z0-9_-]+):\s?(.*)$/.exec(trimmed)
        if (prop) {
          const key = prop[1].toUpperCase().replace(/-/g, "_")
          if (key in props) {
            gaps.push(`slice ${num} duplicate key: ${key.toLowerCase()}`)
          } else {
            props[key] = prop[2].trim()
          }
        }
        continue
      }
      bodyLines.push(line)
    }
    if (num !== expected) {
      gaps.push(`slice numbering: expected Slice ${expected}, found Slice ${num}`)
    }
    expected = num + 1
    const status = head[1] ?? (props.STATUS || "").toUpperCase()
    let finalStatus = status
    if (!["TODO", "DOING", "DONE", "SKIPPED"].includes(finalStatus)) {
      if (finalStatus) gaps.push(`slice ${num}: bad status '${finalStatus}' defaulted to TODO`)
      else gaps.push(`slice ${num}: status missing, defaulted to TODO`)
      finalStatus = "TODO"
    }
    const rawMode = (props.MODE || "afk").toLowerCase()
    let mode = rawMode
    if (!["afk", "hitl"].includes(mode)) {
      gaps.push(`slice ${num}: bad mode '${rawMode}' defaulted to afk`)
      mode = "afk"
    }
    const clean = (value: string | undefined) => (value ?? "").trim().replace(/\s+/g, " ")
    const blocks = clean(props.BLOCKS)
    const blocked_by = clean(props.BLOCKED_BY)
    if (blocks && !NUMERIC_LIST_RE.test(blocks)) {
      gaps.push(`slice ${num} non-numeric blocks: ${blocks}`)
    }
    if (blocked_by && !NUMERIC_LIST_RE.test(blocked_by)) {
      gaps.push(`slice ${num} non-numeric blocked_by: ${blocked_by}`)
    }
    slices.push({
      num,
      title: head[3].trim(),
      status: finalStatus,
      mode,
      blocks,
      blocked_by,
      acs: clean(props.ACS),
      commit: clean(props.COMMIT),
      body: bodyLines.join("\n"),
      gaps,
    })
  }
  return { slices, extra: extra.join("\n\n"), gaps: headingGaps }
}

function demoteHeadings(gfm: string): string {
  let fenced = false
  return gfm
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        fenced = !fenced
        return line
      }
      if (!fenced && /^#{1,5} /.test(line)) return "#" + line
      return line
    })
    .join("\n")
}

function renderBoardOrg(
  strippedOrg: string,
  fields: Field[],
  slug: string,
  pandoc: PandocRunner,
  file: string,
): string {
  const parsed = parseOrgBoard(strippedOrg)
  const title = fieldValue(fields, "title") || `Board: ${slug}`
  const heading = title.startsWith("Board:") ? `# ${title}` : `# Board: ${title}`
  const sections: string[] = [heading]
  if (parsed.extra.trim() !== "") {
    const converted = demoteHeadings(pandoc(parsed.extra, file)).trim()
    if (converted) sections.push(converted)
  }
  for (const slice of parsed.slices) {
    const keys = [
      `- status: ${slice.status}`,
      `- mode: ${slice.mode}`,
      `- blocks: ${slice.blocks}`,
      `- blocked_by: ${slice.blocked_by}`,
      `- acs: ${slice.acs}`,
      `- commit: ${slice.commit}`,
    ]
      .map((line) => line.replace(/:\s+$/, ":"))
      .join("\n")
    const parts = [`## Slice ${slice.num}: ${slice.title}`, keys]
    if (slice.body.trim() !== "") {
      const converted = demoteHeadings(pandoc(slice.body, file)).trim()
      if (converted) parts.push(converted)
    }
    sections.push(parts.join("\n\n"))
  }
  return sections.join("\n\n") + "\n"
}

function makePandoc(opt?: string | PandocRunner): PandocRunner {
  if (typeof opt === "function") return opt
  const bin = opt ?? "pandoc"
  return (input: string, file: string) => {
    const res = spawnSync(bin, ["-f", "org", "-t", "gfm"], {
      input,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
    if (res.error) throw new Error(`pandoc failed for ${file}: ${res.error.message}`)
    if (res.status !== 0) {
      const detail = (res.stderr || "").trim() || `exit ${res.status}`
      throw new Error(`pandoc failed for ${file}: ${detail}`)
    }
    return res.stdout
  }
}

function preflightPandoc(opt?: string | PandocRunner): void {
  if (typeof opt === "function") return
  const bin = opt ?? "pandoc"
  const res = spawnSync(bin, ["--version"], { encoding: "utf8" })
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : (res.stderr || "").trim()
    throw new Error(
      `pandoc not found — install it (dnf install pandoc); migration needs it${detail ? ` (${detail})` : ""}`,
    )
  }
}

function migrationTargets(absRoot: string): string[] {
  const targets = new Set<string>()
  for (const repo of findRepos(absRoot)) targets.add(resolve(repo))
  if (isRealDir(join(absRoot, ".agents"))) targets.add(absRoot)
  return [...targets]
    .filter((target) => isRealDir(join(target, ".agents")) && !isWorktreeAgents(target))
    .sort((a, b) => relative(absRoot, a).localeCompare(relative(absRoot, b)))
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")
}

function writeBackup(
  absRoot: string,
  targets: string[],
  stateDir: string,
  now: Date,
): string | null {
  const rels = targets
    .map((target) => relative(absRoot, join(target, ".agents")))
    .filter((rel) => rel !== "")
  if (rels.length === 0) return null
  const dir = join(stateDir, "backups")
  mkdirSync(dir, { recursive: true })
  const base = `${basename(absRoot) || "root"}-agents-${timestamp(now)}`
  let backup = join(dir, `${base}.tar.gz`)
  let n = 2
  while (existsSync(backup)) backup = join(dir, `${base}-${n++}.tar.gz`)
  const res = spawnSync("tar", ["-czf", backup, "-C", absRoot, "--", ...rels], {
    encoding: "utf8",
  })
  if (res.error) throw new Error(`cannot write tarball ${backup}: ${res.error.message}`)
  if (res.status !== 0) {
    const detail = (res.stderr || "").trim() || `exit ${res.status}`
    throw new Error(`cannot write tarball ${backup}: ${detail}`)
  }
  return backup
}

function migrateFolder(
  target: string,
  folder: string,
  absRoot: string,
  dryRun: boolean,
  pandoc: PandocRunner,
): FolderMigration {
  const repo = basename(target)
  const slug = basename(folder)
  const id = `${repo}/${slug}`
  const orgPaths = orderedOrgFiles(folder)
  const orgData = new Map<string, { fields: Field[]; stripped: string; text: string }>()
  for (const abs of orgPaths) {
    const text = readFileSync(abs, "utf8")
    const extracted = extractKeywords(text)
    orgData.set(abs, { fields: extracted.fields, stripped: extracted.stripped, text })
  }
  const { identity, ticketFromSlug } = collectIdentity(
    orgPaths,
    orgData,
    existingMdFields(folder),
    slug,
  )
  const planNumbers = planNumbersAcs(folder)
  const errors: string[] = []
  const gaps: string[] = []
  const files: FileMigration[] = []
  const boardOrg = join(folder, "board.org")
  const boardMd = join(folder, "board.md")

  if (orgPaths.length > 0) {
    if (!identity.ticket) {
      gaps.push("ticket: no #+TICKET: and no Jira key in slug (proposal: unproposed)")
    } else if (ticketFromSlug) {
      gaps.push(`ticket: derived from slug (${identity.ticket}), verify`)
    }
    if (!identity.parent) {
      gaps.push("parent: not stated in text (`(parent KEY)`)")
    }
    if (orgData.has(boardOrg)) {
      const parsed = parseOrgBoard(orgData.get(boardOrg)!.stripped)
      for (const gap of parsed.gaps) gaps.push(`board: ${gap}`)
      for (const slice of parsed.slices) {
        for (const gap of slice.gaps) gaps.push(`board: ${gap}`)
        if (planNumbers && !slice.acs) {
          gaps.push(`board: slice ${slice.num} has no acs (plan numbers its criteria)`)
        }
      }
    }
  }

  const pending: Converted[] = []
  for (const abs of orgPaths) {
    const data = orgData.get(abs)!
    const dest = abs.replace(/\.org$/, ".md")
    if (pathExists(dest)) {
      errors.push(
        `conflict: ${relative(absRoot, dest)} already exists; left ${relative(absRoot, abs)} untouched`,
      )
      continue
    }
    let fields: Field[] = data.fields.map(([key, value]) => [key, value])
    if (dirname(abs) === folder) fields = addIdentity(fields, identity)
    if (abs === boardOrg && !fieldValue(fields, "title")) {
      fields.push(["title", `Board: ${slug}`])
    }
    fields = fields.map(([key, value]) =>
      key === "spec" && value.endsWith(".org") ? [key, value.replace(/\.org$/, ".md")] : [key, value],
    )
    files.push({
      from: relative(absRoot, abs),
      to: relative(absRoot, dest),
      fields: fieldsToRecord(fields),
    })
    if (dryRun) continue
    const rel = relative(absRoot, abs)
    let body: string
    if (abs === boardOrg) {
      body = renderBoardOrg(data.stripped, fields, slug, pandoc, rel)
    } else {
      const converted = data.stripped.trim() === "" ? "" : pandoc(data.stripped, rel)
      body = ensureNewline(converted)
    }
    pending.push({ org: abs, md: dest, text: serialize(fields, body) })
  }
  if (!dryRun) commitConverted(pending)

  // Simulate the state after conversion to report what the first cleanup archives.
  let slices: Slice[] = []
  if (isFileNotSymlink(boardMd)) {
    try {
      slices = parseBoard(readFileSync(boardMd, "utf8"), false)
    } catch {
      slices = []
    }
  } else if (isFileNotSymlink(boardOrg)) {
    const data = orgData.get(boardOrg)
    if (data) {
      try {
        slices = parseOrgBoard(data.stripped).slices.map((slice) => ({
          status: slice.status,
          commit: slice.commit,
        }))
      } catch {
        slices = []
      }
    }
  }
  const manualState = identity.state
  const closable =
    manualState !== "parked" &&
    manualState !== "dropped" &&
    slicesClosable(target, slices, identity.ticket ?? null, slug)

  return {
    id,
    repo,
    slug,
    folder,
    fields: identity,
    files,
    gaps,
    errors,
    closable,
    noop: files.length === 0 && errors.length === 0,
  }
}

function convertState(
  target: string,
  absRoot: string,
  dryRun: boolean,
  pandoc: PandocRunner,
  errors: string[],
): FileMigration | null {
  const org = join(target, ".agents/STATE.org")
  const md = join(target, ".agents/STATE.md")
  if (!isFileNotSymlink(org)) return null
  if (pathExists(md)) {
    errors.push(
      `conflict: ${relative(absRoot, md)} already exists; left ${relative(absRoot, org)} untouched`,
    )
    return null
  }
  const { fields, stripped } = extractKeywords(readFileSync(org, "utf8"))
  const record: FileMigration = {
    from: relative(absRoot, org),
    to: relative(absRoot, md),
    fields: fieldsToRecord(fields),
  }
  if (!dryRun) {
    try {
      const converted = stripped.trim() === "" ? "" : pandoc(stripped, record.from)
      commitConverted([{ org, md, text: serialize(fields, ensureNewline(converted)) }])
    } catch (err) {
      errors.push(`${record.from}: ${errorMessage(err)}`)
      return null
    }
  }
  return record
}

function convertHandoffs(
  target: string,
  absRoot: string,
  dryRun: boolean,
  pandoc: PandocRunner,
  errors: string[],
): FileMigration[] {
  const handoffs = join(target, ".agents/handoffs")
  if (!isRealDir(handoffs)) return []
  let entries
  try {
    entries = readdirSync(handoffs, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const out: FileMigration[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".org")) continue
    const org = join(handoffs, entry.name)
    const md = join(handoffs, entry.name.replace(/\.org$/, ".md"))
    if (pathExists(md)) {
      errors.push(
        `conflict: ${relative(absRoot, md)} already exists; left ${relative(absRoot, org)} untouched`,
      )
      continue
    }
    const { fields, stripped } = extractKeywords(readFileSync(org, "utf8"))
    const record: FileMigration = {
      from: relative(absRoot, org),
      to: relative(absRoot, md),
      fields: fieldsToRecord(fields),
    }
    if (!dryRun) {
      try {
        const converted = stripped.trim() === "" ? "" : pandoc(stripped, record.from)
        commitConverted([{ org, md, text: serialize(fields, ensureNewline(converted)) }])
      } catch (err) {
        errors.push(`${record.from}: ${errorMessage(err)}`)
        continue
      }
    }
    out.push(record)
  }
  return out
}

/** A tracked file is someone's maintained doc; outside a git repo nothing is tracked. */
function gitTracked(repo: string, rel: string): boolean {
  const res = spawnSync("git", ["ls-files", "--error-unmatch", "--", rel], {
    cwd: repo,
    encoding: "utf8",
  })
  return res.status === 0
}

/**
 * Move loose, untracked top-level .md/.org files under `.agents/` to archive/legacy-flat.
 * Anything else unknown (skills, scripts, memory, other files) is someone's
 * live tooling, so it stays put and is listed in `untouched`.
 */
function moveFlatFiles(
  target: string,
  absRoot: string,
  dryRun: boolean,
  errors: string[],
  untouched: string[],
): Array<{ from: string; to: string }> {
  const agents = join(target, ".agents")
  let entries
  try {
    entries = readdirSync(agents, { withFileTypes: true })
  } catch {
    return []
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const moved: Array<{ from: string; to: string }> = []
  for (const entry of entries) {
    const name = entry.name
    if (name.startsWith(".")) continue
    if (entry.isDirectory() && KNOWN_DIRS.has(name)) continue
    if (entry.isFile() && KNOWN_FILES.has(name)) continue
    const source = join(agents, name)
    if (!entry.isFile() || !FLAT_EXT_RE.test(name)) {
      untouched.push(`${relative(absRoot, source)}: left untouched (not a loose .md/.org file)`)
      continue
    }
    if (gitTracked(target, `.agents/${name}`)) {
      untouched.push(`${relative(absRoot, source)}: left untouched (git-tracked)`)
      continue
    }
    const dest = join(agents, "archive/legacy-flat", name)
    if (pathExists(dest)) {
      errors.push(
        `conflict: ${relative(absRoot, dest)} already exists; left ${relative(absRoot, source)} untouched`,
      )
      continue
    }
    const record = { from: relative(absRoot, source), to: relative(absRoot, dest) }
    if (!dryRun) {
      try {
        mkdirSync(dirname(dest), { recursive: true })
        renameSync(source, dest)
      } catch (err) {
        errors.push(`${record.from}: ${errorMessage(err)}`)
        continue
      }
    }
    moved.push(record)
  }
  return moved
}

export function migrate(root: string, opts: MigrateOptions = {}): MigrationReport {
  const dryRun = Boolean(opts.dryRun)
  const absRoot = resolve(expandHome(root))
  if (!isDirectoryPath(absRoot)) throw new Error(`root not found: ${root}`)
  const stateDir = opts.stateDir ?? defaultStateDir()
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now ?? Date.now())
  const pandoc = makePandoc(opts.pandoc)
  const targets = migrationTargets(absRoot)

  let backup: string | null = null
  if (!dryRun) {
    preflightPandoc(opts.pandoc)
    backup = writeBackup(absRoot, targets, stateDir, now)
  }

  const folders: FolderMigration[] = []
  const flat: Array<{ from: string; to: string }> = []
  const handoffs: FileMigration[] = []
  const states: FileMigration[] = []
  const errors: string[] = []
  const untouched: string[] = []

  for (const target of targets) {
    const artifacts = join(target, ".agents/artifacts")
    if (isRealDir(artifacts)) {
      let entries
      try {
        entries = readdirSync(artifacts, { withFileTypes: true })
      } catch {
        entries = []
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        if (entry.name.startsWith(".")) continue
        const folder = join(artifacts, entry.name)
        if (!isRealDir(folder)) continue
        let report: FolderMigration
        try {
          report = migrateFolder(target, folder, absRoot, dryRun, pandoc)
        } catch (err) {
          report = {
            id: `${basename(target)}/${entry.name}`,
            repo: basename(target),
            slug: entry.name,
            folder,
            fields: {},
            files: [],
            gaps: [],
            errors: [errorMessage(err)],
            closable: false,
            noop: false,
          }
        }
        for (const err of report.errors) errors.push(`${report.id}: ${err}`)
        folders.push(report)
      }
    }

    const stateRecord = convertState(target, absRoot, dryRun, pandoc, errors)
    if (stateRecord) states.push(stateRecord)
    handoffs.push(...convertHandoffs(target, absRoot, dryRun, pandoc, errors))
    flat.push(...moveFlatFiles(target, absRoot, dryRun, errors, untouched))
  }

  folders.sort((a, b) => a.id.localeCompare(b.id))
  handoffs.sort((a, b) => a.from.localeCompare(b.from))
  states.sort((a, b) => a.from.localeCompare(b.from))
  flat.sort((a, b) => a.from.localeCompare(b.from))
  const gaps: string[] = []
  for (const folder of folders) {
    for (const gap of folder.gaps) gaps.push(`${folder.id}: ${gap}`)
  }
  untouched.sort()
  gaps.push(...untouched)
  const firstCleanup = folders
    .filter((folder) => folder.closable)
    .map((folder) => folder.id)
    .sort()

  const convertedCount = folders.reduce((n, f) => n + f.files.length, 0)
  const summary = dryRun
    ? `work migrate (dry run): ${folders.length} folders, ${convertedCount} files to convert, ${gaps.length} gaps, ${firstCleanup.length} closable`
    : `work migrate: ${folders.length} folders, ${convertedCount} files converted, ${gaps.length} gaps, ${firstCleanup.length} closable`

  return {
    root: absRoot,
    dryRun,
    backup,
    folders,
    flat,
    handoffs,
    states,
    gaps,
    untouched,
    errors,
    firstCleanup,
    summary,
  }
}

export function migrateRoots(opts: MigrateRootsOptions = {}): MigrateRootsReport {
  const dryRun = Boolean(opts.dryRun)
  const explicitRoot = opts.root !== undefined
  const rawRoots: string[] = []
  if (explicitRoot) {
    const value = opts.root!.trim()
    if (value === "") throw new Error("root not found: (empty)")
    rawRoots.push(value)
  } else {
    const cfg = opts.roots ?? loadRoots()
    for (const list of Object.values(cfg)) {
      if (!Array.isArray(list)) continue
      for (const raw of list) {
        if (typeof raw === "string" && raw !== "") rawRoots.push(raw)
      }
    }
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const raw of rawRoots) {
    const abs = resolve(expandHome(raw))
    if (seen.has(abs)) continue
    seen.add(abs)
    if (!isDirectoryPath(abs)) {
      if (explicitRoot) throw new Error(`root not found: ${raw}`)
      continue
    }
    unique.push(raw)
  }

  const { roots: _roots, root: _root, ...base } = opts
  const reports = unique.map((raw) => migrate(raw, { ...base, dryRun }))
  const folders = reports.reduce((n, r) => n + r.folders.length, 0)
  const files = reports.reduce(
    (n, r) => n + r.folders.reduce((m, f) => m + f.files.length, 0),
    0,
  )
  const gaps = reports.reduce((n, r) => n + r.gaps.length, 0)
  const closable = reports.reduce((n, r) => n + r.firstCleanup.length, 0)
  const summary = dryRun
    ? `work migrate (dry run): ${reports.length} roots, ${folders} folders, ${files} files to convert, ${gaps} gaps, ${closable} closable`
    : `work migrate: ${reports.length} roots, ${folders} folders, ${files} files converted, ${gaps} gaps, ${closable} closable`
  return { dryRun, roots: reports, summary }
}

export function renderMigrationReport(report: MigrateRootsReport): string {
  const lines: string[] = []
  for (const root of report.roots) {
    const where = root.dryRun
      ? "  dry run: no backup written"
      : root.backup
        ? `  backup ${root.backup}`
        : "  no backup needed (no targets)"
    lines.push(`root ${root.root}`)
    lines.push(where)
    if (root.firstCleanup.length > 0) {
      lines.push(`  first cleanup would archive: ${root.firstCleanup.join(", ")}`)
    } else {
      lines.push("  first cleanup would archive: none")
    }
    for (const folder of root.folders) {
      if (folder.noop) {
        lines.push(`  ${folder.id}  (no-op: already Markdown)`)
        continue
      }
      const fieldText =
        Object.entries(folder.fields)
          .map(([key, value]) => `${key}=${value}`)
          .join(" ") || "-"
      const cleanup = folder.closable ? "  [first cleanup: archive]" : ""
      lines.push(`  ${folder.id}  fields: ${fieldText}${cleanup}`)
      for (const file of folder.files) {
        const fileFields = Object.entries(file.fields)
          .map(([key, value]) => `${key}=${value}`)
          .join(" ")
        lines.push(`    ${file.from} -> ${file.to}  fields: ${fileFields}`)
      }
      for (const gap of folder.gaps) lines.push(`    GAP ${gap}`)
    }
    for (const handoff of root.handoffs) {
      lines.push(`  handoff ${handoff.from} -> ${handoff.to}`)
    }
    for (const state of root.states) {
      lines.push(`  state ${state.from} -> ${state.to}`)
    }
    for (const entry of root.flat) {
      lines.push(`  flat ${entry.from} -> ${entry.to}`)
    }
    for (const entry of root.untouched ?? []) lines.push(`  GAP ${entry}`)
    for (const err of root.errors) lines.push(`  ERROR ${err}`)
  }
  lines.push(report.summary)
  return lines.join("\n")
}
