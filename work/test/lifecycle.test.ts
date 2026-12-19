import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "../frontmatter.ts"
import { scanFolder } from "../scan.ts"
import { close, idea, reopen, slugify } from "../lifecycle.ts"
import type { RootsConfig } from "../scan.ts"

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url))
const BIN = fileURLToPath(new URL("../../bin/work", import.meta.url))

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

function fields(file: string): Record<string, string> {
  const parsed = parse(readFileSync(file, "utf8"))
  return Object.fromEntries(parsed.fields)
}

test("close shipped moves the folder to archive and records state and reason", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "work-index", {
    "decisions.md": "---\ntitle: Work index\nticket: PROJ-5\nproposal: proposed\n---\n\n# Decisions\n",
    "board.md": "---\ntitle: Board: Work index\n---\n## Slice 1: a\n- status: DONE\n- commit: abc1234\n",
  })
  assert.ok(existsSync(active))

  const result = close("dotagents/work-index", "shipped", "merged in MR 12", {
    roots: { personal: [root] },
  })

  const archived = join(repo, ".agents/archive/work-index")
  assert.equal(existsSync(active), false)
  assert.ok(existsSync(archived))
  assert.ok(existsSync(join(archived, "board.md")))
  assert.equal(result.archived, true)
  assert.equal(result.folder, archived)
  assert.equal(result.state, "shipped")

  const main = fields(join(archived, "decisions.md"))
  assert.equal(main.state, "shipped")
  assert.equal(main.reason, "merged in MR 12")
  assert.equal(main.title, "Work index")
  assert.equal(main.ticket, "PROJ-5")
  assert.equal(main.proposal, "proposed")
  assert.match(readFileSync(join(archived, "decisions.md"), "utf8"), /# Decisions/)
  assert.equal(scanFolder(archived).state, "shipped")
})

test("close dropped moves the folder to archive with state dropped", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "stale-idea", {
    "idea.md": "---\ntitle: Old idea\nproposal: unproposed\n---\n\n# Old idea\n",
  })

  const result = close("dotagents/stale-idea", "dropped", "superseded by PROJ-9", {
    roots: { personal: [root] },
  })

  const archived = join(repo, ".agents/archive/stale-idea")
  assert.equal(existsSync(join(repo, ".agents/artifacts/stale-idea")), false)
  assert.ok(existsSync(join(archived, "idea.md")))
  assert.equal(result.archived, true)
  assert.equal(result.state, "dropped")

  const main = fields(join(archived, "idea.md"))
  assert.equal(main.state, "dropped")
  assert.equal(main.reason, "superseded by PROJ-9")
  assert.equal(main.proposal, "unproposed")
  assert.equal(scanFolder(archived).state, "dropped")
})

test("close parked leaves the folder in place with state parked", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "waiting", {
    "decisions.md": "---\ntitle: Waiting\nticket: PROJ-7\n---\n\n# Decisions\n",
    "board.md": "---\ntitle: Board: Waiting\n---\n## Slice 1: a\n- status: TODO\n- commit:\n",
  })

  const result = close("dotagents/waiting", "parked", "blocked on API", {
    roots: { personal: [root] },
  })

  assert.equal(result.archived, false)
  assert.equal(result.folder, active)
  assert.equal(result.state, "parked")
  assert.ok(existsSync(active))
  assert.equal(existsSync(join(repo, ".agents/archive/waiting")), false)

  const main = fields(join(active, "decisions.md"))
  assert.equal(main.state, "parked")
  assert.equal(main.reason, "blocked on API")
  assert.equal(main.ticket, "PROJ-7")
  assert.equal(scanFolder(active).state, "parked")
})

test("close records frontmatter in the primary artifact (idea.md, else decisions.md)", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "both", {
    "idea.md": "---\ntitle: Idea first\n---\n\n# Idea\n",
    "decisions.md": "---\ntitle: Decisions second\n---\n\n# Decisions\n",
  })
  close("dotagents/both", "parked", undefined, { roots: { personal: [root] } })
  assert.equal(fields(join(active, "idea.md")).state, "parked")
  assert.equal(fields(join(active, "decisions.md")).state, undefined)
})

test("close refuses missing, already archived, unknown outcome, and archive collision", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "clash", {
    "decisions.md": "---\ntitle: Clash\n---\n\n# Decisions\n",
  })
  put(repo, "archive", "clash", {
    "decisions.md": "---\ntitle: Existing archive\n---\n\n# Old\n",
  })
  const opts = { roots: { personal: [root] } }

  assert.throws(() => close("dotagents/nope", "shipped", undefined, opts), /no work item/)
  assert.throws(() => close("bad-id", "shipped", undefined, opts), /invalid work item id/)
  assert.throws(() => close("dotagents/clash", "shipped", undefined, opts), /already archived|exists/)
  assert.throws(
    () => close("dotagents/clash", "bogus" as never, undefined, opts),
    /outcome/,
  )
  assert.throws(() => close("dotagents/clash", "parked", "two\nlines", opts), /single line/)
  // collision must leave both folders untouched
  assert.ok(existsSync(join(active, "decisions.md")))
  assert.equal(fields(join(active, "decisions.md")).state, undefined)
  assert.equal(
    fields(join(repo, ".agents/archive/clash/decisions.md")).title,
    "Existing archive",
  )

  const moved = put(repo, "artifacts", "moved", {
    "decisions.md": "---\ntitle: Moved\n---\n\n# Decisions\n",
  })
  put(repo, "archive", "moved", { "decisions.md": "---\ntitle: Taken\n---\n" })
  assert.throws(() => close("dotagents/moved", "shipped", undefined, opts), /exists|already/)
  assert.ok(existsSync(moved))
  assert.equal(fields(join(moved, "decisions.md")).state, undefined)
})

test("reopen restores an archived item through artifact-dir and clears state/reason", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const archived = put(repo, "archive", "work-index", {
    "decisions.md": "---\ntitle: Work index\nticket: PROJ-5\nstate: shipped\nreason: done\n---\n\n# Decisions\n",
  })

  const result = reopen("dotagents/work-index", { roots: { personal: [root] } })

  const active = join(repo, ".agents/artifacts/work-index")
  assert.equal(existsSync(archived), false)
  assert.ok(existsSync(active))
  assert.equal(result.reopened, true)
  assert.equal(result.folder, active)

  const main = fields(join(active, "decisions.md"))
  assert.equal(main.state, undefined)
  assert.equal(main.reason, undefined)
  assert.equal(main.title, "Work index")
  assert.equal(main.ticket, "PROJ-5")
  assert.equal(scanFolder(active).state, "specced")
})

test("reopen of an archived dropped item clears the dropped override", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "archive", "dropped-one", {
    "decisions.md": "---\ntitle: Dropped\nstate: dropped\nreason: old\n---\n\n# Decisions\n",
  })

  reopen("dotagents/dropped-one", { roots: { personal: [root] } })

  const active = join(repo, ".agents/artifacts/dropped-one")
  assert.equal(scanFolder(active).state, "specced")
  assert.equal(fields(join(active, "decisions.md")).state, undefined)
})

test("reopen of a parked active item clears state and reason in place", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "parked-one", {
    "decisions.md": "---\ntitle: Parked\nstate: parked\nreason: waiting\n---\n\n# Decisions\n",
  })

  const result = reopen("dotagents/parked-one", { roots: { personal: [root] } })

  assert.equal(result.reopened, false)
  assert.equal(result.folder, active)
  assert.ok(existsSync(active))
  const main = fields(join(active, "decisions.md"))
  assert.equal(main.state, undefined)
  assert.equal(main.reason, undefined)
  assert.equal(scanFolder(active).state, "specced")
})

test("reopen uses an injected artifact-dir command and reports its failure", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "archive", "stub-moved", {
    "decisions.md": "---\ntitle: Stub\nstate: shipped\n---\n\n# Decisions\n",
  })
  const calls: string[][] = []
  const result = reopen("dotagents/stub-moved", {
    roots: { personal: [root] },
    artifactDir: (repoRoot, slug) => {
      calls.push([repoRoot, slug])
      mkdirSync(join(repoRoot, ".agents/artifacts"), { recursive: true })
      execFileSync("mv", [
        join(repoRoot, ".agents/archive", slug),
        join(repoRoot, ".agents/artifacts", slug),
      ])
    },
  })
  assert.deepEqual(calls, [[repo, "stub-moved"]])
  assert.equal(result.reopened, true)
  assert.equal(fields(join(repo, ".agents/artifacts/stub-moved/decisions.md")).state, undefined)

  assert.throws(
    () =>
      reopen("dotagents/stub-moved", {
        roots: { personal: [root] },
        artifactDir: () => {
          throw new Error("artifact-dir failed")
        },
      }),
    /artifact-dir failed/,
  )
  assert.throws(() => reopen("dotagents/missing", { roots: { personal: [root] } }), /no work item/)
})

test("reopen of a legacy Org archive folder moves it back without touching Org files", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "archive", "legacy-org", {
    "decisions.org": "#+TITLE: Legacy Org\n#+TICKET: OLD-7\n\n* Context\n",
    "board.org": "* DONE Slice 1: one\n:PROPERTIES:\n:COMMIT: abc1234\n:END:\n",
  })

  const result = reopen("dotagents/legacy-org", { roots: { personal: [root] } })

  const active = join(repo, ".agents/artifacts/legacy-org")
  assert.ok(existsSync(join(active, "decisions.org")))
  assert.equal(readFileSync(join(active, "decisions.org"), "utf8").startsWith("#+TITLE: Legacy Org"), true)
  assert.equal(existsSync(join(repo, ".agents/archive/legacy-org")), false)
  assert.ok(result.notices.includes("LEGACY ORG: legacy-org"))
  assert.ok(!result.notices.some((n) => n.startsWith("ARTIFACT_DIR=")))
})

test("idea creates idea.md with unproposed frontmatter and derived slug", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "notes-repo")
  const now = new Date("2026-12-19T12:00:00.000Z")

  const result = idea("Café panic: fix auth!", { repo: repo, parent: "EPIC-1", now })

  assert.equal(result.id, "notes-repo/cafe-panic-fix-auth")
  assert.equal(result.slug, "cafe-panic-fix-auth")
  assert.equal(result.repo, "notes-repo")
  const file = join(repo, ".agents/artifacts/cafe-panic-fix-auth/idea.md")
  assert.equal(result.file, file)
  assert.ok(existsSync(file))

  const main = fields(file)
  assert.equal(main.title, "Café panic: fix auth!")
  assert.equal(main.created, "2026-12-19T12:00:00.000Z")
  assert.equal(main.proposal, "unproposed")
  assert.equal(main.parent, "EPIC-1")
  assert.match(readFileSync(file, "utf8"), /# Café panic: fix auth!/)
  assert.equal(scanFolder(join(repo, ".agents/artifacts/cafe-panic-fix-auth")).state, "idea")
})

test("idea resolves repo by configured name and refuses collisions in active or archive", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const opts = {
    roots: { personal: [root] } as RootsConfig,
    now: new Date("2026-12-19T12:00:00.000Z"),
  }

  const created = idea("New topic", { repo: "dotagents", ...opts })
  assert.equal(created.id, "dotagents/new-topic")
  assert.ok(existsSync(join(repo, ".agents/artifacts/new-topic/idea.md")))
  assert.equal(fields(join(repo, ".agents/artifacts/new-topic/idea.md")).parent, undefined)

  assert.throws(() => idea("New topic", { repo: repo, ...opts }), /already exists/)
  assert.equal(
    fields(join(repo, ".agents/artifacts/new-topic/idea.md")).title,
    "New topic",
  )

  put(repo, "archive", "old-topic", {
    "decisions.md": "---\ntitle: Old\n---\n",
  })
  assert.throws(() => idea("Old topic", { repo: repo, ...opts }), /already exists/)
  assert.equal(existsSync(join(repo, ".agents/artifacts/old-topic")), false)
  assert.ok(existsSync(join(repo, ".agents/archive/old-topic")))
})

test("idea without repo uses the git repo containing cwd and rejects non-repo cwd", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "from-cwd")
  const sub = join(repo, "src/deep")
  mkdirSync(sub, { recursive: true })

  const result = idea("From cwd", { cwd: sub, now: new Date("2026-12-19T12:00:00.000Z") })
  assert.equal(result.id, "from-cwd/from-cwd")
  assert.ok(existsSync(join(repo, ".agents/artifacts/from-cwd/idea.md")))

  const outside = mkdtempSync(join(tmpdir(), "lifecycle-outside-"))
  assert.throws(() => idea("No repo", { cwd: outside }), /pass --repo|not inside a git/)
  assert.throws(() => idea("Not a repo", { repo: outside }), /not a git repository/)
  assert.throws(() => idea("   ", { repo: repo }), /title/)
  assert.throws(() => idea("two\nlines", { repo: repo }), /single line/)
  assert.throws(() => idea("Parent check", { repo: repo, parent: "A\nB" }), /single line/)
})

test("close and reopen reject traversal and non-convention ids without touching STATE.md", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const state = join(repo, ".agents/STATE.md")
  mkdirSync(join(repo, ".agents"), { recursive: true })
  writeFileSync(state, "---\ntitle: State\n---\n\n# State\n")
  const active = put(repo, "artifacts", "real-item", {
    "decisions.md": "---\ntitle: Real\n---\n\n# Decisions\n",
  })
  const opts = { roots: { personal: [root] } }
  const calls: string[][] = []
  const injected = {
    ...opts,
    artifactDir: (repoRoot: string, slug: string) => {
      calls.push([repoRoot, slug])
    },
  }

  for (const bad of ["dotagents/..", "dotagents/.", "dotagents/a/b", "../dotagents", "dotagents/", ""]) {
    assert.throws(() => close(bad, "parked", undefined, opts), /invalid work item id/, bad)
    assert.throws(() => reopen(bad, injected), /invalid work item id/, bad)
  }
  for (const bad of ["dotagents/.hidden", "dotagents/-flag", "dotagents/a..b", "dotagents/bad slug"]) {
    assert.throws(() => close(bad, "parked", undefined, opts), /invalid work item id/, bad)
    assert.throws(() => reopen(bad, injected), /invalid work item id/, bad)
  }

  assert.equal(readFileSync(state, "utf8"), "---\ntitle: State\n---\n\n# State\n")
  assert.equal(fields(join(active, "decisions.md")).state, undefined)
  assert.deepEqual(calls, [])
})

test("close and reopen refuse an ambiguous repo basename across roots", () => {
  const rootA = mkdtempSync(join(tmpdir(), "lifecycle-a-"))
  const rootB = mkdtempSync(join(tmpdir(), "lifecycle-b-"))
  const repoA = makeRepo(rootA, "shared-repo")
  const repoB = makeRepo(rootB, "shared-repo")
  const activeA = put(repoA, "artifacts", "item", {
    "decisions.md": "---\ntitle: A\n---\n\n# Decisions\n",
  })
  const activeB = put(repoB, "artifacts", "item", {
    "decisions.md": "---\ntitle: B\n---\n\n# Decisions\n",
  })
  const opts = { roots: { personal: [rootA], company: [rootB] } }

  assert.throws(() => close("shared-repo/item", "parked", undefined, opts), /ambiguous repo/)
  assert.throws(() => reopen("shared-repo/item", opts), /ambiguous repo/)
  assert.equal(fields(join(activeA, "decisions.md")).state, undefined)
  assert.equal(fields(join(activeB, "decisions.md")).state, undefined)
})

test("slugify follows the bin/slug convention including the 40-char cut", () => {
  const slugs = fileURLToPath(new URL("../../bin/slug", import.meta.url))
  for (const title of [
    "Fix auth bug",
    "Café panic: fix auth!",
    "A very long title that exceeds forty characters for sure ok",
    "  Spaced  Out  ",
    "v2.0 release",
  ]) {
    const expected = execFileSync(slugs, [title], { encoding: "utf8" }).trim()
    assert.equal(slugify(title), expected, title)
  }
  assert.throws(() => slugify("---"), /letters or digits/)
})

function setupCli() {
  const home = mkdtempSync(join(tmpdir(), "lifecycle-home-"))
  const root = mkdtempSync(join(tmpdir(), "lifecycle-root-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "cli-item", {
    "decisions.md": "---\ntitle: CLI item\nticket: PROJ-8\n---\n\n# Decisions\n",
  })
  mkdirSync(join(home, ".config/work-index"), { recursive: true })
  writeFileSync(
    join(home, ".config/work-index/roots.json"),
    JSON.stringify({ personal: [root], company: [] }),
  )
  return { home, root, repo }
}

function runCli(args: string[], home: string, cwd?: string) {
  return spawnSync("node", [CLI, ...args], {
    env: { ...process.env, HOME: home },
    cwd,
    encoding: "utf8",
  })
}

test("CLI close, reopen, and idea smoke through cli.ts and bin/work", () => {
  const { home, repo } = setupCli()

  let res = runCli(["close", "dotagents/cli-item", "parked", "--reason", "later"], home)
  assert.equal(res.status, 0, res.stderr)
  let main = fields(join(repo, ".agents/artifacts/cli-item/decisions.md"))
  assert.equal(main.state, "parked")
  assert.equal(main.reason, "later")

  res = runCli(["reopen", "dotagents/cli-item"], home)
  assert.equal(res.status, 0, res.stderr)
  main = fields(join(repo, ".agents/artifacts/cli-item/decisions.md"))
  assert.equal(main.state, undefined)
  assert.equal(main.reason, undefined)

  res = runCli(["close", "dotagents/cli-item", "shipped", "--reason=MR 3"], home)
  assert.equal(res.status, 0, res.stderr)
  assert.ok(existsSync(join(repo, ".agents/archive/cli-item/decisions.md")))
  assert.equal(fields(join(repo, ".agents/archive/cli-item/decisions.md")).reason, "MR 3")

  res = runCli(["reopen", "dotagents/cli-item"], home)
  assert.equal(res.status, 0, res.stderr)
  assert.ok(existsSync(join(repo, ".agents/artifacts/cli-item/decisions.md")))

  res = runCli(["idea", "CLI idea", "--repo", repo, "--parent", "EPIC-3"], home)
  assert.equal(res.status, 0, res.stderr)
  const ideaFile = join(repo, ".agents/artifacts/cli-idea/idea.md")
  assert.ok(existsSync(ideaFile))
  assert.equal(fields(ideaFile).proposal, "unproposed")
  assert.equal(fields(ideaFile).parent, "EPIC-3")

  const wrapped = spawnSync(BIN, ["idea", "Wrapper idea", "--repo", "dotagents"], {
    env: { ...process.env, HOME: home },
    cwd: repo,
    encoding: "utf8",
  })
  assert.equal(wrapped.status, 0, wrapped.stderr)
  assert.ok(existsSync(join(repo, ".agents/artifacts/wrapper-idea/idea.md")))

  res = runCli(["scan", "--json"], home)
  assert.equal(res.status, 0, res.stderr)
  const ids = JSON.parse(res.stdout).map((i: { id: string }) => i.id)
  assert.ok(ids.includes("dotagents/cli-idea"))
  assert.ok(ids.includes("dotagents/wrapper-idea"))
  assert.ok(ids.includes("dotagents/cli-item"))
})

test("CLI usage and lifecycle errors exit 2 with a readable stderr", () => {
  const { home, repo } = setupCli()

  let res = runCli(["idea", "CLI idea", "--repo", repo], home)
  assert.equal(res.status, 0, res.stderr)
  res = runCli(["idea", "CLI idea", "--repo", repo], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /already exists/)

  res = runCli(["close", "dotagents/missing", "parked"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /no work item/)

  res = runCli(["close"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /usage/)

  res = runCli(["close", "dotagents/cli-item", "weird"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /outcome/)

  res = runCli(["reopen"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /usage/)

  res = runCli(["idea"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /usage/)

  res = runCli(["idea", "X", "--bogus"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /unknown|usage/)

  res = runCli(["bogus"], home)
  assert.equal(res.status, 2)
  assert.match(res.stderr, /usage/)
})

test("close and reopen accept uppercase ticket slugs like AIH-10239 (F3)", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "aih")
  const opts = { roots: { company: [root] } }
  const restored: string[] = []
  const injected = {
    ...opts,
    artifactDir: (repoRoot: string, slug: string) => {
      execFileSync("mv", [
        join(repoRoot, ".agents/archive", slug),
        join(repoRoot, ".agents/artifacts", slug),
      ])
      restored.push(slug)
    },
  }
  for (const slug of ["AIH-10239", "AIH-9962-fix-toolbar-state", "v1.2_fix"]) {
    put(repo, "artifacts", slug, { "decisions.md": `---\ntitle: ${slug}\n---\n\n# D\n` })
    const closed = close(`aih/${slug}`, "shipped", undefined, opts)
    assert.equal(closed.folder, join(repo, ".agents/archive", slug))
    assert.equal(fields(join(closed.folder, "decisions.md")).state, "shipped")
    const reopened = reopen(`aih/${slug}`, injected)
    assert.equal(reopened.folder, join(repo, ".agents/artifacts", slug))
  }
  assert.deepEqual(restored, ["AIH-10239", "AIH-9962-fix-toolbar-state", "v1.2_fix"])
})

test("close with unclosed frontmatter errors and leaves the folder active (F4)", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const broken = "---\ntitle: Broken\n\n# never closed\n"
  const active = put(repo, "artifacts", "broken", { "idea.md": broken })
  const opts = { roots: { personal: [root] } }
  assert.throws(() => close("dotagents/broken", "dropped", undefined, opts), /frontmatter/)
  assert.ok(existsSync(join(active, "idea.md")))
  assert.equal(readFileSync(join(active, "idea.md"), "utf8"), broken)
  assert.equal(existsSync(join(repo, ".agents/archive/broken")), false)
})

test("close archives an Org-only folder for shipped/dropped but parked needs Markdown (F5)", () => {
  const root = mkdtempSync(join(tmpdir(), "lifecycle-"))
  const repo = makeRepo(root, "dotagents")
  const opts = { roots: { personal: [root] } }
  put(repo, "artifacts", "org-only", { "board.org": "* DONE Slice 1: a\n" })
  const res = close("dotagents/org-only", "shipped", undefined, opts)
  assert.equal(res.archived, true)
  assert.ok(existsSync(join(repo, ".agents/archive/org-only/board.org")))
  assert.equal(readFileSync(join(repo, ".agents/archive/org-only/board.org"), "utf8"), "* DONE Slice 1: a\n")

  const parked = put(repo, "artifacts", "org-parked", { "board.org": "* TODO Slice 1: a\n" })
  assert.throws(() => close("dotagents/org-parked", "parked", undefined, opts), /no Markdown artifact/)
  assert.ok(existsSync(parked))
})
