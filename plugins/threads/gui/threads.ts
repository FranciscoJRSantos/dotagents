// bin/thread applies the same naming rule; tests/test_thread.py checks that they agree.
export type Item = { id: string; title: string; updated: number }
export type Thread = { name: string | null; items: Item[] }

export function threadOf(title: string): string | null {
  const key = title.match(/\b[A-Za-z]{2,}-\d{3,}\b/)
  if (key) return key[0].toUpperCase()
  const at = title.indexOf(": ")
  return at < 0 ? null : title.slice(0, at).trim().toLowerCase() || null
}

/** Newest thread first; sessions without a thread come last. */
export function group(items: Item[]): Thread[] {
  const threads = new Map<string | null, Item[]>()
  for (const item of [...items].sort((a, b) => b.updated - a.updated)) {
    const name = threadOf(item.title)
    threads.set(name, [...(threads.get(name) ?? []), item])
  }
  const loose = threads.get(null)
  threads.delete(null)
  const out: Thread[] = [...threads].map(([name, list]) => ({ name, items: list }))
  if (loose) out.push({ name: null, items: loose })
  return out
}
