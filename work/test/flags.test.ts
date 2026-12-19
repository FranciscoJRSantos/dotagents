import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scanFolder } from "../scan.ts"
import { isClosable, isStale, parseBoard } from "../flags.ts"
import type { Item } from "../scan.ts"

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

function makeRepo(root: string, name = "repo"): string {
  const repo = join(root, name)
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "t@example.com")
  git(repo, "config", "user.name", "T")
  return repo
}

function commitFile(repo: string, rel: string, content: string, msg = "change"): string {
  const file = join(repo, rel)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, content)
  git(repo, "add", rel)
  git(repo, "commit", "-q", "-m", msg)
  return git(repo, "rev-parse", "HEAD")
}

function board(states: [string, string][]): string {
  return states
    .map(
      ([status, sha], i) =>
        `## Slice ${i + 1}: s${i + 1}\n- status: ${status}\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC1\n- commit: ${sha}\n`,
    )
    .join("\n")
}

function baseItem(overrides: Partial<Item> = {}): Item {
  return {
    id: "repo/slug",
    repo: "repo",
    slug: "slug",
    plane: "personal",
    title: "T",
    ticket: null,
    parent: null,
    proposal: null,
    state: "built",
    slices: { done: 1, total: 1 },
    lastChange: new Date("2026-12-01T00:00:00Z").toISOString(),
    files: [],
    flags: [],
    ...overrides,
  }
}

test("isStale flags an old active item and respects days and now", () => {
  const now = new Date("2026-12-19T00:00:00Z")
  const old = baseItem({ lastChange: "2026-11-01T00:00:00Z" })
  assert.equal(isStale(old, now), true)
  assert.equal(isStale(old, now, 60), false)
  const recent = baseItem({ lastChange: "2026-12-10T00:00:00Z" })
  assert.equal(isStale(recent, now), false)
})

test("isStale is false for parked, shipped and dropped items", () => {
  const now = new Date("2026-12-19T00:00:00Z")
  for (const state of ["parked", "shipped", "dropped"] as const) {
    const item = baseItem({ state, lastChange: "2026-01-01T00:00:00Z" })
    assert.equal(isStale(item, now), false, state)
  }
})

test("isClosable when all slices are DONE and every slice commit is on the default branch", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  const c1 = commitFile(repo, "a.txt", "a")
  const c2 = commitFile(repo, "b.txt", "b")
  const boardMd = board([
    ["DONE", c1],
    ["DONE", c2],
  ])
  writeFileSync(join(repo, "board-src"), boardMd)
  const dir = join(repo, ".agents/artifacts/work-done")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), boardMd)
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), true)
})

test("isClosable is false when a slice commit is not merged into the default branch", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  const base = commitFile(repo, "base.txt", "base")
  git(repo, "checkout", "-q", "-b", "feat/work-unmerged")
  const c1 = commitFile(repo, "work.txt", "work")
  git(repo, "checkout", "-q", "main")
  const boardMd = board([["DONE", c1]])
  const dir = join(repo, ".agents/artifacts/work-unmerged")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), boardMd)
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), false)
  assert.notEqual(c1, base)
})

test("isClosable when a branch named after the ticket is merged, even without slice commits", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  git(repo, "checkout", "-q", "-b", "PROJ-123-fix")
  commitFile(repo, "work.txt", "work")
  git(repo, "checkout", "-q", "main")
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "PROJ-123-fix")
  const dir = join(repo, ".agents/artifacts/ticketed")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.md"),
    "---\nticket: PROJ-123\n---\n" + board([["DONE", ""]]),
  )
  const item = scanFolder(dir)
  assert.equal(item.ticket, "PROJ-123")
  assert.equal(isClosable(item, repo), true)
})

test("isClosable when a branch named after the slug is merged", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  git(repo, "checkout", "-q", "-b", "feat/my-slug")
  commitFile(repo, "work.txt", "work")
  git(repo, "checkout", "-q", "main")
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "feat/my-slug")
  const dir = join(repo, ".agents/artifacts/my-slug")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), board([["DONE", ""]]))
  const item = scanFolder(dir)
  assert.equal(isClosable(item, repo), true)
})

test("isClosable is false for a squash merge because the history is not an ancestor", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  git(repo, "checkout", "-q", "-b", "feat/squashed")
  const c1 = commitFile(repo, "work.txt", "work")
  git(repo, "checkout", "-q", "main")
  git(repo, "merge", "-q", "--squash", "feat/squashed")
  git(repo, "commit", "-q", "-m", "squashed")
  const dir = join(repo, ".agents/artifacts/squashed")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), board([["DONE", c1]]))
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), false)
})

test("isClosable is false unless every slice is DONE", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  const c1 = commitFile(repo, "a.txt", "a")
  const dir = join(repo, ".agents/artifacts/half")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.md"),
    board([
      ["DONE", c1],
      ["TODO", ""],
    ]),
  )
  const item = scanFolder(dir)
  assert.equal(item.state, "building")
  assert.equal(isClosable(item, repo), false)
})

test("isClosable is false for parked items and for an item with no slices", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  const c1 = commitFile(repo, "a.txt", "a")
  const dir = join(repo, ".agents/artifacts/parked-built")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.md"),
    "---\nstate: parked\n---\n" + board([["DONE", c1]]),
  )
  const parked = scanFolder(dir)
  assert.equal(parked.state, "parked")
  assert.equal(isClosable(parked, repo), false)

  const ideaDir = join(repo, ".agents/artifacts/only-idea")
  mkdirSync(ideaDir, { recursive: true })
  writeFileSync(join(ideaDir, "idea.md"), "---\ntitle: Idea\n---\n")
  const idea = scanFolder(ideaDir)
  assert.equal(idea.state, "idea")
  assert.equal(isClosable(idea, repo), false)
})

test("a DONE+SKIPPED board is built and closable when the DONE commits are merged", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  const c1 = commitFile(repo, "a.txt", "a")
  const dir = join(repo, ".agents/artifacts/done-and-skipped")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.md"),
    board([
      ["DONE", c1],
      ["SKIPPED", ""],
    ]),
  )
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.deepEqual(item.slices, { done: 1, total: 2 })
  assert.equal(isClosable(item, repo), true)
})

test("isClosable does not match a branch whose name merely starts with the ticket", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  git(repo, "checkout", "-q", "-b", "fix/PROJ-125-old")
  commitFile(repo, "work.txt", "work")
  git(repo, "checkout", "-q", "main")
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "fix/PROJ-125-old")
  const dir = join(repo, ".agents/artifacts/unrelated-slug")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.md"),
    "---\nticket: PROJ-12\n---\n" + board([["DONE", ""]]),
  )
  const item = scanFolder(dir)
  assert.equal(item.ticket, "PROJ-12")
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), false)
})

test("an empty branch named after the slug does not make an item closable (F6)", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  git(repo, "branch", "feat/empty-slug")
  const dir = join(repo, ".agents/artifacts/empty-slug")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), board([["DONE", ""]]))
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), false)
})

test("parseBoard resets on any ## heading and keeps the first value per key (F12)", () => {
  const text =
    "## Slice 1: a\n- status: DONE\n- status: TODO\n- commit: abc1234\n- commit: def5678\n" +
    "## Notes\n- status: TODO\n- commit: 9999999\n"
  assert.deepEqual(parseBoard(text, false), [{ status: "DONE", commit: "abc1234" }])
})

test("a board commit that is not a hex sha never reaches git (F13)", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "base")
  const dir = join(repo, ".agents/artifacts/odd-commit")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), board([["DONE", "--all"]]))
  const item = scanFolder(dir)
  assert.equal(isClosable(item, repo), false)
  writeFileSync(join(dir, "board.md"), board([["DONE", "HEAD"]]))
  assert.equal(isClosable(scanFolder(dir), repo), false)
})

test("a slug branch cut early and never used is not merged once main advances (R1)", () => {
  const root = mkdtempSync(join(tmpdir(), "flags-"))
  const repo = makeRepo(root)
  commitFile(repo, "base.txt", "one")
  git(repo, "branch", "feat/stale-slug")
  commitFile(repo, "more.txt", "two")
  const dir = join(repo, ".agents/artifacts/stale-slug")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "board.md"), board([["DONE", "deadbeef"]]))
  const item = scanFolder(dir)
  assert.equal(item.state, "built")
  assert.equal(isClosable(item, repo), false)
})
