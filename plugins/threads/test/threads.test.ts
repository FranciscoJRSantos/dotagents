import assert from "node:assert/strict"
import { test } from "node:test"
import { group } from "../gui/threads.ts"

test("groups by ticket key or topic, newest thread first, loose sessions last", () => {
  const titles = ["Standup 2026-01-02", "setup: plugin", "proj-101 build", "Setup: memory", "Epic PROJ-101 design"]
  const threads = group(titles.map((title, i) => ({ id: String(i), title, updated: 10 - i })))
  assert.deepEqual(
    threads.map((t) => [t.name, t.items.map((i) => i.id)]),
    [["setup", ["1", "3"]], ["PROJ-101", ["2", "4"]], [null, ["0"]]],
  )
})
