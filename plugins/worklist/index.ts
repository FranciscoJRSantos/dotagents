import { Plugin } from "@opencode/plugin"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { addTask, cleanCompleted, load, renderList, updateTask } from "./store.ts"

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "_") || "project"

export default Plugin.define({
  id: "local.worklist",
  async setup(ctx) {
    // One list per project location, shared by every session and worktree of it.
    const projectDir = ctx.location.project.canonical || ctx.location.directory
    const listID = basename(projectDir)
    const root = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode", "worklist")
    const file = join(root, `${safeName(listID)}.json`)

    await ctx.tool.transform((editor) => {
      editor.add({
        name: "worklist_list",
        description:
          "Read the current project's shared worklist: open tasks and tasks completed in this session, with their ids.",
        input: schema({}),
        execute: async (_input: any, context: any) => ({
          content: renderList(load(file), listID, context?.sessionID),
        }),
      })

      editor.add({
        name: "worklist_add",
        description:
          "Add an open task to the current project's shared worklist. Use when the user asks to hold an idea, a manual test, or another task for later.",
        input: schema({ task: { type: "string", description: "Short task text" } }, ["task"]),
        execute: async (input: any) => {
          if (typeof input.task !== "string" || !input.task.trim()) return { content: "Task text is required." }
          const task = addTask(file, input.task)
          return { content: `Added ${task.id} to list ${listID}: ${task.subject}` }
        },
      })

      editor.add({
        name: "worklist_update",
        description:
          "Update a task in the current project's worklist by numeric id: mark it completed when the user says it is done, reopen it, or delete it.",
        input: schema(
          {
            id: { type: "integer", minimum: 1 },
            status: { type: "string", enum: ["pending", "in_progress", "completed", "deleted"] },
            task: { type: "string", description: "Optional replacement task text" },
          },
          ["id"],
        ),
        execute: async (input: any, context: any) => {
          const task = updateTask(file, input.id, { status: input.status, subject: input.task }, context?.sessionID)
          if (!task) return { content: `No task ${input.id} in list ${listID}.` }
          return { content: `Updated ${task.id} in list ${listID}: [${task.status}] ${task.subject}` }
        },
      })

      editor.add({
        name: "worklist_clean",
        description:
          "Delete completed and deleted tasks from the current project's worklist. Use only when the user says to clean the list.",
        input: schema({}),
        execute: async () => ({
          content: `Removed ${cleanCompleted(file)} task(s) from list ${listID}.`,
        }),
      })
    })
  },
})
