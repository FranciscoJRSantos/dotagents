import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addTask, cleanCompleted, load, renderList, updateTask } from "../store.ts"

function file() {
  return join(mkdtempSync(join(tmpdir(), "worklist-")), "list.json")
}

test("addTask assigns increasing ids and persists them across loads", () => {
  const f = file()
  const first = addTask(f, "write the plugin")
  const second = addTask(f, "wire the docs")
  assert.equal(first.id, 1)
  assert.equal(second.id, 2)
  assert.deepEqual(load(f).tasks.map((t) => t.id), [1, 2])
  assert.equal(load(f).nextId, 3)
})

test("updateTask marks done with the session that closed it and reopen clears it", () => {
  const f = file()
  addTask(f, "one")
  const done = updateTask(f, 1, { status: "completed" }, "ses-main")
  assert.equal(done?.status, "completed")
  assert.equal(done?.completedSession, "ses-main")
  const reopened = updateTask(f, 1, { status: "pending" }, "ses-main")
  assert.equal(reopened?.status, "pending")
  assert.equal(reopened?.completedSession, undefined)
})

test("renderList shows open and this session's done tasks, hides older done tasks", () => {
  const f = file()
  addTask(f, "open task")
  addTask(f, "done earlier")
  addTask(f, "done now")
  updateTask(f, 2, { status: "completed" }, "old-session")
  updateTask(f, 3, { status: "completed" }, "ses-main")
  const text = renderList(load(f), "proj", "ses-main")
  assert.match(text, /^List: proj$/m)
  assert.match(text, /^- \[ \] 1\. open task$/m)
  assert.match(text, /^- \[x\] 3\. done now$/m)
  assert.doesNotMatch(text, /done earlier/)
  assert.match(text, /1 older completed task hidden/)
})

test("deleted tasks are hidden and cleanCompleted removes completed and deleted", () => {
  const f = file()
  addTask(f, "a")
  addTask(f, "b")
  addTask(f, "c")
  updateTask(f, 1, { status: "completed" }, "s")
  updateTask(f, 2, { status: "deleted" })
  assert.doesNotMatch(renderList(load(f), "p", "other"), /\b[12]\./)
  assert.equal(cleanCompleted(f), 2)
  assert.deepEqual(load(f).tasks.map((t) => t.id), [3])
})

test("unknown id returns undefined and leaves the file unchanged", () => {
  const f = file()
  addTask(f, "one")
  const before = readFileSync(f, "utf8")
  assert.equal(updateTask(f, 99, { status: "completed" }), undefined)
  assert.equal(readFileSync(f, "utf8"), before)
})

test("missing or corrupt file loads as empty without throwing", () => {
  const missing = file()
  assert.deepEqual(load(missing), { nextId: 1, tasks: [] })
  const corrupt = file()
  writeFileSync(corrupt, "{not json")
  assert.deepEqual(load(corrupt), { nextId: 1, tasks: [] })
})
