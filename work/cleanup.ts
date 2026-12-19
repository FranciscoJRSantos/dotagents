import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { close } from "./lifecycle.ts"
import { loadRoots } from "./roots.ts"
import { scanRoots } from "./scan.ts"
import type { RootsConfig } from "./scan.ts"

export type NotifyFn = (title: string, body: string) => void

export type CleanupOptions = {
  dryRun?: boolean
  roots?: RootsConfig
  stateDir?: string
  notify?: NotifyFn
  now?: Date | number
}

export type CleanupReport = {
  date: string
  /** Path of the written report, or null for a dry run. */
  file: string | null
  archived: string[]
  suggested: string[]
  dryRun: boolean
  /** Single line for @standup. */
  summary: string
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function defaultNotify(title: string, body: string): void {
  try {
    const res = spawnSync("notify-send", [title, body], { encoding: "utf8" })
    if (res.error) {
      console.error(`work: warning: notify-send failed: ${res.error.message}`)
    } else if (res.status !== 0) {
      const detail = (res.stderr || "").trim() || `exit ${res.status}`
      console.error(`work: warning: notify-send failed: ${detail}`)
    }
  } catch (err) {
    console.error(`work: warning: notify-send failed: ${errorMessage(err)}`)
  }
}

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []
}

/** Union with an earlier same-day report so a second run never hides the first run's archive. */
function mergeSameDay(
  file: string,
  archived: string[],
  suggested: string[],
): { archived: string[]; suggested: string[] } {
  let earlier: Record<string, unknown> = {}
  try {
    const data = JSON.parse(readFileSync(file, "utf8"))
    if (data && typeof data === "object" && !Array.isArray(data)) earlier = data
  } catch {
    // no earlier report today, or an unreadable one: this run starts it afresh
  }
  const allArchived = [...new Set([...idList(earlier.archived), ...archived])]
  const done = new Set(allArchived)
  const allSuggested = [...new Set([...idList(earlier.suggested), ...suggested])].filter(
    (id) => !done.has(id),
  )
  return { archived: allArchived, suggested: allSuggested }
}

/**
 * Archive every closable item and suggest stale ones (never moved). Writes
 * cleanup-<date>.json for the page, sends one notification and returns one
 * summary line for @standup. A dry run moves nothing, writes no report and
 * sends no notification.
 */
export function cleanup(opts: CleanupOptions = {}): CleanupReport {
  const dryRun = Boolean(opts.dryRun)
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now ?? Date.now())
  const date = now.toISOString().slice(0, 10)
  const cfg = opts.roots ?? loadRoots()
  const stateDir = opts.stateDir ?? join(homedir(), ".local/share/work-index")
  const notify = opts.notify ?? defaultNotify
  const items = scanRoots(cfg, now.getTime())

  const closable = items.filter((item) => item.flags.includes("closable"))
  const archived: string[] = []
  for (const item of closable) {
    if (dryRun) {
      archived.push(item.id)
      continue
    }
    try {
      close(item.id, "shipped", undefined, { roots: cfg })
      archived.push(item.id)
    } catch (err) {
      console.error(`work: warning: cannot archive ${item.id}: ${errorMessage(err)}`)
    }
  }

  const archivedIds = new Set(archived)
  const suggested = items
    .filter((item) => item.flags.includes("stale") && !archivedIds.has(item.id))
    .map((item) => item.id)

  const file = dryRun ? null : join(stateDir, `cleanup-${date}.json`)
  if (file) {
    mkdirSync(stateDir, { recursive: true })
    const merged = mergeSameDay(file, archived, suggested)
    writeFileSync(file, JSON.stringify({ date, ...merged }) + "\n")
  }

  const summary = dryRun
    ? `work cleanup (dry run): would archive ${archived.length}, stale ${suggested.length} suggested`
    : `work cleanup: archived ${archived.length}, stale ${suggested.length} suggested (report ${file})`

  if (!dryRun) {
    try {
      notify("work cleanup", `archived ${archived.length}, stale ${suggested.length} suggested`)
    } catch (err) {
      console.error(`work: warning: notification failed: ${errorMessage(err)}`)
    }
  }

  return { date, file, archived, suggested, dryRun, summary }
}
