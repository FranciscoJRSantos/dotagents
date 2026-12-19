import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import type { Item } from "./scan.ts"

const DAY_MS = 24 * 60 * 60 * 1000
// Only a hex sha reaches git, so a board value can never be read as an option or a ref name.
const SHA_RE = /^[0-9a-f]{4,40}$/i

export function isStale(item: Item, now: number | Date = Date.now(), days = 21): boolean {
  if (item.state === "parked" || item.state === "shipped" || item.state === "dropped") {
    return false
  }
  const changed = typeof item.lastChange === "number" ? item.lastChange : Date.parse(item.lastChange)
  if (Number.isNaN(changed)) return false
  const nowMs = now instanceof Date ? now.getTime() : now
  return nowMs - changed > days * DAY_MS
}

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return null
  }
}

function isAncestor(repo: string, rev: string, of: string): boolean {
  return git(repo, ["merge-base", "--is-ancestor", rev, of]) !== null
}

export function defaultBranch(repo: string): string | null {
  const originHead = git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
  if (originHead) {
    const name = originHead.replace(/^origin\//, "")
    if (name) return name
  }
  for (const name of ["main", "master"]) {
    if (git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`]) !== null) {
      return name
    }
  }
  return null
}

export type Slice = { status: string; commit: string }

/** Parse the fixed line-oriented slices of board.md (or legacy Org board.org). */
export function parseBoard(text: string, org: boolean): Slice[] {
  const slices: Slice[] = []
  let cur: Slice | null = null
  let seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    if (org) {
      const head = /^\* (TODO|DOING|DONE|SKIPPED) Slice\b/.exec(line)
      if (head) {
        cur = { status: head[1], commit: "" }
        slices.push(cur)
        continue
      }
      const commit = /^\s*:COMMIT:\s*(\S+)/.exec(line)
      if (cur && commit) cur.commit = commit[1]
    } else {
      if (/^## /.test(line)) {
        cur = /^## Slice\s+\d+:/.test(line) ? { status: "", commit: "" } : null
        if (cur) slices.push(cur)
        seen = new Set()
        continue
      }
      if (!cur) continue
      const kv = /^- (status|commit):\s*(\S*)/.exec(line)
      if (kv && !seen.has(kv[1])) {
        seen.add(kv[1])
        cur[kv[1] as "status" | "commit"] = kv[2]
      }
    }
  }
  return slices
}

function boardPath(item: Item, repo: string): string | null {
  for (const name of ["board.md", "board.org"]) {
    const found = item.files.find((f) => basename(f) === name)
    if (found) {
      const full = join(repo, found)
      if (existsSync(full)) return full
    }
    for (const where of ["artifacts", "archive"]) {
      const fallback = join(repo, ".agents", where, item.slug, name)
      if (existsSync(fallback)) return fallback
    }
  }
  return null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** The token names the branch, i.e. it appears whole, not inside a longer word. */
function namedBy(branch: string, token: string): boolean {
  if (!token) return false
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegExp(token)}(?=$|[^a-z0-9])`)
  return re.test(branch)
}

function workBranchMerged(
  repo: string,
  branch: string,
  ticketValue: string | null,
  slugValue: string,
): boolean {
  const refs = git(repo, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    "refs/heads",
    "refs/remotes",
  ])
  if (!refs) return false
  const branchTip = git(repo, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`])
  const ticket = ticketValue?.toLowerCase() ?? ""
  const slug = slugValue.toLowerCase()
  const candidates: Array<{ ref: string; lower: string }> = []
  for (const line of refs.split("\n").filter(Boolean)) {
    const [sha, ref] = line.split(" ", 2)
    const short = ref.replace(/^refs\/(heads|remotes)\//, "")
    if (short.endsWith("/HEAD") || short === branch || short === `origin/${branch}`) continue
    // A branch still at the default tip has no work of its own, so it proves nothing.
    if (branchTip && sha === branchTip) continue
    candidates.push({ ref, lower: short.toLowerCase() })
  }
  // A tip on the default branch's first-parent line is either an old commit
  // the branch was cut from or a fast-forward; neither shows the branch's own
  // work landed. Only a tip brought in through a merge commit's side counts.
  let mainline: Set<string> | null = null
  const merged = (ref: string): boolean => {
    if (!isAncestor(repo, ref, branch)) return false
    const tip = git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    if (!tip) return false
    mainline ??= new Set((git(repo, ["rev-list", "--first-parent", branch]) ?? "").split("\n"))
    return !mainline.has(tip)
  }
  // A ticket names the work more precisely than a slug, so it is tried first.
  for (const token of [ticket, slug]) {
    for (const { ref, lower } of candidates) {
      if (namedBy(lower, token) && merged(ref)) return true
    }
  }
  return false
}

/**
 * All slices DONE/SKIPPED (with at least one DONE), and either every DONE
 * commit is an ancestor of the default branch or a branch named after the
 * ticket or slug is merged into it. Takes parsed slices so migration can
 * simulate closability before writing converted boards.
 */
export function slicesClosable(
  repo: string,
  slices: Slice[],
  ticket: string | null,
  slug: string,
): boolean {
  const done = slices.filter((s) => s.status === "DONE")
  const terminal = done.length + slices.filter((s) => s.status === "SKIPPED").length
  if (slices.length === 0 || done.length === 0 || terminal !== slices.length) return false

  const branch = defaultBranch(repo)
  if (!branch) return false

  const commitsOk = done.every(
    (s) => SHA_RE.test(s.commit) && isAncestor(repo, s.commit, branch),
  )
  if (commitsOk) return true

  return workBranchMerged(repo, branch, ticket, slug)
}

/**
 * All slices DONE, and either every slice commit is an ancestor of the default
 * branch or a branch named after the ticket or slug is merged into it.
 */
export function isClosable(item: Item, repo: string): boolean {
  if (item.state !== "built") return false
  if (item.slices.total <= 0 || item.slices.done <= 0) return false
  const path = boardPath(item, repo)
  if (!path) return false
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return false
  }
  const slices = parseBoard(text, path.endsWith(".org"))
  return slicesClosable(repo, slices, item.ticket, item.slug)
}
