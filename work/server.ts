import { randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs"
import type { FSWatcher } from "node:fs"
import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { close as closeItem, reopen as reopenItem } from "./lifecycle.ts"
import type { ArtifactDirRunner, Outcome } from "./lifecycle.ts"
import { loadRoots } from "./roots.ts"
import { expandHome, findRepos, isRealDir, isWorktreeAgents, scanRoots } from "./scan.ts"
import type { Item, RootsConfig, State } from "./scan.ts"

export const DEFAULT_PORT = 4317

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"])
const DEBOUNCE_MS = 300
const BODY_LIMIT = 64 * 1024
const HEARTBEAT_MS = 20_000
const REFRESH_DEBOUNCE_MS = 100
// Catches repos created deeper than a root's top level, which no watch sees.
const RESCAN_MS = 30_000

export type ServeOptions = {
  port?: number
  host?: string
  roots?: RootsConfig
  token?: string
  artifactDir?: string | ArtifactDirRunner
  stateDir?: string
  now?: () => number
}

export type WorkServer = {
  url: string
  port: number
  host: string
  server: HttpServer
  close(): Promise<void>
}

export type Section = { key: string; label: string; collapsed: boolean; items: Item[] }

export type CleanupReport = {
  file: string
  date: string
  archived: string[]
  suggested: string[]
}

type Snapshot = { items: Item[]; html: string }

type HttpError = Error & { status: number }

function httpError(status: number, message: string): HttpError {
  const err = new Error(message) as HttpError
  err.status = status
  return err
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function logError(context: string, err: unknown): void {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  console.error(`work: error: ${context}: ${detail}`)
}

export function logWarning(context: string, err: unknown): void {
  console.error(`work: warning: ${context}: ${errorMessage(err)}`)
}

function internalError(res: ServerResponse, context: string, err: unknown): void {
  logError(context, err)
  sendJson(res, 500, { error: "internal error" })
}

function statusOf(err: unknown): number {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status?: unknown }).status
    if (typeof status === "number") return status
  }
  return 500
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

const SECTIONS: Array<{ key: string; label: string; collapsed: boolean; states: State[] }> = [
  { key: "building", label: "Building", collapsed: false, states: ["building"] },
  { key: "built", label: "Built", collapsed: false, states: ["built"] },
  { key: "planned", label: "Planned", collapsed: false, states: ["planned"] },
  { key: "specced", label: "Specced", collapsed: false, states: ["specced"] },
  { key: "ideas", label: "Ideas", collapsed: true, states: ["idea"] },
  { key: "closed", label: "Closed", collapsed: true, states: ["parked", "dropped", "shipped"] },
]

const CLOSED_STATES = new Set<State>(["parked", "dropped", "shipped"])

/**
 * Pipeline order. Empty live sections are left out; ideas and closed are always
 * present so their collapsed headers keep showing a count, even 0.
 */
export function groupByState(items: Item[]): Section[] {
  const out: Section[] = []
  for (const def of SECTIONS) {
    const members = items
      .filter((item) => def.states.includes(item.state))
      .sort((a, b) =>
        a.lastChange === b.lastChange
          ? a.id.localeCompare(b.id)
          : a.lastChange < b.lastChange
            ? 1
            : -1,
      )
    if (members.length === 0 && !def.collapsed) continue
    out.push({ key: def.key, label: def.label, collapsed: def.collapsed, items: members })
  }
  return out
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export function relativeAge(iso: string, now: number): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return "-"
  const delta = now - then
  if (delta < MINUTE_MS) return "now"
  if (delta < HOUR_MS) return `${Math.floor(delta / MINUTE_MS)}m`
  if (delta < DAY_MS) return `${Math.floor(delta / HOUR_MS)}h`
  if (delta < 14 * DAY_MS) return `${Math.floor(delta / DAY_MS)}d`
  if (delta < 365 * DAY_MS) return `${Math.floor(delta / (7 * DAY_MS))}w`
  return `${Math.floor(delta / (365 * DAY_MS))}y`
}

function reportIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === "string")
}

/**
 * Latest cleanup-*.json written by `work cleanup` (slice 8). Expected shape:
 * {date?, archived: string[], suggested: string[]}; missing fields degrade to [].
 */
export function latestCleanupReport(stateDir: string): CleanupReport | null {
  let names: string[]
  try {
    names = readdirSync(stateDir)
      .filter((name) => /^cleanup-.*\.json$/.test(name))
      .sort()
      .reverse()
  } catch {
    return null
  }
  for (const file of names) {
    try {
      const data = JSON.parse(readFileSync(join(stateDir, file), "utf8"))
      if (!data || typeof data !== "object" || Array.isArray(data)) continue
      const report = data as Record<string, unknown>
      return {
        file,
        date: typeof report.date === "string" ? report.date : "",
        archived: reportIds(report.archived),
        suggested: reportIds(report.suggested),
      }
    } catch {
      continue
    }
  }
  return null
}

function closeButtons(id: string): string {
  return [
    `<button type="button" data-action="close" data-outcome="shipped" data-id="${id}">Close</button>`,
    `<button type="button" data-action="close" data-outcome="parked" data-id="${id}">Park</button>`,
    `<button type="button" data-action="close" data-outcome="dropped" data-id="${id}">Drop</button>`,
  ].join("")
}

function reopenButton(id: string): string {
  return `<button type="button" data-action="reopen" data-id="${id}">Reopen</button>`
}

const CLEANUP_FLAGS = ["closable", "stale"]

function renderCleanupRow(raw: string, item: Item | undefined, actions: (id: string) => string): string {
  const id = escapeHtml(raw)
  const title = item ? `<span class="title">${escapeHtml(item.title)}</span>` : ""
  const pills = (item?.flags ?? [])
    .filter((flag) => CLEANUP_FLAGS.includes(flag))
    .map((flag) => `<span class="pill flag-${escapeHtml(flag)}">${escapeHtml(flag)}</span>`)
    .join("")
  return `<li><code>${id}</code>${title}${pills}<span class="actions">${actions(id)}</span></li>`
}

function renderCleanupGroup(key: string, label: string, open: boolean, rows: string[]): string {
  const list = rows.length === 0 ? `<p class="empty">None.</p>` : `<ul>${rows.join("")}</ul>`
  return [
    `<details class="cleanup-group" data-key="section:${key}"${open ? " open" : ""}>`,
    `<summary>${label} (${rows.length})</summary>`,
    list,
    `</details>`,
  ].join("\n")
}

function renderCleanup(items: Item[], report: CleanupReport | null): string {
  const byId = new Map(items.map((item) => [item.id, item]))
  const isClosed = (id: string) => {
    const item = byId.get(id)
    return item !== undefined && CLOSED_STATES.has(item.state)
  }
  const isLive = (id: string) => byId.has(id) && !isClosed(id)
  const suggested = new Set((report?.suggested ?? []).filter((id) => !isClosed(id)))
  for (const item of items) {
    if (item.flags.some((flag) => CLEANUP_FLAGS.includes(flag))) suggested.add(item.id)
  }
  const badge = suggested.size === 0 ? "nothing to review" : `${suggested.size} to review`
  const lines: string[] = [
    `<details class="cleanup" id="cleanup" data-key="section:cleanup">`,
    `<summary>Cleanup <span class="badge">${badge}</span></summary>`,
  ]
  if (report) {
    lines.push(
      `<p class="report">Last cleanup report <code>${escapeHtml(report.file)}</code>: archived ${report.archived.length}, suggested ${report.suggested.length}</p>`,
    )
  }
  lines.push(
    renderCleanupGroup(
      "cleanup-suggested",
      "Suggested",
      true,
      [...suggested].map((id) => renderCleanupRow(id, byId.get(id), closeButtons)),
    ),
  )
  if (report) {
    lines.push(
      renderCleanupGroup(
        "cleanup-archived",
        "Archived",
        false,
        report.archived.filter((id) => !isLive(id)).map((id) => renderCleanupRow(id, undefined, reopenButton)),
      ),
    )
  }
  lines.push(`</details>`)
  return lines.join("\n")
}

function renderSlices(slices: Item["slices"]): string {
  if (slices.total === 0) return ""
  const label = `${slices.done}/${slices.total}`
  return `<span class="slices" title="${slices.done} of ${slices.total} slices done"><progress value="${slices.done}" max="${slices.total}"></progress><span>${label}</span></span>`
}

function renderItem(item: Item, now: number): string {
  const id = escapeHtml(item.id)
  const actions = CLOSED_STATES.has(item.state) ? reopenButton(id) : closeButtons(id)
  const search = [item.title, item.repo, item.ticket ?? ""].join(" ").toLowerCase()
  const ticket = item.ticket ? `<span class="ticket">${escapeHtml(item.ticket)}</span>` : ""
  // The Closed section mixes shipped and abandoned work; live sections name their state.
  const stateTag = CLOSED_STATES.has(item.state) ? `<span class="tag state">${escapeHtml(item.state)}</span>` : ""
  const pills = item.flags
    .map((flag) => `<span class="pill flag-${escapeHtml(flag)}">${escapeHtml(flag)}</span>`)
    .join("")
  const files = item.files
    .map((file) => `<li><code>${escapeHtml(file)}</code></li>`)
    .join("")
  const lastChange = escapeHtml(item.lastChange)
  return [
    `<article class="item" data-id="${id}" data-proposal="${escapeHtml(item.proposal ?? "")}" data-state="${escapeHtml(item.state)}" data-plane="${escapeHtml(item.plane)}" data-repo="${escapeHtml(item.repo)}" data-search="${escapeHtml(search)}">`,
    `<span class="title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>`,
    `<span class="tag repo">${escapeHtml(item.repo)}</span>`,
    `<span class="tag plane">${escapeHtml(item.plane)}</span>`,
    stateTag,
    ticket,
    renderSlices(item.slices),
    pills,
    `<time class="age" datetime="${lastChange}" title="${lastChange}">${relativeAge(item.lastChange, now)}</time>`,
    `<div class="actions">${actions}</div>`,
    `<details class="row-details" data-key="row:${id}">`,
    `<summary title="Details"><span class="sr-only">Details</span></summary>`,
    `<dl>`,
    `<dt>parent</dt><dd>${escapeHtml(item.parent ?? "-")}</dd>`,
    `<dt>proposal</dt><dd>${escapeHtml(item.proposal ?? "-")}</dd>`,
    `<dt>id</dt><dd><code>${id}</code></dd>`,
    `</dl>`,
    `<ul class="files">${files}</ul>`,
    `</details>`,
    `</article>`,
  ]
    .filter((line) => line !== "")
    .join("\n")
}

function renderSection(section: Section, now: number): string {
  const open = section.collapsed ? "" : " open"
  return [
    `<details class="state-section" data-key="section:${escapeHtml(section.key)}"${open}>`,
    `<summary data-label="${escapeHtml(section.label)}">${escapeHtml(section.label)} (${section.items.length})</summary>`,
    ...section.items.map((item) => renderItem(item, now)),
    `</details>`,
  ].join("\n")
}

export function renderBody(
  items: Item[],
  report: CleanupReport | null,
  now: number = Date.now(),
): string {
  const out: string[] = []
  if (items.length === 0) out.push(`<p class="empty">No work items.</p>`)
  for (const section of groupByState(items)) out.push(renderSection(section, now))
  out.push(renderCleanup(items, report))
  return out.join("\n")
}

export function renderPage(
  template: string,
  body: string,
  token: string,
  nonce: string,
): string {
  return template
    .replace("__WORK_TOKEN__", () => escapeHtml(token))
    .replace("__WORK_NONCE__", () => escapeHtml(nonce))
    .replace("<!--WORK_CONTENT-->", () => body)
}

function sameToken(provided: string, expected: string): boolean {
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

function allowedOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return false
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== "http:") return false
  if (url.username !== "" || url.password !== "") return false
  if (url.origin !== origin) return false
  if (url.port === "" || Number(url.port) !== port) return false
  return (
    url.hostname === "127.0.0.1" ||
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    url.hostname === "::1"
  )
}

function allowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false
  const lower = host.toLowerCase()
  return (
    lower === `127.0.0.1:${port}` ||
    lower === `localhost:${port}` ||
    lower === `[::1]:${port}`
  )
}

export function readJsonBody(
  req: IncomingMessage,
  limit = BODY_LIMIT,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false
    let size = 0
    const chunks: Buffer[] = []
    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err)
    }
    req.on("data", (chunk: Buffer | string) => {
      if (settled) return
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk
      size += buf.length
      if (size > limit) {
        fail(httpError(413, "request body too large"))
        req.resume()
        return
      }
      chunks.push(buf)
    })
    req.on("end", () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString("utf8").trim()
      if (text === "") {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(httpError(400, "invalid JSON body"))
      }
    })
    req.on("close", () => {
      fail(httpError(400, "request aborted"))
    })
    req.on("error", (err) => {
      fail(
        httpError(
          400,
          err instanceof Error ? `request aborted: ${err.message}` : "request aborted",
        ),
      )
    })
  })
}

function watchFailure(path: string, err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return code === "ENOSPC"
    ? `cannot watch ${path}: inotify watch limit reached (raise fs.inotify.max_user_watches); live updates for it are off`
    : `cannot watch ${path}`
}

/** One fs.watch on `path`, with errors logged instead of thrown. */
export function watchDir(
  path: string,
  recursive: boolean,
  onEvent: (filename: string, event: string) => void,
  logFailure = true,
): FSWatcher | null {
  try {
    const watcher = watch(path, { recursive }, (event, filename) =>
      onEvent(filename == null ? "" : String(filename).replace(/\\/g, "/"), event),
    )
    watcher.on("error", (err) => logWarning(watchFailure(path, err), err))
    return watcher
  } catch (err) {
    if (logFailure) logWarning(watchFailure(path, err), err)
    return null
  }
}

export type AgentWatcher = {
  /** Watched paths, for tests and diagnostics. */
  paths(): string[]
  refresh(): void
  close(): void
}

type WatchSpec = {
  path: string
  recursive: boolean
  onEvent: (filename: string, event: string) => void
}

function inode(path: string): number | null {
  try {
    return statSync(path).ino
  } catch {
    return null
  }
}

/**
 * Watch only what the page reads: each repo's `.agents/artifacts` and
 * `.agents/archive` recursively, plus non-recursive watches on the roots, the
 * repos' `.agents/` and repos without one, to notice those dirs appearing.
 * A root-wide recursive watch would put an inotify watch on every directory
 * under node_modules and .git.
 */
export function createAgentWatcher(
  cfg: RootsConfig,
  onChange: () => void,
  opts: { rescanMs?: number; onRefresh?: () => void } = {},
): AgentWatcher {
  const active = new Map<string, { watcher: FSWatcher; ino: number | null }>()
  const failed = new Set<string>()
  let closed = false
  let pending: ReturnType<typeof setTimeout> | null = null

  const scheduleRefresh = (): void => {
    if (closed || pending) return
    pending = setTimeout(() => {
      pending = null
      refresh()
    }, REFRESH_DEBOUNCE_MS)
  }

  function roots(): string[] {
    const out = new Set<string>()
    for (const list of Object.values(cfg)) {
      if (!Array.isArray(list)) continue
      for (const raw of list) {
        if (typeof raw === "string" && raw !== "") out.add(expandHome(raw))
      }
    }
    return [...out]
  }

  function desired(): WatchSpec[] {
    const specs: WatchSpec[] = []
    const repos = new Set<string>()
    for (const root of roots()) {
      if (!isRealDir(root)) continue
      // Only entries appearing or going (rename) can be repos; a log written in
      // the root would otherwise rescan the whole tree on every write.
      specs.push({
        path: root,
        recursive: false,
        onEvent: (_name, event) => {
          if (event === "rename") scheduleRefresh()
        },
      })
      for (const repo of findRepos(root)) repos.add(repo)
    }
    for (const repo of repos) {
      if (isWorktreeAgents(repo)) continue
      const agents = join(repo, ".agents")
      if (!isRealDir(agents)) {
        specs.push({
          path: repo,
          recursive: false,
          onEvent: (name) => {
            if (name === ".agents") scheduleRefresh()
          },
        })
        continue
      }
      specs.push({
        path: agents,
        recursive: false,
        onEvent: (name) => {
          if (name === "artifacts" || name === "archive") scheduleRefresh()
        },
      })
      for (const where of ["artifacts", "archive"]) {
        const dir = join(agents, where)
        if (isRealDir(dir)) specs.push({ path: dir, recursive: true, onEvent: () => onChange() })
      }
    }
    return specs
  }

  function refresh(): void {
    if (closed) return
    opts.onRefresh?.()
    let specs: WatchSpec[]
    try {
      specs = desired()
    } catch (err) {
      logWarning("watch rescan", err)
      return
    }
    const want = new Map(specs.map((spec) => [`${spec.recursive ? "r" : "n"}:${spec.path}`, spec]))
    for (const [key, entry] of active) {
      const spec = want.get(key)
      // A deleted and recreated dir has a new inode; its old watch is dead.
      if (spec && inode(spec.path) === entry.ino) continue
      entry.watcher.close()
      active.delete(key)
    }
    let added = false
    for (const [key, spec] of want) {
      if (active.has(key)) continue
      // A path that keeps failing (ENOSPC) is retried every rescan but logged once.
      const watcher = watchDir(spec.path, spec.recursive, spec.onEvent, !failed.has(key))
      if (!watcher) {
        failed.add(key)
        continue
      }
      failed.delete(key)
      active.set(key, { watcher, ino: inode(spec.path) })
      added = true
    }
    // Files created before a new watch attached would otherwise go unseen.
    if (added) onChange()
  }

  refresh()
  const rescan = setInterval(refresh, opts.rescanMs ?? RESCAN_MS)
  rescan.unref()

  return {
    paths: () => [...active.keys()].map((key) => key.slice(2)),
    refresh,
    close() {
      closed = true
      clearInterval(rescan)
      if (pending) clearTimeout(pending)
      pending = null
      for (const entry of active.values()) {
        try {
          entry.watcher.close()
        } catch {
          // already closed
        }
      }
      active.clear()
    },
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end()
    return
  }
  const text = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  })
  res.end(text)
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  sendJson(res, 405, { error: "method not allowed" }, { Allow: allow })
}

export async function serve(options: ServeOptions = {}): Promise<WorkServer> {
  const host = options.host ?? "127.0.0.1"
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`refusing to bind non-loopback host: ${host} (loopback only)`)
  }
  const port = options.port ?? DEFAULT_PORT
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`)
  }
  const cfg = options.roots ?? loadRoots()
  const token = options.token ?? randomBytes(24).toString("hex")
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("token must be a non-empty string")
  }
  const stateDir = options.stateDir ?? join(homedir(), ".local/share/work-index")
  const now = options.now ?? (() => Date.now())
  const tokensCss = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8")
  const template = readFileSync(fileURLToPath(new URL("./page.html", import.meta.url)), "utf8")
    .replace("/*WORK_TOKENS*/", () => tokensCss)

  const sseClients = new Set<ServerResponse>()
  const watchers: FSWatcher[] = []
  let agentWatcher: AgentWatcher | null = null
  let debounce: ReturnType<typeof setTimeout> | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let actualPort = port

  function snapshot(): Snapshot {
    const at = now()
    const items = scanRoots(cfg, at)
    const report = latestCleanupReport(stateDir)
    return { items, html: renderBody(items, report, at) }
  }

  function writeSse(res: ServerResponse, event: string, data: unknown): void {
    if (res.writableEnded || res.destroyed) return
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    } catch (err) {
      logWarning("SSE write", err)
      sseClients.delete(res)
    }
  }

  function broadcast(payload?: Snapshot): void {
    if (sseClients.size === 0) return
    let data = payload
    if (!data) {
      try {
        data = snapshot()
      } catch (err) {
        logWarning("broadcast snapshot", err)
        return
      }
    }
    for (const client of [...sseClients]) {
      writeSse(client, "items", { items: data.items, html: data.html })
    }
  }

  function scheduleBroadcast(): void {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      broadcast()
    }, DEBOUNCE_MS)
  }

  function watchStateRoot(): void {
    let stateDirWatched = false
    let parentWatcher: FSWatcher | null = null

    const onReportChange = (filename: string | Buffer | null): void => {
      if (filename == null || String(filename) === "") {
        scheduleBroadcast()
        return
      }
      const base = basename(String(filename).replace(/\\/g, "/"))
      if (/^cleanup-.*\.json$/.test(base)) scheduleBroadcast()
    }

    const attachStateDir = (): boolean => {
      if (stateDirWatched) return true
      if (!existsSync(stateDir)) return false
      try {
        const watcher = watch(stateDir, (_event, filename) =>
          onReportChange(filename ?? null),
        )
        watcher.on("error", (err) => logWarning(`watch ${stateDir}`, err))
        watchers.push(watcher)
        stateDirWatched = true
        if (parentWatcher) {
          try {
            parentWatcher.close()
          } catch {
            // already closed
          }
          const at = watchers.indexOf(parentWatcher)
          if (at !== -1) watchers.splice(at, 1)
          parentWatcher = null
        }
        return true
      } catch (err) {
        logWarning(`cannot watch ${stateDir}`, err)
        return false
      }
    }

    if (attachStateDir()) return
    const parent = dirname(stateDir)
    if (!existsSync(parent)) return
    try {
      parentWatcher = watch(parent, (_event, filename) => {
        const base =
          filename == null ? "" : basename(String(filename).replace(/\\/g, "/"))
        if (base !== basename(stateDir)) return
        attachStateDir()
        scheduleBroadcast()
      })
      parentWatcher.on("error", (err) => logWarning(`watch ${parent}`, err))
      watchers.push(parentWatcher)
    } catch (err) {
      logWarning(`cannot watch ${parent}`, err)
    }
  }

  function handleEvents(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    })
    res.flushHeaders()
    sseClients.add(res)
    const cleanup = () => {
      sseClients.delete(res)
    }
    req.on("close", cleanup)
    res.on("close", cleanup)
    try {
      const payload = snapshot()
      writeSse(res, "items", { items: payload.items, html: payload.html })
    } catch (err) {
      logWarning("initial SSE snapshot", err)
    }
  }

  function sendPage(res: ServerResponse): void {
    let body: string
    const nonce = randomBytes(16).toString("base64")
    try {
      body = renderPage(template, snapshot().html, token, nonce)
    } catch (err) {
      internalError(res, "GET /", err)
      return
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    })
    res.end(body)
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET"
    const rawUrl = req.url ?? "/"
    const pathname = rawUrl.split("?")[0]

    if (!allowedHost(req.headers.host, actualPort)) {
      sendJson(res, 403, { error: "forbidden host" })
      return
    }

    if (pathname === "/") {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET")
        return
      }
      sendPage(res)
      return
    }

    if (pathname === "/api/items") {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET")
        return
      }
      try {
        sendJson(res, 200, snapshot().items)
      } catch (err) {
        internalError(res, "GET /api/items", err)
      }
      return
    }

    if (pathname === "/events") {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET")
        return
      }
      handleEvents(req, res)
      return
    }

    if (pathname === "/api/close" || pathname === "/api/reopen") {
      if (method !== "POST") {
        sendMethodNotAllowed(res, "POST")
        return
      }
      const provided = req.headers["x-work-token"]
      if (
        !allowedOrigin(req.headers.origin, actualPort) ||
        typeof provided !== "string" ||
        !sameToken(provided, token)
      ) {
        sendJson(res, 403, { error: "forbidden" })
        return
      }
      const contentType = req.headers["content-type"]
      if (typeof contentType !== "string" || !/^application\/json\b/i.test(contentType)) {
        sendJson(res, 415, { error: "expected application/json" })
        return
      }
      try {
        const body = await readJsonBody(req)
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw httpError(400, "body must be a JSON object")
        }
        const data = body as Record<string, unknown>
        if (typeof data.id !== "string" || data.id === "") {
          throw httpError(400, "id must be a non-empty string")
        }
        let result: unknown
        if (pathname === "/api/close") {
          const outcome = data.outcome
          if (outcome !== "shipped" && outcome !== "dropped" && outcome !== "parked") {
            throw httpError(400, "outcome must be shipped, dropped or parked")
          }
          if (data.reason !== undefined && typeof data.reason !== "string") {
            throw httpError(400, "reason must be a string")
          }
          try {
            result = closeItem(data.id, outcome as Outcome, data.reason as string | undefined, {
              roots: cfg,
            })
          } catch (err) {
            throw httpError(400, errorMessage(err))
          }
        } else {
          try {
            result = reopenItem(data.id, { roots: cfg, artifactDir: options.artifactDir })
          } catch (err) {
            throw httpError(400, errorMessage(err))
          }
        }
        const payload = snapshot()
        broadcast(payload)
        sendJson(res, 200, { ok: true, result, items: payload.items, html: payload.html })
      } catch (err) {
        const status = statusOf(err)
        if (status >= 500) internalError(res, `POST ${pathname}`, err)
        else sendJson(res, status, { error: errorMessage(err) })
      }
      return
    }

    sendJson(res, 404, { error: "not found" })
  }

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      logError(`${req.method ?? "GET"} ${req.url ?? "/"}`, err)
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" })
      else if (!res.writableEnded) res.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening)
      reject(err)
    }
    const onListening = () => {
      server.off("error", onError)
      const address = server.address()
      if (address && typeof address === "object") actualPort = address.port
      resolve()
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(port, host)
  })

  const displayHost = host.includes(":") ? `[${host}]` : host
  const url = `http://${displayHost}:${actualPort}/`

  heartbeat = setInterval(() => {
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client)
        continue
      }
      try {
        client.write(": keepalive\n\n")
      } catch (err) {
        logWarning("SSE keepalive", err)
        sseClients.delete(client)
      }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref()

  agentWatcher = createAgentWatcher(cfg, scheduleBroadcast)
  watchStateRoot()

  let closing: Promise<void> | null = null
  function close(): Promise<void> {
    if (closing) return closing
    closing = (async () => {
      if (debounce) {
        clearTimeout(debounce)
        debounce = null
      }
      if (heartbeat) {
        clearInterval(heartbeat)
        heartbeat = null
      }
      agentWatcher?.close()
      agentWatcher = null
      for (const watcher of watchers.splice(0)) {
        try {
          watcher.close()
        } catch {
          // already closed
        }
      }
      for (const client of [...sseClients]) {
        try {
          client.end()
        } catch {
          // already ended
        }
      }
      sseClients.clear()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    })()
    return closing
  }

  return { url, port: actualPort, host, server, close }
}
