import { test } from "node:test"
import assert from "node:assert/strict"
import { createHandler, sharedSeen, thresholdMinutes, type ExecutionEvent } from "../handler.ts"

const DIR = "/repo"
const MIN = 60_000

const ev = (type: string, created: number, sessionID = "s1", location?: string): ExecutionEvent => ({
  type: `session.execution.${type}`,
  created,
  data: { sessionID },
  ...(location ? { location: { directory: location } } : {}),
})

function setup(sessions: Record<string, { title: string; parentID?: string }> = { s1: { title: "Benchmarks" } }) {
  const sent: { summary: string; body: string }[] = []
  const handle = createHandler({
    thresholdMs: 3 * MIN,
    directory: DIR,
    getSession: async (id) => sessions[id],
    notify: (summary, body) => void sent.push({ summary, body }),
    seen: new Set(),
  })
  return { sent, handle }
}

test("a root run past the threshold notifies once with its title", async () => {
  const { sent, handle } = setup()
  await handle(ev("started", 0))
  await handle(ev("started", 4 * MIN)) // a repeated start keeps the first
  await handle(ev("succeeded", 5 * MIN))
  await handle(ev("succeeded", 6 * MIN)) // an end with no run in progress does nothing
  assert.deepEqual(sent, [{ summary: "OpenCode: Benchmarks", body: "Finished after 5 min" }])
})

test("a failed long run says so", async () => {
  const { sent, handle } = setup()
  await handle(ev("started", 0))
  await handle(ev("failed", 4 * MIN))
  assert.deepEqual(sent.map((s) => s.body), ["Failed after 4 min"])
})

test("short runs, interrupted runs and subagent runs do not notify", async () => {
  const { sent, handle } = setup({ s1: { title: "t" }, child: { title: "explore", parentID: "s1" } })
  await handle(ev("started", 0))
  await handle(ev("succeeded", 2 * MIN))
  await handle(ev("started", 10 * MIN))
  await handle(ev("interrupted", 20 * MIN))
  await handle(ev("started", 0, "child"))
  await handle(ev("succeeded", 10 * MIN, "child"))
  assert.deepEqual(sent, [])
})

test("located events for another directory are skipped; unlocated ones count", async () => {
  const { sent, handle } = setup()
  await handle(ev("started", 0, "s1", "/other"))
  await handle(ev("succeeded", 10 * MIN, "s1", "/other"))
  assert.equal(sent.length, 0)
  await handle(ev("started", 0, "s1", DIR))
  await handle(ev("succeeded", 10 * MIN))
  assert.equal(sent.length, 1)
})

test("every instance sees the run; sharing one seen set notifies once", async () => {
  const seen = new Set<string>()
  const sent: string[] = []
  const make = (directory: string) =>
    createHandler({ thresholdMs: MIN, directory, getSession: async () => ({ title: "t" }), notify: (s) => void sent.push(s), seen })
  const instances = [make(DIR), make("/a"), make("/b")]
  for (const h of instances) await h(ev("started", 0))
  await Promise.all(instances.map((h) => h(ev("succeeded", 2 * MIN))))
  assert.equal(sent.length, 1)
})

test("a failing session lookup or notifier never throws", async () => {
  for (const [getSession, notify] of [
    [async () => { throw new Error("gone") }, () => {}],
    [async () => ({ title: "t" }), () => { throw new Error("no notify-send") }],
  ] as const) {
    const handle = createHandler({ thresholdMs: MIN, directory: DIR, getSession, notify, seen: new Set() })
    await handle(ev("started", 0))
    await handle(ev("succeeded", 2 * MIN))
  }
})

test("the seen set keeps only the newest 500 runs", async () => {
  const seen = new Set<string>()
  const handle = createHandler({ thresholdMs: 0, directory: DIR, getSession: async () => ({ title: "t" }), notify: () => {}, seen })
  for (let i = 0; i < 501; i++) {
    await handle(ev("started", i * 10, `s${i}`))
    await handle(ev("succeeded", i * 10 + 1, `s${i}`))
  }
  assert.equal(seen.size, 500)
  assert.ok(!seen.has("s0:0") && seen.has("s500:5000"))
})

test("sharedSeen reuses a Set and replaces anything else left by an earlier load", () => {
  const store: Record<string, unknown> = { __idleNotifyRuns: new Map() }
  const first = sharedSeen(store)
  assert.ok(first instanceof Set)
  assert.equal(sharedSeen(store), first)
})

test("thresholdMinutes falls back to the default on invalid options", () => {
  assert.equal(thresholdMinutes(undefined), 3)
  assert.equal(thresholdMinutes(10), 10)
  assert.equal(thresholdMinutes("5"), 5)
  assert.equal(thresholdMinutes("tree"), 3)
  assert.equal(thresholdMinutes(-1), 3)
})
