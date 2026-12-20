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
  const ends = ['<details class="state-section"', '<details class="cleanup"']
    .map((marker) => html.indexOf(marker, start))
    .filter((at) => at !== -1)
  return html.slice(open, ends.length === 0 ? html.length : Math.min(...ends))
}

function cleanupSection(html: string): string {
  const start = html.indexOf('<details class="cleanup"')
  assert.ok(start !== -1, "missing cleanup section")
  return html.slice(start)
}

function nested(cleanup: string, key: string): string {
  const start = cleanup.indexOf(`data-key="section:${key}"`)
  assert.ok(start !== -1, `missing ${key}`)
  const open = cleanup.lastIndexOf("<details", start)
  return cleanup.slice(open, cleanup.indexOf("</details>", start))
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function li(list: string, id: string): string {
  const at = list.indexOf(`<code>${id}</code>`)
  assert.ok(at !== -1, `missing row ${id}`)
  return list.slice(list.lastIndexOf("<li", at), list.indexOf("</li>", at))
}

const REPORT = {
  file: "cleanup-2026-12-15.json",
  date: "2026-12-15",
  archived: ["demo-repo/gone-one", "demo-repo/gone-two"],
  suggested: ["demo-repo/both", "demo-repo/orphan"],
}

const FLAGGED = [
  item({ id: "demo-repo/both", title: "Both Title", state: "built", flags: ["closable", "stale"] }),
  item({ id: "demo-repo/closable", title: "Closable Title", state: "built", flags: ["closable"] }),
  item({ id: "demo-repo/stale", title: "Stale Title", state: "idea", flags: ["stale"] }),
  item({ id: "demo-repo/plain", title: "Plain Title", state: "building" }),
]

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
  assert.ok(section(html, "building").includes('<summary data-label="Building">Building (3)</summary>'), "label hook for the client recount")
  assert.ok(section(html, "closed").includes('data-id="r/k1"'))
  assert.ok(!section(html, "building").includes('data-id="r/k1"'))
  assert.ok(!html.includes("group-plane") && !html.includes("data-parent="), "no plane/parent nesting")
})

test("renderBody puts the cleanup section last and says when there are no items", () => {
  const html = renderBody([], null, NOW)
  assert.ok(html.indexOf('id="cleanup"') > html.indexOf('data-key="section:closed"'))
  assert.ok(html.includes("No work items."))
  assert.ok(html.includes("Ideas (0)") && html.includes("Closed (0)"))
})

test("cleanup_is_one_collapsed_details_after_the_state_sections", () => {
  const html = renderBody(FLAGGED, REPORT, NOW)
  assert.equal(countOf(html, 'id="cleanup"'), 1)
  const open = html.slice(html.indexOf('<details class="cleanup"'), html.indexOf(">", html.indexOf('<details class="cleanup"')) + 1)
  assert.equal(open, '<details class="cleanup" id="cleanup" data-key="section:cleanup">', "collapsed by default")
  for (const key of ["building", "built", "ideas", "closed"]) {
    assert.ok(html.indexOf('id="cleanup"') > html.indexOf(`data-key="section:${key}"`), `cleanup after ${key}`)
  }
  assert.ok(!html.includes("Cleanup this week") && !html.includes("Closable now") && !html.includes("Stale — consider"))
})

test("cleanup_badge_counts_the_deduplicated_union_and_no_id_appears_twice", () => {
  const cleanup = cleanupSection(renderBody(FLAGGED, REPORT, NOW))
  const summary = cleanup.slice(cleanup.indexOf("<summary>"), cleanup.indexOf("</summary>"))
  assert.ok(summary.includes("Cleanup"))
  // union of report.suggested {both, orphan} and flagged {both, closable, stale}
  assert.match(summary, /<span class="badge">4 to review<\/span>/)
  const suggested = nested(cleanup, "cleanup-suggested")
  assert.ok(suggested.includes("Suggested (4)"))
  for (const id of ["demo-repo/both", "demo-repo/orphan", "demo-repo/closable", "demo-repo/stale"]) {
    assert.equal(countOf(cleanup, `<code>${id}</code>`), 1, `${id} once`)
  }
  assert.ok(!cleanup.includes("demo-repo/plain"))
  assert.ok(nested(cleanup, "cleanup-archived").includes("Archived (2)"))
})

test("cleanup_suggestion_rows_carry_title_and_closable_stale_pills", () => {
  const suggested = nested(cleanupSection(renderBody(FLAGGED, REPORT, NOW)), "cleanup-suggested")
  const both = li(suggested, "demo-repo/both")
  assert.ok(both.includes("Both Title"))
  assert.ok(both.includes('class="pill flag-closable"') && both.includes('class="pill flag-stale"'))
  const closable = li(suggested, "demo-repo/closable")
  assert.ok(closable.includes("Closable Title") && closable.includes("flag-closable") && !closable.includes("flag-stale"))
  const stale = li(suggested, "demo-repo/stale")
  assert.ok(stale.includes("Stale Title") && stale.includes("flag-stale") && !stale.includes("flag-closable"))
  assert.ok(!li(suggested, "demo-repo/orphan").includes("pill"), "report id with no item has no pills")
})

test("cleanup_suggested_is_open_and_archived_is_collapsed_with_the_existing_actions", () => {
  const cleanup = cleanupSection(renderBody(FLAGGED, REPORT, NOW))
  assert.ok(cleanup.includes('<details class="cleanup-group" data-key="section:cleanup-suggested" open>'))
  assert.ok(cleanup.includes('<details class="cleanup-group" data-key="section:cleanup-archived">'))
  const suggested = nested(cleanup, "cleanup-suggested")
  for (const id of ["demo-repo/both", "demo-repo/orphan", "demo-repo/closable", "demo-repo/stale"]) {
    for (const outcome of ["shipped", "parked", "dropped"]) {
      assert.ok(li(suggested, id).includes(`data-action="close" data-outcome="${outcome}" data-id="${id}"`), `${id} ${outcome}`)
    }
    assert.ok(!li(suggested, id).includes('data-action="reopen"'))
  }
  const archived = nested(cleanup, "cleanup-archived")
  for (const id of REPORT.archived) {
    assert.ok(li(archived, id).includes(`data-action="reopen" data-id="${id}"`))
    assert.ok(!li(archived, id).includes('data-action="close"'))
  }
  assert.ok(cleanup.includes("Last cleanup report <code>cleanup-2026-12-15.json</code>: archived 2, suggested 2"))
})

test("cleanup_without_a_report_lists_flagged_items_only_and_says_nothing_to_review_when_empty", () => {
  const cleanup = cleanupSection(renderBody(FLAGGED, null, NOW))
  assert.ok(!cleanup.includes("Last cleanup report"))
  assert.ok(!cleanup.includes("section:cleanup-archived"))
  assert.match(cleanup, /<span class="badge">3 to review<\/span>/)
  assert.ok(nested(cleanup, "cleanup-suggested").includes("Suggested (3)"))
  assert.ok(!cleanup.includes("demo-repo/orphan"))

  const empty = cleanupSection(renderBody([item({ id: "demo-repo/plain" })], null, NOW))
  assert.match(empty, /<summary>Cleanup <span class="badge">nothing to review<\/span><\/summary>/)
})

test("cleanup_skips_report_suggestions_whose_item_is_already_closed", () => {
  const html = renderBody(
    [
      item({ id: "demo-repo/shipped", state: "shipped" }),
      item({ id: "demo-repo/parked", state: "parked" }),
      item({ id: "demo-repo/dropped", state: "dropped" }),
      item({ id: "demo-repo/live", state: "building" }),
    ],
    {
      file: "cleanup-2026-12-15.json",
      date: "",
      archived: [],
      suggested: ["demo-repo/shipped", "demo-repo/parked", "demo-repo/dropped", "demo-repo/live", "demo-repo/orphan"],
    },
    NOW,
  )
  const cleanup = cleanupSection(html)
  const suggested = nested(cleanup, "cleanup-suggested")
  for (const id of ["demo-repo/shipped", "demo-repo/parked", "demo-repo/dropped"]) {
    assert.ok(!suggested.includes(`<code>${id}</code>`), `${id} is closed and not suggested`)
  }
  assert.ok(li(suggested, "demo-repo/live").includes('data-action="close"'))
  assert.ok(li(suggested, "demo-repo/orphan").includes('data-action="close"'), "id with no scanned item stays")
  assert.ok(suggested.includes("Suggested (2)"))
  assert.match(cleanup, /<span class="badge">2 to review<\/span>/)
})

test("cleanup_escapes_report_ids_and_titles", () => {
  const html = renderBody(
    [item({ id: "demo-repo/<x>", title: "<b>T</b>", flags: ["stale"] })],
    { file: "cleanup-<f>.json", date: "", archived: ["demo-repo/<a>"], suggested: ["demo-repo/<s>"] },
    NOW,
  )
  const cleanup = cleanupSection(html)
  assert.ok(!/<(x|a|s|f|b)>/.test(cleanup), "raw markup leaked")
  assert.ok(cleanup.includes("demo-repo/&lt;a&gt;") && cleanup.includes("demo-repo/&lt;s&gt;"))
  assert.ok(cleanup.includes("&lt;b&gt;T&lt;/b&gt;") && cleanup.includes("cleanup-&lt;f&gt;.json"))
})

test("page_header_links_to_the_cleanup_section_and_opens_it", () => {
  const page = readFileSync(fileURLToPath(new URL("../page.html", import.meta.url)), "utf8")
  const header = page.slice(page.indexOf("<header>"), page.indexOf("</header>"))
  assert.ok(header.includes('<a href="#cleanup" id="cleanup-link">Cleanup</a>'))
  const script = page.slice(page.indexOf("<script"), page.indexOf("</script>"))
  assert.match(script, /cleanup-link/)
  assert.match(script, /location\.hash === "#cleanup"/)
  const css = page.slice(page.indexOf("<style>"), page.indexOf("</style>"))
  assert.match(css, /\.badge/)
  assert.match(css, /\.cleanup .actions/)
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

test("archived_lists_only_ids_whose_item_is_closed_or_missing", () => {
  const cleanup = cleanupSection(
    renderBody(
      [
        item({ id: "demo-repo/reopened", state: "building" }),
        item({ id: "demo-repo/still-parked", state: "parked" }),
      ],
      { ...REPORT, archived: ["demo-repo/reopened", "demo-repo/still-parked", "demo-repo/vanished"] },
      NOW,
    ),
  )
  const archived = nested(cleanup, "cleanup-archived")
  assert.ok(archived.includes("Archived (2)"))
  assert.ok(!archived.includes("demo-repo/reopened"), "a live item is no longer archived")
  for (const id of ["demo-repo/still-parked", "demo-repo/vanished"]) {
    assert.ok(li(archived, id).includes(`data-action="reopen" data-id="${id}"`), id)
  }
})
