// Turns session execution events into one desktop notification per long run.
//
// Every plugin instance (one per open location) receives the whole event stream, and
// execution events usually carry no location. Times come from the events' own
// `created` stamps, so all instances compute the same run key and the shared `seen`
// set lets only the first one notify.

export type ExecutionEvent = {
  type: string
  created: number
  location?: { directory: string }
  data: { sessionID: string }
}

export type HandlerOptions = {
  thresholdMs: number
  /** The plugin instance's directory; located events for other directories are skipped. */
  directory: string
  getSession: (sessionID: string) => Promise<{ title?: string; parentID?: string } | undefined>
  notify: (summary: string, body: string) => void
  /** `<sessionID>:<start>` of runs already notified, shared by every instance in the process. */
  seen: Set<string>
}

const SEEN_CAP = 500

/** The process-wide run set. A plugin reload keeps globalThis, so check what is there. */
export function sharedSeen(store: Record<string, unknown> = globalThis as any): Set<string> {
  if (!(store.__idleNotifyRuns instanceof Set)) store.__idleNotifyRuns = new Set<string>()
  return store.__idleNotifyRuns as Set<string>
}

/** Minutes from the plugin option, falling back to the default on anything not a finite, non-negative number. */
export function thresholdMinutes(option: unknown, fallback = 3): number {
  const n = Number(option ?? fallback)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

const ENDS: Record<string, string> = {
  "session.execution.succeeded": "Finished",
  "session.execution.failed": "Failed",
}

export function createHandler(o: HandlerOptions) {
  const started = new Map<string, number>()

  return async function handle(event: ExecutionEvent) {
    if (event.location && event.location.directory !== o.directory) return
    const { sessionID } = event.data
    if (event.type === "session.execution.started") {
      if (!started.has(sessionID)) started.set(sessionID, event.created)
      return
    }
    if (!event.type.startsWith("session.execution.")) return
    const start = started.get(sessionID)
    started.delete(sessionID)
    // An interrupted run was stopped by the user, who is already looking.
    const outcome = ENDS[event.type]
    if (start === undefined || !outcome) return
    const elapsed = event.created - start
    const key = `${sessionID}:${start}`
    if (elapsed < o.thresholdMs || o.seen.has(key)) return
    o.seen.add(key) // before any await, so a sibling instance sees it
    // Keep the newest runs only; a Set iterates in insertion order.
    while (o.seen.size > SEEN_CAP) o.seen.delete(o.seen.values().next().value as string)
    let session
    try {
      session = await o.getSession(sessionID)
    } catch {
      return
    }
    if (!session || session.parentID) return
    try {
      o.notify(`OpenCode: ${session.title || sessionID}`, `${outcome} after ${Math.round(elapsed / 60_000)} min`)
    } catch {
      // No notifier on this machine: nothing to tell the user through.
    }
  }
}
