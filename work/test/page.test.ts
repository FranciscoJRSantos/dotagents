import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { relativeAge, renderBody, renderPage } from "../server.ts"
import type { Item } from "../scan.ts"
import { FakeDocument, FakeElement, event } from "./fake-dom.ts"

const NOW = Date.parse("2026-12-20T12:00:00.000Z")
const TEMPLATE = readFileSync(fileURLToPath(new URL("../page.html", import.meta.url)), "utf8")

function item(over: Partial<Item>): Item {
  return {
    id: "garden/thing",
    repo: "garden",
    slug: "thing",
    plane: "personal",
    title: "Thing",
    ticket: null,
    parent: null,
    proposal: null,
    state: "planned",
    slices: { done: 0, total: 0 },
    lastChange: new Date(NOW - 3600_000).toISOString(),
    files: [],
    flags: [],
    ...over,
  }
}

const ITEMS = [
  item({ id: "garden/compost", title: "Compost planner", state: "building" }),
  item({ id: "ledger/invoice", repo: "ledger", plane: "company", title: "Invoice export", ticket: "ACME-12", state: "building" }),
  item({ id: "kiln/glaze", repo: "kiln", title: "Glaze log", state: "planned" }),
  item({ id: "garden/seeds", title: "Seed swap", state: "idea", proposal: "unproposed" }),
  item({ id: "ledger/tax", repo: "ledger", plane: "company", title: "Tax rules", state: "idea", proposal: "unproposed" }),
  item({ id: "garden/old", title: "Old seeds", state: "parked", proposal: "proposed" }),
]

const REPORT = { file: "cleanup-2026-12-15.json", date: "2026-12-15", archived: ["garden/gone"], suggested: ["garden/compost"] }

type Ctx = Record<string, any>

function load(items: Item[] = ITEMS, timers: { setInterval?: (fn: () => void, ms: number) => void } = {}) {
  const clock = { now: NOW }
  class FakeDate extends Date {
    static now() {
      return clock.now
    }
  }
  const html = renderPage(TEMPLATE, renderBody(items, REPORT, NOW), "tok-1", "nonce-1")
  const scriptStart = html.indexOf(">", html.indexOf("<script")) + 1
  const script = html.slice(scriptStart, html.indexOf("</script>"))
  const doc = new FakeDocument(html)
  const sources: { listeners: Map<string, (ev: { data: string }) => void> }[] = []
  const posts: { path: string; headers: Record<string, string>; body: unknown }[] = []
  class FakeEventSource {
    listeners = new Map<string, (ev: { data: string }) => void>()
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      sources.push(this)
    }
    addEventListener(type: string, fn: (ev: { data: string }) => void) {
      this.listeners.set(type, fn)
    }
  }
  const ctx: Ctx = {
    document: doc,
    location: { hash: "" },
    EventSource: FakeEventSource,
    Date: FakeDate,
    ...timers,
    console,
    nextHtml: "",
    fetch: async (path: string, init: { headers: Record<string, string>; body: string }) => {
      posts.push({ path, headers: init.headers, body: JSON.parse(init.body) })
      return { ok: true, status: 200, json: async () => ({ html: ctx.nextHtml }) }
    },
  }
  ctx.window = ctx
  vm.createContext(ctx)
  vm.runInContext(script, ctx)
  doc.flushToggles()
  const $ = (selector: string) => {
    const el = doc.querySelector(selector)
    assert.ok(el, `missing ${selector}`)
    return el as FakeElement
  }
  return {
    clock,
    doc,
    ctx,
    core: ctx.WorkIndex,
    posts,
    $,
    sse(next: Item[]) {
      sources[0].listeners.get("items")!({ data: JSON.stringify({ html: renderBody(next, REPORT, NOW) }) })
      doc.flushToggles()
    },
    userToggle(selector: string, open: boolean) {
      const el = $(selector)
      el.open = open
      doc.flushToggles()
    },
    visibleIds() {
      return doc
        .querySelectorAll("article")
        .filter((el) => !el.hidden && !el.closest("details[hidden]"))
        .map((el) => el.getAttribute("data-id"))
    },
    chips() {
      return $("#plane-chips").querySelectorAll("button").map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`)
    },
    summary(key: string) {
      return $(`details[data-key="section:${key}"]`).querySelector("summary")!.textContent
    },
  }
}

function setSearch(page: ReturnType<typeof load>, value: string) {
  const input = page.$("#search")
  input.value = value
  input.dispatchEvent(event("input"))
}

function setUnproposed(page: ReturnType<typeof load>, on: boolean) {
  const box = page.$("#filter-unproposed")
  box.checked = on
  box.dispatchEvent(event("change"))
}

function clickChip(page: ReturnType<typeof load>, label: string) {
  const chip = page.$("#plane-chips").querySelectorAll("button").find((b) => b.textContent === label)
  assert.ok(chip, `missing chip ${label}`)
  chip.dispatchEvent(event("click"))
}

test("page_header_has_plane_chips_search_and_unproposed_filter_and_no_only_unproposed_css", () => {
  const header = TEMPLATE.slice(TEMPLATE.indexOf("<header>"), TEMPLATE.indexOf("</header>"))
  assert.ok(header.includes('<div id="plane-chips" role="group" aria-label="Plane">'))
  assert.ok(header.includes('<input type="search" id="search" placeholder="Search title, repo, ticket" aria-label="Search work">'))
  assert.ok(header.includes('id="filter-unproposed"'))
  assert.ok(!TEMPLATE.includes("only-unproposed"), "old CSS-only filter is gone")
  assert.ok(!TEMPLATE.includes(":has("), "filtering is done by the script, not :has")
  assert.ok(!TEMPLATE.includes("deferred: open <details> state resets"))
  const css = TEMPLATE.slice(TEMPLATE.indexOf("<style>"), TEMPLATE.indexOf("</style>"))
  assert.match(css, /#plane-chips button\[aria-pressed="true"\] \{[^}]*var\(--colors-primary\)[^}]*var\(--colors-onPrimary\)/)
})

test("plane_order_puts_personal_then_company_then_others_alphabetically", () => {
  const { core } = load()
  assert.deepEqual([...core.planeOrder(["lab", "company", "personal", "company", "alpha", ""])], ["personal", "company", "alpha", "lab"])
  assert.deepEqual([...core.planeOrder(["company"])], ["company"])
})

test("row_visible_matches_plane_query_on_title_repo_ticket_and_unproposed_together", () => {
  const { core } = load()
  const row = { plane: "company", search: "invoice export ledger acme-12", proposal: "unproposed" }
  const f = (over: object) => ({ plane: "all", query: "", unproposed: false, ...over })
  assert.equal(core.rowVisible(row, f({})), true)
  assert.equal(core.rowVisible(row, f({ plane: "company" })), true)
  assert.equal(core.rowVisible(row, f({ plane: "personal" })), false)
  for (const query of ["invoice", "ledger", "acme-12"]) assert.equal(core.rowVisible(row, f({ query })), true, query)
  assert.equal(core.rowVisible(row, f({ query: "garden" })), false)
  assert.equal(core.rowVisible(row, f({ unproposed: true, query: "acme" })), true)
  assert.equal(core.rowVisible({ ...row, proposal: "" }, f({ unproposed: true, query: "acme" })), false)
  assert.equal(core.normalizeQuery("  ACME-12 "), "acme-12")
})

test("section_view_counts_visible_rows_hides_empty_sections_only_while_filtering_and_forces_open_for_search", () => {
  const { core } = load()
  const rows = [
    { plane: "personal", search: "seed swap garden", proposal: "unproposed" },
    { plane: "company", search: "tax rules ledger", proposal: "unproposed" },
  ]
  const none = core.sectionView(rows, { plane: "all", query: "", unproposed: false })
  assert.deepEqual({ ...none, visible: [...none.visible] }, { visible: [true, true], count: 2, hidden: false, forceOpen: false })
  const empty = core.sectionView([], { plane: "all", query: "", unproposed: false })
  assert.equal(empty.hidden, false, "no filter hides nothing, even a 0-count section")
  const chip = core.sectionView(rows, { plane: "company", query: "", unproposed: false })
  assert.equal(chip.count, 1)
  assert.equal(chip.forceOpen, false, "plane chips alone force nothing open")
  assert.equal(core.sectionView(rows, { plane: "lab", query: "", unproposed: false }).hidden, true)
  assert.equal(core.sectionView(rows, { plane: "all", query: "seed", unproposed: false }).forceOpen, true)
  assert.equal(core.sectionView(rows, { plane: "all", query: "", unproposed: true }).forceOpen, true)
  assert.equal(core.sectionView(rows, { plane: "all", query: "zzz", unproposed: false }).forceOpen, false)
})

test("open_state_prefers_forced_then_user_choice_then_server_default_and_ignores_script_toggles", () => {
  const { core } = load()
  const user = new Map([["section:ideas", true]])
  assert.equal(core.wantOpen("section:ideas", false, user, false), true)
  assert.equal(core.wantOpen("section:closed", false, user, false), false)
  assert.equal(core.wantOpen("section:closed", false, user, true), true)
  user.set("section:building", false)
  assert.equal(core.wantOpen("section:building", true, user, false), false)

  const map = new Map()
  assert.equal(core.recordToggle(map, "section:ideas", true, true), false, "matches what the script set")
  assert.equal(map.size, 0)
  assert.equal(core.recordToggle(map, "section:ideas", false, true), true, "differs, so the user did it")
  assert.equal(map.get("section:ideas"), false)
})

test("plane_chips_filter_rows_recount_sections_and_hide_empty_ones_but_never_cleanup", () => {
  const page = load()
  assert.deepEqual(page.chips(), ["All:true", "Personal:false", "Company:false"])
  clickChip(page, "Company")
  assert.deepEqual(page.chips(), ["All:false", "Personal:false", "Company:true"])
  assert.deepEqual(page.visibleIds(), ["ledger/invoice", "ledger/tax"])
  assert.equal(page.summary("building"), "Building (1)")
  assert.equal(page.summary("ideas"), "Ideas (1)")
  assert.equal(page.$('details[data-key="section:planned"]').hidden, true)
  assert.equal(page.$('details[data-key="section:closed"]').hidden, true)
  assert.equal(page.$('details[data-key="section:ideas"]').open, false, "chips do not force open")
  assert.equal(page.$("#cleanup").hidden, false)
  clickChip(page, "All")
  assert.equal(page.visibleIds().length, ITEMS.length)
  assert.equal(page.summary("building"), "Building (2)")
  assert.equal(page.$('details[data-key="section:planned"]').hidden, false)
})

test("search_filters_by_title_repo_and_ticket_and_escape_clears_it", () => {
  const page = load()
  setSearch(page, "  ACME-12 ")
  assert.deepEqual(page.visibleIds(), ["ledger/invoice"])
  setSearch(page, "kiln")
  assert.deepEqual(page.visibleIds(), ["kiln/glaze"])
  setSearch(page, "seed")
  assert.deepEqual(page.visibleIds(), ["garden/seeds", "garden/old"])
  assert.equal(page.$('details[data-key="section:building"]').hidden, true)
  page.$("#search").dispatchEvent(event("keydown", { key: "Escape" }))
  assert.equal(page.$("#search").value, "")
  assert.equal(page.visibleIds().length, ITEMS.length)
})

test("unproposed_with_search_forces_matching_sections_open_without_recording_and_restores_on_clear", () => {
  const page = load()
  const ideas = page.$('details[data-key="section:ideas"]')
  setUnproposed(page, true)
  page.doc.flushToggles()
  assert.deepEqual(page.visibleIds(), ["garden/seeds", "ledger/tax"])
  assert.equal(ideas.open, true, "ideas forced open so matches show")
  setSearch(page, "seed")
  page.doc.flushToggles()
  assert.deepEqual(page.visibleIds(), ["garden/seeds"])
  assert.equal(page.summary("ideas"), "Ideas (1)")
  assert.equal(page.ctx.WorkIndex.userOpen.has("section:ideas"), false, "forcing is not a user choice")
  setSearch(page, "")
  setUnproposed(page, false)
  page.doc.flushToggles()
  assert.equal(ideas.open, false, "back to the server default")
  assert.equal(page.summary("ideas"), "Ideas (2)")
  assert.equal(page.visibleIds().length, ITEMS.length)
})

test("open_sections_chip_search_and_filter_survive_an_sse_rerender", () => {
  const page = load()
  page.userToggle('details[data-key="section:closed"]', true)
  page.userToggle('details[data-key="section:building"]', false)
  page.userToggle("#cleanup", true)
  page.userToggle('details[data-key="section:cleanup-archived"]', true)
  page.userToggle('details[data-key="section:cleanup-suggested"]', false)
  page.userToggle('details[data-key="row:kiln/glaze"]', true)
  clickChip(page, "Personal")
  setSearch(page, "gla")
  page.doc.flushToggles()

  page.sse([...ITEMS, item({ id: "ledger/glass", repo: "ledger", plane: "company", title: "Glass jar", state: "planned" })])

  assert.equal(page.$('details[data-key="section:closed"]').open, true)
  assert.equal(page.$('details[data-key="section:building"]').open, false)
  assert.equal(page.$("#cleanup").open, true)
  assert.equal(page.$('details[data-key="section:cleanup-archived"]').open, true)
  assert.equal(page.$('details[data-key="section:cleanup-suggested"]').open, false)
  assert.equal(page.$('details[data-key="row:kiln/glaze"]').open, true)
  assert.deepEqual(page.chips(), ["All:false", "Personal:true", "Company:false"])
  assert.equal(page.$("#search").value, "gla")
  assert.deepEqual(page.visibleIds(), ["kiln/glaze"], "the new company row is filtered on arrival")
  assert.equal(page.summary("planned"), "Planned (1)")

  setSearch(page, "")
  page.doc.flushToggles()
  assert.equal(page.$('details[data-key="section:building"]').open, false, "user choice outlives the filter")
  assert.equal(page.$('details[data-key="section:closed"]').open, true)

  page.sse(ITEMS.filter((i) => i.plane === "personal").map((i) => ({ ...i, plane: "lab" })))
  assert.deepEqual(page.chips(), ["All:true", "Lab:false"], "a vanished plane falls back to All")
})

test("action_responses_rerender_through_the_same_filter_path_with_the_token_header", async () => {
  const page = load()
  clickChip(page, "Company")
  page.ctx.nextHtml = renderBody(ITEMS.filter((i) => i.id !== "ledger/invoice"), REPORT, NOW)
  page.$('button[data-action="close"][data-outcome="shipped"][data-id="ledger/invoice"]').dispatchEvent(event("click"))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.posts[0].path, "/api/close")
  assert.equal(page.posts[0].headers["X-Work-Token"], "tok-1")
  assert.deepEqual(page.visibleIds(), ["ledger/tax"])
  assert.equal(page.$('details[data-key="section:building"]').hidden, true)
})

test("page_relative_age_matches_the_server_rule_over_a_table_of_inputs", () => {
  const { core } = load()
  const MIN = 60_000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR
  const deltas = [-5 * MIN, 0, 30_000, MIN, 5 * MIN, 59 * MIN, HOUR, 5 * HOUR, 23 * HOUR, DAY, 2 * DAY, 13 * DAY, 14 * DAY, 21 * DAY, 364 * DAY, 365 * DAY, 800 * DAY]
  const inputs = [...deltas.map((d) => new Date(NOW - d).toISOString()), "not a date", ""]
  for (const iso of inputs) assert.equal(core.relativeAge(iso, NOW), relativeAge(iso, NOW), iso)
})

test("row_age_text_advances_on_the_interval_tick_without_an_sse_event", () => {
  const ticks: { fn: () => void; ms: number }[] = []
  const fresh = item({ id: "garden/fresh", title: "Fresh", state: "building", lastChange: new Date(NOW - 30_000).toISOString() })
  const page = load([fresh], { setInterval: (fn, ms) => void ticks.push({ fn, ms }) })
  const age = () => page.$('article[data-id="garden/fresh"]').querySelector("time")!.textContent
  assert.equal(age(), "now")
  assert.equal(ticks.length, 1, "one interval")
  assert.equal(ticks[0].ms, 60_000)
  page.clock.now = NOW + 3 * 3600_000
  ticks[0].fn()
  assert.equal(age(), "3h")
})

test("row_ages_are_recomputed_right_after_every_swap", () => {
  const page = load()
  page.clock.now = NOW + 2 * 24 * 3600_000
  page.sse(ITEMS)
  assert.equal(page.$('article[data-id="garden/compost"]').querySelector("time")!.textContent, "2d")
})
