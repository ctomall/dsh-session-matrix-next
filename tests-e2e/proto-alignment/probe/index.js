// Temporary verification probe: register one real workspace and a session in
// it so the Chromium run can open the DSH conversation "工作" view. This probe
// is only linked through the isolated profile by tests-e2e/proto-alignment.
import { writeFileSync } from 'node:fs'

export const name = 'smn-proto-probe'
export const inject = ['workspaceRegistry', 'sessionController']

const WORKDIR = process.env.SMN_PROTO_WORKDIR || ''
const SESSION_FILE = process.env.SMN_PROTO_SESSION_FILE || ''
const TITLE = '工作视图验证会话'

export async function apply(ctx) {
  const timer = setTimeout(() => {
    void (async () => {
      try {
        const workspace = await ctx.workspaceRegistry.create(WORKDIR)
        const created = await ctx.sessionController.create({ workspaceId: workspace.id })
        const sessionId = created.sessionId
        try {
          await ctx.sessionController.rename({ sessionId, title: TITLE })
        } catch {}
        let promptError = null
        try {
          await ctx.sessionController.prompt({
            sessionId,
            requestId: 'smn-proto-warm',
            content: [{ type: 'text', text: '工作视图预热' }],
            mode: 'queue',
          }, new AbortController().signal)
        } catch (error) {
          promptError = String(error?.stack ?? error)
        }
        writeFileSync(SESSION_FILE, JSON.stringify({ sessionId, workspaceId: workspace.id, workspaceTitle: workspace.title, title: TITLE, promptError }))
      } catch (error) {
        writeFileSync(SESSION_FILE, JSON.stringify({ error: String(error?.stack ?? error) }))
      }
    })()
  }, 1500)
  ctx.effect(() => () => clearTimeout(timer))
}
