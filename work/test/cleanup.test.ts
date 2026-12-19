import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { cleanup } from "../cleanup.ts"
import { parse } from "../frontmatter.ts"
import { latestCleanupReport } from "../server.ts"
import type { RootsConfig } from "../scan.ts"

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url))
const BIN = fileURLToPath(new URL("../../bin/work", import.meta.url))
const NOW = new Date("2026-12-21T09:30:00Z")
const DATE = "2026-12-21"
const OLD = new Date("2026-10-01T00:00:00Z")

function makeRepo(root: string, name = "dotagents"): string {
  const repo = join(root, name)
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo })
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: repo })
  execFileSync("git", ["config", "user.name", "T"], { cwd: repo })
  writeFileSync(join(repo, "README.md"), "base\n")
  execFileSync("git", ["add", "README.md"], { cwd: repo })
  execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: repo })
  return repo
}

function head(repo: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()
}

function put(repo: string, slug: string, files: Record<string, string>): string {
  const dir = join(repo, ".agents/artifacts", slug)
  mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

function builtBoard(sha: string, title = "Built thing"): string {
  return (
    `---\ntitle: Board: ${title}\n---\n` +
    "## Slice 1: one\n- status: DONE\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC10\n- commit: " +
    sha +
    "\n"
  )
}

function ages(dir: string, mtime = OLD): void {
  for (const name of ["board.md", "idea.md", "decisions.md"]) {
    const file = join(dir, name)
    if (existsSync(file)) utimesSync(file, mtime, mtime)
  }
}

/** One closable item (also aged so it is stale too), one stale idea, one parked idea. */
function fixture(root: string): { repo: string; roots: RootsConfig } {
  const repo = makeRepo(root)
  const sha = head(repo)
  ages(put(repo, "built-thing", { "board.md": builtBoard(sha) }))
  ages(
    put(repo, "old-idea", {
      "idea.md": "---\ntitle: Old idea\nproposal: unproposed\n---\n\n# Old idea\n",
    }),
  )
  ages(
    put(repo, "parked-thing", {
      "idea.md": "---\ntitle: Parked\nstate: parked\n---\n\n# Parked\n",
    }),
  )
  return { repo, roots: { personal: [root] } }
}

function fields(file: string): Record<string, string> {
  return Object.fromEntries(parse(readFileSync(file, "utf8")).fields)
}

function runCli(args: string[], home: string, env: Record<string, string> = {}) {
  return spawnSync("node", [CLI, ...args], {
    env: { ...process.env, HOME: home, ...env },
    encoding: "utf8",
  })
}

function writeRoots(home: string, roots: RootsConfig): void {
  const dir = join(home, ".config/work-index")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "roots.json"), JSON.stringify(roots))
}

/** Put a notify-send stub on PATH that records its args to NOTIFY_LOG. */
function notifyStub(): { binDir: string; log: string } {
  const binDir = mkdtempSync(join(tmpdir(), "notify-bin-"))
  const log = join(binDir, "notify.log")
  const script = join(binDir, "notify-send")
  writeFileSync(script, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$NOTIFY_LOG"\n`)
  chmodSync(script, 0o755)
  return { binDir, log }
}

test("cleanup archives closable items, suggests stale ones, writes the report and notifies once", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  const { repo, roots } = fixture(root)
  const notifications: Array<{ title: string; body: string }> = []

  const report = cleanup({
    roots,
    stateDir,
    now: NOW,
    notify: (title, body) => notifications.push({ title, body }),
  })

  assert.equal(existsSync(join(repo, ".agents/artifacts/built-thing")), false)
  const archivedDir = join(repo, ".agents/archive/built-thing")
  assert.ok(existsSync(archivedDir))
  assert.equal(fields(join(archivedDir, "board.md")).state, "shipped")
  assert.equal(fields(join(archivedDir, "board.md")).title, "Board: Built thing")

  // Stale is suggested, never moved or mutated; parked is neither.
  assert.ok(existsSync(join(repo, ".agents/artifacts/old-idea/idea.md")))
  assert.equal(fields(join(repo, ".agents/artifacts/old-idea/idea.md")).state, undefined)
  assert.ok(existsSync(join(repo, ".agents/artifacts/parked-thing/idea.md")))

  assert.equal(report.date, DATE)
  assert.equal(report.dryRun, false)
  assert.deepEqual(report.archived, ["dotagents/built-thing"])
  assert.deepEqual(report.suggested, ["dotagents/old-idea"])
  assert.equal(report.file, join(stateDir, `cleanup-${DATE}.json`))
  assert.equal(
    readFileSync(report.file, "utf8").trim(),
    JSON.stringify({
      date: DATE,
      archived: ["dotagents/built-thing"],
      suggested: ["dotagents/old-idea"],
    }),
  )
  assert.match(report.summary, /archived 1/)
  assert.match(report.summary, /stale 1/)
  assert.equal(report.summary.includes("\n"), false)

  // The page's reader picks the report up with the expected shape.
  const parsed = latestCleanupReport(stateDir)
  assert.deepEqual(parsed, {
    file: `cleanup-${DATE}.json`,
    date: DATE,
    archived: ["dotagents/built-thing"],
    suggested: ["dotagents/old-idea"],
  })

  assert.equal(notifications.length, 1)
  assert.match(notifications[0].body, /archived 1/)
  assert.match(notifications[0].body, /stale 1/)
})

test("cleanup dry run moves nothing, writes no report and sends no notification", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  const { repo, roots } = fixture(root)
  let notified = 0

  const report = cleanup({
    dryRun: true,
    roots,
    stateDir,
    now: NOW,
    notify: () => {
      notified++
    },
  })

  assert.equal(report.dryRun, true)
  assert.equal(report.file, null)
  assert.deepEqual(report.archived, ["dotagents/built-thing"])
  assert.deepEqual(report.suggested, ["dotagents/old-idea"])
  assert.match(report.summary, /would archive 1/)
  assert.match(report.summary, /stale 1/)
  assert.equal(report.summary.includes("\n"), false)

  assert.ok(existsSync(join(repo, ".agents/artifacts/built-thing/board.md")))
  assert.equal(existsSync(join(repo, ".agents/archive/built-thing")), false)
  assert.equal(fields(join(repo, ".agents/artifacts/built-thing/board.md")).state, undefined)
  assert.equal(existsSync(stateDir), false)
  assert.equal(notified, 0)
})

test("cleanup with zero items writes an empty report, notifies zeros and returns one summary line", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  makeRepo(root)
  const notifications: Array<{ title: string; body: string }> = []

  const report = cleanup({
    roots: { personal: [root] },
    stateDir,
    now: NOW,
    notify: (title, body) => notifications.push({ title, body }),
  })

  assert.deepEqual(report.archived, [])
  assert.deepEqual(report.suggested, [])
  assert.equal(report.file, join(stateDir, `cleanup-${DATE}.json`))
  assert.deepEqual(JSON.parse(readFileSync(report.file, "utf8")), {
    date: DATE,
    archived: [],
    suggested: [],
  })
  assert.equal(report.summary.includes("\n"), false)
  assert.match(report.summary, /archived 0/)
  assert.match(report.summary, /stale 0/)
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].body, /archived 0/)
  assert.match(notifications[0].body, /stale 0/)
})

test("cleanup still succeeds when the notification fails", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  const { repo, roots } = fixture(root)

  const report = cleanup({
    roots,
    stateDir,
    now: NOW,
    notify: () => {
      throw new Error("no notification daemon")
    },
  })

  assert.deepEqual(report.archived, ["dotagents/built-thing"])
  assert.ok(existsSync(join(repo, ".agents/archive/built-thing/board.md")))
  assert.ok(existsSync(report.file))
})

test("work cleanup CLI archives, notifies once through notify-send and prints one summary line", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-cli-"))
  const home = mkdtempSync(join(tmpdir(), "cleanup-home-"))
  const { repo, roots } = fixture(root)
  writeRoots(home, roots)
  const { binDir, log } = notifyStub()

  const result = runCli(["cleanup"], home, {
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    NOTIFY_LOG: log,
  })

  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.split("\n").filter((line) => line !== "")
  assert.equal(lines.length, 1, result.stdout)
  assert.match(lines[0], /archived 1/)
  assert.match(lines[0], /stale 1/)
  assert.ok(existsSync(join(repo, ".agents/archive/built-thing/board.md")))

  const stateDir = join(home, ".local/share/work-index")
  const report = latestCleanupReport(stateDir)
  assert.ok(report)
  assert.match(report.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(report.archived, ["dotagents/built-thing"])
  assert.deepEqual(report.suggested, ["dotagents/old-idea"])

  const calls = readFileSync(log, "utf8").trim().split("\n")
  assert.equal(calls.length, 1, `notify-send called ${calls.length} times`)
  assert.match(calls[0], /archived 1/)
  assert.match(calls[0], /stale 1/)
})

test("work cleanup --dry-run through bin/work moves nothing and prints one line", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-cli-"))
  const home = mkdtempSync(join(tmpdir(), "cleanup-home-"))
  const { repo, roots } = fixture(root)
  writeRoots(home, roots)
  const { binDir, log } = notifyStub()

  const result = spawnSync(BIN, ["cleanup", "--dry-run"], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      NOTIFY_LOG: log,
    },
    encoding: "utf8",
  })

  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.split("\n").filter((line) => line !== "")
  assert.equal(lines.length, 1, result.stdout)
  assert.match(lines[0], /dry run/)
  assert.match(lines[0], /would archive 1/)
  assert.match(lines[0], /stale 1/)
  assert.ok(existsSync(join(repo, ".agents/artifacts/built-thing/board.md")))
  assert.equal(existsSync(join(repo, ".agents/archive/built-thing")), false)
  assert.equal(existsSync(join(home, ".local/share/work-index")), false)
  assert.equal(existsSync(log), false)
})

test("work cleanup rejects unknown arguments and a missing roots config with exit 2", () => {
  const home = mkdtempSync(join(tmpdir(), "cleanup-home-"))
  const bogus = runCli(["cleanup", "--bogus"], home)
  assert.equal(bogus.status, 2)
  assert.match(bogus.stderr, /unknown argument/)

  const missing = runCli(["cleanup"], home)
  assert.equal(missing.status, 2)
  assert.match(missing.stderr, /roots\.json/)
})

test("a second cleanup on the same day keeps the first run's archived ids (F7)", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  const { repo, roots } = fixture(root)
  const first = cleanup({ roots, stateDir, now: NOW, notify: () => {} })
  assert.deepEqual(first.archived, ["dotagents/built-thing"])

  ages(put(repo, "second-built", { "board.md": builtBoard(head(repo), "Second") }))
  const second = cleanup({ roots, stateDir, now: NOW, notify: () => {} })
  assert.deepEqual(second.archived, ["dotagents/second-built"])

  const stored = JSON.parse(readFileSync(join(stateDir, `cleanup-${DATE}.json`), "utf8"))
  assert.deepEqual(stored, {
    date: DATE,
    archived: ["dotagents/built-thing", "dotagents/second-built"],
    suggested: ["dotagents/old-idea"],
  })
  assert.deepEqual(latestCleanupReport(stateDir)?.archived, [
    "dotagents/built-thing",
    "dotagents/second-built",
  ])
})

test("cleanup archives a closable Org-only folder (F5)", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-"))
  const stateDir = join(mkdtempSync(join(tmpdir(), "cleanup-state-")), "state")
  const repo = makeRepo(root)
  const sha = head(repo)
  const dir = join(repo, ".agents/artifacts/org-built")
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "board.org"),
    `#+TITLE: Board: Org built\n\n* DONE Slice 1: one\n:PROPERTIES:\n:COMMIT: ${sha}\n:END:\n`,
  )
  const report = cleanup({ roots: { personal: [root] }, stateDir, now: NOW, notify: () => {} })
  assert.deepEqual(report.archived, ["dotagents/org-built"])
  assert.ok(existsSync(join(repo, ".agents/archive/org-built/board.org")))
  assert.equal(existsSync(dir), false)
})
