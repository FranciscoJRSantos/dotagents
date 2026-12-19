export type Field = [string, string]
export type Parsed = { fields: Field[]; body: string }

const KEY_RE = /^[A-Za-z0-9_-]+$/
const LEADING_QUOTE = "-?[]{}&*!|>%@`"

function splitLinesKeepEnds(text: string): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      out.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

function stripEol(line: string): string {
  return line.replace(/[\r\n]+$/, "")
}

export function unquote(value: string): string {
  if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') {
    return value
      .slice(1, -1)
      .split('\\"')
      .join('"')
      .split("\\\\")
      .join("\\")
  }
  if (value.length >= 2 && value[0] === "'" && value[value.length - 1] === "'") {
    return value.slice(1, -1)
  }
  return value
}

export function formatValue(value: string): string {
  const needsQuote =
    value !== value.trim() ||
    /[:#"']/.test(value) ||
    LEADING_QUOTE.includes(value[0])
  if (needsQuote) {
    const escaped = value.split("\\").join("\\\\").split('"').join('\\"')
    return `"${escaped}"`
  }
  return value
}

/** Parse the flat `key: scalar` frontmatter subset that bin/fm writes. */
export function parse(text: string): Parsed {
  const lines = splitLinesKeepEnds(text)
  if (lines.length === 0 || stripEol(lines[0]) !== "---") {
    return { fields: [], body: text }
  }
  for (let i = 1; i < lines.length; i++) {
    if (stripEol(lines[i]) !== "---") continue
    const fields: Field[] = []
    for (const raw of lines.slice(1, i)) {
      const line = stripEol(raw)
      const at = line.indexOf(":")
      if (at === -1) continue
      const key = line.slice(0, at).trim()
      if (!KEY_RE.test(key)) continue
      fields.push([key, unquote(line.slice(at + 1).trim())])
    }
    return { fields, body: lines.slice(i + 1).join("") }
  }
  throw new Error("unclosed frontmatter")
}

export function serialize(fields: Field[], body: string): string {
  const kept = fields.filter(([, value]) => value !== "")
  if (kept.length === 0) return body
  const header = kept.map(([key, value]) => `${key}: ${formatValue(value)}\n`).join("")
  return `---\n${header}---\n${body}`
}

export function getField(fields: Field[], key: string): string {
  for (const [k, v] of fields) {
    if (k === key) return v
  }
  return ""
}
