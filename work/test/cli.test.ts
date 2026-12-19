import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url))
const BIN = fileURLToPath(new URL("../../bin/work", import.meta.url))
const REPO = fileURLToPath(new URL("../..", import.meta.url))

function setup() {
  const home = mkdtempSync(join(tmpdir(), "work-home-"))
  const root = mkdtempSync(join(tmpdir(), "work-root-"))
  const repo = join(root, "dotagents")
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo })
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
  execFileSync("git", ["config", "user.name", "T"], { cwd: repo })
  const dir = join(repo, ".agents/artifacts/work-index")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "decisions.md"),
    "---\ntitle: Work index\nticket: PROJ-5\nparent: EPIC-1\nproposal: proposed\n---\n# Decisions\n",
  )
  writeFileSync(
    join(dir, "board.md"),
    "---\ntitle: Board: Work index\n---\n## Slice 1: a\n- status: DONE\n- commit: abc1234\n## Slice 2: b\n- status: TODO\n- commit:\n",
  )
  const old = new Date("2026-01-01T00:00:00Z")
  utimesSync(join(dir, "decisions.md"), old, old)
  utimesSync(join(dir, "board.md"), old, old)
  mkdirSync(join(home, ".config/work-index"), { recursive: true })
  writeFileSync(
    join(home, ".config/work-index/roots.json"),
    JSON.stringify({ personal: [root], company: [] }),
  )
  return { home, root, repo }
}

function run(args: string[], home: string, cmd = "node") {
  const argv = cmd === "node" ? [CLI, ...args] : args
  return spawnSync(cmd, argv, {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  })
}

test("work scan --json prints item fields and flags", () => {
  const { home } = setup()
  const result = run(["scan", "--json"], home)
  assert.equal(result.status, 0, result.stderr)
  const items = JSON.parse(result.stdout)
  assert.equal(items.length, 1)
  const item = items[0]
  assert.equal(item.id, "dotagents/work-index")
  assert.equal(item.repo, "dotagents")
  assert.equal(item.slug, "work-index")
  assert.equal(item.plane, "personal")
  assert.equal(item.title, "Work index")
  assert.equal(item.ticket, "PROJ-5")
  assert.equal(item.parent, "EPIC-1")
  assert.equal(item.proposal, "proposed")
  assert.equal(item.state, "building")
  assert.deepEqual(item.slices, { done: 1, total: 2 })
  assert.ok(item.files.includes(".agents/artifacts/work-index/board.md"))
  assert.ok(item.flags.includes("stale"))
  assert.ok(!item.flags.includes("closable"))
})

test("work scan prints a human-readable line per item with all fields", () => {
  const { home } = setup()
  const result = run(["scan"], home)
  assert.equal(result.status, 0, result.stderr)
  for (const needle of [
    "dotagents/work-index",
    "personal",
    "Work index",
    "PROJ-5",
    "EPIC-1",
    "proposed",
    "building",
    "1/2",
    ".agents/artifacts/work-index/board.md",
    "stale",
  ]) {
    assert.ok(result.stdout.includes(needle), `missing ${needle} in:\n${result.stdout}`)
  }
})

test("bin/work wrapper runs scan --json", () => {
  const { home } = setup()
  const result = run(["scan", "--json"], home, BIN)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout)[0].id, "dotagents/work-index")
})

test("work scan fails clearly when roots.json is missing", () => {
  const home = mkdtempSync(join(tmpdir(), "work-home-empty-"))
  const result = run(["scan"], home)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /roots\.json/)
})

test("bin/work runs when deployed through symlinks like stow", () => {
  const { home } = setup()
  const agents = join(home, ".agents")
  mkdirSync(join(agents, "bin"), { recursive: true })
  symlinkSync(join(REPO, "bin/work"), join(agents, "bin/work"))
  symlinkSync(join(REPO, "work"), join(agents, "work"))
  const result = spawnSync(join(agents, "bin/work"), ["scan", "--json"], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  const items = JSON.parse(result.stdout)
  assert.equal(items[0].id, "dotagents/work-index")
  assert.equal(items[0].state, "building")
})
