import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  statSync,
  utimesSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "../frontmatter.ts"
import { migrate, migrateRoots, renderMigrationReport } from "../migrate.ts"
import { scanRoots } from "../scan.ts"

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url))
const BIN = fileURLToPath(new URL("../../bin/work", import.meta.url))
const BOARD_CHECK = fileURLToPath(new URL("../../bin/board-check", import.meta.url))
const NOW = new Date("2026-12-19T21:45:00Z")

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

function makeRepo(root: string, name = "dotagents"): { repo: string; head: string } {
  const repo = join(root, name)
  mkdirSync(repo, { recursive: true })
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "t@example.com")
  git(repo, "config", "user.name", "T")
  writeFileSync(join(repo, "README.md"), "base\n")
  git(repo, "add", "README.md")
  git(repo, "commit", "-q", "-m", "base")
  return { repo, head: git(repo, "rev-parse", "HEAD") }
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

function writeAt(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, content)
}

function fields(file: string): Record<string, string> {
  return Object.fromEntries(parse(readFileSync(file, "utf8")).fields)
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue
      const abs = join(current, entry.name)
      const rel = relative(dir, abs)
      if (entry.isSymbolicLink()) {
        out[rel] = "symlink"
      } else if (entry.isDirectory()) {
        walk(abs)
      } else {
        out[rel] = readFileSync(abs, "utf8")
      }
    }
  }
  walk(dir)
  return out
}

function stateDir(): string {
  return join(mkdtempSync(join(tmpdir(), "migrate-state-")), "state")
}

function runCli(args: string[], home: string) {
  return spawnSync("node", [CLI, ...args], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  })
}

function writeRoots(home: string, roots: Record<string, string[]>): void {
  mkdirSync(join(home, ".config/work-index"), { recursive: true })
  writeFileSync(join(home, ".config/work-index/roots.json"), JSON.stringify(roots))
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "migrate-root-"))
  const { repo, head } = makeRepo(root)

  put(repo, "artifacts", "proj-123-integrated", {
    "decisions.org":
      "#+TITLE: Decisions: Integrated work (parent EPIC-7)\n" +
      "#+CREATED: 2026-12-01T10:00:00Z\n" +
      "#+TICKET: PROJ-123\n\n" +
      "* Context\nUses =code= here.\n",
    "plan.org":
      "#+TITLE: Plan: Integrated work\n" +
      "#+CREATED: 2026-12-01T11:00:00Z\n" +
      "#+SPEC: decisions.org\n\n" +
      "** Acceptance Criteria\n- [ ] AC1: the thing works\n",
    "board.org":
      "#+TITLE: Board: Integrated work\n" +
      "#+CREATED: 2026-12-01T12:00:00Z\n" +
      "#+TODO: TODO DOING | DONE SKIPPED\n\n" +
      "* DONE Slice 1: Build it\n" +
      ":PROPERTIES:\n:SLICE: 1\n:MODE: afk\n:BLOCKS:\n:BLOCKED_BY:\n:ACS: AC1\n" +
      `:COMMIT: ${head}\n:END:\n` +
      "Does =the= thing.\n\n" +
      "** Module interfaces\n- =work/foo.ts= --- ~doThing~.\n",
    "handoffs/20261219-130000.org":
      "#+TITLE: Handoff: integrated\n" +
      "#+CREATED: 2026-12-19T13:00:00Z\n" +
      "#+BRANCH: main\n" +
      "#+POSITION: resume integrated\n\n" +
      "* Next Actions\n1. Check =x=.\n",
  })

  put(repo, "artifacts", "ticketless-idea", {
    "idea.org":
      "#+TITLE: Idea: maybe later\n" +
      "#+CREATED: 2026-12-02T09:00:00Z\n\n" +
      "* Why\nBecause =this=.\n",
  })

  put(repo, "artifacts", "aih-9969-confidence-check", {
    "decisions.org":
      "#+TITLE: Decisions: confidence check\n" +
      "#+CREATED: 2026-12-03T09:00:00Z\n\n" +
      "* Context\nNo ticket keyword, key from slug.\n",
  })

  put(repo, "archive", "old-org", {
    "decisions.org":
      "#+TITLE: Old archived\n#+TICKET: OLD-1\n\n* Context\nStay Org.\n",
  })

  writeAt(
    join(repo, ".agents/STATE.org"),
    "#+TITLE: State\n" +
      "#+CREATED: 2026-11-09T15:53:38Z\n" +
      "#+UPDATED: 2026-12-19T21:00:00Z\n" +
      "#+BRANCH: main\n" +
      "#+POSITION: working\n\n" +
      "* Decisions\n- did =thing=\n",
  )
  writeAt(
    join(repo, ".agents/handoffs/20261219-120000.org"),
    "#+TITLE: Handoff: next\n" +
      "#+CREATED: 2026-12-19T12:00:00Z\n" +
      "#+BRANCH: main\n" +
      "#+POSITION: resume here\n\n" +
      "* Next Actions\n1. Do =x=.\n",
  )
  writeAt(join(repo, ".agents/old-notes.org"), "#+TITLE: Old flat\nkeep me as org\n")
  writeAt(join(repo, ".agents/old-dir/keep.org"), "#+TITLE: Old dir\nstill org\n")
  writeAt(join(repo, ".agents/conventions.md"), "# conventions\n")
  writeAt(join(repo, ".agents/.gitignore"), "*\n")
  writeAt(join(repo, ".agents/notes/note.org"), "#+TITLE: Note\nnotes stay\n")

  // Coordinator root's own .agents/ is migrated alongside the repos under it.
  writeAt(
    join(root, ".agents/artifacts/coord-idea/idea.org"),
    "#+TITLE: Idea: coordinator\n" +
      "#+CREATED: 2026-12-04T09:00:00Z\n\n" +
      "* Why\nCoordinator work.\n",
  )

  return { root, repo, head }
}

function folder(report: ReturnType<typeof migrate>, slug: string) {
  const found = report.folders.find((entry) => entry.slug === slug)
  assert.ok(found, `missing folder report for ${slug}: ${report.folders.map((f) => f.id).join(", ")}`)
  return found
}

test("dry run reports per root with fields, gaps and first cleanup without writing anything", () => {
  const { root, repo } = fixture()
  const state = stateDir()
  const before = snapshot(root)

  const report = migrate(root, { dryRun: true, stateDir: state, now: NOW })

  assert.equal(report.dryRun, true)
  assert.equal(report.backup, null)
  assert.equal(existsSync(state), false)
  assert.deepEqual(snapshot(root), before)

  const integrated = folder(report, "proj-123-integrated")
  assert.equal(integrated.noop, false)
  assert.equal(integrated.closable, true)
  assert.equal(integrated.fields.ticket, "PROJ-123")
  assert.equal(integrated.fields.parent, "EPIC-7")
  assert.equal(integrated.fields.proposal, undefined)
  assert.deepEqual(integrated.gaps, [])
  const decisions = integrated.files.find((file) => file.to.endsWith("decisions.md"))
  assert.ok(decisions)
  assert.equal(decisions.fields.title, "Decisions: Integrated work (parent EPIC-7)")
  assert.equal(decisions.fields.created, "2026-12-01T10:00:00Z")
  assert.equal(decisions.fields.ticket, "PROJ-123")
  assert.equal(decisions.fields.parent, "EPIC-7")
  const board = integrated.files.find((file) => file.to.endsWith("board.md"))
  assert.ok(board)
  assert.equal(board.fields.ticket, "PROJ-123")
  assert.equal(board.fields.parent, "EPIC-7")

  const ticketless = folder(report, "ticketless-idea")
  assert.equal(ticketless.noop, false)
  assert.equal(ticketless.closable, false)
  assert.equal(ticketless.fields.proposal, "unproposed")
  assert.equal(ticketless.fields.ticket, undefined)
  assert.ok(ticketless.gaps.some((gap) => /ticket/.test(gap)), ticketless.gaps.join("\n"))
  assert.ok(ticketless.gaps.some((gap) => /parent/.test(gap)), ticketless.gaps.join("\n"))

  const fromSlug = folder(report, "aih-9969-confidence-check")
  assert.equal(fromSlug.fields.ticket, "AIH-9969")
  assert.equal(fromSlug.fields.proposal, undefined)
  assert.ok(fromSlug.gaps.some((gap) => /parent/.test(gap)), fromSlug.gaps.join("\n"))
  assert.ok(
    fromSlug.gaps.some((gap) => /ticket/.test(gap) && /derived from slug/.test(gap) && /AIH-9969/.test(gap)),
    fromSlug.gaps.join("\n"),
  )
  assert.equal(fromSlug.gaps.some((gap) => /no #\+TICKET/.test(gap)), false)

  const coordinator = folder(report, "coord-idea")
  assert.equal(coordinator.fields.proposal, "unproposed")

  assert.deepEqual(report.firstCleanup, ["dotagents/proj-123-integrated"])
  const statePlan = report.states.find((s) => s.from === "dotagents/.agents/STATE.org")
  assert.ok(statePlan)
  assert.equal(statePlan.to, "dotagents/.agents/STATE.md")
  assert.equal(statePlan.fields.title, "State")
  assert.ok(report.handoffs.some((h) => h.from === "dotagents/.agents/handoffs/20261219-120000.org"))
  assert.ok(report.flat.some((f) => f.from === "dotagents/.agents/old-notes.org"))
  assert.ok(!report.flat.some((f) => f.from === "dotagents/.agents/old-dir"))
  assert.ok(report.gaps.some((g) => g.includes("dotagents/.agents/old-dir") && g.includes("left untouched")))

  // Nothing was created, moved or converted.
  assert.equal(existsSync(join(repo, ".agents/artifacts/proj-123-integrated/decisions.md")), false)
  assert.ok(existsSync(join(repo, ".agents/STATE.org")))
  assert.ok(existsSync(join(repo, ".agents/old-notes.org")))
  assert.equal(existsSync(join(repo, ".agents/archive/legacy-flat")), false)
})

test("real run writes the tarball first, converts active folders, STATE and handoffs, moves flat files and leaves archive untouched", () => {
  const { root, repo, head } = fixture()
  const state = stateDir()

  const report = migrate(root, { stateDir: state, now: NOW })

  assert.equal(report.dryRun, false)
  assert.ok(report.backup)
  assert.ok(existsSync(report.backup))
  assert.ok(report.backup.startsWith(join(state, "backups")))
  assert.deepEqual(report.errors, [])

  const listing = spawnSync("tar", ["-tzf", report.backup], { encoding: "utf8" })
  assert.equal(listing.status, 0, listing.stderr)
  for (const needle of [
    "dotagents/.agents/artifacts/proj-123-integrated/decisions.org",
    "dotagents/.agents/STATE.org",
    ".agents/artifacts/coord-idea/idea.org",
  ]) {
    assert.ok(listing.stdout.includes(needle), `missing ${needle} in:\n${listing.stdout}`)
  }
  const archivedDecisions = spawnSync(
    "tar",
    ["-xOzf", report.backup, "dotagents/.agents/artifacts/proj-123-integrated/decisions.org"],
    { encoding: "utf8" },
  )
  assert.equal(archivedDecisions.status, 0, archivedDecisions.stderr)
  assert.match(archivedDecisions.stdout, /#\+TICKET: PROJ-123/)

  const integrated = join(repo, ".agents/artifacts/proj-123-integrated")
  assert.equal(existsSync(join(integrated, "decisions.org")), false)
  assert.equal(existsSync(join(integrated, "plan.org")), false)
  assert.equal(existsSync(join(integrated, "board.org")), false)
  assert.equal(existsSync(join(integrated, "handoffs/20261219-130000.org")), false)

  const decisionsMd = join(integrated, "decisions.md")
  assert.ok(existsSync(decisionsMd))
  const decisionsFields = fields(decisionsMd)
  assert.equal(decisionsFields.title, "Decisions: Integrated work (parent EPIC-7)")
  assert.equal(decisionsFields.created, "2026-12-01T10:00:00Z")
  assert.equal(decisionsFields.ticket, "PROJ-123")
  assert.equal(decisionsFields.parent, "EPIC-7")
  assert.equal(decisionsFields.proposal, undefined)
  assert.match(readFileSync(decisionsMd, "utf8"), /Uses `code` here\./)

  const planMd = join(integrated, "plan.md")
  assert.ok(existsSync(planMd))
  assert.equal(fields(planMd).ticket, "PROJ-123")
  assert.equal(fields(planMd).parent, "EPIC-7")
  assert.equal(fields(planMd).spec, "decisions.md")
  assert.match(readFileSync(planMd, "utf8"), /AC1: the thing works/)

  const boardMd = join(integrated, "board.md")
  assert.ok(existsSync(boardMd))
  const boardFields = fields(boardMd)
  assert.equal(boardFields.title, "Board: Integrated work")
  assert.equal(boardFields.ticket, "PROJ-123")
  assert.equal(boardFields.parent, "EPIC-7")
  const boardText = readFileSync(boardMd, "utf8")
  for (const needle of [
    "# Board: Integrated work",
    "## Slice 1: Build it",
    "- status: DONE",
    "- mode: afk",
    "- blocks:",
    "- blocked_by:",
    "- acs: AC1",
    `- commit: ${head}`,
    "Does `the` thing.",
    "### Module interfaces",
    "`work/foo.ts`",
  ]) {
    assert.ok(boardText.includes(needle), `missing ${needle} in:\n${boardText}`)
  }
  const checked = spawnSync(BOARD_CHECK, [boardMd], { encoding: "utf8" })
  assert.equal(checked.status, 0, checked.stdout + checked.stderr)

  const folderHandoff = join(integrated, "handoffs/20261219-130000.md")
  assert.ok(existsSync(folderHandoff))
  assert.equal(fields(folderHandoff).branch, "main")
  assert.equal(fields(folderHandoff).position, "resume integrated")
  assert.match(readFileSync(folderHandoff, "utf8"), /Check `x`\./)

  const ticketless = join(repo, ".agents/artifacts/ticketless-idea/idea.md")
  assert.ok(existsSync(ticketless))
  assert.equal(fields(ticketless).title, "Idea: maybe later")
  assert.equal(fields(ticketless).proposal, "unproposed")
  assert.equal(fields(ticketless).ticket, undefined)
  assert.equal(existsSync(join(repo, ".agents/artifacts/ticketless-idea/idea.org")), false)

  const fromSlug = join(repo, ".agents/artifacts/aih-9969-confidence-check/decisions.md")
  assert.ok(existsSync(fromSlug))
  assert.equal(fields(fromSlug).ticket, "AIH-9969")
  assert.equal(fields(fromSlug).parent, undefined)
  assert.equal(fields(fromSlug).proposal, undefined)

  const coordinator = join(root, ".agents/artifacts/coord-idea/idea.md")
  assert.ok(existsSync(coordinator))
  assert.equal(fields(coordinator).proposal, "unproposed")
  assert.equal(existsSync(join(root, ".agents/artifacts/coord-idea/idea.org")), false)

  const stateMd = join(repo, ".agents/STATE.md")
  assert.ok(existsSync(stateMd))
  assert.equal(existsSync(join(repo, ".agents/STATE.org")), false)
  assert.equal(fields(stateMd).title, "State")
  assert.equal(fields(stateMd).branch, "main")
  assert.equal(fields(stateMd).position, "working")
  assert.match(readFileSync(stateMd, "utf8"), /did `thing`/)

  const handoffMd = join(repo, ".agents/handoffs/20261219-120000.md")
  assert.ok(existsSync(handoffMd))
  assert.equal(existsSync(join(repo, ".agents/handoffs/20261219-120000.org")), false)
  assert.equal(fields(handoffMd).title, "Handoff: next")
  assert.equal(fields(handoffMd).position, "resume here")

  // Loose flat files move as-is; unknown directories stay put; notes are preserved.
  assert.equal(existsSync(join(repo, ".agents/old-notes.org")), false)
  const movedNote = join(repo, ".agents/archive/legacy-flat/old-notes.org")
  assert.equal(readFileSync(movedNote, "utf8"), "#+TITLE: Old flat\nkeep me as org\n")
  assert.equal(
    readFileSync(join(repo, ".agents/old-dir/keep.org"), "utf8"),
    "#+TITLE: Old dir\nstill org\n",
  )
  assert.equal(existsSync(join(repo, ".agents/archive/legacy-flat/old-dir")), false)
  assert.equal(readFileSync(join(repo, ".agents/notes/note.org"), "utf8"), "#+TITLE: Note\nnotes stay\n")
  assert.ok(existsSync(join(repo, ".agents/conventions.md")))
  assert.ok(existsSync(join(repo, ".agents/.gitignore")))

  // Archived folders stay untouched.
  assert.equal(
    readFileSync(join(repo, ".agents/archive/old-org/decisions.org"), "utf8"),
    "#+TITLE: Old archived\n#+TICKET: OLD-1\n\n* Context\nStay Org.\n",
  )
  assert.equal(existsSync(join(repo, ".agents/archive/old-org/decisions.md")), false)

  assert.deepEqual(report.firstCleanup, ["dotagents/proj-123-integrated"])
  assert.ok(report.gaps.some((gap) => /ticketless-idea/.test(gap) && /ticket/.test(gap)), report.gaps.join("\n"))
  assert.ok(report.gaps.some((gap) => /ticketless-idea/.test(gap) && /parent/.test(gap)), report.gaps.join("\n"))

  const scanned = Object.fromEntries(
    scanRoots({ personal: [root] }).map((item) => [item.id, item]),
  )
  const scannedIntegrated = scanned["dotagents/proj-123-integrated"]
  assert.equal(scannedIntegrated.ticket, "PROJ-123")
  assert.equal(scannedIntegrated.parent, "EPIC-7")
  assert.equal(scannedIntegrated.state, "built")
  assert.ok(scannedIntegrated.flags.includes("closable"))
  assert.equal(scanned["dotagents/ticketless-idea"].proposal, "unproposed")
  assert.equal(scanned["dotagents/ticketless-idea"].state, "idea")
  assert.equal(scanned["dotagents/aih-9969-confidence-check"].ticket, "AIH-9969")
  assert.equal(scanned["dotagents/aih-9969-confidence-check"].state, "specced")
})

test("second run is a no-op on converted folders and makes a fresh backup", () => {
  const { root, repo, head } = fixture()
  const state = stateDir()

  const first = migrate(root, { stateDir: state, now: NOW })
  assert.ok(first.backup)
  const before = snapshot(root)

  const second = migrate(root, { stateDir: state, now: NOW })
  assert.deepEqual(snapshot(root), before)
  assert.ok(second.backup)
  assert.notEqual(second.backup, first.backup)
  assert.ok(existsSync(second.backup))
  assert.equal(readdirSync(join(state, "backups")).length, 2)
  assert.deepEqual(second.flat, [])
  assert.deepEqual(second.handoffs, [])
  assert.deepEqual(second.states, [])
  assert.deepEqual(second.errors, [])
  for (const entry of second.folders) {
    assert.equal(entry.noop, true, `${entry.id} should be a no-op`)
    assert.deepEqual(entry.files, [])
  }
  assert.deepEqual(second.firstCleanup, ["dotagents/proj-123-integrated"])
  assert.ok(existsSync(join(repo, ".agents/artifacts/proj-123-integrated/board.md")))
  assert.ok(existsSync(join(repo, ".agents/STATE.md")))
  assert.equal(head.length, 40)
})

test("a conflicting existing .md is left untouched and reported", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-clash-"))
  const { repo } = makeRepo(root)
  const folderDir = put(repo, "artifacts", "clash", {
    "decisions.org": "#+TITLE: Org version\n#+TICKET: PROJ-8\n\n* Context\nold\n",
    "decisions.md": "---\ntitle: Existing Markdown\n---\n\n# Existing\n",
  })
  writeAt(join(repo, ".agents/STATE.org"), "#+TITLE: State\n\n* Decisions\n- org\n")
  writeAt(join(repo, ".agents/STATE.md"), "---\ntitle: Existing state\n---\n\n# Existing\n")

  const state = stateDir()
  const report = migrate(root, { stateDir: state, now: NOW })

  assert.equal(
    readFileSync(join(folderDir, "decisions.org"), "utf8"),
    "#+TITLE: Org version\n#+TICKET: PROJ-8\n\n* Context\nold\n",
  )
  assert.equal(
    readFileSync(join(folderDir, "decisions.md"), "utf8"),
    "---\ntitle: Existing Markdown\n---\n\n# Existing\n",
  )
  assert.equal(
    readFileSync(join(repo, ".agents/STATE.org"), "utf8"),
    "#+TITLE: State\n\n* Decisions\n- org\n",
  )
  assert.equal(
    readFileSync(join(repo, ".agents/STATE.md"), "utf8"),
    "---\ntitle: Existing state\n---\n\n# Existing\n",
  )
  const clash = folder(report, "clash")
  assert.equal(clash.files.some((file) => file.from.endsWith("decisions.org")), false)
  assert.ok(report.errors.some((err) => /decisions\.md/.test(err)), report.errors.join("\n"))
  assert.ok(report.errors.some((err) => /STATE\.md/.test(err)), report.errors.join("\n"))
  assert.ok(report.backup && existsSync(report.backup))

  const rendered = renderMigrationReport({
    dryRun: false,
    roots: [report],
    summary: report.summary,
  })
  assert.equal(rendered.split("already exists").length - 1, 2, rendered)
  assert.equal(
    rendered.split("clash/decisions.md already exists").length - 1,
    1,
    rendered,
  )
})

test("work migrate CLI prints a per-root dry-run report with gaps and first cleanup, writing nothing", () => {
  const { root, repo } = fixture()
  const home = mkdtempSync(join(tmpdir(), "migrate-home-"))
  writeRoots(home, { personal: [root], company: [] })

  const result = runCli(["migrate", "--dry-run"], home)

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /dry run/)
  for (const needle of [
    "dotagents/proj-123-integrated",
    "PROJ-123",
    "EPIC-7",
    "unproposed",
    "first cleanup",
  ]) {
    assert.ok(result.stdout.includes(needle), `missing ${needle} in:\n${result.stdout}`)
  }
  assert.match(result.stdout, /gap/i)
  const state = join(home, ".local/share/work-index")
  assert.equal(existsSync(state), false)
  assert.ok(existsSync(join(repo, ".agents/artifacts/proj-123-integrated/decisions.org")))
  assert.equal(existsSync(join(repo, ".agents/artifacts/proj-123-integrated/decisions.md")), false)
})

test("work migrate --root converts one root without a roots config and rejects bad usage", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-cli-root-"))
  const { repo } = makeRepo(root)
  put(repo, "artifacts", "solo-idea", {
    "idea.org": "#+TITLE: Idea: solo\n\n* Why\nSolo.\n",
  })
  const home = mkdtempSync(join(tmpdir(), "migrate-cli-home-"))

  const result = spawnSync(BIN, ["migrate", "--root", root], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(existsSync(join(repo, ".agents/artifacts/solo-idea/idea.md")))
  assert.equal(existsSync(join(repo, ".agents/artifacts/solo-idea/idea.org")), false)
  assert.ok(existsSync(join(home, ".local/share/work-index/backups")))

  const eqForm = spawnSync(BIN, ["migrate", `--root=${root}`, "--dry-run"], {
    env: { ...process.env, HOME: home },
    encoding: "utf8",
  })
  assert.equal(eqForm.status, 0, eqForm.stderr)
  assert.match(eqForm.stdout, /dry run/)

  const bogus = runCli(["migrate", "--bogus"], home)
  assert.equal(bogus.status, 2)
  assert.match(bogus.stderr, /unknown|usage/i)

  const missingConfig = runCli(["migrate"], home)
  assert.equal(missingConfig.status, 2)
  assert.match(missingConfig.stderr, /roots\.json/)

  const missingRoot = runCli(["migrate", "--root", join(root, "nope")], home)
  assert.equal(missingRoot.status, 2)
  assert.match(missingRoot.stderr, /root/i)

  const fileHome = mkdtempSync(join(tmpdir(), "migrate-cli-file-home-"))
  const notDir = join(mkdtempSync(join(tmpdir(), "migrate-cli-file-")), "plain-file")
  writeFileSync(notDir, "not a directory\n")
  const fileRoot = runCli(["migrate", "--root", notDir], fileHome)
  assert.equal(fileRoot.status, 2, fileRoot.stdout + fileRoot.stderr)
  assert.match(fileRoot.stderr, /root not found/i)
  assert.equal(existsSync(join(fileHome, ".local/share/work-index")), false)
})

test("migrateRoots reports each configured root separately", () => {
  const firstRoot = mkdtempSync(join(tmpdir(), "migrate-p-"))
  const secondRoot = mkdtempSync(join(tmpdir(), "migrate-c-"))
  const first = makeRepo(firstRoot, "p-repo")
  const second = makeRepo(secondRoot, "c-repo")
  put(first.repo, "artifacts", "p-idea", {
    "idea.org": "#+TITLE: Idea: p\n\n* Why\nP.\n",
  })
  put(second.repo, "artifacts", "c-idea", {
    "idea.org": "#+TITLE: Idea: c\n\n* Why\nC.\n",
  })

  const report = migrateRoots({
    roots: { personal: [firstRoot], company: [secondRoot] },
    dryRun: true,
    stateDir: stateDir(),
    now: NOW,
  })

  assert.equal(report.roots.length, 2)
  assert.equal(report.roots[0].root, firstRoot)
  assert.equal(report.roots[1].root, secondRoot)
  assert.ok(report.roots[0].folders.some((f) => f.id === "p-repo/p-idea"))
  assert.ok(report.roots[1].folders.some((f) => f.id === "c-repo/c-idea"))
  assert.match(report.summary, /2 roots/)
  assert.equal(report.roots[0].folders[0].noop, false)
})

test("pandoc is injectable and a missing pandoc fails before writing anything", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-pandoc-"))
  const { repo } = makeRepo(root)
  const dir = put(repo, "artifacts", "stub-idea", {
    "idea.org": "#+TITLE: Idea: stub\n\n* Why\nNeeds =conversion=.\n",
  })

  const stubState = stateDir()
  const stub = migrate(root, {
    stateDir: stubState,
    now: NOW,
    pandoc: (input) => `STUBBED\n\n${input}`,
  })
  assert.ok(stub.backup && existsSync(stub.backup))
  const text = readFileSync(join(dir, "idea.md"), "utf8")
  assert.match(text, /STUBBED/)
  assert.match(text, /Needs =conversion=\./)

  const root2 = mkdtempSync(join(tmpdir(), "migrate-pandoc-missing-"))
  const second = makeRepo(root2)
  const dir2 = put(second.repo, "artifacts", "no-pandoc", {
    "idea.org": "#+TITLE: Idea: x\n\n* Why\nY.\n",
  })
  const missingState = stateDir()
  assert.throws(
    () =>
      migrate(root2, {
        stateDir: missingState,
        now: NOW,
        pandoc: "definitely-no-such-pandoc-binary",
      }),
    /pandoc/,
  )
  assert.equal(existsSync(missingState), false)
  assert.ok(existsSync(join(dir2, "idea.org")))
  assert.equal(existsSync(join(dir2, "idea.md")), false)

  // Dry run never needs pandoc, and a conversion failure is reported after the
  // tarball exists and leaves the Org source in place.
  const dryState = stateDir()
  const dry = migrate(root, {
    dryRun: true,
    stateDir: dryState,
    now: NOW,
    pandoc: "definitely-no-such-pandoc-binary",
  })
  assert.equal(dry.dryRun, true)
  assert.equal(existsSync(dryState), false)

  const failRoot = mkdtempSync(join(tmpdir(), "migrate-pandoc-fail-"))
  const third = makeRepo(failRoot)
  const dir3 = put(third.repo, "artifacts", "will-fail", {
    "idea.org": "#+TITLE: Idea: fail\n\n* Why\nY.\n",
  })
  const failState = stateDir()
  const failed = migrate(failRoot, {
    stateDir: failState,
    now: NOW,
    pandoc: () => {
      throw new Error("boom from pandoc")
    },
  })
  assert.ok(failed.errors.some((err) => /boom from pandoc/.test(err)), failed.errors.join("\n"))
  const backups = readdirSync(join(failState, "backups"))
  assert.equal(backups.length, 1)
  const tarList = spawnSync("tar", ["-tzf", join(failState, "backups", backups[0])], {
    encoding: "utf8",
  })
  assert.match(tarList.stdout, /will-fail\/idea\.org/)
  assert.ok(existsSync(join(dir3, "idea.org")))
  assert.equal(existsSync(join(dir3, "idea.md")), false)
})

test("keywords inside Org blocks stay in the body and are not copied into frontmatter", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-block-"))
  const { repo } = makeRepo(root)
  const dir = put(repo, "artifacts", "example-block", {
    "idea.org":
      "#+TITLE: Idea: example block\n" +
      "#+CREATED: 2026-12-05T09:00:00Z\n\n" +
      "* Context\n" +
      "#+begin_example\n" +
      "#+TICKET: FAKE-1\n" +
      "#+header: x-test\n" +
      ":PROPERTIES:\n" +
      ":END:\n" +
      "#+end_example\n" +
      "Text after.\n",
  })

  const report = migrate(root, { stateDir: stateDir(), now: NOW })
  const md = join(dir, "idea.md")
  const text = readFileSync(md, "utf8")
  assert.ok(text.includes("#+TICKET: FAKE-1"), text)
  assert.ok(text.includes("#+header: x-test"), text)
  assert.equal(fields(md).ticket, undefined)
  assert.equal(fields(md).proposal, "unproposed")
  const entry = folder(report, "example-block")
  assert.ok(
    entry.gaps.some((gap) => /ticket: no #\+TICKET:/.test(gap)),
    entry.gaps.join("\n"),
  )

  const nestedRoot = mkdtempSync(join(tmpdir(), "migrate-nested-block-"))
  const nested = makeRepo(nestedRoot)
  const nestedDir = put(nested.repo, "artifacts", "nested-block", {
    "idea.org":
      "#+TITLE: Idea: nested block\n" +
      "#+CREATED: 2026-12-05T10:00:00Z\n\n" +
      "* Context\n" +
      "#+begin_example\n" +
      "outer\n" +
      "#+begin_src text\n" +
      "inner\n" +
      "#+end_src\n" +
      "#+TICKET: FAKE-9\n" +
      "#+end_example\n" +
      "After nested.\n",
  })
  const nestedReport = migrate(nestedRoot, { stateDir: stateDir(), now: NOW })
  const nestedMd = join(nestedDir, "idea.md")
  const nestedText = readFileSync(nestedMd, "utf8")
  assert.ok(nestedText.includes("#+TICKET: FAKE-9"), nestedText)
  assert.equal(fields(nestedMd).ticket, undefined)
  assert.equal(fields(nestedMd).proposal, "unproposed")
  const nestedEntry = folder(nestedReport, "nested-block")
  assert.equal(
    nestedEntry.gaps.some((gap) => /FAKE-9/.test(gap)),
    false,
    nestedEntry.gaps.join("\n"),
  )
  assert.ok(
    nestedEntry.gaps.some((gap) => /ticket: no #\+TICKET:/.test(gap)),
    nestedEntry.gaps.join("\n"),
  )
})

test("dry run reports slice-like headings that do not match the board shape", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-badheading-"))
  const { repo } = makeRepo(root)
  put(repo, "artifacts", "bad-heading", {
    "board.org":
      "#+TITLE: Board: bad headings\n\n" +
      "* TODO Slice 1: one\n" +
      ":PROPERTIES:\n:SLICE: 1\n:MODE: afk\n:BLOCKS:\n:BLOCKED_BY:\n:ACS: AC1\n:COMMIT:\n:END:\n" +
      "one\n\n" +
      "* DONE Slice 2\n" +
      "missing colon\n\n" +
      "* Slice x: bad\n" +
      "bad number\n",
  })

  const report = migrate(root, { dryRun: true, stateDir: stateDir(), now: NOW })
  const entry = folder(report, "bad-heading")
  const headingGaps = entry.gaps.filter((gap) => /slice heading not in shape/.test(gap))
  assert.ok(
    headingGaps.some((gap) => /DONE Slice 2/.test(gap)),
    entry.gaps.join("\n"),
  )
  assert.ok(
    headingGaps.some((gap) => /Slice x: bad/.test(gap)),
    entry.gaps.join("\n"),
  )
})

test("dry run reports board-check violations as gaps", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-badboard-"))
  const { repo } = makeRepo(root)
  put(repo, "artifacts", "bad-board", {
    "board.org":
      "#+TITLE: Board: bad\n\n" +
      "* TODO Slice 1: one\n" +
      ":PROPERTIES:\n:SLICE: 1\n:MODE: afk\n:BLOCKS:\n:BLOCKED_BY:\n:ACS: AC1\n:COMMIT:\n:END:\n" +
      "one\n\n" +
      "* TODO Slice 3: three\n" +
      ":PROPERTIES:\n:SLICE: 3\n:MODE: afk\n:BLOCKS: 2-3\n:BLOCKED_BY:\n:ACS: AC1\n:COMMIT:\n:END:\n" +
      "three\n",
  })

  const report = migrate(root, { dryRun: true, stateDir: stateDir(), now: NOW })
  const entry = folder(report, "bad-board")
  assert.ok(
    entry.gaps.some((gap) => /numbering/.test(gap) && /3/.test(gap)),
    entry.gaps.join("\n"),
  )
  assert.ok(
    entry.gaps.some((gap) => /non-numeric/.test(gap) && /blocks/.test(gap) && /2-3/.test(gap)),
    entry.gaps.join("\n"),
  )
})

test("work migrate rejects an empty --root and does not fall back to roots.json", () => {
  const { root, repo } = fixture()
  const home = mkdtempSync(join(tmpdir(), "migrate-emptyroot-home-"))
  writeRoots(home, { personal: [root] })

  for (const args of [
    ["migrate", "--root", ""],
    ["migrate", "--root="],
  ]) {
    const result = runCli(args, home)
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stderr, /root/i)
    assert.match(result.stderr, /usage|missing/i)
  }
  assert.ok(existsSync(join(repo, ".agents/artifacts/proj-123-integrated/decisions.org")))
  assert.equal(
    existsSync(join(repo, ".agents/artifacts/proj-123-integrated/decisions.md")),
    false,
  )
  assert.equal(existsSync(join(home, ".local/share/work-index")), false)

  assert.throws(
    () =>
      migrateRoots({
        root: "",
        roots: { personal: [root] },
        dryRun: true,
        stateDir: stateDir(),
      }),
    /root/i,
  )
})

test("real run supports a repo directory whose name starts with a dash", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-dash-"))
  const { repo } = makeRepo(root, "-dashrepo")
  put(repo, "artifacts", "dash-idea", {
    "idea.org": "#+TITLE: Idea: dash\n\n* Why\nDash.\n",
  })
  const state = stateDir()

  const report = migrate(root, { stateDir: state, now: NOW })

  assert.ok(report.backup && existsSync(report.backup))
  const listing = spawnSync("tar", ["-tzf", report.backup], { encoding: "utf8" })
  assert.equal(listing.status, 0, listing.stderr)
  assert.match(listing.stdout, /-dashrepo\/\.agents\/artifacts\/dash-idea\/idea\.org/)
  assert.ok(existsSync(join(repo, ".agents/artifacts/dash-idea/idea.md")))
  assert.equal(existsSync(join(repo, ".agents/artifacts/dash-idea/idea.org")), false)
})

test("real run with no targets says no backup needed instead of dry run", () => {
  const empty = mkdtempSync(join(tmpdir(), "migrate-empty-"))
  const report = migrate(empty, { stateDir: stateDir(), now: NOW })
  assert.equal(report.dryRun, false)
  assert.equal(report.backup, null)
  const rendered = renderMigrationReport({
    dryRun: report.dryRun,
    roots: [report],
    summary: report.summary,
  })
  assert.match(rendered, /no backup needed/i)
  assert.doesNotMatch(rendered, /dry run/i)
})

test("dry run reports property-status boards in first cleanup when their commits are merged", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-propstatus-"))
  const { repo, head } = makeRepo(root)
  put(repo, "artifacts", "prop-status", {
    "board.org":
      "#+TITLE: Board: property status\n\n" +
      "* Slice 1: from property\n" +
      ":PROPERTIES:\n:SLICE: 1\n:MODE: afk\n:STATUS: DONE\n:BLOCKS:\n:BLOCKED_BY:\n:ACS: AC1\n" +
      `:COMMIT: ${head}\n:END:\n` +
      "Done.\n",
  })

  const report = migrate(root, { dryRun: true, stateDir: stateDir(), now: NOW })

  assert.ok(
    report.firstCleanup.includes("dotagents/prop-status"),
    JSON.stringify(report.firstCleanup),
  )
  assert.equal(folder(report, "prop-status").closable, true)
})

test("the flat sweep moves only loose .md/.org files and reports other entries as gaps (F2)", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-flat-"))
  const { repo } = makeRepo(root)
  const keep: Record<string, string> = {
    ".agents/skills/x/SKILL.md": "---\nname: x\n---\n",
    ".agents/scripts/a.sh": "#!/bin/sh\n",
    ".agents/AGENTS.md": "# agents\n",
    ".agents/memory/y": "memory\n",
    ".agents/reviews/z.md": "# review\n",
    ".agents/codemap/map.md": "# map\n",
    ".agents/tool.json": "{}\n",
  }
  for (const [rel, text] of Object.entries(keep)) writeAt(join(repo, rel), text)
  writeAt(join(repo, ".agents/PLAN-foo.org"), "#+TITLE: Plan foo\n")
  writeAt(join(repo, ".agents/notes-old.md"), "# old\n")

  const dry = migrate(root, { dryRun: true, stateDir: stateDir(), now: NOW })
  assert.deepEqual(
    dry.flat.map((f) => f.from).sort(),
    ["dotagents/.agents/PLAN-foo.org", "dotagents/.agents/notes-old.md"],
  )

  const report = migrate(root, { stateDir: stateDir(), now: NOW, pandoc: (input) => input })
  assert.deepEqual(report.errors, [])
  for (const [rel, text] of Object.entries(keep)) {
    assert.equal(readFileSync(join(repo, rel), "utf8"), text, rel)
  }
  for (const name of ["skills", "scripts", "memory", "reviews", "tool.json"]) {
    assert.ok(
      report.gaps.some((g) => g.includes(`dotagents/.agents/${name}`) && g.includes("left untouched")),
      `${name} gap missing: ${report.gaps.join("\n")}`,
    )
  }
  assert.ok(!report.gaps.some((g) => g.includes("AGENTS.md") || g.includes("codemap")))
  assert.ok(renderMigrationReport({ dryRun: false, roots: [report], summary: "" }).includes("skills"))
  assert.equal(
    readFileSync(join(repo, ".agents/archive/legacy-flat/PLAN-foo.org"), "utf8"),
    "#+TITLE: Plan foo\n",
  )
  assert.equal(existsSync(join(repo, ".agents/PLAN-foo.org")), false)
})

test("converted files keep the source mtime so old work still reads as stale (F9)", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-mtime-"))
  const { repo } = makeRepo(root)
  const dir = put(repo, "artifacts", "old-idea", { "idea.org": "#+TITLE: Idea: old\n\n* Why\nold\n" })
  writeAt(join(repo, ".agents/STATE.org"), "#+TITLE: State\n\n* S\nx\n")
  writeAt(join(repo, ".agents/handoffs/h.org"), "#+TITLE: Handoff\n\n* H\nx\n")
  const aged = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  for (const file of [join(dir, "idea.org"), join(repo, ".agents/STATE.org"), join(repo, ".agents/handoffs/h.org")]) {
    utimesSync(file, aged, aged)
  }
  migrate(root, { stateDir: stateDir(), now: new Date(), pandoc: (input) => input })
  for (const file of [join(dir, "idea.md"), join(repo, ".agents/STATE.md"), join(repo, ".agents/handoffs/h.md")]) {
    assert.equal(Math.round(statSync(file).mtimeMs / 1000), Math.round(aged.getTime() / 1000), file)
  }
  const [item] = scanRoots({ personal: [root] })
  assert.equal(item.id, "dotagents/old-idea")
  assert.ok(item.flags.includes("stale"), JSON.stringify(item))
})

test("a pandoc failure in one folder is reported and the rest of the root still migrates (F10)", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-fail-"))
  const { repo } = makeRepo(root)
  const bad = put(repo, "artifacts", "a-bad", {
    "decisions.org": "#+TITLE: Decisions: bad\n\n* D\nfine\n",
    "plan.org": "#+TITLE: Plan: bad\n\n* P\nBOOM\n",
  })
  const good = put(repo, "artifacts", "b-good", { "idea.org": "#+TITLE: Idea: good\n\n* Why\nok\n" })
  writeAt(join(repo, ".agents/STATE.org"), "#+TITLE: State\n\n* S\nx\n")
  const pandoc = (input: string, file: string) => {
    if (input.includes("BOOM")) throw new Error(`pandoc failed for ${file}: boom`)
    return input
  }
  const report = migrate(root, { stateDir: stateDir(), now: NOW, pandoc })
  assert.ok(report.errors.some((e) => e.startsWith("dotagents/a-bad:") && e.includes("boom")), report.errors.join("\n"))
  // No half-converted folder: the failing folder keeps all its Org and gains no Markdown.
  assert.ok(existsSync(join(bad, "decisions.org")))
  assert.ok(existsSync(join(bad, "plan.org")))
  assert.equal(existsSync(join(bad, "decisions.md")), false)
  assert.equal(existsSync(join(bad, "plan.md")), false)
  // Other folders and the STATE step still ran.
  assert.ok(existsSync(join(good, "idea.md")))
  assert.ok(existsSync(join(repo, ".agents/STATE.md")))
  assert.ok(renderMigrationReport({ dryRun: false, roots: [report], summary: "s" }).includes("ERROR dotagents/a-bad"))
})

test("work migrate CLI exits non-zero when the run had errors but still prints the report (F10)", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-cli-err-"))
  const { repo } = makeRepo(root)
  put(repo, "artifacts", "clash", {
    "idea.org": "#+TITLE: Idea: clash\n",
    "idea.md": "---\ntitle: existing\n---\n",
  })
  const home = mkdtempSync(join(tmpdir(), "migrate-home-"))
  const result = runCli(["migrate", "--root", root], home)
  assert.notEqual(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /ERROR dotagents\/clash/)
  assert.match(result.stdout, /work migrate:/)
})

test("the flat sweep leaves git-tracked loose files in place and still moves untracked ones (R3)", () => {
  const root = mkdtempSync(join(tmpdir(), "migrate-tracked-"))
  const { repo } = makeRepo(root)
  writeAt(join(repo, ".agents/notes.md"), "# tracked\n")
  git(repo, "add", ".agents/notes.md")
  git(repo, "commit", "-q", "-m", "tracked note")
  writeAt(join(repo, ".agents/scratch.md"), "# untracked\n")

  const report = migrate(root, { stateDir: stateDir(), now: NOW, pandoc: (input) => input })
  assert.deepEqual(report.errors, [])
  assert.equal(readFileSync(join(repo, ".agents/notes.md"), "utf8"), "# tracked\n")
  assert.ok(
    report.gaps.some((g) => g.includes("dotagents/.agents/notes.md") && g.includes("git-tracked")),
    report.gaps.join("\n"),
  )
  assert.deepEqual(report.flat.map((f) => f.from), ["dotagents/.agents/scratch.md"])
  assert.equal(existsSync(join(repo, ".agents/scratch.md")), false)
  assert.ok(existsSync(join(repo, ".agents/archive/legacy-flat/scratch.md")))
})
