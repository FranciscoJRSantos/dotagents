import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scanFolder, scanRoots } from "../scan.ts"

function makeRepo(root: string, name = "repo"): string {
  const repo = join(root, name)
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo })
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
  execFileSync("git", ["config", "user.name", "T"], { cwd: repo })
  return repo
}

function put(repo: string, where: string, slug: string, files: Record<string, string>): string {
  const dir = join(repo, ".agents", where, slug)
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, content)
  }
  return dir
}

test("derives every active state from the folder files", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root)
  const idea = put(repo, "artifacts", "my-idea", {
    "idea.md": "---\ntitle: A small idea\nproposal: unproposed\n---\n# A small idea\n",
  })
  const specced = put(repo, "artifacts", "my-spec", {
    "decisions.md": "---\ntitle: Decisions: Spec topic\nticket: PROJ-1\nparent: EPIC-2\nproposal: proposed\n---\n",
  })
  const planned = put(repo, "artifacts", "my-plan", {
    "decisions.md": "---\ntitle: Decisions: Plan topic\n---\n",
    "plan.md": "---\ntitle: Plan: Plan topic\n---\n",
    "board.md": "---\ntitle: Board: Plan topic\n---\n## Slice 1: one\n- status: TODO\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC1\n- commit:\n",
  })
  const building = put(repo, "artifacts", "my-building", {
    "board.md": "---\ntitle: Board: Building\n---\n## Slice 1: one\n- status: DONE\n- commit: abc1234\n## Slice 2: two\n- status: DOING\n- commit:\n",
  })
  const built = put(repo, "artifacts", "my-built", {
    "board.md": "---\ntitle: Board: Built\n---\n## Slice 1: one\n- status: DONE\n- commit: abc1234\n## Slice 2: two\n- status: DONE\n- commit: def5678\n",
  })
  const parked = put(repo, "artifacts", "my-parked", {
    "decisions.md": "---\ntitle: Decisions: Parked\nstate: parked\n---\n",
    "context.txt": "not markdown\n",
  })

  const parsedIdea = scanFolder(idea)
  assert.equal(parsedIdea.id, "repo/my-idea")
  assert.equal(parsedIdea.repo, "repo")
  assert.equal(parsedIdea.slug, "my-idea")
  assert.equal(parsedIdea.state, "idea")
  assert.equal(parsedIdea.title, "A small idea")
  assert.equal(parsedIdea.proposal, "unproposed")
  assert.equal(parsedIdea.ticket, null)
  assert.equal(parsedIdea.parent, null)
  assert.deepEqual(parsedIdea.slices, { done: 0, total: 0 })
  assert.deepEqual(parsedIdea.files, [".agents/artifacts/my-idea/idea.md"])
  assert.match(parsedIdea.lastChange, /^\d{4}-\d\d-\d\dT/)

  const parsedSpec = scanFolder(specced)
  assert.equal(parsedSpec.state, "specced")
  assert.equal(parsedSpec.title, "Decisions: Spec topic")
  assert.equal(parsedSpec.ticket, "PROJ-1")
  assert.equal(parsedSpec.parent, "EPIC-2")
  assert.equal(parsedSpec.proposal, "proposed")

  const parsedPlan = scanFolder(planned)
  assert.equal(parsedPlan.state, "planned")
  assert.deepEqual(parsedPlan.slices, { done: 0, total: 1 })
  assert.deepEqual(parsedPlan.files, [
    ".agents/artifacts/my-plan/board.md",
    ".agents/artifacts/my-plan/decisions.md",
    ".agents/artifacts/my-plan/plan.md",
  ])

  const parsedBuilding = scanFolder(building)
  assert.equal(parsedBuilding.state, "building")
  assert.deepEqual(parsedBuilding.slices, { done: 1, total: 2 })

  const parsedBuilt = scanFolder(built)
  assert.equal(parsedBuilt.state, "built")
  assert.deepEqual(parsedBuilt.slices, { done: 2, total: 2 })

  assert.equal(scanFolder(parked).state, "parked")
})

test("an explicit state overrides the derived state", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root)
  const dir = put(repo, "artifacts", "dropped-item", {
    "decisions.md": "---\ntitle: D\nstate: dropped\n---\n",
    "board.md": "## Slice 1: x\n- status: DONE\n- commit: abc\n",
  })
  assert.equal(scanFolder(dir).state, "dropped")
})

test("lists archived folders as shipped or dropped and skips legacy-flat", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "archive", "old-shipped", {
    "decisions.md": "---\ntitle: Shipped thing\n---\n",
  })
  put(repo, "archive", "old-dropped", {
    "decisions.md": "---\ntitle: Dropped thing\nstate: dropped\nreason: stale\n---\n",
  })
  put(repo, "archive", "legacy-org", {
    "decisions.org": "#+TITLE: Legacy Org work\n#+TICKET: OLD-7\n\n* Context\n",
    "board.org": "* DONE Slice 1: one\n:PROPERTIES:\n:COMMIT: abc1234\n:END:\n",
  })
  put(repo, "archive", "legacy-untitled", {
    "decisions.org": "* Context\n",
  })
  put(repo, "archive", "legacy-flat", { "loose.md": "should not be an item\n" })
  put(repo, "artifacts", "active-one", {
    "decisions.md": "---\ntitle: Active\n---\n",
  })

  const cfg = { personal: [root], company: [] }
  const items = scanRoots(cfg)
  const bySlug = Object.fromEntries(items.map((item) => [item.slug, item]))

  assert.deepEqual(items.map((i) => i.id).sort(), [
    "dotagents/active-one",
    "dotagents/legacy-org",
    "dotagents/legacy-untitled",
    "dotagents/old-dropped",
    "dotagents/old-shipped",
  ])
  assert.equal(bySlug["old-shipped"].state, "shipped")
  assert.equal(bySlug["old-shipped"].plane, "personal")
  assert.equal(bySlug["old-dropped"].state, "dropped")
  assert.equal(bySlug["legacy-org"].state, "shipped")
  assert.equal(bySlug["legacy-org"].title, "Legacy Org work")
  assert.equal(bySlug["legacy-org"].ticket, "OLD-7")
  assert.deepEqual(bySlug["legacy-org"].slices, { done: 1, total: 1 })
  assert.deepEqual(bySlug["legacy-org"].files, [
    ".agents/archive/legacy-org/board.org",
    ".agents/archive/legacy-org/decisions.org",
  ])
  assert.equal(bySlug["legacy-untitled"].title, "legacy-untitled")
  assert.equal(bySlug["legacy-untitled"].state, "shipped")
  assert.equal(bySlug["legacy-flat"], undefined)
})

test("skips worktree checkouts whose .agents or its state dirs are symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const main = makeRepo(root, "main-repo")
  put(main, "artifacts", "real-work", {
    "decisions.md": "---\ntitle: Real\n---\n",
  })

  const wt = join(root, "main-wt")
  mkdirSync(wt)
  writeFileSync(join(wt, ".git"), "gitdir: ../main-repo/.git/worktrees/main-wt\n")
  symlinkSync(join(main, ".agents"), join(wt, ".agents"))

  const wt2 = join(root, "main-wt2")
  mkdirSync(join(wt2, ".agents"), { recursive: true })
  writeFileSync(join(wt2, ".git"), "gitdir: ../main-repo/.git/worktrees/main-wt2\n")
  symlinkSync(join(main, ".agents/artifacts"), join(wt2, ".agents/artifacts"))

  const items = scanRoots({ personal: [root] })
  assert.deepEqual(items.map((i) => i.id), ["main-repo/real-work"])
})

test("tags items with the plane of the root they came from", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const personal = join(root, "personal")
  const company = join(root, "company")
  mkdirSync(personal)
  mkdirSync(company)
  const pRepo = makeRepo(personal, "p-repo")
  const cRepo = makeRepo(company, "c-repo")
  put(pRepo, "artifacts", "p-work", { "decisions.md": "---\ntitle: P\n---\n" })
  put(cRepo, "artifacts", "c-work", { "decisions.md": "---\ntitle: C\n---\n" })

  const items = scanRoots({ personal: [personal], company: [company] })
  assert.deepEqual(
    items.map((i) => [i.id, i.plane]).sort(),
    [
      ["c-repo/c-work", "company"],
      ["p-repo/p-work", "personal"],
    ],
  )
})

test("files are repo-relative, include nested handoffs, and lastChange is the newest mtime", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root)
  const dir = put(repo, "artifacts", "with-files", {
    "decisions.md": "---\ntitle: Files\n---\n",
    "handoffs/20261219-120000.md": "# Handoff\n",
  })
  const old = new Date("2026-01-01T00:00:00Z")
  const recent = new Date("2026-12-10T12:00:00Z")
  utimesSync(join(dir, "decisions.md"), old, old)
  utimesSync(join(dir, "handoffs/20261219-120000.md"), recent, recent)

  const item = scanFolder(dir)
  assert.deepEqual(item.files, [
    ".agents/artifacts/with-files/decisions.md",
    ".agents/artifacts/with-files/handoffs/20261219-120000.md",
  ])
  assert.equal(item.lastChange, recent.toISOString())
})

test("state shipped in an active folder is not a manual override", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root)
  const dir = put(repo, "artifacts", "claims-shipped", {
    "decisions.md": "---\ntitle: Not yet archived\nstate: shipped\n---\n",
  })
  assert.equal(scanFolder(dir).state, "specced")
})

test("scanFolder tolerates a folder that vanished mid-scan", () => {
  const root = mkdtempSync(join(tmpdir(), "scan-"))
  const repo = makeRepo(root)
  const dir = put(repo, "artifacts", "gone", {
    "decisions.md": "---\ntitle: Gone\n---\n",
  })
  rmSync(dir, { recursive: true, force: true })
  const item = scanFolder(dir)
  assert.deepEqual(item.files, [])
  assert.equal(item.slug, "gone")
  assert.ok(item.lastChange)
})
