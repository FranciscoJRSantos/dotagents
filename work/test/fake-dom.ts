// Just enough DOM to run work/page.html's script in node:vm against the
// server's own markup: a tolerant parser for well-formed HTML, compound
// selectors without combinators, and events that walk the ancestor chain.
// Toggle events are queued, like the browser's async details toggle task, and
// dispatched by flushToggles().

const VOID = new Set(["input", "meta", "br", "hr", "img", "link"])

function decode(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
}

type Listener = { fn: (ev: FakeEvent) => unknown; capture: boolean }

export type FakeEvent = {
  type: string
  bubbles: boolean
  target: FakeElement | null
  key?: string
  data?: string
  defaultPrevented: boolean
  preventDefault(): void
}

export function event(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
  return {
    type,
    bubbles: type !== "toggle",
    target: null,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    ...init,
  }
}

class TextNode {
  text: string
  parent: FakeElement | null = null
  constructor(text: string) {
    this.text = text
  }
  get textContent(): string {
    return this.text
  }
}

type Node = FakeElement | TextNode

type Compound = { tag: string | null; id: string | null; classes: string[]; attrs: [string, string | null][] }

function parseSelector(selector: string): Compound {
  const out: Compound = { tag: null, id: null, classes: [], attrs: [] }
  const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/gy
  let m: RegExpExecArray | null
  let at = 0
  while (at < selector.length && (m = re.exec(selector))) {
    if (m[1]) out.tag = m[1].toLowerCase()
    else if (m[2]) out.id = m[2]
    else if (m[3]) out.classes.push(m[3])
    else out.attrs.push([m[4], m[5] ?? null])
    at = re.lastIndex
  }
  if (at !== selector.length) throw new Error(`fake-dom: unsupported selector ${selector}`)
  return out
}

export class FakeElement {
  tagName: string
  attributes = new Map<string, string>()
  children: Node[] = []
  parent: FakeElement | null = null
  listeners = new Map<string, Listener[]>()
  value = ""
  checked = false
  doc: FakeDocument

  constructor(doc: FakeDocument, tag: string) {
    this.doc = doc
    this.tagName = tag.toUpperCase()
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? (this.attributes.get(name) as string) : null
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  get id(): string {
    return this.getAttribute("id") ?? ""
  }

  get content(): string {
    return this.getAttribute("content") ?? ""
  }

  get dataset(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [name, value] of this.attributes) {
      if (name.startsWith("data-")) out[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value
    }
    return out
  }

  get hidden(): boolean {
    return this.hasAttribute("hidden")
  }
  set hidden(on: boolean) {
    if (on) this.setAttribute("hidden", "")
    else this.removeAttribute("hidden")
  }

  get open(): boolean {
    return this.hasAttribute("open")
  }
  set open(on: boolean) {
    if (on === this.open) return
    if (on) this.setAttribute("open", "")
    else this.removeAttribute("open")
    this.doc.queueToggle(this)
  }

  get classList() {
    const read = () => (this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)
    return {
      contains: (name: string) => read().includes(name),
      toggle: (name: string, force?: boolean) => {
        const has = read().includes(name)
        const want = force === undefined ? !has : force
        const next = read().filter((c) => c !== name)
        if (want) next.push(name)
        this.setAttribute("class", next.join(" "))
        return want
      },
    }
  }

  get textContent(): string {
    return this.children.map((child) => child.textContent).join("")
  }
  set textContent(text: string) {
    this.children = []
    this.appendChild(new TextNode(String(text)))
  }

  set innerHTML(html: string) {
    this.children = []
    for (const node of parseFragment(this.doc, html)) this.appendChild(node)
  }

  appendChild<T extends Node>(node: T): T {
    node.parent = this
    this.children.push(node)
    return node
  }

  replaceChildren(...nodes: Node[]): void {
    this.children = []
    for (const node of nodes) this.appendChild(node)
  }

  matches(selector: string): boolean {
    const c = parseSelector(selector)
    if (c.tag && this.tagName.toLowerCase() !== c.tag) return false
    if (c.id && this.id !== c.id) return false
    if (!c.classes.every((name) => this.classList.contains(name))) return false
    return c.attrs.every(([name, value]) =>
      value === null ? this.hasAttribute(name) : this.getAttribute(name) === value,
    )
  }

  *descendants(): Generator<FakeElement> {
    for (const child of this.children) {
      if (child instanceof FakeElement) {
        yield child
        yield* child.descendants()
      }
    }
  }

  querySelectorAll(selector: string): FakeElement[] {
    return [...this.descendants()].filter((el) => el.matches(selector))
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  closest(selector: string): FakeElement | null {
    let el: FakeElement | null = this
    while (el) {
      if (el.matches(selector)) return el
      el = el.parent
    }
    return null
  }

  addEventListener(type: string, fn: Listener["fn"], capture: boolean | { capture?: boolean } = false): void {
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture: typeof capture === "boolean" ? capture : Boolean(capture?.capture) })
    this.listeners.set(type, list)
  }

  dispatchEvent(ev: FakeEvent): unknown[] {
    ev.target = this
    const results: unknown[] = []
    let el: FakeElement | null = this
    while (el) {
      for (const l of el.listeners.get(ev.type) ?? []) {
        if (el === this || ev.bubbles || l.capture) results.push(l.fn(ev))
      }
      el = el.parent
    }
    return results
  }

  scrollIntoView(): void {}
}

export class FakeDocument {
  root: FakeElement
  pendingToggles: FakeElement[] = []

  constructor(html: string) {
    this.root = new FakeElement(this, "#document")
    const stripped = html
      .replace(/<!doctype[^>]*>/i, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, "")
    for (const node of parseFragment(this, stripped)) this.root.appendChild(node)
    this.pendingToggles = []
  }

  queueToggle(el: FakeElement): void {
    if (!this.pendingToggles.includes(el)) this.pendingToggles.push(el)
  }

  flushToggles(): void {
    const queued = this.pendingToggles
    this.pendingToggles = []
    for (const el of queued) el.dispatchEvent(event("toggle"))
  }

  getElementById(id: string): FakeElement | null {
    return this.root.querySelectorAll(`#${id}`)[0] ?? null
  }
  querySelector(selector: string): FakeElement | null {
    return this.root.querySelector(selector)
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.root.querySelectorAll(selector)
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag)
  }
}

function parseFragment(doc: FakeDocument, html: string): Node[] {
  const top = new FakeElement(doc, "#fragment")
  const stack: FakeElement[] = [top]
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const current = stack[stack.length - 1]
    if (m[4] !== undefined) {
      if (m[4].trim() !== "") current.appendChild(new TextNode(decode(m[4])))
      continue
    }
    const tag = m[2].toLowerCase()
    if (m[1]) {
      const at = stack.map((el) => el.tagName).lastIndexOf(tag.toUpperCase())
      if (at > 0) stack.length = at
      continue
    }
    const el = new FakeElement(doc, tag)
    for (const a of m[3].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      el.attributes.set(a[1], a[2] === undefined ? "" : decode(a[2]))
    }
    current.appendChild(el)
    if (!VOID.has(tag)) stack.push(el)
  }
  const nodes = top.children
  for (const node of nodes) node.parent = null
  return nodes
}
