import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse, serialize } from "../frontmatter.ts"

const FM = fileURLToPath(new URL("../../bin/fm", import.meta.url))

test("parse reads flat key: scalar fields and leaves the body untouched", () => {
  const text = "---\ntitle: Plan: thing\nticket: PROJ-1\nempty:\n---\n\n# Body\n"
  const { fields, body } = parse(text)
  assert.deepEqual(fields, [
    ["title", "Plan: thing"],
    ["ticket", "PROJ-1"],
    ["empty", ""],
  ])
  assert.equal(body, "\n# Body\n")
})

test("parse unquotes double and single quoted values like bin/fm", () => {
  const text = "---\na: \"say \\\"hi\\\" \\\\ ok\"\nb: 'single 'quoted''\n---\n"
  const { fields } = parse(text)
  assert.deepEqual(fields, [
    ["a", 'say "hi" \\ ok'],
    ["b", "single 'quoted'"],
  ])
})

test("parse returns no frontmatter for plain text", () => {
  const text = "# Title\n\ntitle: not frontmatter\n"
  assert.deepEqual(parse(text), { fields: [], body: text })
})

test("parse rejects an unclosed frontmatter block", () => {
  assert.throws(() => parse("---\ntitle: oops\nbody"), /unclosed frontmatter/)
})

test("parse skips malformed lines and invalid keys like bin/fm", () => {
  const text = "---\nnot a pair\nbad key: value\nok_key: v\n---\nbody"
  assert.deepEqual(parse(text).fields, [["ok_key", "v"]])
})

test("serialize writes only non-empty fields and quotes when bin/fm does", () => {
  const out = serialize(
    [
      ["title", 'He said "hi": ok'],
      ["empty", ""],
      ["lead", "-start"],
      ["ticket", "PROJ-1"],
    ],
    "\nbody\n",
  )
  assert.equal(
    out,
    '---\ntitle: "He said \\"hi\\": ok"\nlead: "-start"\nticket: PROJ-1\n---\n\nbody\n',
  )
})

test("serialize without fields returns the body alone", () => {
  assert.equal(serialize([["ticket", ""]], "body\n"), "body\n")
})

test("round trips what bin/fm writes and reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "fm-"))
  const file = join(dir, "note.md")
  writeFileSync(file, "# Note\n")
  execFileSync("python3", [FM, "set", file, "title", "Plan: A: B"])
  execFileSync("python3", [FM, "set", file, "ticket", "PROJ-9"])
  const text = execFileSync("cat", [file], { encoding: "utf8" })
  const { fields, body } = parse(text)
  assert.deepEqual(fields, [
    ["title", "Plan: A: B"],
    ["ticket", "PROJ-9"],
  ])
  assert.equal(body, "# Note\n")

  const other = join(dir, "other.md")
  writeFileSync(other, serialize(fields, body))
  assert.equal(execFileSync("python3", [FM, "get", other, "title"], { encoding: "utf8" }), "Plan: A: B\n")
  assert.equal(execFileSync("python3", [FM, "get", other, "ticket"], { encoding: "utf8" }), "PROJ-9\n")
})
