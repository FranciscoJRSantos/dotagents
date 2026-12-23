import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { group, type Item, type Thread } from "./threads"

const OPEN = "local:/api/session?archived=false&parentID=null&limit=200"
const MAX_ACTIVE = 3

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Tabs = ctx.GetService("Tabs")
  const changed = ctx.CreateSignal()
  let threads: Thread[] = []
  let failed = false
  let pending = false

  async function load() {
    const res = await Server.RequestAsync("GET", OPEN)
    failed = !res.ok
    if (res.ok) {
      const items: Item[] = res.json.data.map((s: any) => ({ id: s.id, title: s.title, updated: s.time.updated }))
      threads = group(items)
    }
    changed.Fire()
  }

  // A running turn sends many session events a second.
  function refresh() {
    if (pending) return
    pending = true
    task.delay(1, () => {
      pending = false
      load()
    })
  }

  Server.OnEvent("session.", { server: "local" }).Connect(refresh)
  Server.Connected.Connect(refresh)
  Sessions.Changed.Connect(() => changed.Fire())
  Sessions.RoutedChanged.Connect(() => changed.Fire())
  task.spawn(load)

  function dot(id: string) {
    const status = Sessions.Get(id, "local")?.status
    if (status === "waiting-permission" || status === "waiting-question") return "status-warning"
    if (status === "error") return "status-danger"
    return status === "busy" ? "status-info" : "border-base"
  }

  ctx.AddSlot({
    id: "threads",
    at: "sidebar.section",
    render: (view) => {
      const routed = Sessions.Routed()?.id
      return view.Memo("threads", `${changed.Version()}:${routed}`, () => {
        if (failed) return ui.text("Threads: could not read the sessions", { size: 12, color: "text-weaker" })
        const named = threads.filter((t) => t.name).length
        return ui.col({ w: "full", gap: 8, px: 8, py: 8 }, [
          ui.text(`Threads (${named})`, {
            size: 12,
            weight: "medium",
            color: named > MAX_ACTIVE ? "status-warning" : "text-weak",
          }),
          ...threads.map((thread) =>
            ui.col({ key: `thread:${thread.name ?? ""}`, w: "full", gap: 1 }, [
              ui.text(thread.name ?? "No thread", { size: 12, color: "text-weaker" }),
              ...thread.items.map((item) =>
                ui.row(
                  {
                    key: item.id,
                    w: "full",
                    gap: 8,
                    px: 6,
                    py: 4,
                    radius: 6,
                    align: "center",
                    hover: "surface-hover",
                    selected: item.id === routed,
                    focusable: true,
                    onPress: view.Handler(() => {
                      Tabs.Open({ server: "local", sessionId: item.id })
                    }),
                  },
                  [
                    ui.box({ w: 6, h: 6, radius: 3, fill: dot(item.id) }),
                    ui.text(item.title, { size: 13, color: "text-base", truncate: true }),
                  ],
                ),
              ),
            ]),
          ),
        ])
      })
    },
  })
})
