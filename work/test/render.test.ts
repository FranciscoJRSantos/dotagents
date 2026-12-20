import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { groupByState, relativeAge, renderBody } from "../server.ts"
import type { Item } from "../scan.ts"

const NOW = Date.parse("2026-12-20T12:00:00.000Z")
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function item(over: Partial<Item>): Item {
  return {
    id: "demo-repo/thing",
    repo: "demo-repo",
    slug: "thing",
    plane: "personal",
    title: "Thing",
    ticket: null,
    parent: null,
    proposal: null,
    state: "planned",
    slices: { done: 0, total: 0 },
    lastChange: new Date(NOW - DAY).toISOString(),
    files: [],
    flags: [],
    ...over,
  }
}

function ago(ms: number): string {
  return new Date(NOW - ms).toISOString()
}

function article(html: string, id: string): string {
  const start = html.indexOf(`data-id="${id}"`)
  assert.ok(start !== -1, `missing item ${id}`)
  const open = html.lastIndexOf("<article", start)
  const end = html.indexOf("</article>", start)
  return html.slice(open, end)
}

function section(html: string, key: string): string {
  const start = html.indexOf(`data-key="section:${key}"`)
  assert.ok(start !== -1, `missing section ${key}`)
  const open = html.lastIndexOf("<details", start)
  const next = html.indexOf('<details class="state-section"', start)
  return html.slice(open, next === -1 ? html.length : next)
}

const ALL_STATES = [
  item({ id: "r/i1", state: "idea", proposal: "unproposed" }),
  item({ id: "r/s1", state: "specced" }),
  item({ id: "r/p1", state: "planned" }),
  item({ id: "r/b1", state: "building" }),
  item({ id: "r/d1", state: "built" }),
  item({ id: "r/k1", state: "parked" }),
  item({ id: "r/x1", state: "dropped" }),
  item({ id: "r/z1", state: "shipped" }),
]

// Empty-section rule: live sections appear only when non-empty; ideas and closed are
// always present so their collapsed headers show a count, even 0.
test("groupByState orders sections building, built, planned, specced, ideas, closed", () => {
  const sections = groupByState(ALL_STATES)
  assert.deepEqual(
    sections.map((s) => s.key),
    ["building", "built", "planned", "specced", "ideas", "closed"],
  )
  assert.deepEqual(
    sections.map((s) => s.label),
    ["Building", "Built", "Planned", "Specced", "Ideas", "Closed"],
  )
})

test("groupByState expands live sections and collapses ideas and closed", () => {
  const collapsed = Object.fromEntries(groupByState(ALL_STATES).map((s) => [s.key, s.collapsed]))
  assert.deepEqual(collapsed, {
    building: false,
    built: false,
    planned: false,
    specced: false,
    ideas: true,
    closed: true,
  })
})

test("groupByState puts idea in ideas and parked, dropped, shipped in closed with accurate counts", () => {
  const sections = groupByState(ALL_STATES)
  const ids = Object.fromEntries(sections.map((s) => [s.key, s.items.map((i) => i.id).sort()]))
  assert.deepEqual(ids.ideas, ["r/i1"])
  assert.deepEqual(ids.closed, ["r/k1", "r/x1", "r/z1"])
  assert.deepEqual(ids.building, ["r/b1"])
  const total = sections.reduce((n, s) => n + s.items.length, 0)
  assert.equal(total, ALL_STATES.length)
})

test("groupByState drops empty live sections but always keeps ideas and closed", () => {
  const sections = groupByState([item({ id: "r/p1", state: "planned" })])
  assert.deepEqual(
    sections.map((s) => [s.key, s.items.length]),
    [
      ["planned", 1],
      ["ideas", 0],
      ["closed", 0],
    ],
  )
  assert.deepEqual(
    groupByState([]).map((s) => s.key),
    ["ideas", "closed"],
  )
})

test("groupByState sorts within a section by last change, newest first, then id", () => {
  const sections = groupByState([
    item({ id: "r/old", state: "planned", lastChange: ago(5 * DAY) }),
    item({ id: "r/new", state: "planned", lastChange: ago(HOUR) }),
    item({ id: "r/tie-b", state: "planned", lastChange: ago(2 * DAY) }),
    item({ id: "r/tie-a", state: "planned", lastChange: ago(2 * DAY) }),
  ])
  assert.deepEqual(
    sections[0].items.map((i) => i.id),
    ["r/new", "r/tie-a", "r/tie-b", "r/old"],
  )
})

test("relativeAge renders compact ages", () => {
  const cases: Array<[number, string]> = [
    [30 * 1000, "now"],
    [5 * 60 * 1000, "5m"],
    [5 * HOUR, "5h"],
    [2 * DAY, "2d"],
    [13 * DAY, "13d"],
    [21 * DAY, "3w"],
    [400 * DAY, "1y"],
    [-5 * HOUR, "now"],
  ]
  for (const [delta, expected] of cases) {
    assert.equal(relativeAge(ago(delta), NOW), expected, `delta ${delta}`)
  }
  assert.equal(relativeAge("not a date", NOW), "-")
})

test("renderBody shows state sections as details with counts, open only for live states", () => {
  const html = renderBody(
    [
      ...ALL_STATES,
      item({ id: "r/b2", state: "building" }),
      item({ id: "r/b3", state: "building" }),
    ],
    null,
    NOW,
  )
  const order = ["building", "built", "planned", "specced", "ideas", "closed"].map((key) =>
    html.indexOf(`data-key="section:${key}"`),
  )
  assert.ok(order.every((at) => at !== -1), "every section is rendered")
  assert.deepEqual([...order].sort((a, b) => a - b), order, "sections follow pipeline order")

  for (const key of ["building", "built", "planned", "specced"]) {
    assert.match(section(html, key), /^<details class="state-section" data-key="section:[a-z]+" open>/)
  }
  for (const key of ["ideas", "closed"]) {
    assert.match(section(html, key), /^<details class="state-section" data-key="section:[a-z]+">/)
  }
  assert.ok(section(html, "building").includes("Building (3)"))
  assert.ok(section(html, "closed").includes("Closed (3)"))
  assert.ok(section(html, "ideas").includes("Ideas (1)"))
  assert.ok(section(html, "closed").includes('data-id="r/k1"'))
  assert.ok(!section(html, "building").includes('data-id="r/k1"'))
  assert.ok(!html.includes("group-plane") && !html.includes("data-parent="), "no plane/parent nesting")
})

test("renderBody keeps the cleanup section first and says when there are no items", () => {
  const html = renderBody([], null, NOW)
  assert.ok(html.indexOf('id="cleanup"') < html.indexOf('data-key="section:ideas"'))
  assert.ok(html.includes("No work items."))
  assert.ok(html.includes("Ideas (0)") && html.includes("Closed (0)"))
})

test("a row shows title, repo, plane, ticket, slices, flag pills and age on one line", () => {
  const html = renderBody(
    [
      item({
        id: "demo-repo/row-one",
        repo: "demo-repo",
        plane: "company",
        title: "Row One Title",
        ticket: "DEMO-42",
        proposal: "proposed",
        state: "building",
        slices: { done: 2, total: 5 },
        lastChange: ago(2 * DAY),
        flags: ["stale", "closable"],
      }),
    ],
    null,
    NOW,
  )
  const row = article(html, "demo-repo/row-one")
  assert.match(
    row,
    /^<article class="item" data-id="demo-repo\/row-one" data-proposal="proposed" data-state="building" data-plane="company" data-repo="demo-repo" data-search="row one title demo-repo demo-42">/,
  )
  assert.ok(row.includes('<span class="title"'), "title")
  assert.ok(row.includes("Row One Title"))
  assert.ok(row.includes('<span class="tag repo">demo-repo</span>'), "repo tag")
  assert.ok(row.includes('<span class="tag plane">company</span>'), "plane tag")
  assert.ok(row.includes('<span class="ticket">DEMO-42</span>'), "ticket")
  assert.ok(row.includes(">2/5<"), "slices n/m")
  assert.ok(row.includes('<span class="pill flag-stale">stale</span>'), "stale pill")
  assert.ok(row.includes('<span class="pill flag-closable">closable</span>'), "closable pill")
  assert.match(row, /<time class="age" datetime="[^"]+"[^>]*>2d<\/time>/)
})

test("parent, proposal and files sit behind a per-row disclosure", () => {
  const html = renderBody(
    [
      item({
        id: "demo-repo/row-two",
        parent: "EPIC-77",
        proposal: "ticketed",
        files: ["decisions.md", "board.md"],
      }),
    ],
    null,
    NOW,
  )
  const row = article(html, "demo-repo/row-two")
  const at = row.indexOf('<details class="row-details" data-key="row:demo-repo/row-two">')
  assert.ok(at !== -1, "row disclosure with data-key")
  const line = row.slice(0, at)
  const details = row.slice(at)
  for (const hidden of ["EPIC-77", "ticketed", "decisions.md", "board.md"]) {
    assert.ok(!line.includes(`>${hidden}<`), `${hidden} must not be on the row line`)
    assert.ok(details.includes(hidden), `${hidden} in the disclosure`)
  }
  assert.ok(details.includes("<summary"), "disclosure has a summary")
})

test("live rows get Close/Park/Drop and no Reopen; closed rows get Reopen only", () => {
  const html = renderBody(ALL_STATES, null, NOW)
  for (const id of ["r/i1", "r/s1", "r/p1", "r/b1", "r/d1"]) {
    const row = article(html, id)
    for (const outcome of ["shipped", "parked", "dropped"]) {
      assert.ok(
        row.includes(
          `<button type="button" data-action="close" data-outcome="${outcome}" data-id="${id}">`,
        ),
        `${id} has ${outcome}`,
      )
    }
    assert.ok(!row.includes('data-action="reopen"'), `${id} has no Reopen`)
  }
  for (const id of ["r/k1", "r/x1", "r/z1"]) {
    const row = article(html, id)
    assert.ok(
      row.includes(`<button type="button" data-action="reopen" data-id="${id}">Reopen</button>`),
      `${id} has Reopen`,
    )
    assert.ok(!row.includes('data-action="close"'), `${id} has no close actions`)
  }
})

test("every dynamic row value is escaped", () => {
  const evil = `<b>"x" & 'y'</b>`
  const html = renderBody(
    [
      item({
        id: `r/${evil}`,
        repo: evil,
        plane: evil,
        title: evil,
        ticket: evil,
        parent: evil,
        proposal: evil,
        files: [evil],
        flags: ["stale"],
      }),
    ],
    null,
    NOW,
  )
  assert.ok(!html.includes("<b>"), "raw markup leaked")
  assert.ok(html.includes("&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;"))
})

test("page CSS hides row actions until hover or focus, shows them on touch, and uses tokens only", () => {
  const page = readFileSync(fileURLToPath(new URL("../page.html", import.meta.url)), "utf8")
  const css = page.slice(page.indexOf("<style>"), page.indexOf("</style>"))
  assert.match(css, /\.item:hover \.actions/)
  assert.match(css, /\.item:focus-within \.actions/)
  assert.match(css, /@media \(hover: none\)/)
  assert.match(css, /\.state-section/)
  assert.match(css, /\.row-details/)
  assert.match(css, /text-overflow: ellipsis/)
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), "no raw hex colours in page CSS")
})

test("closed_rows_show_their_state_as_a_visible_tag_and_live_rows_do_not", () => {
  const html = renderBody(ALL_STATES, null, NOW)
  for (const [id, state] of [["r/k1", "parked"], ["r/x1", "dropped"], ["r/z1", "shipped"]]) {
    assert.ok(article(html, id).includes(`<span class="tag state">${state}</span>`), `${id} shows ${state}`)
  }
  for (const id of ["r/i1", "r/s1", "r/p1", "r/b1", "r/d1"]) {
    assert.ok(!article(html, id).includes('class="tag state"'), `${id} has no state tag`)
  }
})
