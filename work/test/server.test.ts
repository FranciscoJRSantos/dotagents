import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import type { IncomingMessage } from "node:http"
import { createAgentWatcher, readJsonBody, serve, watchDir } from "../server.ts"
import type { ServeOptions, WorkServer } from "../server.ts"
import type { RootsConfig } from "../scan.ts"

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url))

function makeRepo(root: string, name: string): string {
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
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return dir
}

function commitFile(repo: string, rel: string, content: string): string {
  const file = join(repo, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  execFileSync("git", ["add", rel], { cwd: repo })
  execFileSync("git", ["commit", "-q", "-m", "fixture"], { cwd: repo })
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim()
}

function builtBoard(sha: string, title = "Built thing"): string {
  return (
    `---\ntitle: Board: ${title}\n---\n` +
    "## Slice 1: one\n- status: DONE\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC9\n- commit: " +
    sha +
    "\n"
  )
}

function tempState(): string {
  return mkdtempSync(join(tmpdir(), "work-state-"))
}

async function start(
  roots: RootsConfig,
  opts: Partial<ServeOptions> = {},
): Promise<WorkServer> {
  return serve({ port: 0, roots, stateDir: tempState(), ...opts })
}

type HttpResult = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function request(
  url: string,
  opts: {
    method?: string
    headers?: Record<string, string>
    body?: string
  } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method ?? "GET",
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on("data", (chunk: Buffer) => chunks.push(chunk))
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        )
      },
    )
    req.on("error", reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

function postJson(
  srv: WorkServer,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<HttpResult> {
  return request(`${srv.url.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

function pageToken(html: string): string {
  const match = /<meta name="work-token" content="([^"]*)">/.exec(html)
  assert.ok(match, "page is missing the work-token meta tag")
  return match[1]
}

function article(html: string, id: string): string {
  const marker = `data-id="${id}"`
  const start = html.indexOf(marker)
  assert.ok(start !== -1, `missing item ${id} in page`)
  const open = html.lastIndexOf("<article", start)
  const end = html.indexOf("</article>", start)
  assert.ok(open !== -1 && end !== -1, `malformed item markup for ${id}`)
  return html.slice(open, end)
}

function fields(file: string): Record<string, string> {
  const text = readFileSync(file, "utf8")
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) return {}
  const out: Record<string, string> = {}
  for (const line of m[1].split("\n")) {
    const at = line.indexOf(":")
    if (at === -1) continue
    out[line.slice(0, at).trim()] = line
      .slice(at + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .replace(/\\"/g, '"')
  }
  return out
}

type SseEvent = { event: string; data: string }

type SseClient = {
  events: SseEvent[]
  waitFor: (predicate: (event: SseEvent) => boolean, timeoutMs?: number) => Promise<SseEvent>
  close: () => void
}

function makeSse(res: Response, controller: AbortController): SseClient {
  const events: SseEvent[] = []
  const pump = async () => {
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let at: number
        while ((at = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, at)
          buf = buf.slice(at + 2)
          let event = "message"
          const data: string[] = []
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim()
            else if (line.startsWith("data:")) data.push(line.slice(5).trimStart())
          }
          if (data.length > 0) events.push({ event, data: data.join("\n") })
        }
      }
    } catch {
      // aborted by close()
    }
  }
  void pump()

  return {
    events,
    async waitFor(predicate, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const found = events.find(predicate)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(
        `timed out after ${timeoutMs}ms waiting for SSE event; saw: ${events
          .map((e) => e.event)
          .join(", ")}`,
      )
    },
    close() {
      controller.abort()
    },
  }
}

async function openSse(srv: WorkServer): Promise<SseClient> {
  const controller = new AbortController()
  const res = await fetch(`${srv.url}events`, { signal: controller.signal })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/)
  return makeSse(res, controller)
}

test("serve refuses a non-loopback bind host", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", { "decisions.md": "---\ntitle: Item\n---\n" })
  for (const host of ["0.0.0.0", "192.168.1.20", "::"]) {
    await assert.rejects(
      () => serve({ port: 0, host, roots: { personal: [root] }, stateDir: tempState() }),
      /loopback/,
      host,
    )
  }
  const srv = await start({ personal: [root] })
  try {
    const address = srv.server.address()
    assert.ok(address && typeof address === "object")
    assert.equal(address.address, "127.0.0.1")
    assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  } finally {
    await srv.close()
  }
})

test("serves one page grouped by state with escaped titles, filter and buttons", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const personal = join(root, "personal")
  const company = join(root, "company")
  mkdirSync(personal)
  mkdirSync(company)
  const dotagents = makeRepo(personal, "dotagents")
  const alpha = makeRepo(personal, "alpha-repo")
  const aih = makeRepo(company, "aih")

  const riskyTitle = 'Work <index> & "friends"'
  put(dotagents, "artifacts", "work-index", {
    "decisions.md":
      `---\ntitle: ${JSON.stringify(riskyTitle)}\nticket: PROJ-5\nparent: EPIC-1\nproposal: proposed\n---\n\n# Decisions\n`,
    "board.md":
      "---\ntitle: Board: Work index\n---\n## Slice 1: a\n- status: TODO\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC9\n- commit:\n",
  })
  put(dotagents, "artifacts", "loose-idea", {
    "idea.md": "---\ntitle: Loose idea\nproposal: unproposed\n---\n\n# Loose idea\n",
  })
  put(alpha, "artifacts", "alpha-work", {
    "decisions.md": "---\ntitle: Alpha work\nparent: EPIC-1\nproposal: proposed\n---\n\n# Decisions\n",
  })
  put(aih, "artifacts", "company-work", {
    "decisions.md":
      "---\ntitle: Company work\nticket: AIH-1\nparent: EPIC-9\nproposal: proposed\n---\n\n# Decisions\n",
    "board.md":
      "---\ntitle: Board: Company work\n---\n## Slice 1: a\n- status: TODO\n- mode: afk\n- blocks:\n- blocked_by:\n- acs: AC9\n- commit:\n",
  })
  const token = "test-token-abc123"
  const srv = await start(
    { personal: [personal], company: [company] },
    { token },
  )
  try {
    const page = await request(srv.url)
    assert.equal(page.status, 200)
    assert.match(String(page.headers["content-type"]), /text\/html/)
    const html = page.body

    assert.equal(pageToken(html), token)
    assert.ok(!html.includes("Work <index>"), "title was not HTML-escaped")
    assert.ok(
      html.includes("Work &lt;index&gt; &amp; &quot;friends&quot;"),
      "expected escaped title in page",
    )

    const iPlanned = html.indexOf('data-key="section:planned"')
    const iSpecced = html.indexOf('data-key="section:specced"')
    const iIdeas = html.indexOf('data-key="section:ideas"')
    const iClosed = html.indexOf('data-key="section:closed"')
    assert.ok(iPlanned !== -1 && iSpecced !== -1 && iIdeas !== -1 && iClosed !== -1, "missing state sections")
    assert.ok(iPlanned < iSpecced && iSpecced < iIdeas && iIdeas < iClosed, "sections follow pipeline order")
    assert.ok(html.includes("Planned (2)"), "planned count")

    const planned = html.slice(iPlanned, iSpecced)
    assert.ok(planned.includes('data-id="dotagents/work-index"'))
    assert.ok(planned.includes('data-id="aih/company-work"'))
    assert.ok(html.slice(iSpecced, iIdeas).includes("Alpha work"))
    assert.ok(html.slice(iIdeas, iClosed).includes('data-id="dotagents/loose-idea"'))
    assert.ok(article(html, "dotagents/work-index").includes('data-plane="personal"'))
    assert.ok(article(html, "aih/company-work").includes('data-plane="company"'))

    assert.ok(html.includes('id="filter-unproposed"'), "missing unproposed filter control")
    assert.match(html, /Unproposed/i)
    assert.ok(html.includes("applyFilters"), "missing unproposed filter logic")
    assert.ok(html.includes('<div id="plane-chips" role="group" aria-label="Plane">'), "missing plane chips")
    assert.ok(html.includes('<input type="search" id="search"'), "missing search box")
    assert.ok(html.includes('id="cleanup"'), "missing cleanup section")
    assert.ok(html.includes('<a href="#cleanup" id="cleanup-link">Cleanup</a>'), "missing cleanup header link")
    assert.ok(html.indexOf('id="cleanup"') > iClosed, "cleanup sits after the state sections")
    assert.ok(html.includes("EventSource"), "page must subscribe to SSE")

    const workIndex = article(html, "dotagents/work-index")
    for (const expected of [
      'data-action="close"',
      'data-outcome="shipped"',
      'data-outcome="parked"',
      'data-outcome="dropped"',
      "Work &lt;index&gt; &amp; &quot;friends&quot;",
    ]) {
      assert.ok(workIndex.includes(expected), `missing ${expected} in item markup`)
    }
    assert.ok(!workIndex.includes('data-action="reopen"'), "Reopen only on closed rows")
    assert.ok(workIndex.includes('data-state="planned"'))

    const looseIdea = article(html, "dotagents/loose-idea")
    assert.ok(looseIdea.includes('data-proposal="unproposed"'))

    const api = await request(`${srv.url}api/items`)
    assert.equal(api.status, 200)
    assert.match(String(api.headers["content-type"]), /application\/json/)
    assert.ok(!api.body.includes(token), "token must not leak in /api/items")
    const items = JSON.parse(api.body)
    assert.equal(items.length, 4)
    const byId = Object.fromEntries(items.map((i: { id: string }) => [i.id, i]))
    assert.equal(byId["dotagents/work-index"].title, riskyTitle)
    assert.equal(byId["dotagents/work-index"].plane, "personal")
    assert.equal(byId["dotagents/loose-idea"].proposal, "unproposed")
    assert.equal(byId["aih/company-work"].plane, "company")
  } finally {
    await srv.close()
  }
})

test("page shows the Cleanup section with derived stale/closable items and the latest report", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  const sha = commitFile(repo, "README.md", "base\n")
  put(repo, "artifacts", "built-thing", {
    "board.md": builtBoard(sha),
  })
  const ideaDir = put(repo, "artifacts", "old-idea", {
    "idea.md": "---\ntitle: Old idea\nproposal: unproposed\n---\n\n# Old idea\n",
  })
  const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
  utimesSync(join(ideaDir, "idea.md"), old, old)

  const stateDir = tempState()
  writeFileSync(
    join(stateDir, "cleanup-2026-12-15.json"),
    JSON.stringify({
      date: "2026-12-15",
      archived: ["dotagents/older"],
      suggested: ["dotagents/old-idea"],
    }),
  )
  const srv = await start({ personal: [root] }, { stateDir })
  try {
    const page = await request(srv.url)
    assert.equal(page.status, 200)
    const start = page.body.indexOf('id="cleanup"')
    assert.ok(start !== -1)
    const cleanup = page.body.slice(start, page.body.indexOf("</main>", start))
    assert.ok(cleanup.includes("<summary>Cleanup "))
    assert.ok(cleanup.includes("cleanup-2026-12-15.json"))
    assert.ok(cleanup.includes("archived 1, suggested 1"))
    const row = (id: string) => {
      const at = cleanup.indexOf(`<code>${id}</code>`)
      assert.ok(at !== -1, `missing ${id}`)
      return cleanup.slice(at, cleanup.indexOf("</li>", at))
    }
    assert.ok(row("dotagents/built-thing").includes("flag-closable"), "closable item shows with its pill")
    assert.ok(row("dotagents/old-idea").includes("flag-stale"), "stale item shows with its pill")
    assert.ok(cleanup.includes('<span class="badge">2 to review</span>'))
  } finally {
    await srv.close()
  }

  const bare = await start({ personal: [root] }, { stateDir: tempState() })
  try {
    const page = await request(bare.url)
    assert.equal(page.status, 200)
    assert.ok(page.body.includes('id="cleanup"'))
    assert.ok(!page.body.includes("Last cleanup report"))
    const at = page.body.indexOf('id="cleanup"')
    assert.ok(page.body.slice(at).includes("<code>dotagents/built-thing</code>"))
  } finally {
    await bare.close()
  }
})

test("a fixture file change reaches an open SSE client within 2 s", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  const dir = put(repo, "artifacts", "live-item", {
    "decisions.md": "---\ntitle: Before\nproposal: unproposed\n---\n\n# Decisions\n",
  })
  const srv = await start({ personal: [root] })
  const sse = await openSse(srv)
  try {
    const initial = await sse.waitFor((e) => {
      if (e.event !== "items") return false
      const payload = JSON.parse(e.data)
      return payload.items.some((i: { id: string; title: string }) => i.id === "dotagents/live-item" && i.title === "Before")
    }, 2000)
    assert.ok(initial)

    const started = Date.now()
    writeFileSync(
      join(dir, "decisions.md"),
      "---\ntitle: After\nticket: PROJ-9\nproposal: proposed\n---\n\n# Decisions\n",
    )
    const updated = await sse.waitFor((e) => {
      if (e.event !== "items") return false
      try {
        const payload = JSON.parse(e.data)
        return payload.items.some((i: { id: string; title: string }) => i.id === "dotagents/live-item" && i.title === "After")
      } catch {
        return false
      }
    }, 2000)
    const elapsed = Date.now() - started
    assert.ok(elapsed < 2000, `SSE update took ${elapsed}ms`)
    const payload = JSON.parse(updated.data)
    assert.ok(payload.html.includes("After"), "SSE payload should carry updated HTML")
  } finally {
    sse.close()
    await srv.close()
  }
})

test("write endpoints reject missing/wrong token and missing/foreign Origin", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  const active = put(repo, "artifacts", "secret-item", {
    "decisions.md": "---\ntitle: Secret item\nproposal: proposed\n---\n\n# Decisions\n",
  })
  const token = "per-start-token-xyz"
  const srv = await start({ personal: [root] }, { token })
  try {
    const origin = `http://127.0.0.1:${srv.port}`
    const closeBody = { id: "dotagents/secret-item", outcome: "shipped" }
    const attempts: Array<{ path: string; body: unknown; headers: Record<string, string> }> = [
      { path: "/api/close", body: closeBody, headers: { Origin: origin } },
      {
        path: "/api/close",
        body: closeBody,
        headers: { Origin: origin, "X-Work-Token": "wrong-token" },
      },
      {
        path: "/api/close",
        body: closeBody,
        headers: { "X-Work-Token": token },
      },
      {
        path: "/api/close",
        body: closeBody,
        headers: { Origin: "http://evil.example", "X-Work-Token": token },
      },
      {
        path: "/api/close",
        body: closeBody,
        headers: {
          Origin: `http://127.0.0.1:${srv.port + 1}`,
          "X-Work-Token": token,
        },
      },
      {
        path: "/api/close",
        body: closeBody,
        headers: { Origin: "null", "X-Work-Token": token },
      },
      {
        path: "/api/close",
        body: closeBody,
        headers: { Origin: "not a url", "X-Work-Token": token },
      },
      {
        path: "/api/reopen",
        body: { id: "dotagents/secret-item" },
        headers: { Origin: origin },
      },
      {
        path: "/api/reopen",
        body: { id: "dotagents/secret-item" },
        headers: { Origin: "http://evil.example", "X-Work-Token": token },
      },
    ]

    for (const attempt of attempts) {
      const res = await postJson(srv, attempt.path, attempt.body, attempt.headers)
      assert.equal(res.status, 403, `${attempt.path} ${JSON.stringify(attempt.headers)}`)
      const json = JSON.parse(res.body)
      assert.equal(json.error, "forbidden")
    }

    assert.ok(existsSync(join(active, "decisions.md")))
    assert.equal(existsSync(join(repo, ".agents/archive/secret-item")), false)
    assert.equal(fields(join(active, "decisions.md")).state, undefined)
  } finally {
    await srv.close()
  }
})

test("valid close/park/drop/reopen requests call lifecycle and return updated page data", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item-a", {
    "decisions.md": "---\ntitle: Item A\nproposal: proposed\n---\n\n# Decisions\n",
  })
  put(repo, "artifacts", "item-b", {
    "idea.md": "---\ntitle: Item B\nproposal: unproposed\n---\n\n# Item B\n",
  })
  const token = "good-token"
  const calls: string[][] = []
  const artifactDir = (repoRoot: string, slug: string) => {
    calls.push([repoRoot, slug])
    mkdirSync(join(repoRoot, ".agents/artifacts"), { recursive: true })
    renameSync(
      join(repoRoot, ".agents/archive", slug),
      join(repoRoot, ".agents/artifacts", slug),
    )
  }
  const srv = await start({ personal: [root] }, { token, artifactDir })
  try {
    const headers = {
      Origin: `http://127.0.0.1:${srv.port}`,
      "X-Work-Token": token,
    }

    let res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item-a", outcome: "shipped", reason: "merged" },
      headers,
    )
    assert.equal(res.status, 200, res.body)
    let data = JSON.parse(res.body)
    assert.equal(data.ok, true)
    assert.equal(data.result.state, "shipped")
    assert.equal(existsSync(join(repo, ".agents/artifacts/item-a")), false)
    assert.ok(existsSync(join(repo, ".agents/archive/item-a/decisions.md")))
    assert.equal(fields(join(repo, ".agents/archive/item-a/decisions.md")).state, "shipped")
    assert.equal(fields(join(repo, ".agents/archive/item-a/decisions.md")).reason, "merged")
    assert.ok(data.items.some((i: { id: string; state: string }) => i.id === "dotagents/item-a" && i.state === "shipped"))
    assert.ok(data.html.includes("dotagents/item-a"))

    res = await postJson(srv, "/api/reopen", { id: "dotagents/item-a" }, headers)
    assert.equal(res.status, 200, res.body)
    data = JSON.parse(res.body)
    assert.equal(data.result.reopened, true)
    assert.deepEqual(calls, [[repo, "item-a"]])
    assert.ok(existsSync(join(repo, ".agents/artifacts/item-a/decisions.md")))
    assert.equal(fields(join(repo, ".agents/artifacts/item-a/decisions.md")).state, undefined)

    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item-a", outcome: "parked", reason: "blocked" },
      headers,
    )
    assert.equal(res.status, 200, res.body)
    assert.ok(existsSync(join(repo, ".agents/artifacts/item-a/decisions.md")))
    const parked = fields(join(repo, ".agents/artifacts/item-a/decisions.md"))
    assert.equal(parked.state, "parked")
    assert.equal(parked.reason, "blocked")

    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item-b", outcome: "dropped", reason: "superseded" },
      headers,
    )
    assert.equal(res.status, 200, res.body)
    data = JSON.parse(res.body)
    assert.equal(data.result.state, "dropped")
    assert.ok(existsSync(join(repo, ".agents/archive/item-b/idea.md")))
    assert.equal(fields(join(repo, ".agents/archive/item-b/idea.md")).state, "dropped")

    const api = await request(`${srv.url}api/items`)
    const items = JSON.parse(api.body)
    const byId = Object.fromEntries(items.map((i: { id: string }) => [i.id, i]))
    assert.equal(byId["dotagents/item-a"].state, "parked")
    assert.equal(byId["dotagents/item-b"].state, "dropped")
  } finally {
    await srv.close()
  }
})

test("invalid routes, bodies, content types and foreign Host are rejected cleanly", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", {
    "decisions.md": "---\ntitle: Item\nproposal: proposed\n---\n\n# Decisions\n",
  })
  const token = "valid-token"
  const srv = await start({ personal: [root] }, { token })
  try {
    const origin = `http://127.0.0.1:${srv.port}`
    const headers = { Origin: origin, "X-Work-Token": token }

    let res = await request(`${srv.url}api/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: "{not json",
    })
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /JSON/)

    res = await request(`${srv.url}api/close`, {
      method: "POST",
      headers: headers,
      body: JSON.stringify({ id: "dotagents/item", outcome: "parked" }),
    })
    assert.equal(res.status, 415)

    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item", outcome: "bogus" },
      headers,
    )
    assert.equal(res.status, 400)

    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/missing", outcome: "parked" },
      headers,
    )
    assert.equal(res.status, 400)
    assert.match(JSON.parse(res.body).error, /no work item/)

    res = await postJson(srv, "/api/reopen", { id: 7 }, headers)
    assert.equal(res.status, 400)

    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item", outcome: "parked", reason: "x".repeat(70_000) },
      headers,
    )
    assert.equal(res.status, 413)

    res = await request(`${srv.url}api/close`, {
      method: "GET",
      headers: { Origin: origin },
    })
    assert.equal(res.status, 405)

    res = await request(`${srv.url}api/unknown`)
    assert.equal(res.status, 404)

    res = await request(`${srv.url}api/items`, {
      headers: { Host: "evil.example" },
    })
    assert.equal(res.status, 403)
  } finally {
    await srv.close()
  }
})

test("default per-start tokens differ between servers", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", { "decisions.md": "---\ntitle: Item\n---\n" })
  const a = await start({ personal: [root] })
  let tokenA = ""
  try {
    tokenA = pageToken((await request(a.url)).body)
    assert.ok(tokenA.length >= 16)
  } finally {
    await a.close()
  }
  const b = await start({ personal: [root] })
  try {
    const tokenB = pageToken((await request(b.url)).body)
    assert.ok(tokenB.length >= 16)
    assert.notEqual(tokenA, tokenB)
  } finally {
    await b.close()
  }
})

test("unexpected errors log to stderr and keep the client response generic 500", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", {
    "decisions.md": "---\ntitle: Item\nproposal: proposed\n---\n\n# Decisions\n",
  })
  const boom = () => {
    throw new Error("now boom")
  }
  const srv = await start({ personal: [root] }, { token: "secret-per-start-token", now: boom })
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "))
  }
  try {
    let res = await request(srv.url)
    assert.equal(res.status, 500)
    assert.deepEqual(JSON.parse(res.body), { error: "internal error" })

    res = await request(`${srv.url}api/items`)
    assert.equal(res.status, 500)
    assert.deepEqual(JSON.parse(res.body), { error: "internal error" })

    const origin = `http://127.0.0.1:${srv.port}`
    res = await postJson(
      srv,
      "/api/close",
      { id: "dotagents/item", outcome: "parked" },
      { Origin: origin, "X-Work-Token": "secret-per-start-token" },
    )
    assert.equal(res.status, 500)
    assert.deepEqual(JSON.parse(res.body), { error: "internal error" })

    assert.ok(
      logged.filter((line) => line.includes("now boom")).length >= 3,
      `expected stderr errors for all three failures, got:\n${logged.join("\n")}`,
    )
    assert.ok(
      logged.every((line) => !line.includes("secret-per-start-token")),
      "token must not be logged",
    )
  } finally {
    console.error = original
    await srv.close()
  }
})

test("watcher errors log a stderr warning", () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-"))
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "))
  }
  try {
    const watcher = watchDir(dir, false, () => {})
    assert.ok(watcher, "expected a watcher for an existing dir")
    watcher.emit("error", new Error("watch boom"))
    watcher.close()
    assert.ok(
      logged.some((line) => line.includes("watch boom") && line.includes("warning")),
      `expected a warning for the watcher error, got:\n${logged.join("\n")}`,
    )
  } finally {
    console.error = original
  }
})

test("broadcast snapshot failures log a stderr warning and keep the SSE stream open", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  const dir = put(repo, "artifacts", "live-item", {
    "decisions.md": "---\ntitle: Before\n---\n\n# Decisions\n",
  })
  let calls = 0
  const now = () => {
    calls++
    if (calls > 1) throw new Error("snap boom")
    return Date.now()
  }
  const srv = await start({ personal: [root] }, { now })
  const sse = await openSse(srv)
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "))
  }
  try {
    await sse.waitFor((e) => e.event === "items", 2000)
    writeFileSync(
      join(dir, "decisions.md"),
      "---\ntitle: After\n---\n\n# Decisions\n",
    )
    const deadline = Date.now() + 1500
    while (Date.now() < deadline && !logged.some((line) => line.includes("snap boom"))) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.ok(
      logged.some((line) => line.includes("snap boom") && line.includes("warning")),
      `expected a broadcast warning, got:\n${logged.join("\n")}`,
    )
  } finally {
    console.error = original
    sse.close()
    await srv.close()
  }
})

test("readJsonBody rejects when the client disconnects mid-body", async () => {
  const req = new Readable({ read() {} }) as unknown as IncomingMessage
  const pending = readJsonBody(req).then(
    () => "resolved",
    (err: unknown) => err,
  )
  req.push('{"id":"dotagents/')
  req.destroy()
  let timer: ReturnType<typeof setTimeout> | undefined
  const outcome = await Promise.race([
    pending,
    new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), 500)
    }),
  ])
  if (timer) clearTimeout(timer)
  assert.notEqual(outcome, "timeout", "readJsonBody must settle on client abort")
  assert.equal((outcome as { status: number }).status, 400)
})

test("an aborted POST mid-body does not break the server", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", {
    "decisions.md": "---\ntitle: Item\n---\n\n# Decisions\n",
  })
  const srv = await start({ personal: [root] }, { token: "t" })
  try {
    const u = new URL(`${srv.url}api/close`)
    await new Promise<void>((resolve) => {
      const req = httpRequest({
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": "100",
          Origin: `http://127.0.0.1:${srv.port}`,
          "X-Work-Token": "t",
        },
      })
      req.on("error", () => resolve())
      req.write('{"id":')
      setTimeout(() => {
        req.destroy()
        resolve()
      }, 30)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const res = await request(`${srv.url}api/items`)
    assert.equal(res.status, 200)
  } finally {
    await srv.close()
  }
})

test("a new cleanup report in stateDir reaches an open SSE client", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", {
    "decisions.md": "---\ntitle: Item\n---\n\n# Decisions\n",
  })
  const stateParent = mkdtempSync(join(tmpdir(), "state-parent-"))
  const stateDir = join(stateParent, "state-missing")
  const srv = await start({ personal: [root] }, { stateDir })
  const sse = await openSse(srv)
  try {
    const page = await request(srv.url)
    assert.equal(page.status, 200)
    assert.ok(page.body.includes('id="cleanup"'))
    assert.ok(!page.body.includes("Last cleanup report"))

    await sse.waitFor((e) => e.event === "items", 2000)
    const started = Date.now()
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(
      join(stateDir, "cleanup-2026-12-19.json"),
      JSON.stringify({
        date: "2026-12-19",
        archived: ["dotagents/old"],
        suggested: ["dotagents/item"],
      }),
    )
    const updated = await sse.waitFor((e) => {
      if (e.event !== "items") return false
      try {
        const payload = JSON.parse(e.data)
        return (
          payload.html.includes("cleanup-2026-12-19.json") &&
          payload.html.includes("archived 1, suggested 1")
        )
      } catch {
        return false
      }
    }, 2000)
    assert.ok(updated)
    assert.ok(Date.now() - started < 2000)
  } finally {
    sse.close()
    await srv.close()
  }
})

test("page inlines tokens, sets color mode, makes no external request", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", { "decisions.md": "---\ntitle: Item\n---\n" })
  const srv = await start({ personal: [root] })
  try {
    const page = await request(srv.url)
    assert.equal(page.status, 200)
    assert.match(page.body, /<html[^>]*\sdata-rl-color-mode="system"/)
    assert.ok(page.body.includes("--colors-primary:"), "token block must be inlined")
    assert.ok(page.body.includes("DS v0.3.2"), "tokens header comment must name the DS version")
    assert.match(page.body, /:root\[data-rl-color-mode="dark"\]/)
    assert.match(page.body, /@media \(prefers-color-scheme: dark\)\s*\{\s*:root\[data-rl-color-mode="system"\]/)
    assert.ok(!page.body.includes("/*WORK_TOKENS*/"), "tokens placeholder must be replaced")
    // The tokens header comment names the DS source URL; every other URL would be an external request.
    const withoutComments = page.body.replace(/\/\*[\s\S]*?\*\//g, "")
    assert.doesNotMatch(withoutComments, /https?:\/\//)
    assert.doesNotMatch(page.body, /\bCanvas\b|GrayText|(?<!prefers-)color-scheme:/)
  } finally {
    await srv.close()
  }
})

test("page script tag nonce matches the CSP header and changes per response", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "item", { "decisions.md": "---\ntitle: Item\n---\n" })
  const srv = await start({ personal: [root] })
  try {
    const first = await request(srv.url)
    assert.equal(first.status, 200)
    const csp = String(first.headers["content-security-policy"])
    const cspNonce = /script-src 'nonce-([^']+)'/.exec(csp)
    assert.ok(cspNonce, `missing nonce script-src in CSP: ${csp}`)
    const tagNonce = /<script nonce="([^"]+)">/.exec(first.body)
    assert.ok(tagNonce, "script tag must carry a nonce attribute")
    assert.equal(tagNonce[1], cspNonce[1])
    assert.ok(!csp.includes("'unsafe-inline'; connect-src") || !/script-src 'unsafe-inline'/.test(csp))

    const second = await request(srv.url)
    const secondNonce = /<script nonce="([^"]+)">/.exec(second.body)
    assert.ok(secondNonce)
    assert.notEqual(secondNonce[1], tagNonce[1])
  } finally {
    await srv.close()
  }
})

test("CLI serve prints a loopback URL, serves the page and stops on SIGINT", async () => {
  const home = mkdtempSync(join(tmpdir(), "serve-home-"))
  const root = mkdtempSync(join(tmpdir(), "serve-root-"))
  const repo = makeRepo(root, "dotagents")
  put(repo, "artifacts", "cli-item", {
    "decisions.md": "---\ntitle: CLI item\nproposal: proposed\n---\n\n# Decisions\n",
  })
  mkdirSync(join(home, ".config/work-index"), { recursive: true })
  writeFileSync(
    join(home, ".config/work-index/roots.json"),
    JSON.stringify({ personal: [root], company: [] }),
  )

  const child = spawn("node", [CLI, "serve", "--port", "0"], {
    env: { ...process.env, HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  })
  let stdout = ""
  let stderr = ""
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  )

  try {
    const deadline = Date.now() + 5000
    let match: RegExpExecArray | null = null
    while (Date.now() < deadline) {
      match = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(stdout)
      if (match) break
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    assert.ok(match, `serve did not print a loopback URL; stdout=${stdout} stderr=${stderr}`)
    const base = `http://127.0.0.1:${match[1]}/`

    const page = await request(base)
    assert.equal(page.status, 200)
    assert.ok(page.body.includes("CLI item"))

    const api = await request(`${base}api/items`)
    assert.equal(api.status, 200)
    const items = JSON.parse(api.body)
    assert.equal(items[0].id, "dotagents/cli-item")

    child.kill("SIGINT")
    assert.equal(await exited, 0, stderr)
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL")
  }
})

function bigRepo(root: string): { repo: string; dir: string; deep: string } {
  const repo = makeRepo(root, "big")
  const dir = put(repo, "artifacts", "watched", {
    "board.md": "---\ntitle: Board: Watched\n---\n",
  })
  let deep = join(repo, "node_modules")
  for (let i = 0; i < 40; i++) {
    mkdirSync(join(repo, "node_modules", `pkg${i}`, "lib", "sub"), { recursive: true })
    writeFileSync(join(repo, "node_modules", `pkg${i}`, "lib", "sub", "index.js"), "x\n")
  }
  deep = join(repo, "node_modules/pkg0/lib/sub")
  // A package that ships its own .agents must not be watched either.
  mkdirSync(join(repo, "node_modules/pkg1/.agents/artifacts/x"), { recursive: true })
  mkdirSync(join(repo, ".git/objects/aa"), { recursive: true })
  return { repo, dir, deep }
}

async function settle(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

test("the agent watcher watches only .agents dirs per repo, never node_modules or .git (F1)", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-big-"))
  const { repo, dir, deep } = bigRepo(root)
  let changes = 0
  const watcher = createAgentWatcher({ personal: [root] }, () => {
    changes++
  })
  try {
    const paths = watcher.paths()
    assert.ok(paths.includes(join(repo, ".agents/artifacts")), paths.join("\n"))
    assert.ok(paths.includes(join(repo, ".agents")), paths.join("\n"))
    assert.ok(paths.includes(root), paths.join("\n"))
    for (const path of paths) {
      assert.ok(!path.includes("node_modules"), `watching ${path}`)
      assert.ok(!path.split("/").includes(".git"), `watching ${path}`)
    }
    assert.ok(paths.length <= 4, `too many watches: ${paths.join(", ")}`)

    await settle(150)
    changes = 0
    writeFileSync(join(deep, "index.js"), "changed\n")
    writeFileSync(join(repo, ".git/objects/aa/obj"), "blob\n")
    await settle(500)
    assert.equal(changes, 0, "node_modules/.git writes must not trigger a refresh")

    writeFileSync(join(dir, "board.md"), "---\ntitle: Board: Changed\n---\n")
    const deadline = Date.now() + 2000
    while (changes === 0 && Date.now() < deadline) await settle(20)
    assert.ok(changes > 0, "a board.md write must trigger a change")
  } finally {
    watcher.close()
  }
  assert.deepEqual(watcher.paths(), [])
})

test("the agent watcher picks up a repo that appears after start (F1)", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-new-"))
  let changes = 0
  const watcher = createAgentWatcher({ personal: [root] }, () => {
    changes++
  })
  try {
    const repo = makeRepo(root, "late")
    put(repo, "artifacts", "late-item", { "idea.md": "---\ntitle: Late\n---\n" })
    const deadline = Date.now() + 2000
    while (!watcher.paths().includes(join(repo, ".agents/artifacts")) && Date.now() < deadline) {
      await settle(20)
    }
    assert.ok(watcher.paths().includes(join(repo, ".agents/artifacts")), watcher.paths().join("\n"))
    assert.ok(changes > 0, "a new repo with work must push a change")
  } finally {
    watcher.close()
  }
})

test("a node_modules write pushes no SSE while a board.md write does (F1)", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-big-"))
  const { dir, deep } = bigRepo(root)
  const srv = await start({ personal: [root] })
  const sse = await openSse(srv)
  try {
    await sse.waitFor((e) => e.event === "items", 2000)
    await settle(400)
    const before = sse.events.length
    writeFileSync(join(deep, "index.js"), "changed\n")
    await settle(800)
    assert.equal(sse.events.length, before, "node_modules write must not push SSE")

    const started = Date.now()
    writeFileSync(join(dir, "board.md"), "---\ntitle: Board: After big\n---\n")
    await sse.waitFor((e) => e.event === "items" && e.data.includes("Board: After big"), 2000)
    assert.ok(Date.now() - started < 2000)
  } finally {
    sse.close()
    await srv.close()
  }
})

test("the cleanup section lists the report's archived ids with reopen and suggested ids with actions (F8)", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-"))
  makeRepo(root, "dotagents")
  const stateDir = tempState()
  writeFileSync(
    join(stateDir, "cleanup-2026-12-20.json"),
    JSON.stringify({
      date: "2026-12-20",
      archived: ["dotagents/<gone>", "aih/AIH-10239"],
      suggested: ["dotagents/stale-one"],
    }),
  )
  const srv = await start({ personal: [root] }, { stateDir })
  try {
    const page = await request(srv.url)
    const at = page.body.indexOf('id="cleanup"')
    const section = page.body.slice(at, page.body.indexOf("</main>", at))
    assert.ok(section.includes("dotagents/&lt;gone&gt;"), section)
    assert.ok(!section.includes("<gone>"))
    assert.ok(
      section.includes('data-action="reopen" data-id="aih/AIH-10239"'),
      "archived ids get a reopen button",
    )
    for (const outcome of ["shipped", "parked", "dropped"]) {
      assert.ok(
        section.includes(`data-action="close" data-outcome="${outcome}" data-id="dotagents/stale-one"`),
        `suggested ids get a ${outcome} button`,
      )
    }
  } finally {
    await srv.close()
  }
})

test("root-level content writes do not rescan; a new entry in the root does (R2)", async () => {
  const root = mkdtempSync(join(tmpdir(), "serve-root-"))
  const log = join(root, "app.log")
  writeFileSync(log, "start\n")
  let refreshes = 0
  const watcher = createAgentWatcher({ personal: [root] }, () => {}, {
    onRefresh: () => {
      refreshes++
    },
  })
  try {
    await settle(200)
    refreshes = 0
    for (let i = 0; i < 5; i++) {
      appendFileSync(log, `line ${i}\n`)
      await settle(30)
    }
    await settle(400)
    assert.equal(refreshes, 0, "appending to a root file must not rescan")

    mkdirSync(join(root, "new-repo"))
    const deadline = Date.now() + 2000
    while (refreshes === 0 && Date.now() < deadline) await settle(20)
    assert.ok(refreshes >= 1, "a new root entry must rescan")
  } finally {
    watcher.close()
  }
})
