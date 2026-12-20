import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const css = readFileSync(fileURLToPath(new URL("../tokens.css", import.meta.url)), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")

// The DS keeps these white in both modes.
const SAME_IN_DARK = new Set(["onPrimary", "onAccent", "onNeutral", "onSuccess", "onDanger"])

function block(selector: RegExp): string {
  const m = selector.exec(css)
  assert.ok(m, `missing block ${selector}`)
  return m[1]
}

function colors(body: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of body.matchAll(/--colors-([A-Za-z0-9]+):\s*([^;]+);/g)) out.set(m[1], m[2].trim())
  return out
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const light = colors(block(/^:root\s*\{([^}]*)\}/m))
const darkBody = block(/^:root\[data-rl-color-mode="dark"\]\s*\{([^}]*)\}/m)
const systemBody = block(/:root\[data-rl-color-mode="system"\]\s*\{([^}]*)\}/)
const dark = colors(darkBody)

test("dark mode overrides every colour token except the on colours", () => {
  const missing = [...light.keys()].filter((name) => !SAME_IN_DARK.has(name) && !dark.has(name))
  assert.deepEqual(missing, [])
  assert.notEqual(dark.get("danger"), light.get("danger"))
})

test("dark anchors stay readable on the dark surface", () => {
  const surface = dark.get("white")!
  assert.ok(contrast(dark.get("danger")!, surface) >= 4.5, "danger text needs 4.5:1")
  assert.ok(contrast(dark.get("primary")!, surface) >= 3, "primary outline/accent needs 3:1")
})

test("the dark and system dark blocks are identical", () => {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim()
  assert.equal(norm(systemBody), norm(darkBody))
})
