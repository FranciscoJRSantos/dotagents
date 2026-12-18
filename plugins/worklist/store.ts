import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

export type Status = "pending" | "in_progress" | "completed" | "deleted"

export type Task = {
  id: number
  subject: string
  status: Status
  createdAt: number
  completedAt?: number
  completedSession?: string
}

export type ListData = { nextId: number; tasks: Task[] }

export const emptyList = (): ListData => ({ nextId: 1, tasks: [] })

export function load(file: string): ListData {
  let raw: Partial<ListData>
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as Partial<ListData>
  } catch {
    return emptyList()
  }
  if (!raw || !Array.isArray(raw.tasks)) return emptyList()
  const max = raw.tasks.reduce((m, t) => (typeof t?.id === "number" ? Math.max(m, t.id) : m), 0)
  return { nextId: Math.max(Number(raw.nextId) || 1, max + 1), tasks: raw.tasks }
}

export function save(file: string, data: ListData): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n")
  renameSync(tmp, file)
}

export function addTask(file: string, subject: string): Task {
  const data = load(file)
  const task: Task = {
    id: data.nextId,
    subject: subject.trim(),
    status: "pending",
    createdAt: Date.now(),
  }
  data.tasks.push(task)
  data.nextId += 1
  save(file, data)
  return task
}

export function updateTask(
  file: string,
  id: number,
  patch: { status?: Status; subject?: string },
  sessionID?: string,
): Task | undefined {
  const data = load(file)
  const task = data.tasks.find((t) => t.id === Number(id))
  if (!task) return undefined
  if (patch.subject?.trim()) task.subject = patch.subject.trim()
  if (patch.status) {
    task.status = patch.status
    if (patch.status === "completed") {
      task.completedAt = Date.now()
      task.completedSession = sessionID
    } else if (patch.status === "pending" || patch.status === "in_progress") {
      delete task.completedAt
      delete task.completedSession
    }
  }
  save(file, data)
  return task
}

export function cleanCompleted(file: string): number {
  const data = load(file)
  const before = data.tasks.length
  data.tasks = data.tasks.filter((t) => t.status !== "completed" && t.status !== "deleted")
  save(file, data)
  return before - data.tasks.length
}

function visible(data: ListData, sessionID?: string) {
  const open = data.tasks.filter((t) => t.status === "pending" || t.status === "in_progress")
  const done = data.tasks.filter((t) => t.status === "completed")
  const doneThisSession = done.filter((t) => sessionID !== undefined && t.completedSession === sessionID)
  return { open, doneThisSession, hiddenDone: done.length - doneThisSession.length }
}

export function renderList(data: ListData, listID: string, sessionID?: string): string {
  const { open, doneThisSession, hiddenDone } = visible(data, sessionID)
  const lines = [`List: ${listID}`]
  const shown = [...open, ...doneThisSession].sort((a, b) => a.id - b.id)
  if (shown.length === 0) {
    lines.push("(empty)")
  } else {
    for (const t of shown) {
      lines.push(`- [${t.status === "completed" ? "x" : " "}] ${t.id}. ${t.subject}`)
    }
  }
  if (hiddenDone > 0) {
    lines.push(`${hiddenDone} older completed task${hiddenDone === 1 ? "" : "s"} hidden`)
  }
  return lines.join("\n")
}
