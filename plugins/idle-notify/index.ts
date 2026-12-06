import { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import { createHandler, sharedSeen, thresholdMinutes } from "./handler.ts"

// One set per server process, so the plugin instances in each location notify a run once.
const seen = sharedSeen()

function notifySend(summary: string, body: string) {
  const child = spawn("notify-send", ["--app-name=OpenCode", summary, body], { detached: true, stdio: "ignore" })
  child.on("error", () => {}) // notify-send missing: an unhandled error event would crash the server
  child.unref()
}

export default Plugin.define({
  id: "local.idle-notify",
  setup(ctx) {
    const minutes = thresholdMinutes(ctx.options?.thresholdMinutes)
    const handle = createHandler({
      thresholdMs: minutes * 60_000,
      directory: ctx.location.directory,
      getSession: async (sessionID) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          return await Promise.race([
            ctx.session.get({ sessionID } as any) as Promise<any>,
            new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), 5_000))),
          ])
        } finally {
          clearTimeout(timer)
        }
      },
      notify: notifySend,
      seen,
    })
    const controller = new AbortController()
    void (async () => {
      // Re-subscribe if the stream ends or fails while the plugin is loaded; only unload stops it.
      while (!controller.signal.aborted) {
        try {
          // Checked on OpenCode 2.4.1: a `types` filter yields no events at all, and the
          // documented session.status / session.idle never reach plugins. The handler
          // picks the session.execution.* events out of the full stream instead.
          for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
            try {
              await handle(event as any)
            } catch {
              // One bad event must not end the subscription.
            }
          }
        } catch (error) {
          if (controller.signal.aborted) return
          console.error("[idle-notify] event stream failed, re-subscribing:", error)
        }
        if (!controller.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 5_000))
      }
    })()
    return () => controller.abort()
  },
})
